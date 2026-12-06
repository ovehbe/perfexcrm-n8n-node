# n8n-nodes-perfexcrm

This is an n8n community node for interacting with Perfex CRM. It provides operations for managing Customers, Invoices, and Payments.

## Installation

### In n8n Desktop or Self-Hosted

1. Go to **Settings > Community Nodes**
2. Click **Install a community node**
3. Enter `n8n-nodes-perfexcrm` and click **Install**

### Manual Installation

```bash
cd ~/.n8n/nodes
npm install /path/to/n8n-nodes-perfexcrm
```

### Development

```bash
npm install
npm run build
npm link

# In ~/.n8n/nodes directory:
npm link n8n-nodes-perfexcrm
```

## Credentials

This node uses the Perfex CRM API module. You need to:

1. Install the API module in your Perfex CRM
2. Generate an API token from the API module settings
3. Configure the credentials in n8n with:
   - **Base URL**: Your Perfex CRM URL (e.g., `https://your-perfexcrm.com`)
   - **API Token**: The JWT token from the API module

## Resources & Operations

### Customer

| Operation | Description | Output |
|-----------|-------------|--------|
| **Create** | Create a new customer with company details, address, and billing/shipping information | `customerId`, `status`, `message` |
| **Get** | Get a customer by ID | Customer details |
| **Get Many** | Get all customers with optional limit/sort | Customer list |
| **Search** | Search customers by company name, email, phone, etc. | Matching customers |
| **Update** | Update customer information | Update status |

#### Address Handling

When creating a customer, you can:
- Fill the main address and toggle **Copy to Billing Address** and/or **Copy to Shipping Address**
- Manually fill the Billing Address separately
- Manually fill the Shipping Address separately

### Invoice

| Operation | Description | Output |
|-----------|-------------|--------|
| **Create** | Create a new invoice with items, taxes, discounts, and custom fields | `invoiceId`, `invoiceNumber`, `clientid`, `status`, `message` |
| **Get** | Get an invoice by ID | Invoice details |
| **Get Many** | Get all invoices with filters (limit, sort, customer ID, status) | Invoice list |
| **Search** | Search invoices by number, customer name, etc. with limit/sort options | Matching invoices |
| **Get URL** | Get the customer-facing invoice URL | `invoiceId`, `invoiceNumber`, `hash`, `invoiceUrl` |
| **Get Admin URLs** | Get admin panel and PDF URLs | `invoiceId`, `invoiceNumber`, `adminUrl`, `pdfViewUrl`, `pdfDownloadUrl` |

#### Get Many Options

- **Limit**: Number of results to return (default: 50)
- **Sort By**: Sort by ID, Date, or Invoice Number (ascending/descending)
- **Customer ID**: Filter by customer
- **Status**: Filter by invoice status (Draft, Sent, Unpaid, Partially Paid, Paid, etc.)

#### Search Options

- **Limit**: Number of results to return (default: 50)
- **Sort By**: Sort by ID, Date, Invoice Number, or Total (ascending/descending)

#### Invoice Items

Each invoice item can include:
- Description and long description
- Quantity and rate
- Unit of measure
- Tax (in format `TaxName|TaxRate`, e.g., `KDV|20.00`)
- S/N (Serial Number) - custom field

On **Invoice → Create**, **Items Input Mode** defaults to **Fields**. Existing workflows keep their saved item rows. To build a variable number of lines from upstream data, set `itemsInputMode` to `json` and enter an array in `itemsJson`. For example:

```json
[
  {"description": "Cable", "quantity": 2, "rate": 3.5, "unit": "ea", "taxName": "VAT|20.00", "serialNumber": "0001"},
  {"description": "Installation", "longDescription": "On-site setup", "quantity": 1.5, "rate": 10}
]
```

If the previous node already supplies lines in that shape under `invoiceLines`, use `{{ $json.invoiceLines }}` in the expression editor (exported workflow: `"itemsJson": "={{ $json.invoiceLines }}"`). JSON text is also accepted. Each invoice needs at least one line; `description` must be nonblank, `quantity` and `rate` must be finite numbers, and optional fields must be strings when supplied. All lines are checked before the invoice is looked up or posted. The selected create mode and its output are unchanged.

#### Invoice Number Auto-Generation

If the Invoice Number field is left blank, the node will automatically get the last invoice number and increment by 1.

#### S/N Custom Field

The S/N (Serial Number) is a custom field on invoice items. The default custom field ID is `8`. If your installation uses a different ID, you can specify it in the node settings.

### Payment

| Operation | Description | Output |
|-----------|-------------|--------|
| **Create** | Record a new payment for an invoice | `paymentId`, `status`, `message` |
| **Get** | Get a payment by ID | Payment details |
| **Get Many** | Get all payments with limit, sort, query, and invoice ID filter | Payment list |
| **Search** | Search payments | Matching payments |

#### Get Many Options

- **Limit**: Number of results to return (default: 50)
- **Sort By**: Sort by ID, Date, or Amount (ascending/descending)
- **Search Query**: Filter by payment ID, transaction ID, or note
- **Invoice ID**: Filter payments by specific invoice

## URL Outputs

### Get URL (Customer-Facing)

Returns the public invoice URL that customers can access:
```
https://your-domain.com/invoice/{id}/{hash}
```

### Get Admin URLs

Returns admin panel URLs (requires admin authentication):

| URL | Description |
|-----|-------------|
| `adminUrl` | Direct link to invoice in admin panel: `https://your-domain.com/admin/invoices/list_invoices/{id}#{id}` |
| `pdfViewUrl` | View PDF in browser: `https://your-domain.com/admin/invoices/pdf/{id}?output_type=I` |
| `pdfDownloadUrl` | Download PDF: `https://your-domain.com/admin/invoices/pdf/{id}` |

## API Endpoints Used

| Resource | Endpoint | Methods |
|----------|----------|---------|
| Customers | `/api/customers` | GET, POST, PUT |
| Invoices | `/api/invoices` | GET, POST |
| Payments | `/api/payments` | GET, POST |
| Search | `/api/{resource}/search/{query}` | GET |

## Authentication

The node uses JWT authentication with the `authtoken` header. The token is generated by the Perfex CRM API module and should be configured in the n8n credentials.

## Opt-in lookups and replay-safe WooCommerce billing

Upgrading does not change saved workflows. **Legacy** is still the default create mode. Existing partial filters, free-text searches, result limits, error handling, create responses, and invoice numbering work as before. No new credentials or CRM changes are required to keep using them.

### Find records by exact key

- **Customer → Get Many:** select **VAT Number (Exact)**. The original **Filter by VAT** remains a partial match.
- **Payment → Get Many:** select **Transaction ID (Exact)**. Unlike **Search Query**, this does not match the note or payment ID.
- **Invoice → Get Many** (or **Search** to narrow an existing keyword search): select **Admin Note (Exact)** and/or both **Invoice Custom Field ID** and **Invoice Custom Field Value**. Filters combine with AND. Use Get Many if the order reference is not indexed by Perfex's keyword search.

Matching is case-sensitive, without trimming or converting identifiers to numbers: `001`, `1`, and `0010` are distinct. Supply non-empty strings. Invoice fields are identified by their **invoice-level field ID**, never their label, position, or an item's field ID. If the list only provides labels, the node reads `/api/custom_fields/invoice/{invoiceId}` for candidates; the token must be able to read this route.

Exact filters enable **Complete Lookup** behavior automatically. You can also enable it on Get Many or Search without an exact filter. The node collects all pages, filters, sorts, and only then applies the output limit. An empty array or the bundled API's specific `404 / status: false / No data were found` on a collection lookup means no items. An authorization failure, unknown 404, malformed response, or failed advertised page is an error, not evidence that a record is absent.

**Pagination:** Leave **Automatic** selected for the bundled API (one unpaginated array). It also understands HTTP `Link: ...; rel="next"`, `X-Total-Pages`, and `data` envelopes with `next_page_url`, `links.next`, or `current_page`/`last_page`. If your API returns **silently paginated plain arrays**, enable Complete Lookup and select its documented **Limit and Offset** or **Limit and Page** contract. These modes request batches of 100 until empty, even if the server caps batch size below 100. Use the same pagination setting on Create. Do not rely on Automatic to discover a server's undocumented row cap.

### Find or create an order’s records

Set **Create Mode → Find or Create** independently on each of these three nodes:

1. **Customer → Create:** map the WooCommerce billing VAT to **Additional Fields → VAT Number**. Use the returned `customerId` on the invoice. The VAT must identify one customer; a shared VAT or a missing VAT is not a suitable key.
2. **Invoice → Create:** use **Invoice Order Key → Admin Note** and put a stable value such as `store-a:order:00127` in **Additional Fields → Admin Note**. Alternatively, select **Custom Field**, enter your invoice field ID, and set that same ID and order value in **Additional Fields → Custom Fields**. Prefer a text field that preserves the key verbatim. This leaves the admin note free for other uses. Pass the returned `invoiceId` to Payment.
3. **Payment → Create:** set **Additional Fields → Transaction ID** to the stable gateway transaction reference. Keep it unique within this CRM. Use the same ID on retries; distinct captures or installments need distinct IDs. Reuse requires the same invoice, amount, and payment mode.

Each step checks its key in Perfex before posting. One matching customer, compatible invoice (customer, currency, total), or compatible payment is reused; multiple matches or conflicting financial details stop the step. Outputs include `customerId`, `invoiceId`, or `payment_id`/`paymentId`, plus `disposition`: `created` (insert ID from Perfex), `existing` (found before POST), or `reconciled` (found by key after POST).

If a run stops after the invoice was saved but before payment, replay the order with the same keys: the customer and invoice are reused and only the missing payment is posted. If a POST times out or returns no ID, Find or Create checks the key again. If it cannot verify the result, it reports an **unknown create outcome** and does not issue another POST. Check Perfex before retrying an unknown outcome, especially if reads may lag writes. Do not route an n8n “continue on error” item into an unconditional Create.

### Insert IDs and concurrency boundaries

**Create With Verified ID** always creates, without checking for an existing key. It is for callers that need an authoritative insert ID but **do not** need deduplication. Use an API that returns IDs directly; on a message-only API this mode can save the record and then report an unknown ID. The optional `Customers.php` and `Invoices.php` changes in `perfex-crm-related/modified-api-module/controllers/` return the model's `customer_id` or `invoice_id` only for `X-Perfex-Return-Id: 1`. Installing the npm package does not deploy these PHP changes. Find or Create also works with the original message-only controllers by reconciling on the stored key.

Find or Create serializes same-key operations within one node process. Both opt-in create modes serialize automatic invoice numbering by CRM URL and invoice year. Only an explicit “invoice number is already in use” validation error triggers reallocation (up to three POST attempts); a supplied invoice number is never silently changed.

These are **not distributed locks**. All reads must see the relevant records, and keys must be stored unchanged. Separate n8n workers, other Perfex writers, and stale reads can still race. For guaranteed duplicate prevention, enforce business-key uniqueness and atomic invoice-number allocation in Perfex or its database. Neither the node nor the optional ID-response patch changes your database schema.

Run `npm test` to build the node and exercise legacy workflows, complete lookups, concurrent submissions, and interrupted-order replay against simulated API responses.

## Example Workflows

### Create Customer and Invoice

1. **Perfex CRM** (Customer: Create)
   - Company: `{{ $json.company_name }}`
   - Address: Copy to Billing
   - **Output**: `customerId`

2. **Perfex CRM** (Invoice: Create)
   - Customer ID: `{{ $json.customerId }}`
   - Items: Add your products
   - **Output**: `invoiceId`

3. **Perfex CRM** (Invoice: Get URL)
   - Invoice ID: `{{ $json.invoiceId }}`
   - **Output**: `invoiceUrl` (send to customer)

### Record Payment

1. **Perfex CRM** (Invoice: Search)
   - Find the invoice

2. **Perfex CRM** (Payment: Create)
   - Invoice ID: `{{ $json.id }}`
   - Amount: `{{ $json.total }}`
   - Payment Mode: `12` (or your payment mode ID)
   - **Output**: `paymentId`

### Get Admin Links

1. **Perfex CRM** (Invoice: Get Admin URLs)
   - Invoice ID: `{{ $json.invoiceId }}`
   - **Output**: `adminUrl`, `pdfViewUrl`, `pdfDownloadUrl`

## Country Codes

Common country codes used in Perfex CRM:
- Turkey: `228`
- United States: `231`
- United Kingdom: `230`

## Currency Codes

Common currency codes:
- TRY (Turkish Lira): `3`
- USD: `1`
- EUR: `2`

## License

MIT

## Author

Ömer Vehbe (ovehbe@gmail.com)
