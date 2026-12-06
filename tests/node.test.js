const test = require('node:test');
const assert = require('node:assert/strict');
const { NodeHelpers } = require('n8n-workflow');
const { PerfexCrm } = require('../dist/nodes/PerfexCrm/PerfexCrm.node');

const root = 'https://crm.test/api';
const ok = (body, statusCode = 200, headers = {}) => ({ statusCode, body, headers });
const empty = () => ok({ status: false, message: 'No data were found' }, 404);
const success = { status: true, message: 'Saved' };
const customer = { resource: 'customer', operation: 'create', company: 'ACME', additionalFields: { vat: '001' }, addressFields: {}, billingAddress: {}, shippingAddress: {} };
const invoice = { resource: 'invoice', operation: 'create', clientid: '7', date: '2026-01-10', currency: '3', billing_street: 'Main', setPaymentModes: false, items: { itemValues: [{ description: 'Part', quantity: 1, rate: 10 }] }, invoiceAdditionalFields: { adminnote: 'shop:001' } };
const payment = { resource: 'payment', operation: 'create', invoiceid: '9', amount: 10, paymentmode: '4', paymentAdditionalFields: { transactionid: 'TX001' } };

// Only the n8n execution context and remote HTTP boundary are simulated.
async function execute(params, server, continueOnFail = false) {
	const node = new PerfexCrm();
	const saved = { name: 'Perfex', type: 'perfexCrm', parameters: params, typeVersion: 1 };
	const resolved = NodeHelpers.getNodeParameters(node.description.properties, params, true, false, saved, node.description);
	const [items] = await node.execute.call({
		getInputData: () => [{ json: {} }],
		getNode: () => saved,
		getNodeParameter: (key, i, fallback) => resolved[key] ?? fallback,
		getCredentials: async () => ({ baseUrl: 'https://crm.test', apiToken: 'test' }),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequest: async opts => {
				const url = new URL(opts.url);
				for (const [k, v] of Object.entries(opts.qs || {})) url.searchParams.set(k, v);
				assert.equal(url.origin, 'https://crm.test');
				const res = await server(opts.method, url.pathname.slice(4) + url.search, opts);
				if (res.statusCode >= 400 && !opts.ignoreHttpStatusErrors) throw Object.assign(new Error(res.body.message), { statusCode: res.statusCode });
				return opts.returnFullResponse ? res : res.body;
			},
			returnJsonArray: rows => (Array.isArray(rows) ? rows : [rows]).map(json => ({ json })),
			constructExecutionMetaData: (rows, { itemData }) => rows.map(row => ({ ...row, pairedItem: itemData })),
		},
	});
	return items.map(x => { assert.deepEqual(x.pairedItem, { item: 0 }); return x.json; });
}

for (const explicit of [false, true]) {
	test(`legacy saved parameters, new controls ${explicit ? 'disabled' : 'absent'}`, async () => {
		const defaults = explicit ? { createMode: 'legacy', completeLookup: false, itemsInputMode: 'fields', itemsJson: 'ignored' } : {};
		const run = (p, responses) => execute({ ...p, ...defaults }, (method, path, opts) => {
			const [m, u, result, body] = responses.shift();
			assert.deepEqual([method, path], [m, u]);
			assert.deepEqual(opts.headers, { authtoken: 'test', ...(m === 'POST' && { 'Content-Type': 'application/x-www-form-urlencoded' }) });
			assert.deepEqual(opts.body, body);
			return result;
		}).then(result => { assert.equal(responses.length, 0); return result; });
		const c = { userid: '7', company: 'ACME' };
		assert.deepEqual(await run(customer, [['POST', '/customers', ok(success), { company: 'ACME', vat: '001' }], ['GET', '/customers/search/ACME', ok([c])]]), [{ ...success, userid: '7', customerId: '7', customer: c }]);
		assert.deepEqual(await run(invoice, [['GET', '/invoices', ok([{ number: '3', date: invoice.date }])], ['POST', '/invoices', ok(success), {
			clientid: '7', date: invoice.date, currency: '3', billing_street: 'Main', number: '4', adminnote: 'shop:001',
			subtotal: '10.00', total: '10.00', total_tax: '0.00', 'newitems[0][description]': 'Part', 'newitems[0][long_description]': '',
			'newitems[0][qty]': 1, 'newitems[0][rate]': 10, 'newitems[0][unit]': '', 'newitems[0][order]': 1,
		}], ['GET', '/invoices/search/4', ok([{ id: '9', number: '4', clientid: '7' }])]]), [{ ...success, invoiceNumber: '4', invoiceId: '9', clientid: '7' }]);
		assert.deepEqual(await run(payment, [['POST', '/payments', ok({ ...success, payment_id: 8 }), { invoiceid: '9', amount: '10', paymentmode: '4', transactionid: 'TX001' }]]), [{ ...success, payment_id: 8 }]);
		for (const [resource, opts, row] of [
			['customer', { vat: 'a1' }, { userid: '7', vat: 'BA12' }],
			['payment', { query: 'hello' }, { id: '3', note: 'say HELLO' }],
			['invoice', { status: '1' }, { id: '2', status: '1' }],
		]) {
			const list = { resource, operation: 'getAll', [`${resource}GetAllOptions`]: { ...opts, limit: 1 } };
			assert.deepEqual(await run(list, [['GET', `/${resource}s`, ok([row])]]), [row]);
			await assert.rejects(run(list, [['GET', `/${resource}s`, empty()]]));
			const search = { resource, operation: 'search', searchQuery: 'A/B', invoiceSearchOptions: { limit: 1, sortBy: 'total_desc' } };
			const results = [{ ...row, total: '9' }, { ...row, total: '10' }];
			assert.deepEqual(await run(search, [['GET', `/${resource}s/search/A%2FB`, ok(results)]]), resource === 'invoice' ? [{ ...row, total: '10' }] : results);
		}
		const originalError = await execute({ ...payment, ...defaults }, () => ok({ status: false, message: 'Payment recording failed' }, 404), true);
		assert.deepEqual(originalError, [{ error: 'The resource you are requesting could not be found' }]);
	});
}

test('exact lookup follows pagination then filters and sorts before limit', async () => {
	const calls = [];
	const result = await execute({ resource: 'customer', operation: 'getAll', customerGetAllOptions: { exactVat: '001', limit: 1 } }, (_, path) => {
		calls.push(path);
		return path === '/customers'
			? ok({ data: [{ userid: '10', vat: '0001' }, { userid: '1', vat: '001' }], current_page: 1, last_page: 2 })
			: ok({ data: [{ userid: '8', vat: '001' }], current_page: 2, last_page: 2 });
	});
	assert.deepEqual(result, [{ userid: '8', vat: '001' }]);
	assert.deepEqual(calls, ['/customers', '/customers?page=2']);
});

const dynamicLines = [
	{ description: 'Cable', quantity: 2, rate: 3.5, longDescription: 'USB', unit: 'ea', taxName: 'VAT|20.00', serialNumber: '0001' },
	{ description: 'Service', quantity: 1.5, rate: 10 },
];

test('JSON text and resolved arrays produce the same multi-line request and output as fields', async () => {
	const run = async (input) => {
		let body;
		const output = await execute({ ...invoice, createMode: 'verified', invoiceAdditionalFields: { number: '19', snFieldId: '11' }, ...input }, (method, path, opts) => {
			assert.deepEqual([method, path], ['POST', '/invoices']);
			body = opts.body;
			return ok({ ...success, invoice_id: '42' });
		});
		return { body, output };
	};
	const expected = await run({ items: { itemValues: dynamicLines } });
	assert.equal(expected.body['newitems[0][taxname][]'], 'VAT|20.00');
	assert.equal(expected.body['newitems[0][custom_fields][items][11]'], '0001');
	assert.equal(expected.body['newitems[1][description]'], 'Service');
	assert.equal(expected.body['newitems[1][order]'], 2);
	assert.deepEqual([expected.body.subtotal, expected.body.total_tax, expected.body.total], ['22.00', '1.40', '23.40']);
	for (const itemsJson of [JSON.stringify(dynamicLines), dynamicLines]) {
		assert.deepEqual(await run({ itemsInputMode: 'json', itemsJson }), expected);
	}
});

test('invalid JSON or an invalid later invoice line fails before contacting Perfex', async () => {
	for (const [itemsJson, error] of [
		['not JSON', /JSON/i], ['{}', /array/i], ['[]', /array/i],
		...[
			[null, /line 2.*object/i], [{ description: '  ' }, /line 2.*description/i],
			[{ description: 'a', quantity: '2', rate: 4 }, /line 2.*quantity/i],
			[{ description: 'a', quantity: 2 }, /line 2.*rate/i],
			...[ 'longDescription', 'unit', 'taxName', 'serialNumber' ].map(k => [{ ...dynamicLines[0], [k]: false }, new RegExp(`line 2.*${k}`, 'i')]),
		].map(([line, pattern]) => [JSON.stringify([dynamicLines[0], line]), pattern]),
		['[{"description":"a","quantity":1,"rate":1e400}]', /line 1.*rate/i],
	]) {
		let requests = 0;
		await assert.rejects(execute({ ...invoice, createMode: 'findOrCreate', itemsInputMode: 'json', itemsJson }, () => { requests++; return ok([]); }), error);
		assert.equal(requests, 0);
	}
});

test('JSON multi-line invoice recovers a lost response and reuses it on replay', async () => {
	const rows = [];
	let posts = 0;
	const p = { ...invoice, createMode: 'findOrCreate', itemsInputMode: 'json', itemsJson: JSON.stringify([
		...dynamicLines, { description: 'Unused', quantity: 0, rate: 25 },
	]) };
	const server = (method, path, { body }) => {
		assert.equal(path, '/invoices');
		if (method === 'GET') return ok([...rows]);
		posts++;
		assert.equal(body['newitems[2][qty]'], 0);
		assert.equal(body.total, '23.40');
		rows.push({ ...body, id: '99' });
		throw new Error('Lost response');
	};
	const [first] = await execute(p, server);
	const [second] = await execute(p, server);
	assert.deepEqual([first.invoiceId, first.disposition, second.invoiceId, second.disposition, posts], ['99', 'reconciled', '99', 'existing', 1]);
});

test('transaction lookup never matches note, prefix, or different case', async () => {
	const rows = ['TX10', 'tx1', 'TX1'].map((transactionid, n) => ({ id: n + 1, transactionid, note: 'TX1' }));
	assert.deepEqual(await execute({ resource: 'payment', operation: 'getAll', paymentGetAllOptions: { exactTransactionId: 'TX1', limit: 1, sortBy: 'id_asc' } }, () => ok(rows)), [rows[2]]);
});

test('invoice exact filters use field ID from the detail route, never label or position', async () => {
	const rows = ['shop:12', 'shop:1', 'shop:1'].map((adminnote, i) => ({ id: `${i+1}`, adminnote, customfields: [{ label: 'Order', value: '01' }] }));
	const calls = [];
	assert.deepEqual(await execute({ resource: 'invoice', operation: 'getAll', invoiceGetAllOptions: { exactAdminnote: 'shop:1', customFieldId: '8', customFieldValue: '01', limit: 1 } }, (_, path) => {
		calls.push(path);
		if (path === '/invoices') return ok(rows);
		return ok([{ custom_field_id: '9', value: '01' }, { custom_field_id: '8', value: path.endsWith('/2') ? '01' : '1' }]);
	}), [rows[1]]);
	assert.deepEqual(calls, ['/invoices', '/custom_fields/invoice/2', '/custom_fields/invoice/3']);
});

test('complete read distinguishes documented empty from failures', async () => {
	const p = { resource: 'payment', operation: 'getAll', completeLookup: true, paymentGetAllOptions: {} };
	assert.deepEqual(await execute(p, empty), []);
	for (const bad of [ok({ status: false, message: 'Denied' }, 403), ok({ status: false, message: 'Missing route' }, 404), ok({ status: false, message: 'No data were found' }, 500), ok('<html>'), ok({ unknown: [] })]) {
		await assert.rejects(execute(p, () => bad));
	}
});

test('find or create uses direct customer ID and serializes simultaneous requests', async () => {
	let posts = 0;
	const rows = [];
	const handler = async (method, path, opts) => {
		assert.equal(path, '/customers');
		if (method === 'GET') return ok([...rows]);
		posts++;
		assert.equal(opts.headers['X-Perfex-Return-Id'], '1');
		await new Promise(resolve => setImmediate(resolve));
		rows.push({ userid: '7', ...opts.body });
		return ok({ ...success, customer_id: '7' });
	};
	const p = { ...customer, createMode: 'findOrCreate' };
	const results = await Promise.all([execute(p, handler), execute(p, handler)]);
	assert.deepEqual(results.map(r => r[0].customerId), ['7', '7']);
	assert.equal(posts, 1);
});

test('verified create uses insert ID without business-key search', async () => {
	for (const [p, field, response] of [[customer, 'customerId', { customer_id: 42 }], [{ ...invoice, invoiceAdditionalFields: { number: '17' } }, 'invoiceId', { invoice_id: 42 }]]) {
		const [row] = await execute({ ...p, createMode: 'verified' }, method => { assert.equal(method, 'POST'); return ok({ ...success, ...response }); });
		assert.equal(row[field], 42);
	}
});

test('lost payment POST response is reconciled, replay reuses it, conflicting amount fails', async () => {
	const rows = [];
	let posts = 0;
	const handler = (method, path, opts) => {
		assert.equal(path, '/payments');
		if (method === 'GET') return ok([...rows]);
		posts++;
		rows.push({ ...opts.body, amount: '10.00', id: '12', paymentid: '12' });
		throw new Error('Connection reset');
	};
	const p = { ...payment, createMode: 'findOrCreate' };
	for (let n = 0; n < 2; n++) assert.equal((await execute(p, handler))[0].payment_id, '12');
	await assert.rejects(execute({ ...p, amount: 20 }, handler), /conflict/i);
	assert.equal(posts, 1);
});

test('no POST after failed second page, duplicate key, or malformed row', async () => {
	for (const first of [
		{ data: [{ userid: '11', vat: '002' }], next_page_url: `${root}/customers?page=2` },
		[{ userid: '7', vat: '001' }, { userid: '8', vat: '001' }],
		[{ userid: '7' }],
	]) {
		const calls = [];
		await assert.rejects(execute({ ...customer, createMode: 'findOrCreate' }, (method, path) => {
			calls.push(method);
			return path === '/customers' ? ok(first) : ok({ message: 'Unavailable' }, 503);
		}));
		assert.ok(!calls.includes('POST'));
	}
});

test('invoice retry after definite number rejection; message-only response reconciles by order key', async () => {
	const rows = [];
	const numbers = [];
	const handler = (method, path, opts) => {
		assert.equal(path, '/invoices');
		if (method === 'GET') return ok([...rows]);
		numbers.push(opts.body.number);
		if (numbers.length === 1) {
			rows.push({ ...opts.body, id: '8', adminnote: 'other' });
			return ok({ status: false, error: { number: 'The Invoice number is already in use' }, message: 'Validation failed' }, 404);
		}
		rows.push({ ...opts.body, id: '9' });
		return ok(success);
	};
	const p = { ...invoice, createMode: 'findOrCreate' };
	for (let n = 0; n < 2; n++) assert.equal((await execute(p, handler))[0].invoiceId, '9');
	assert.deepEqual(numbers, ['1', '2']);
});

test('pagination honors links with server-selected page size, and total-page headers', async () => {
	const p = { resource: 'customer', operation: 'search', searchQuery: 'ACME', completeLookup: true };
	for (const shape of ['envelope', 'headers', 'link']) {
		const calls = [];
		const result = await execute(p, (_, path) => {
			calls.push(path);
			const n = calls.length;
			const row = { userid: n };
			if (shape === 'headers') return ok([row], 200, { 'x-total-pages': '2', 'x-current-page': String(n) });
			const next = n === 1 ? '?per_page=1&page=2' : null;
			if (shape === 'link') return ok([row], 200, next ? { link: `<${next}>; rel="next"` } : {});
			return ok({ data: [row], meta: { current_page: n, last_page: 2 }, links: { next } });
		});
		assert.deepEqual(result, [{ userid: 1 }, { userid: 2 }]);
		assert.equal(calls[1], '/customers/search/ACME?' + (shape === 'headers' ? 'page=2' : 'per_page=1&page=2'));
	}
});

test('pagination rejects cyclic, foreign and unrecognized continuations without partial results', async () => {
	for (const data of [
		{ next_page_url: '/api/customers' }, { links: { next: 'https://other.test/api/customers?page=2' } },
		{ next_page_url: '/api/payments' }, { has_more: true }, { current_page: 2, last_page: 3 },
	]) {
		let calls = 0;
		await assert.rejects(execute({ ...customer, createMode: 'findOrCreate' }, method => {
			assert.equal(++calls, 1);
			assert.equal(method, 'GET');
			return ok({ data: [{ userid: 7, vat: '002' }], ...data });
		}));
		assert.equal(calls, 1);
	}
});

test('verified ID handles resource-specific nested responses and never substitutes invoice client ID', async () => {
	const [c] = await execute({ ...customer, createMode: 'verified' }, () => ok({ status: true, data: { clientid: '7' } }));
	assert.equal(c.customerId, '7');
	const p = { ...invoice, createMode: 'verified', invoiceAdditionalFields: { number: '17' } };
	for (const bad of [{ clientid: '7' }, { invoice_id: true }, { invoice_id: '0' }, { id: '18', data: { invoice_id: '17' } }]) {
		let calls = 0;
		await assert.rejects(execute(p, method => { assert.equal(method, 'POST'); calls++; return ok({ ...success, ...bad }); }), /cannot confirm/i);
		assert.equal(calls, 1);
	}
});

test('invoice allocation serializes different order keys in the same year, not just replays of one order', async () => {
	const rows = [{ id: '10', number: '99', date: '2025-12-30', adminnote: 'old' }];
	const create = order => execute({ ...invoice, createMode: 'findOrCreate', invoiceAdditionalFields: { adminnote: order } }, async (method, _, opts) => {
		if (method === 'GET') return ok([...rows]);
		await new Promise(resolve => setImmediate(resolve));
		const id = String(10 + rows.length);
		rows.push({ ...opts.body, id });
		return ok({ ...success, invoice_id: id });
	});
	const [a, b, replay] = await Promise.all(['A', 'B', 'A'].map(create));
	assert.equal(a[0].invoiceId, replay[0].invoiceId);
	assert.notEqual(a[0].invoiceNumber, b[0].invoiceNumber);
	assert.deepEqual(rows.slice(1).map(r => r.number).sort(), ['1', '2']);
});

test('number retries are bounded, specific to number validation, and never renumber an explicit number', async () => {
	const collision = { status: false, error: { number: 'The Invoice number is already in use' }, message: 'Rejected' };
	for (const [extra, failure, attempts] of [[{}, collision, 3], [{ number: '003' }, collision, 1], [{}, { ...collision, error: { date: 'required' } }, 1]]) {
		const numbers = [];
		await assert.rejects(execute({ ...invoice, createMode: 'findOrCreate', invoiceAdditionalFields: { adminnote: 'A', ...extra } }, (method, _, opts) => {
			if (method === 'GET') return ok([]);
			numbers.push(opts.body.number);
			return ok(failure, 404);
		}));
		assert.equal(numbers.length, attempts);
		if (extra.number) assert.deepEqual(numbers, [extra.number]);
	}
});

test('after an indeterminate write, no match or an inaccessible lookup never causes another POST', async () => {
	for (const reconcile of [empty(), ok({ status: false, message: 'Denied' }, 403)]) {
		let posts = 0;
		const [row] = await execute({ ...payment, createMode: 'findOrCreate' }, method => {
			if (method === 'GET') return posts ? reconcile : empty();
			posts++;
			return ok({ message: 'Upstream timeout' }, 504);
		}, true);
		assert.match(row.error, /cannot confirm.*504/i);
		assert.equal(posts, 1);
	}
});

test('field lookup failure, missing financial keys and conflicting invoice ownership cannot create', async () => {
	const customInvoice = { ...invoice, invoiceKey: 'customField', invoiceKeyFieldId: '4', invoiceAdditionalFields: { customFields: { customFieldValues: [{ fieldId: '4', value: '01' }] } } };
	for (const [p, data] of [
		[customInvoice, []], [customInvoice, [{ id: '8', customfields: [{ label: 'Order', value: '01' }] }]],
		[{ ...customer, additionalFields: {} }, []], [{ ...payment, paymentAdditionalFields: {} }, []],
		[invoice, [{ id: '8', adminnote: 'shop:001', clientid: '8', currency: '3', total: '10.00' }]],
	]) {
		let posts = 0;
		await assert.rejects(execute({ ...p, createMode: 'findOrCreate' }, (method, path) => {
			if (method === 'POST') posts++;
			return path.startsWith('/custom_fields/') ? ok({ status: false, message: 'Denied' }, 403) : ok(data);
		}));
		assert.equal(posts, 0);
	}
});

test('WooCommerce replay after payment committed but reconciliation was offline: one customer, invoice and payment', async () => {
	const records = { '/customers': [{ userid: '1', company: 'ACME', vat: '0001' }], '/invoices': [], '/payments': [] };
	const writes = [];
	let offline = false;
	const server = async (method, path, opts) => {
		if (path === '/custom_fields/invoice') return ok([{ custom_field_id: '8', value: '' }]);
		if (path === '/custom_fields/invoice/9') return ok([{ custom_field_id: '8', value: 'store:001' }]);
		if (offline) return ok({ message: 'Offline' }, 503);
		if (method === 'GET') return ok([...records[path]]);
		writes.push(path);
		if (path === '/customers') records[path].push({ userid: '7', ...opts.body });
		if (path === '/invoices') {
			assert.equal(opts.body['custom_fields[invoice][8]'], 'store:001');
			records[path].push({ ...opts.body, id: '9', customfields: [{ label: 'Order', value: 'store:001' }] });
		}
		if (path === '/payments') {
			assert.equal(opts.body.amount, '10.00'); // The bundled PHP controller validates "decimal".
			records[path].push({ ...opts.body, id: '12' });
			offline = true;
			throw new Error('Connection lost');
		}
		return ok(success); // Older servers omit inserted customer/invoice IDs.
	};
	const run = async () => {
		const [c] = await execute({ ...customer, createMode: 'findOrCreate' }, server);
		const [inv] = await execute({ ...invoice, clientid: c.customerId, createMode: 'findOrCreate', invoiceKey: 'customField', invoiceKeyFieldId: '8', invoiceAdditionalFields: { customFields: { customFieldValues: [{ fieldId: '8', value: 'store:001' }] } } }, server);
		return execute({ ...payment, invoiceid: inv.invoiceId, createMode: 'findOrCreate' }, server);
	};
	await assert.rejects(run(), /reconciliation failed/i);
	offline = false;
	assert.equal((await run())[0].paymentId, '12');
	assert.deepEqual(writes, ['/customers', '/invoices', '/payments']);
});

test('explicit bare-array pagination reads beyond a short server-capped page before deciding to create', async () => {
	for (const mode of ['offset', 'page']) {
		const calls = [];
		const [c] = await execute({ ...customer, createMode: 'findOrCreate', paginationMode: mode }, (method, path) => {
			assert.equal(method, 'GET');
			calls.push(path);
			if (calls.length === 1) return ok([{ userid: '1', vat: 'other' }]);
			if (calls.length === 2) return ok([{ userid: '2', vat: '001' }]);
			return empty();
		});
		assert.equal(c.customerId, '2');
		assert.deepEqual(calls, Array.from({ length: 3 }, (_, i) => `/customers?limit=100&${mode}=${i + (mode === 'page' ? 1 : 0)}`));
	}
});

test('server ignoring explicit offset pagination cannot trigger a duplicate write', async () => {
	let reads = 0, posts = 0;
	await assert.rejects(execute({ ...customer, createMode: 'findOrCreate', paginationMode: 'offset' }, method => {
		if (method === 'POST') { posts++; return ok({ customer_id: '42' }); }
		reads++;
		return ok([{ userid: '1', vat: 'other' }]);
	}), /duplicate|pagination/i);
	assert.equal(reads, 2);
	assert.equal(posts, 0);
});

test('a later page cannot silently discard an advertised page or record count before a write', async () => {
	for (const first of [
		ok({ data: [{ userid: '1', vat: 'other' }], current_page: 1, last_page: 3 }),
		ok([{ userid: '1', vat: 'other' }], 200, { 'x-total-count': '3' }),
	]) {
		let calls = 0, posts = 0;
		await assert.rejects(execute({ ...customer, createMode: 'findOrCreate' }, method => {
			if (method === 'POST') { posts++; return ok({ customer_id: '42' }); }
			return ++calls === 1 ? first : ok([{ userid: '2', vat: 'other' }]);
		}), /incomplete|pagination/i);
		assert.equal(posts, 0);
	}
});
