import { INodeProperties } from 'n8n-workflow';

function text(name: string, displayName: string, description: string): INodeProperties {
	return { displayName, name, type: 'string', default: '', description };
}
export const exactVat = text('exactVat', 'VAT Number (Exact)', 'Match the entire VAT number, including case and leading zeros');
export const exactTransactionId = text('exactTransactionId', 'Transaction ID (Exact)', 'Match only the entire transaction ID, including case and leading zeros');
export const invoiceFilters = [
	text('exactAdminnote', 'Admin Note (Exact)', 'Match the entire invoice admin note'),
	text('customFieldId', 'Invoice Custom Field ID', 'ID of the invoice field to match; also set Invoice Custom Field Value'),
	text('customFieldValue', 'Invoice Custom Field Value', 'Exact value for Invoice Custom Field ID'),
];

const pagination: INodeProperties = {
	displayName: 'Pagination', name: 'paginationMode', type: 'options', default: 'auto',
	options: [
		{ name: 'Automatic (Bundled API or Advertised Pages)', value: 'auto' },
		{ name: 'Limit and Offset (Bare Arrays)', value: 'offset' },
		{ name: 'Limit and Page (Bare Arrays, First Page Is 1)', value: 'page' },
	],
	description: 'Use an explicit mode only for installations that paginate plain arrays without pagination metadata',
};

export const safeOptions: INodeProperties[] = [
	{
		displayName: 'Complete Lookup', name: 'completeLookup', type: 'boolean', default: false,
		displayOptions: { show: { operation: ['getAll', 'search'] } },
		description: 'Whether to read all advertised pages and return no items for a confirmed empty lookup. Exact filters enable this automatically.',
	},
	{ ...pagination, displayOptions: { show: { operation: ['getAll', 'search'], completeLookup: [true] } } },
	{
		displayName: 'Create Mode', name: 'createMode', type: 'options', default: 'legacy',
		displayOptions: { show: { operation: ['create'] } },
		options: [
			{ name: 'Legacy', value: 'legacy', description: 'Keep existing requests and output behavior' },
			{ name: 'Create With Verified ID', value: 'verified', description: 'Always create; require a record ID directly from Perfex. Does not deduplicate.' },
			{ name: 'Find or Create', value: 'findOrCreate', description: 'Reuse a unique exact VAT, invoice order key, or payment transaction ID; create only if absent' },
		],
	},
	{ ...pagination, displayOptions: { show: { operation: ['create'], createMode: ['verified', 'findOrCreate'] } } },
	{
		displayName: 'Invoice Order Key', name: 'invoiceKey', type: 'options', default: 'adminnote',
		displayOptions: { show: { resource: ['invoice'], operation: ['create'], createMode: ['findOrCreate'] } },
		options: [
			{ name: 'Admin Note', value: 'adminnote', description: 'Use the full Admin Note from Additional Fields' },
			{ name: 'Custom Field', value: 'customField', description: 'Use the value of an invoice-level custom field from Additional Fields' },
		],
	},
	{
		...text('invoiceKeyFieldId', 'Order Custom Field ID', 'Set the same field ID and its order-specific value in Additional Fields → Custom Fields'),
		required: true, displayOptions: { show: { resource: ['invoice'], operation: ['create'], createMode: ['findOrCreate'], invoiceKey: ['customField'] } },
	},
];
