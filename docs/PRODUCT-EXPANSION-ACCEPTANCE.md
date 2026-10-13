# Product expansion acceptance

This release adds 15 generic product kinds alongside the existing six: pillow, blanket, tumbler, water bottle, mousepad, notebook, phone case, cap, apron, towel, doormat, coaster, stretched canvas, ornament and cosmetic pouch. Dimensions and prices are editable examples, not supplier-certified specifications.

## Behavior

- Each kind is integrated through catalog creation, variants, print surfaces, editor placement, mockup rendering, persistence and WebP export.
- Native RGBA sources retain provenance and SHA-256. Material profiles and physical mappings cover curved drinkware, cap curvature, fabric displacement and nonprintable backs. Existing mug curvature and stale-recipe approval guards are preserved.
- Blanket and towel use 150 DPI defaults to stay within the 16000-pixel save limit. New text size follows the physical surface height, retaining 42pt on large surfaces and fitting small surfaces such as caps and ornaments.
- Publishing merges one reviewed kind and rolls back caught promotion failures. Existing source entries, approved images and saved recipes are preserved.

## Verification completed on 2026-09-22

- Full test suite: **241 passed, 0 failed**. Production build passed. Shopify checks were local contracts; no live store writes occurred.
- Applied one design to all 15 kinds in a disposable desktop profile. Added text, adjusted position and variants, saved and reopened each product.
- Exported **45 actual WebP files from the installed macOS app**: white/front, black/front and black/back for every kind. All decode at 1024 x 1024. Reopened and re-exported all 15 saved recipes.
- Reviewed all source pairs and enlarged edges, 60 renderer cases across views/colors/contrasting backgrounds, and the final installed exports. Numerical source flags remain in the report with explicit visual adjudication.
- Independent review findings about publisher rollback, large-surface DPI and small-surface text defaults were fixed. Actual installed UI confirmed new-text defaults of cap 19pt, ornament 16pt and pillow 42pt, without changing saved layers.
- Packaged with the existing stable signing workflow, verified signature and packaged source/build hashes, installed and reopened the app. Normal-profile migration added the 15 kinds while preserving all 18 existing record hashes and both existing asset hashes. A backup of the prior app was retained locally.

## Review artifacts

- [Final acceptance summary](../artifacts/expansion-15/final-acceptance.json)
- [Source provenance](../assets/product-sources/expansion-15/provenance.json)
- [Source review decisions](../artifacts/expansion-15/source-review.json) and [numerical report](../artifacts/expansion-15/source-qa/report.json)
- [Installed export verification](../artifacts/expansion-15/final-review/verification.json)
- [Front contact sheet](../artifacts/expansion-15/final-review/white-front-contact.webp)
- [Light-product edges](../artifacts/expansion-15/final-review/white-front-edge-zoom.webp) and [dark-product edges](../artifacts/expansion-15/final-review/black-front-edge-zoom.webp)
- [Actual installed exports](../artifacts/expansion-15/installed-exports/)
- [Renderer results](../artifacts/expansion-15/render/results.json) and [mug curvature results](../artifacts/mug-curvature/results.json)

Disposable Electron profiles, user database snapshots, local installation paths/hashes and intermediate generated builds are retained locally and excluded from the PR. Text unit tests use synthetic metrics complemented by installed UI checks; recipe visual equivalence does not imply universally byte-identical WebP encoding. Publisher rollback handles caught failures, not process termination or power loss.
