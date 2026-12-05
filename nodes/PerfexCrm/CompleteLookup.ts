import { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { perfexCrmApiRequestAllItems } from './GenericFunctions';

export type Resource = 'customer' | 'invoice' | 'payment';
export const isObject = (value: unknown): value is IDataObject =>
	value !== null && typeof value === 'object' && !Array.isArray(value);

export class PerfexResponseError extends Error {
	constructor(readonly code: number, readonly payload: IDataObject) {
		super(`Perfex HTTP ${code}: ${String(payload.message || 'Unexpected API response')}`);
	}
}

// Keep the full status and body on the opt-in path: a validation 404 is not an empty collection.
export async function request(ctx: IExecuteFunctions, method: 'GET' | 'POST', url: string, body?: IDataObject) {
	const { apiToken } = await ctx.getCredentials('perfexCrmApi');
	const options: IHttpRequestOptions = {
		method, url, headers: { authtoken: String(apiToken) }, ignoreHttpStatusErrors: true,
		returnFullResponse: true, disableFollowRedirect: true,
	};
	if (body) {
		options.body = body;
		options.headers!['Content-Type'] = 'application/x-www-form-urlencoded';
		options.headers!['X-Perfex-Return-Id'] = '1';
	}
	const response = await ctx.helpers.httpRequest(options);
	const code = response.statusCode;
	let data: unknown = response.body;
	if (typeof data === 'string') {
		try { data = JSON.parse(data); } catch { /* Handled below as an invalid response. */ }
	}
	if (!Number.isInteger(code)) throw new Error('Missing Perfex HTTP status');
	if (code < 200 || code >= 300 || (isObject(data) && data.status === false)) {
		throw new PerfexResponseError(code, isObject(data) ? data : {});
	}
	return { data, headers: response.headers || {} };
}

function isNoData(error: unknown) {
	return error instanceof PerfexResponseError && error.code === 404 && error.payload.status === false &&
		error.payload.message === 'No data were found' && error.payload.error === undefined;
}

export function validId(value: unknown): value is string | number {
	return (typeof value === 'string' && /^[1-9]\d*$/.test(value)) ||
		(typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
}

export function recordId(row: IDataObject, resource: Resource) {
	const id = resource === 'customer' ? (row.userid ?? row.id) :
		resource === 'payment' ? (row.paymentid ?? row.id) : (row.invoiceid ?? row.id);
	if (!validId(id)) throw new Error(`Missing or invalid ${resource} record ID`);
	return id;
}

function continuation(envelope: IDataObject | undefined, headers: IDataObject, current: URL) {
	const candidates: Array<string | null> = [];
	const link = headers.link ?? headers.Link;
	if (typeof link === 'string') {
		for (const part of link.split(/,(?=\s*<)/)) {
			const rel = /;\s*rel\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(part);
			if ((rel?.[1] ?? rel?.[2] ?? '').toLowerCase().split(/\s+/).includes('next')) {
				const match = /^\s*<([^>]+)>/.exec(part);
				if (!match) throw new Error('Invalid next-page Link header');
				candidates.push(match[1]);
			}
		}
	}
	const currentPage = Number(current.searchParams.get('page') ?? 1);
	let nextPage: number | null | undefined;
	function pageCount(page: number, last: number) {
		if (!Number.isSafeInteger(page) || !Number.isSafeInteger(last) || page < 1 || last < page || page !== currentPage) {
			throw new Error('Inconsistent Perfex pagination');
		}
		const expected = page < last ? page + 1 : null;
		if (nextPage !== undefined && expected !== nextPage) throw new Error('Conflicting Perfex page counts');
		nextPage = expected;
	}
	if ('x-total-pages' in headers || 'x-current-page' in headers) {
		pageCount(Number(headers['x-current-page'] ?? currentPage), Number(headers['x-total-pages']));
	}
	if (envelope) {
		const meta = isObject(envelope.meta) ? envelope.meta : envelope;
		if ('current_page' in meta || 'last_page' in meta) {
			pageCount(Number(meta.current_page), Number(meta.last_page));
		}
		const links = isObject(envelope.links) ? envelope.links : {};
		for (const [object, key] of [[envelope, 'next_page_url'], [links, 'next']] as const) {
			if (!(key in object)) continue;
			const value = object[key];
			if (value !== null && (typeof value !== 'string' || !value.trim())) throw new Error('Invalid next-page URL');
			candidates.push(value);
		}
		if (!candidates.length && nextPage === undefined) throw new Error('Unrecognized Perfex pagination envelope');
	}
	if (!candidates.length && nextPage != null) {
		const next = new URL(current);
		next.searchParams.set('page', String(nextPage));
		candidates.push(next.href);
	}
	const urls = candidates.map(candidate => candidate === null ? null : new URL(candidate, current));
	for (const url of urls) {
		if (url && (url.origin !== current.origin || url.pathname !== current.pathname || url.username || url.password || url.hash)) {
			throw new Error('Invalid Perfex pagination destination');
		}
		if (nextPage !== undefined && (url ? Number(url.searchParams.get('page')) : null) !== nextPage) {
			throw new Error('Conflicting Perfex pagination metadata');
		}
	}
	if (urls.some(url => url?.href !== urls[0]?.href)) throw new Error('Conflicting Perfex pagination metadata');
	return urls[0] ?? null;
}

export type Pagination = 'auto' | 'offset' | 'page';
export function paginationMode(ctx: IExecuteFunctions, index: number): Pagination {
	const mode = ctx.getNodeParameter('paginationMode', index, 'auto');
	if (mode !== 'auto' && mode !== 'offset' && mode !== 'page') throw new Error('Unsupported Perfex pagination mode');
	return mode;
}

function advertisedCount(previous: number | undefined, value: unknown) {
	if (value === undefined) return previous;
	const count = Number(value);
	if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(count) || (previous !== undefined && count !== previous)) {
		throw new Error('Invalid or changing Perfex pagination count');
	}
	return count;
}

export async function readAll(ctx: IExecuteFunctions, resource: Resource, url: string, paging: Pagination): Promise<IDataObject[]> {
	const rows: IDataObject[] = [], seenIds = new Set<string>(), seenPages = new Set<string>();
	let expectedPages: number | undefined, expectedRows: number | undefined;
	let page: URL | null = new URL(url);
	if (paging !== 'auto') {
		page.searchParams.set('limit', '100');
		page.searchParams.set(paging, paging === 'offset' ? '0' : '1');
	}
	while (page) {
		if (seenPages.has(page.href) || seenPages.size >= 10000) throw new Error('Incomplete Perfex pagination: loop or page limit');
		seenPages.add(page.href);
		let response;
		try { response = await request(ctx, 'GET', page.href); }
		catch (error) {
			if ((seenPages.size === 1 || paging !== 'auto') && isNoData(error)) break;
			throw error;
		}
		const { data, headers } = response;
		const envelope = isObject(data) ? data : undefined;
		const meta = isObject(envelope?.meta) ? envelope.meta : envelope;
		expectedPages = advertisedCount(expectedPages, meta?.last_page ?? headers['x-total-pages']);
		expectedRows = advertisedCount(expectedRows, meta?.total ?? headers['x-total-count']);
		const batch = envelope ? envelope.data : data;
		if (!Array.isArray(batch)) throw new Error(`Invalid Perfex ${resource} collection`);
		for (const row of batch) {
			if (!isObject(row)) throw new Error(`Invalid Perfex ${resource} row`);
			const id = String(recordId(row, resource));
			if (seenIds.has(id)) throw new Error(`Duplicate ${resource} record in Perfex collection`);
			seenIds.add(id);
			rows.push(row);
		}
		if (paging === 'auto') {
			page = continuation(envelope, headers, page);
			if (page && !batch.length) throw new Error('Empty Perfex page with a continuation');
		} else {
			if (envelope || headers.link || headers['x-total-pages']) throw new Error('Perfex advertises pagination; use Automatic pagination');
			if (!batch.length) break;
			page.searchParams.set(paging, String(paging === 'offset' ? rows.length : seenPages.size + 1));
		}
	}
	if ((expectedPages !== undefined && expectedPages !== seenPages.size) ||
		(expectedRows !== undefined && expectedRows !== rows.length)) {
		throw new Error('Incomplete Perfex collection: advertised count does not match the pages or records received');
	}
	return rows;
}

export function keyText(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`A non-empty ${name} is required`);
	return value;
}

function exact(row: IDataObject, field: string, value: string) {
	if (!(field in row)) throw new Error(`Perfex response is missing ${field}`);
	const actual = row[field];
	if (actual == null) return false;
	if (typeof actual !== 'string' && typeof actual !== 'number') throw new Error(`Invalid Perfex ${field}`);
	return String(actual) === value;
}

function fieldValue(fields: unknown, id: string): IDataObject | undefined {
	if (!Array.isArray(fields)) return undefined;
	const matches = fields.filter(f => isObject(f) && String(f.custom_field_id ?? f.fieldid ?? f.id) === id);
	if (matches.length > 1) throw new Error(`Ambiguous invoice custom field ${id}`);
	return matches[0];
}

export async function exactMatches(ctx: IExecuteFunctions, resource: Resource, api: string, rows: IDataObject[], opts: IDataObject) {
	const filters: Array<[string, string]> = resource === 'customer' ? [['exactVat', 'vat']] :
		resource === 'payment' ? [['exactTransactionId', 'transactionid']] : [['exactAdminnote', 'adminnote']];
	for (const [option, field] of filters) {
		if (!(option in opts)) continue;
		const value = keyText(opts[option], field);
		rows = rows.filter(row => exact(row, field, value));
	}
	if (resource !== 'invoice' || !('customFieldId' in opts || 'customFieldValue' in opts)) return rows;
	const id = opts.customFieldId;
	if (!validId(id)) throw new Error('A positive invoice custom field ID is required');
	const value = keyText(opts.customFieldValue, 'custom field value');
	const matches = [];
	for (const row of rows) {
		let field = fieldValue(row.customfields, String(id));
		if (!field) {
			const { data } = await request(ctx, 'GET', `${api}/custom_fields/invoice/${recordId(row, resource)}`);
			field = fieldValue(data, String(id));
			if (!field) throw new Error(`Cannot verify invoice custom field ${id} by ID`);
		}
		if (exact(field, 'value', value)) matches.push(row);
	}
	return matches;
}

export async function listRecords(ctx: IExecuteFunctions, resource: Resource, baseUrl: string, path: string, index: number, opts: IDataObject = {}) {
	const exactFilter = ['exactVat', 'exactTransactionId', 'exactAdminnote', 'customFieldId', 'customFieldValue'].some(k => k in opts);
	if (!exactFilter && !ctx.getNodeParameter('completeLookup', index, false)) {
		return perfexCrmApiRequestAllItems.call(ctx, 'GET', path);
	}
	const api = `${baseUrl.replace(/\/+$/, '')}/api`;
	return exactMatches(ctx, resource, api, await readAll(ctx, resource, api + path, paginationMode(ctx, index)), opts);
}
