# Bộ nguồn 2D và nền độc lập

## Hiện tại: native-alpha-v4

Ảnh sản phẩm đã được thiết kế mới hoàn toàn: áo thun, sweatshirt, hoodie không dây, cốc men mờ và tote, có mặt trước/sau. Poster dùng Canvas 2D. Bộ ảnh cũ với contour SVG đã bị user từ chối và không được đóng gói làm template hiện tại.

Mỗi view có ba lớp raster đăng ký cùng tọa độ: `source.png` giữ native alpha, `optical.png` chỉ chứa ánh sáng/vật liệu của sản phẩm, `shadow.png` chứa bóng đen trên nền trong suốt. Màu background không được bake vào hai lớp sau.

Runtime tô màu nền, ghép bóng đổ, rồi ghép sản phẩm. Sản phẩm nhận màu và artwork, phủ optical, sau đó dùng native coverage bằng `destination-in` đúng một lần. Không dò màu nền, vẽ lại silhouette hoặc co/nở alpha. Nội suy Canvas dùng premultiplied alpha. Lỗ quai và cạnh bán trong suốt vì vậy nhận nền đang chọn theo coverage gốc.

`Product.mockupBackgroundColor` lưu màu nền, mặc định `#e8e6e2`, dùng nhất quán trong editor, card, mockup preview và WebP. Artwork PNG phục vụ thiết kế vẫn trong suốt. Stock recipe version 2 mang `templateRevision: native-alpha-v4`; các recipe nguồn cũ mở thành bản mới có cảnh báo, không ghi đè ảnh đã lưu.

Nguồn nguyên bản và SHA-256 nằm trong `artifacts/material-v3/source/`. Compiler chỉ crop ô ảnh hoặc cửa sổ bố cục, resize và đặt lên stage. Một số nguồn có hạt rời alpha=1 được loại khỏi cửa sổ bố cục; số lượng và alphaSum được ghi trong manifest. Không thay đổi RGBA trong crop hoặc đường biên nhìn thấy. Ảnh và nền mới không cần vẽ lại mask.

Script tái tạo: `scripts/material-v3/compile-cloth.mjs`, `compile-mug.mjs`, `publish.mjs`, `create-proof.mjs`. Tên thư mục material-v3 là thư mục làm việc từ lần thiết kế lại nguồn; public/runtime hiện dùng `/mockup-templates/v4/`.

Đây là mô phỏng 2D cho góc chụp cố định. Không suy diễn phép ghép lớp thành mô phỏng vật lý đa góc hoặc việc đã kiểm trên Windows.

## Lịch sử nguồn cũ, không dùng để nghiệm thu hiện tại

# 2D product mockup photo assets

The files in `public/mockup-templates/` are AI-generated blank product photographs created with the built-in OpenAI image generation tool on 2026-09-13. They are generic visualization templates, not photographs of real SKUs, and must not be used as evidence of a supplier's exact product shape, material, color, or construction.

## File contract

- Canvas: `1774 x 887` PNG, opaque RGB, exact `2:1` aspect ratio.
- Layout: two adjacent `887 x 887` source squares. The left square is the front view; the right square is the back or opposite-side view.
- Coordinates below are normalized within each individual square, with `(0, 0)` at its top-left corner. Values are suggested safe print bounds and should be calibrated visually in the renderer.
- Background: light neutral gray-beige studio surface with soft upper-left lighting and contact shadows.
- Product color: neutral white or very pale cream so recoloring can preserve photographic light, shade, folds, knit, canvas grain, and ceramic highlights.

| Product | File | Front / side A print bounds `(x, y, w, h)` | Back / side B print bounds `(x, y, w, h)` |
| --- | --- | --- | --- |
| T-shirt | `tshirt.png` | `(0.28, 0.24, 0.44, 0.48)` | `(0.27, 0.24, 0.46, 0.48)` |
| Sweatshirt | `sweatshirt.png` | `(0.28, 0.23, 0.44, 0.43)` | `(0.27, 0.23, 0.46, 0.43)` |
| Hoodie | `hoodie.png` | `(0.29, 0.25, 0.42, 0.30)` | `(0.29, 0.29, 0.42, 0.37)` |
| Mug | `mug.png` | `(0.24, 0.27, 0.40, 0.45)` | `(0.39, 0.27, 0.40, 0.45)` |
| Tote | `tote.png` | `(0.29, 0.40, 0.42, 0.42)` | `(0.29, 0.40, 0.42, 0.42)` |

The hoodie front zone stays above the kangaroo pocket. The mug zones account for the handle appearing on the right in side A and on the left in side B.

## Generation prompt provenance

Every product was generated in a separate built-in image generation call. All calls used this shared prompt contract:

```text
Use case: product-mockup
Asset type: blank 2D product customization template for a Shopify print-on-demand editor
Scene/backdrop: seamless light neutral gray-beige studio surface, identical across both panels
Style/medium: high-resolution photorealistic professional catalog photography, real physical material, never CGI or 3D render
Composition/framing: strict horizontal 2:1 diptych made from exactly two equal square panels touching edge-to-edge; LEFT is the front view and RIGHT is the back view of the same item; perfectly centered in each half; straight-on or top-down camera with no perspective distortion; full item completely visible inside the central 80% of each panel; both views exactly the same scale and vertical alignment
Lighting/mood: one broad softbox from upper left, soft natural contact shadow, neutral exposure and white balance
Color palette: item is neutral clean white or extremely pale warm cream, background is light neutral gray-beige
Constraints: no text, no labels, no panel titles, no divider line, no border, no props, no person, no body, no mannequin, no hanger, no brand, no logo, no graphic, no watermark; ample blank printable surface; realistic organic folds and material grain; flat natural placement with only subtle fabric volume; consistent item shape and color between the two panels
Avoid: ghost mannequin, inflated hollow garment, floating garment, CGI, plastic texture, dramatic wrinkles, cropped edges, tilted framing, asymmetric panel widths, multiple items within either panel, accessories, seams or folds crossing the main print area
```

Product-specific prompt additions:

- `tshirt`: blank unisex short-sleeve crew-neck T-shirt; medium-weight cotton jersey, fine knit, soft drape, gentle folds near underarms and lower side seams; broad clear chest and upper-back print zones.
- `sweatshirt`: blank unisex crewneck sweatshirt; substantial cotton fleece, ribbed collar, cuffs and waistband, realistic thickness; broad clear chest and upper-back print zones.
- `hoodie`: blank unisex pullover hoodie; premium cotton fleece, ribbing, drawstrings, naturally flat hood; front print zone above a low kangaroo pocket and back zone below the hood.
- `mug`: identical straight-sided glossy white ceramic mug from opposite sides; handle right in side A and left in side B; upright matched baseline; cylindrical curvature, specular highlight, rim and base visible.
- `tote`: blank classic cotton canvas tote; visible woven fibers and stitching, naturally arranged handles, soft edge and bottom ripples; broad clear rectangular center on both sides.

Transparent-background extraction was tested with the built-in tool after generation. Four of five results baked a checkerboard into opaque RGB and were rejected; the fifth changed edge quality. The selected set therefore keeps the consistent original studio background. No GLB render or CLI/API fallback was used.

## Recolor silhouette masks

Each photo has a matching editable vector mask at `public/mockup-templates/<product>-mask.svg`.

- Canvas and view split match the corresponding PNG exactly: `1774 x 887`, with local `887 x 887` front and back groups.
- The `front` group uses local coordinates. The `back` group uses the same local coordinate system with `transform="translate(887 0)"`.
- Product areas are solid white (`#fff`) on a transparent SVG canvas.
- Every view is one compound path with `fill-rule="evenodd"`. Mug and tote handle openings remain transparent subpaths.
- Curved outlines use cubic Bezier segments, while true garment corners retain straight segments. The contours were simplified and smoothed to remove small segmentation stair steps without widening the silhouette into the studio background.
- The masks cover the product silhouette only. Contact shadows remain part of the photo background and are not recolored.

The masks were traced from foreground segmentation of the selected photo assets, then visually checked on a contrasting background. They are intended for color compositing against these exact PNG files and are not product manufacturing patterns.

## Fixed material alpha overlay

`scripts/build-material-layers.mjs` compiles deterministic optical maps from the source photographs and silhouettes. It does not accept a selected product color. `layers/<kind>-material.png` is the runtime RGBA layer; `-shadow.png` and `-highlight.png` retain the separate components for inspection. All share the original diptych coordinates. Manifest version 2 bakes the opaque outer background into the material PNG. The separate shadow/highlight files remain transparent outside the silhouette for authoring only. `layers/manifest.json` records dimensions and SHA-256 hashes.

The runtime stack is a solid selected color covering the entire canvas, warped original artwork, and one fixed RGBA overlay in normal source-over mode. The overlay includes the opaque gray studio background outside the product, including handle openings; only the product interior is translucent. No runtime silhouette mask or separate backdrop is needed. Foreground drawstrings are restored above the print. The original photograph is used to estimate displacement, not multiplied by the selected color.

Within the product, the combined layer packs black shadow opacity S and neutral reflected-light opacity H into one RGBA image: `A = H + S * (1 - H)`, `RGB = 255 * H / A`. Outside the product its alpha is 255, so it blocks any underlying color. This permits both dark folds and light reflections over any color without regenerating the map. White diffuse base reconstructs the source luminance within quantization. Cloth and ceramic have distinct baked reflection calibration. These are optical approximations authored from a single photo, not measured BRDF or a cloth simulation.

## Edge decontamination and acceptance

The camera source already mixes white fabric and gray background at antialiased edges. The compiler estimates the adjacent background along the outward silhouette normal and unmattes partial-coverage pixels before baking the fixed RGBA boundary. Simply applying alpha to the original camera edge would retain a pale fringe. Fully opaque background pixels remain unchanged.

A correct contour is still required: fabric excluded from the silhouette cannot be repaired by unmatting. Edge acceptance therefore uses red and near-black composites of both views, including the collar, hem, cuffs and handle rims, with raw source pixel inspection where a contact shadow is ambiguous. Known defects have regression probes in `tests/material-assets.test.mjs`; those probes supplement visual inspection and do not prove the entire contour is correct.

## Mug projection correction (2026-09-21)

Mug mockups now inverse-project both coordinates onto a cylinder. Horizontal compression uses a 1.52-radian arc; the photographed elevated camera angle is approximated by a downward center sag of 0.027 of the print quad height. Horizontal rings therefore curve with the cup instead of remaining straight. The projection is applied to the whole print surface before resolving the fitted artwork window, keeping off-center artwork on the same surface. These parameters calibrate the existing fixed photos, not a measured 3D model. Native coverage, optical layers and flat production artwork remain unchanged.

Run `npx vite --host 127.0.0.1 --port 5193 --strictPort`, then `npx electron scripts/qa/mug-curvature.cjs` for disposable renderer and WebP evidence in `artifacts/mug-curvature/`. The harness uses the same `renderProductMockup` and `canvasToBlob(..., 'image/webp', .92)` path as the app, with legacy, continuous and opposed layouts, both views, four product colors and four paired backgrounds. It asserts a visible bow in rasterized ink and decodes every exported WebP. This is renderer/export acceptance, not packaged-app or Shopify live acceptance.

## Generic product expansion (15 kinds)

The catalog now adds pillow, blanket, tumbler, water-bottle, mousepad, notebook, phone-case, cap, apron, towel, doormat, coaster, canvas, ornament and cosmetic-pouch. These are generic visualization templates. Editable dimensions and prices are illustrative and are not certified supplier specifications. The original six kinds remain available.

Each new kind uses separately generated front/back native RGBA sources in `assets/product-sources/expansion-15/`, with original image_gen paths and SHA-256 in `provenance.json`. Build specs are in `scripts/product-templates/specs/`; physical print calibration lives in `shared/product-print-calibration.mjs`, shared with the editor geometry. Use `scripts/product-templates/publish.mjs --manifest artifacts/product-templates/<kind>/manifest.json --reviewed` only after source review. This verifies hashes and publishes a kind that does not yet exist in the public manifest. Replacing an existing kind is unsupported: preserve its assets and approved images, integrate a new immutable template identity/revision and an explicit recipe migration first, as described in [the product template workflow](PRODUCT-TEMPLATE-WORKFLOW.md). The current publisher does not provide that replacement workflow.

Material profiles distinguish cloth, ceramic, coated metal, polymer, paper, canvas and rubber. Their fixed-photo optical coefficients are visual approximations, not measured material BRDFs. Tumbler and bottle use cylindrical x/y projection; cap adds an upward bow; pillow and pouch use a shallow two-axis curve. Cloth displacement follows source luminance gradients. Flat print production artwork stays separate from this mockup projection.

Only the supported surfaces are printable. Mousepad/doormat undersides and the wooden canvas stretcher preserve source RGB and native alpha without recoloring or adding artwork. Other non-printable catalog views ignore legacy back artwork fields. Coaster and ornament use conservative square print areas inside the round body, and phone-case avoids its camera opening. All original approved mockup files and recipes are retained.

Source review evidence is in `artifacts/expansion-15/source-qa/` and `source-review.json`. Numerical flags are retained, with visual adjudication; no alpha morphology, contour recreation or visible source cropping was used.

## Complex product expansion (5 kinds)

Pet-bowl source revision `pet-bowl-r2` corrects the historical front/back height and rim-camera mismatch. New product types select `templateAssetRevision: 'pet-bowl-r2'`; existing types, product snapshots and recipes without that field keep the original asset URLs. A merchant can explicitly select the new source in Product Types, save the type, then refresh product surfaces, which returns affected native approvals to Draft. Original sources, six public rasters and approved images remain unchanged. The regenerated native RGBA back source, hashes and bounded source/compiler/browser-renderer WebP review are recorded in `assets/product-sources/hard-products/pet-bowl-r2-provenance.json`; this does not certify physical or live Shopify acceptance.

The local publisher supports `--asset-revision <immutable-id>` to publish reviewed compiled layers into a new `public/mockup-templates/v4/revisions/<id>/` directory with its own manifest. It rejects an existing revision and leaves the legacy public manifest and files unchanged. This is a new asset identity, not replacement of a published kind.

The catalog adds backpack, socks, calendar, bucket-hat and pet-bowl to the previous 21 kinds. Sources and rejected generation attempts are retained in `assets/product-sources/hard-products/`, with native RGBA metadata, original paths and SHA-256 in `provenance.json`. Specs use the same compiler and local publisher as the previous expansion. Dimensions and prices remain editable examples.

Backpack has independent main and pocket layouts in the same front view, with zipper occlusions restored after both ink panels. The editor persists `selectedSurfaceId` independently of the photo view. Socks and bucket-hat use cloth displacement and curved surface projection; pet-bowl uses one cylindrical wrap layout shared by both views. Calendar has a cover and twelve monthly surfaces identified by page metadata, not by mutable surface IDs. The calendar year uses UTC date arithmetic; changing it preserves photos and user-layer order. Whole-calendar export produces thirteen production PNGs plus a manifest in a ZIP. Calendar stock mockup recipes record the exact page ID, and backpack approval fingerprints include both visible panels.

Review artifacts live in `artifacts/hard-products/`; source review, numerical checks, renderer WebP readback and interactive app acceptance are separate gates. Sources with visible external halos or paper fragments are regenerated, never repaired by contour recreation or alpha morphology. Existing saved mockup files and recipes are retained.

New generated calendar text opts into automatic black/white ink contrast for the selected paper color. A manual color choice opts that layer out, and year changes preserve its style and choice. Older saved text without the opt-in flag retains its original color. The stage, production PNG/ZIP and photo renderer share the same color resolver.

Compositor `layers-v6` draws every visible print panel. Opening an earlier recipe with ink on an additional panel creates a new draft instead of overwriting its approved asset. Earlier single-panel recipes and blank extra panels keep compatibility when their rendered pixels remain equivalent. The disposable native UI fixture verifies that the older approved record and asset SHA remain unchanged after opening and saving.

Acceptance includes 266 passing tests, a successful production build, 133 actual renderer WebP cases, and native app creation/edit/save/reopen/export for all five kinds. Calendar UI edits and WebP recipes cover the cover and all twelve months; both actual ZIP exports have thirteen 2480×3508 PNGs plus a manifest with validated CRCs. These are local application and artifact checks; supplier dimensions, physical printing, the installed release and live Shopify publishing are separate surfaces.
