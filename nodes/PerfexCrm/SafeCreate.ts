import { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { exactMatches, isObject, keyText, paginationMode, PerfexResponseError, readAll, recordId, request, Resource, validId } from './CompleteLookup';

// Only in-flight work is retained. The CRM, not this map, is the source of truth on replay.
const locks = new Map<string, Promise<void>>();
async function locked<T>(parts: string[], run: () => Promise<T>): Promise<T> {
	const key = JSON.stringify(parts);
	const previous = locks.get(key);
	let release!: () => void;
	const current = new Promise<void>(resolve => { release = resolve; });
	locks.set(key, current);
	try {
		await previous;
		return await run();
	} finally {
		release();
		if (locks.get(key) === current) locks.delete(key);
	}
}

function identity(resource: Resource, body: IDataObject, fieldId?: string): IDataObject {
	if (resource === 'customer') return { exactVat: keyText(body.vat, 'customer VAT') };
	if (resource === 'payment') return { exactTransactionId: keyText(body.transactionid, 'payment transaction ID') };
	if (fieldId !== undefined) {
		if (!validId(fieldId)) throw new Error('A positive invoice custom field ID is required');
		return { customFieldId: fieldId, customFieldValue: keyText(body[`custom_fields[invoice][${fieldId}]`], 'invoice custom field value') };
	}
	return { exactAdminnote: keyText(body.adminnote, 'invoice admin note') };
}

// Compare decimal strings without floating-point rounding.
function decimal(value: unknown) {
	const text = String(value);
	if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Cannot verify a missing or invalid monetary amount');
	const [whole, fraction = ''] = text.split('.');
	return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.replace(/0+$/, '')}`;
}

function verifyMatch(resource: Resource, row: IDataObject, body: IDataObject) {
	const fields = resource === 'payment' ? ['invoiceid', 'paymentmode'] : resource === 'invoice' ? ['clientid', 'currency'] : [];
	const amount = resource === 'payment' ? 'amount' : resource === 'invoice' ? 'total' : undefined;
	if (fields.some(k => String(row[k]) !== String(body[k])) ||
		(amount && decimal(row[amount]) !== decimal(body[amount]))) {
		throw new Error(`Conflicting ${resource} with the same external key; no new record was posted`);
	}
}

function invoiceYear(date: unknown) {
	const match = /^(\d{4})-\d{2}-\d{2}(?:$|T|\s)/.exec(String(date));
	if (!match) throw new Error('Cannot allocate invoice number without a YYYY-MM-DD invoice date');
	return match[1];
}

function nextNumber(rows: IDataObject[], year: string) {
	let max = 0;
	for (const row of rows) {
		if (invoiceYear(row.date) !== year) continue;
		const number = Number(row.number);
		if (!/^\d+$/.test(String(row.number)) || !Number.isSafeInteger(number)) throw new Error('Cannot verify existing invoice number');
		max = Math.max(max, number);
	}
	if (!Number.isSafeInteger(max + 1)) throw new Error('Invoice number exceeds safe integer range');
	return String(max + 1);
}

function numberRejected(error: unknown) {
	if (!(error instanceof PerfexResponseError) || ![404, 409, 422].includes(error.code) || error.payload.status !== false) return false;
	const fields = error.payload.error;
	return isObject(fields) && Object.keys(fields).length === 1 &&
		/^the invoice number is already in use[.!]?$/i.test(String(fields.number).trim());
}

function insertId(resource: Resource, response: IDataObject) {
	const keys = resource === 'customer' ? ['customer_id', 'customerId', 'client_id', 'clientid', 'userid', 'id'] :
		resource === 'invoice' ? ['invoice_id', 'invoiceId', 'invoiceid', 'id'] : ['payment_id', 'paymentId', 'paymentid', 'id'];
	const ids = [response, response.data].filter(isObject).flatMap(obj => keys.filter(k => k in obj).map(k => obj[k]));
	if (!ids.length) return undefined;
	if (!ids.every(id => validId(id) && String(id) === String(ids[0]))) throw new Error('Invalid or conflicting insert IDs');
	return ids[0] as string | number;
}

function result(resource: Resource, id: string | number, body: IDataObject, disposition: string, response: IDataObject = {}, row?: IDataObject) {
	const ids = resource === 'customer' ? { userid: id, customerId: id } :
		resource === 'invoice' ? { invoiceId: id, invoiceNumber: row?.number ?? body.number, clientid: body.clientid } :
			{ payment_id: id, paymentId: id };
	return { status: true, ...response, ...ids, disposition };
}

export async function safeCreate(ctx: IExecuteFunctions, resource: Resource, baseUrl: string, body: IDataObject, mode: string, index: number, fieldId?: string): Promise<IDataObject> {
	if (mode !== 'verified' && mode !== 'findOrCreate') throw new Error('Unknown Perfex create mode');
	const api = new URL(`${baseUrl.replace(/\/+$/, '')}/api`).href;
	const url = `${api}/${resource}s`;
	const key = mode === 'findOrCreate' ? identity(resource, body, fieldId) : undefined;
	if (resource === 'payment' && /^\d+$/.test(String(body.amount))) {
		body.amount = `${body.amount}.00`;
	}
	const year = resource === 'invoice' && !body.number ? invoiceYear(body.date) : undefined;
	const paging = paginationMode(ctx, index);
	const list = () => readAll(ctx, resource, url, paging);
	const lookup = async (rows: IDataObject[]) => {
		if (!key) return undefined;
		const matches = await exactMatches(ctx, resource, api, rows, key);
		if (matches.length > 1) throw new Error(`Ambiguous ${resource}: multiple records match the external key`);
		if (matches.length) verifyMatch(resource, matches[0], body);
		return matches[0];
	};
	const run = async () => {
		for (let attempt = 1; ; attempt++) {
			const rows = key || year ? await list() : [];
			const existing = await lookup(rows);
			if (existing) return result(resource, recordId(existing, resource), body, 'existing', {}, existing);
			if (key?.customFieldId && !rows.length) {
				// Even an empty installation must have the selected invoice field configured.
				const { data } = await request(ctx, 'GET', `${api}/custom_fields/invoice`);
				if (!Array.isArray(data) || !data.some(f => isObject(f) && String(f.custom_field_id) === fieldId)) {
					throw new Error(`Cannot verify invoice custom field ${fieldId} by ID`);
				}
			}
			if (year) body.number = nextNumber(rows, year);
			let reason = 'Perfex did not return the inserted ID';
			try {
				const { data } = await request(ctx, 'POST', url, body);
				if (!isObject(data)) throw new Error('Malformed create response');
				const id = insertId(resource, data);
				if (id !== undefined) return result(resource, id, body, 'created', data);
			} catch (error) {
				if (year && attempt < 3 && numberRejected(error)) continue;
				if (error instanceof PerfexResponseError && error.code < 500 && error.code !== 408) throw error;
				reason = (error as Error).message;
			}
			// A timeout/5xx may occur after commit. Never repeat this POST without a definite rejection.
			if (key) {
				try {
					const recovered = await lookup(await list());
					if (recovered) return result(resource, recordId(recovered, resource), body, 'reconciled', {}, recovered);
				} catch (error) {
					reason += `; reconciliation failed: ${(error as Error).message}`;
				}
			}
			throw new Error(`Cannot confirm ${resource} create outcome: ${reason}. Check Perfex before retrying.`);
		}
	};
	const numbered = () => year ? locked([api, 'invoice-number', year], run) : run();
	return key ? locked([api, resource, JSON.stringify(key)], numbered) : numbered();
}
