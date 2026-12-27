# Combined catalog QA on Windows x64

Base `a1f32750ad095eb03ffa692fd4cf5f0f7c7535c9`. All 25 supplied commits are direct children. The 25 original photo entries and their public files remain intact. Poster uses the canvas renderer. All 50 published photo hashes are distinct.

## Inputs in integration order

| # | Kind | Source commit |
|---|---|---|
| 01 | pet-food-mat | `27c676ef246a` |
| 02 | garden-kneeling-pad | `f944744e23c5` |
| 03 | guitar-strap | `3a34f6d16dcb` |
| 04 | saddle-cover | `b7f1c18c25de` |
| 05 | oven-mitt | `fe801afdac11` |
| 06 | luggage-strap | `f6b0177c4818` |
| 07 | dice-tray | `315aea821f2f` |
| 08 | burp-cloth | `858a9672ebcf` |
| 09 | seat-belt-pad | `cc05af44b84b` |
| 10 | bath-mat | `c8163a53398d` |
| 11 | book-sleeve | `8ce4d78bb3ea` |
| 12 | yoga-mat | `7a2e16564f27` |
| 13 | picnic-blanket | `46528133f993` |
| 14 | pen-holder | `28dfe149ac9f` |
| 15 | camera-neck-strap | `4b61ba245795` |
| 16 | needle-case | `f6c08f844aa2` |
| 17 | sleep-mask | `9799a3698b3b` |
| 18 | wine-tote | `aaedc3a154d6` |
| 19 | golf-towel | `4a4321228590` |
| 20 | key-rack | `708ee0af32fd` |
| 21 | tree-skirt | `40013930373a` |
| 22 | slide-sandals | `8f714d8ce649` |
| 23 | scrunchie | `22c7a586512d` |
| 24 | wall-clock | `60b997a08dc0` |
| 25 | laundry-hamper | `aaa604919319` |

## Evidence

- Production TypeScript and Vite build passed with a chunk-size advisory. The Product Types component harness selected each of 51 options and checked the resulting template, surfaces and editor. This was component coverage, without a manual click-through of the installed app.
- [Originals](originals.webp), [additions](additions.webp) and [4× edge samples](edges.webp) show real renderer exports. The grid sample deliberately fills the specified rectangle, so long and narrow panels distort the square test artwork. Front and back samples use different colors. The contact sheets and selected full-size views were inspected, not every file at native scale.
- [408 preview comparisons](render/results.json) cover white on dark gray, navy on orange, red on teal and black on pale gray in both views. All 304 printable cases contained ink. The 104 other cases resisted legacy back artwork. Maximum mean absolute RGB error was 2.413 of 255. Full WebPs remain in this worktree under render. From the repository root run `node node_modules/electron/cli.js artifacts/combined-qa/qa.cjs` and `node artifacts/combined-qa/sheets.mjs` to reproduce.
- [Unsigned Windows unpacked ASAR](asar.json) matched all 211 inventory hashes. [Packaged Sharp](native.json) verified the manifest and 200 active rasters, rendered ten WebPs and rejected missing assets. The dist-only test compared all 50 photo kinds to source. No installed, signed, macOS, physical print or live commerce acceptance.
- Exact original provenance hashes passed. Git had normalized a single CRLF terminator on the saddle-cover spec. Restoring that terminator reproduced its recorded SHA-256. The isolated compiler comparison matched the layer outputs. No approved raster was regenerated in place.

## Regression results

- [Focused run](suite.txt) passed 322 of 324 reported tests. Two ACP streaming fixtures failed and the stalled server test process was bounded. All nine separately selected server checks passed, including Shopify fixtures. The calibration reset rerun passed four tests, including independent sandal panels.
- [Windows path and packaging rerun](portable.txt) passed 47 of 47, including calendar ZIPs, prepared storefront and bowl revisions. Seven separate font package checks passed.
- Initial broad run during integration reported 2,030 passed, 30 failed and six skipped before corrections and targeted reruns. The full suite was not rerun. Remaining non-green or unverified areas include ACP and AI fixture failures, locked files, denied symlink creation, Vite store settings and legacy Git fixtures. The lifestyle color probe returned RGB (246, 246, 55) instead of (255, 255, 0) on both this branch and a disposable archive of the base. The assertion remains unchanged. Local logs are in this directory.
