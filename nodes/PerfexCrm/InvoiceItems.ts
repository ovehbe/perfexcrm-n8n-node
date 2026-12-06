import { IDataObject, IExecuteFunctions, NodeOperationError } from 'n8n-workflow';

export function readJsonInvoiceItems(ctx: IExecuteFunctions, itemIndex: number): IDataObject[] {
	const invalid = (message: string) => new NodeOperationError(ctx.getNode(), `Items JSON: ${message}`, { itemIndex });
	let value: unknown = ctx.getNodeParameter('itemsJson', itemIndex);
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			throw invalid('Expected valid JSON');
		}
	}
	if (!Array.isArray(value) || value.length === 0) throw invalid('Expected a non-empty array');

	return Array.from(value, (line, index) => {
		const at = `Line ${index + 1}`;
		if (!line || typeof line !== 'object' || Array.isArray(line)) throw invalid(`${at} must be an object`);
		if (typeof line.description !== 'string' || !line.description.trim()) throw invalid(`${at}: description must be a non-empty string`);
		for (const key of ['quantity', 'rate']) {
			if (!Number.isFinite(line[key])) throw invalid(`${at}: ${key} must be a finite number`);
		}
		const item: IDataObject = { description: line.description, quantity: line.quantity, rate: line.rate };
		for (const key of ['longDescription', 'unit', 'taxName', 'serialNumber']) {
			if (!(key in line)) continue;
			if (typeof line[key] !== 'string') throw invalid(`${at}: ${key} must be a string`);
			item[key] = line[key];
		}
		return item;
	});
}
