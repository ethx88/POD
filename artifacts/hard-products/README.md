# Hard-product review evidence

This directory publishes the historical local acceptance evidence referenced by
`assets/product-sources/hard-products/provenance.json`. The original reports and
their SHA-256 values are preserved without rewriting the recorded verdicts.

- `source-review-interim.json` and `bowl-source-review.json`: approved native
  RGBA sources, source pairs, enlarged edges, dark/warm backgrounds, and compiled
  previews on four product colors. Compiler evidence is also committed under
  `artifacts/product-templates/{kind}`.
- `final-review.json`: 32 individually inspected renderer WebPs and all 24
  individually inspected UI-exported WebPs. The original harness had 133 records;
  the report explicitly does not claim individual visual inspection of all 133.
  Only the 32 referenced renderer images are published here.
- `ui-artifact-verification.json`: five print PNGs, two 13-page calendar ZIPs,
  SHA-256, dimensions, ZIP entry checks, and persistence readback.
- `app-state-final.json`: disposable sample-design state used for that readback.
  It contains no stores, connections, orders, or jobs. No application profile,
  database, credentials, or production customer data is included.

Absolute paths in the historical reports identify the original local workspace.
For a different checkout, resolve the suffix starting at `artifacts/` or `assets/`
against its root. ZIP page filenames identify archive entries rather than loose
files. Brace patterns in the reports describe a set of evidence images.

These reports document the original local acceptance session, not a new UI run
at every later commit. They do not establish supplier/physical approval or live
Shopify acceptance. Current regression tests validate the evidence references
and recorded export hashes from the checkout.
