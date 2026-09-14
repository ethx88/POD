# Catalog UX checkpoint

User-authorized implementation, 2026-09-13. Core UI/domain/Shopify work and independent review complete. Final acceptance report: ACCEPTANCE.md.

## Verified

- Type creation/configuration, multi-product design batch, save/reload, mug layouts, WebP, per-store EUR prices, product copy identity and bulk prices through actual Electron UI.
- Revision update with inline missing foreign-currency price, preserved price overrides and background.
- Legacy renderer equivalence: 11 views, zero pixel delta. Additional 18 render combinations.
- macOS signed/installed and packaged runtime WebP download verified; Windows x64 archive built.
- Latest automatic suite includes route persistence: 128 tests pass reported by worker; parent run in tests.log.

## Final acceptance complete

- Parent final suite: 128/128 pass. macOS and Windows packages built after route persistence fix.
- Packaged macOS cold restart restores the deep product route across a changed API origin.
- Final deep/strict signature verified, package/source hashes recorded.
- All QA app/dev sessions stopped. Windows runtime and Shopify live remain explicitly untested.

All test data is disposable under this artifact folder. No Shopify live writes, commit, push or deploy.
