# OpenAPI Breaking Changes — API Change Ledger

Review a baseline and candidate OpenAPI 3.0/3.1 JSON or YAML file inside VS Code before releasing an API. Analysis runs locally. The extension does not upload specs, execute endpoints, or require an API account.

## Free, useful on day one

Run **API Change Ledger: Compare Two OpenAPI Files**, choose the baseline, and get a Markdown report plus editor Problems for:

- removed operations;
- input parameters that became required.

Run **API Change Ledger: Open and Compare Sample Pair** for an immediate, reproducible demonstration using the bundled `samples/baseline.yaml` and `samples/candidate.yaml` files.

![API Change Ledger reviewing the bundled sample pair in VS Code](assets/workspace.png)

## Optional Pro — no free trial

Pro adds recursive request/response schema checks with compatibility direction, enum/type/required/additional-property changes, removed response contracts, request-body requiredness, security requirement changes, a saved workspace comparison pair, and Markdown/JSON release reports.

- $1.99/week, auto-renewing until canceled
- $9.99/year, auto-renewing until canceled
- $19.99 lifetime, one-time purchase for this product
- Up to three installations; checkout and licensing handled by Polar

The free checks remain available without activation. VS Code Marketplace distributes the extension; paid access is licensed externally through Polar.

## Safety and scope

- Files stay on your machine. Only optional license data is sent to Polar after explicit activation consent.
- Only internal `#/...` references are followed. External references are reported as analysis limits and are never fetched.
- Reference traversal, aliases, file size, node count, and nesting are bounded. Duplicate keys and unsafe/custom YAML tags are rejected.
- Unsupported JSON Schema constructs produce visible incomplete-analysis warnings.
- Static comparison cannot prove runtime compatibility. Vendor extensions, callbacks, links, webhooks, content negotiation nuances, serialization behavior, and application semantics can require manual review and consumer tests.

## Development

`npm test` exercises direction-sensitive request/response changes, duplicate keys, unsafe YAML, aliases, circular references, external refs, nesting and file limits, and realistic OpenAPI fixtures. `npm run package` builds the VSIX after the release billing configuration is present.

Copyright 2026 Phuc Apps. All rights reserved.
