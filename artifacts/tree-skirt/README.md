# Reversible Christmas tree skirt

The seed is `generic-tree-skirt` in the `tree-skirt` family. The existing ornament is a hanging ceramic disc. No other type, variant or raster in the base catalog covered a tree stand around a trunk.

Both faces use independent flat print panels below the bound opening. The 100 cm diameter, 500 × 250 mm panel, 150 DPI and USD 39 are editable visualization defaults. Cost is unset. The preview artwork is confined to these QA exports.

## Source and review

Built-in image generation produced two 1254 × 1254 native RGBA PNGs. The original front generation with a nearly closed slit was rejected. The selected front (`exec-ed3c298b-0f36-4fab-b987-42b53121ea11.png`) used an overhead gray fleece flat lay, double stitched binding, an open wedge at twelve o'clock and a circular trunk opening. A second generation referenced it for the reverse (`exec-98167e55-6ad2-42a8-8622-398f02044d09.png`), preserving construction with different folds. Both original PNGs are in `assets/product-sources/tree-skirt/`. The build manifest in `artifacts/product-templates/tree-skirt/` records SHA-256, full-source transforms and print bounds. Both sources have at most alpha 1 at the canvas border. No alpha was discarded or repaired.

Run `node scripts/product-templates/build.mjs --spec scripts/product-templates/specs/tree-skirt.json` for disposable review. The checked-in manifest uses forward slashes for portability. Existing public assets must not be republished.

## Local acceptance

- `selection.png` shows the installed seed selected from Product Types in a disposable local Electron profile using the production build and the Mockup tab.
- `render/` contains eight actual 1024 px WebPs from the application renderer using a custom gold holiday lettering sample. The renderer ran with strict loading and exported at quality 0.92. Canvas to decoded WebP mean absolute RGB error ranged from 0.699 to 1.316 on the 0–255 scale. See `render/results.json`.
- `review.webp` pairs front and back with magnified openings and hems. Reviewed white, black, red and navy against dark neutral, light neutral, teal and orange backgrounds. The wedge and hole remain open and the lettering stays below the binding.
- Local fixtures cover both surfaces, three default color combinations, persistence, package inventory and native compositing. No supplier, physical print, live Shopify or installed release verification.
