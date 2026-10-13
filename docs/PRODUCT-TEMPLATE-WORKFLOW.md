# Quy trình thêm product template

Quy trình này tạo bộ layer 2D có thể đổi màu sản phẩm và đổi background độc lập. Source gốc luôn được giữ nguyên. CLI chỉ tạo artifact để review, không chép file vào `public` và không cập nhật runtime.

## 1. Chuẩn bị source

Mỗi sản phẩm cần hai view `front` và `back`. Ưu tiên hai PNG riêng để dễ truy vết. Diptych vẫn được hỗ trợ qua `crop` cơ học.

Yêu cầu bắt buộc:

- PNG phải có bốn channel RGBA và alpha thật.
- Sản phẩm màu xám trung tính, ánh sáng studio ổn định, không mang màu của background.
- Hình học front/back phải cùng kiểu sản phẩm, cùng tỷ lệ và góc nhìn.
- Nên chừa transparent margin ít nhất 12% ở bốn phía.
- Alpha phải bám đúng biên sản phẩm, gồm lỗ quai cốc, cổ áo và khoảng trống giữa quai túi.
- Không dùng SVG mask, threshold alpha, dilate, erode hoặc vẽ lại contour.
- Hạt rời, biên bị crop, alpha giả, geometry lệch view hoặc background còn dính vào source là lỗi source. Từ chối source và tạo lại, không sửa bằng compiler.

Compiler có thể bỏ các hạt rời alpha=1 khi canvas transparent quá lớn không thể contain vào stage. Việc này chỉ dùng để chọn cửa sổ đặt hình, được ghi rõ trong `stage.sourceCrop.discardedAlpha`. Pixel RGBA nằm trong cửa sổ không bị threshold hay morphology.

Không bắt buộc dựng 3D. Native RGBA 2D đạt các tiêu chí hình học, alpha và ánh sáng là đầu vào hợp lệ.

## 2. Prompt tạo ảnh

Tạo front và back thành hai lượt độc lập. Sau mỗi lượt phải kiểm metadata và alpha bằng công cụ đọc ảnh, không kết luận transparent chỉ dựa trên hình hiển thị.

Dùng built-in `image_gen` làm công cụ tạo ảnh mặc định của quy trình này. Công cụ dùng xác thực sẵn có của Codex; không thêm API key hoặc provider fallback vào workflow template.

Prompt cloth mẫu:

```text
Create one isolated product template of a [PRODUCT], [FRONT/BACK] view, centered and fully visible. Use a neutral medium-gray fabric that preserves realistic seams, folds, knit texture, and broad studio lighting. Keep the camera, scale, garment construction, and lighting consistent with the paired view. Place the entire product inside the canvas with at least 12 percent transparent margin on every side. Output a native RGBA PNG with true transparent pixels outside the product and clean antialiased alpha along every edge and interior opening. Do not add a mannequin, person, hanger, artwork, label graphic, floor, backdrop, drop shadow, crop, or SVG mask.
```

Prompt ceramic mẫu:

```text
Create one isolated satin ceramic [PRODUCT], [FRONT/BACK] view, centered and fully visible. Use neutral medium-gray ceramic with broad soft studio shading, subtle matte surface detail, a clearly readable rim and handle geometry, and no artificial gloss stripes. Keep camera, scale, shape, handle construction, and lighting consistent with the paired view. Place the entire product inside the canvas with at least 12 percent transparent margin on every side. Output a native RGBA PNG with true transparent pixels outside the product and clean antialiased alpha around the silhouette and through the handle opening. Do not add artwork, text, floor, backdrop, baked contact shadow, crop, or SVG mask.
```

## 3. Viết spec

Tạo JSON theo schema sau:

```json
{
  "version": 1,
  "kind": "product-slug",
  "materialType": "cloth",
  "stage": {
    "stageSize": 1024,
    "occupancy": 0.82
  },
  "views": {
    "front": {
      "source": "assets/source/product-front.png",
      "printQuad": { "left": 0.3, "top": 0.3, "right": 0.7, "bottom": 0.7 }
    },
    "back": {
      "source": "assets/source/product-diptych.png",
      "crop": { "left": 1024, "top": 0, "width": 1024, "height": 1024 },
      "printQuad": { "left": 0.3, "top": 0.3, "right": 0.7, "bottom": 0.7 }
    }
  }
}
```

`kind` phải là lowercase slug. `materialType` nhận `cloth` hoặc `ceramic`. Cả hai source phải là đường dẫn repo-relative. `stageSize` mặc định là `1024`, `occupancy` mặc định là `0.82`. `crop` và `printQuad` là tùy chọn; quad dùng tọa độ normalized theo stage output.

Spec T-shirt đang dùng nằm tại `scripts/product-templates/specs/tshirt.json`.

## 4. Build và review

Build vào thư mục mặc định `artifacts/product-templates/<kind>`:

```bash
node scripts/product-templates/build.mjs --spec scripts/product-templates/specs/tshirt.json
```

Build vào thư mục review riêng:

```bash
node scripts/product-templates/build.mjs \
  --spec scripts/product-templates/specs/tshirt.json \
  --output artifacts/product-templates/qa-tshirt
```

CLI xác minh schema version 1, đường dẫn, PNG RGBA và crop bounds trước khi compile. `--output` bị giới hạn trong `artifacts/product-templates` để không thể vô tình publish vào `public`. Spec và source gốc phải nằm ngoài output directory; CLI từ chối collision trước khi tạo thư mục hoặc ghi file. Crop diptych được decode và so lại raw RGBA để bảo đảm không đổi pixel. Manifest cấp product ghi source path, SHA-256 gốc, crop, compile source, stage transform, print quad và hash các layer.

Mỗi view có ba layer runtime độc lập:

- `source.png`: native alpha coverage và source RGB để QA. Runtime hiện lấy displacement từ photo/master đã cấu hình, không dùng trực tiếp source RGB theo mặc định.
- `shadow.png`: black RGBA chỉ chứa bóng đổ. Cloth có flat-lay shadow; ceramic có contact shadow sát chân.
- `optical.png`: neutral RGB cùng optical alpha, không chứa background và không nhân coverage.

Runtime dựng theo thứ tự `background`, `shadow`, product color và artwork, `optical`, sau đó `destination-in` bằng alpha của `source.png` đúng một lần.

## 5. Checklist nghiệm thu

Source:

- [ ] Front/back đúng cùng geometry, scale và camera.
- [ ] Alpha 0 ngoài sản phẩm; lỗ và khoảng trống có alpha đúng.
- [ ] Không có particle rời, viền background, cạnh bị crop hoặc bóng baked.
- [ ] Medium gray giữ đủ folds, seams và microtexture.

Build:

- [ ] Manifest ghi đúng original SHA, crop và stage placement.
- [ ] `source.png`, `shadow.png`, `optical.png` có cùng kích thước.
- [ ] `optical.png` có alpha 0 và RGB 0 ngoài sản phẩm.
- [ ] `shadow.png` chỉ có RGB đen và alpha bóng.
- [ ] Print quad nằm hoàn toàn trên vùng in vật lý, tránh pocket, hood, handle và seam lớn.

Visual QA:

- [ ] Test ít nhất red, black, white và navy.
- [ ] Test ít nhất bốn background: sáng trung tính, tối trung tính, màu lạnh bão hòa và màu ấm bão hòa.
- [ ] Xem full-size và phóng lớn biên ngoài, cổ áo, gấu áo, quai và các lỗ alpha.
- [ ] White còn texture; black còn folds; màu không lẹm ra background.
- [ ] Shadow hợp hướng đặt sản phẩm và không tạo halo sai vật lý.

Tích hợp:

- [ ] Parent hoặc reviewer chấp nhận source, preview và print quad.
- [ ] Chỉ sau nghiệm thu mới copy layer cần thiết vào `public` và thêm surface config runtime.
- [ ] Xuất WebP qua pipeline UI hiện hành, rồi so preview canvas với file WebP thực tế.
- [ ] Kiểm front/back, artwork placement, background replacement và export ở viewport mục tiêu.

## 6. Regression example

Lệnh sau build T-shirt bằng source thật vào artifact disposable và so byte ba layer của cả hai view với bộ compiled hiện tại:

```bash
node scripts/product-templates/verify-example.mjs
```

Kết quả thành công báo `matchedLayers: 6`. Kiểm tra này chứng minh wrapper CLI giữ nguyên output của compiler hiện tại; nó không thay thế visual QA hoặc nghiệm thu runtime/WebP.

## 7. Inventory tích hợp một product kind mới

CLI chỉ build asset và manifest để review. Product kind mới chưa xuất hiện trong app cho tới khi các điểm tích hợp sau được cập nhật và kiểm tra cùng nhau:

- `shared/types.ts`: thêm slug vào `ProductKind` và nhãn hiển thị vào `PRODUCT_LABELS`.
- `shared/catalog.mjs`: thêm defaults và validation cho family mới. `src/App.tsx` điều hướng tạo sản phẩm qua Product Type; màu, giá, option và vùng in phải lấy từ type snapshot. Rà các bộ chọn family trong UI khi mở rộng enum.
- `server/index.mjs`: thêm kind vào allowlist của validation record.
- `server/storefront.mjs`: thêm kind vào allowlist trong `assertBridgeProduct` để publish và import bridge không từ chối sản phẩm hợp lệ.
- `src/editor/geometry.mjs` và `src/editor/geometry.d.mts`: thêm `PRINT_ZONES` cho front/back và `PRINT_SURFACE_DIMENSIONS`. Không dựa vào fallback T-shirt để che thiếu config.
- `src/lib/product-surfaces.mjs` và `src/lib/product-surfaces.d.mts`: thêm kind vào `PHOTO_KINDS`, khai báo đủ `PRODUCT_SURFACES` và layer URL. Test phải khẳng định `getSurfaceConfig(newKind, view).kind === newKind`; fallback trả T-shirt là failure cho kind mới.
- `scripts/material-v3/publish.mjs`: danh sách hiện chỉ có năm photo kind và đọc output từ `artifacts/material-v3/compiled`. Khi dùng output của CLI mới, nối rõ manifest đã duyệt từ `artifacts/product-templates/<kind>` vào publish input. Không tự publish từ `build.mjs`.
- `scripts/material-v3/create-proof.mjs`, `scripts/qa/verify-package.mjs`, `tests/product-mockup.test.mjs` và `tests/material-assets.test.mjs`: cập nhật các danh sách kind, asset expectation, hash manifest, renderer coverage và package inventory liên quan. `tests/models.test.mjs` chỉ kiểm lịch sử GLB, không thêm photo kind mới vào test này.
- `package.json`: xác nhận glob đóng gói vẫn chứa template, `source`, `shadow`, `optical` và manifest của kind mới. Không thêm GLB chỉ để làm thỏa test legacy.

Một `kind` hiện đại diện cho một hình dáng và một bộ asset duy nhất. Nếu thêm nhiều template hoặc style cho cùng kind, cần bổ sung catalog identity như `templateId` và ánh xạ surface theo identity trước khi publish. Không ghi đè asset của style cũ dưới cùng tên kind. Việc thêm view thứ ba cũng cần thay schema `front | back`, editor state, placement, export recipe, storefront snapshot và test; không nhét view mới vào một trong hai key cũ.

`scripts/product-templates/publish.mjs` chỉ publish kind chưa tồn tại. Publisher từ chối ghi đè kind đã có, kể cả khi truyền flag cũ `--replace`, để giữ nguyên asset và ảnh đã duyệt của sản phẩm cũ. Thay nguồn của một kind cần tích hợp identity/revision bất biến và migration recipe rõ ràng trước; publisher hiện chưa cung cấp luồng thay template đó.

`materialType` hiện chỉ có `cloth` và `ceramic`. Product mới phải chọn profile theo vật liệu thực tế. Nếu cần metal, glass, wood hoặc vật liệu khác, hãy thiết kế và nghiệm thu profile mới; không gán mọi sản phẩm mới vào một trong hai profile chỉ để compiler chạy.

Catalog Shopify tạo option `Color` và nhãn option của Product Type (`sizeLabel`, ví dụ Size hoặc Dung tích), chỉ xuất tổ hợp được bật. Legacy chưa có catalog vẫn dùng `Size`. Thêm option thứ ba hoặc finish cần mở rộng contract và adapter có chủ ý; không ghép tên vào size để che thiếu model.

Sau khi nối các điểm trên, chạy ít nhất test geometry, product mockup, material assets, server/storefront, package verification và một lượt export WebP thật cho mọi view của kind mới. Kiểm tra catalog create flow tạo đúng defaults, save/reload giữ đúng kind, Shopify draft có option phù hợp, và mockup runtime dùng đúng surface thay vì fallback.

## Catalog Product Type và bề mặt in (2026-09-13)

Sau khi asset đã được kiểm tra theo native-alpha-v4, tích hợp qua route **Loại sản phẩm**. Product Type là mẫu cụ thể; `kind` chỉ là nhóm/renderer capability. Thêm một mẫu áo trong nhóm áo thun không cần mở rộng enum hoặc tạo lại engine.

1. Tạo hoặc nhân bản Product Type, đặt tên mẫu trung thực với nguồn ảnh. Không gán thông số nhà cung cấp cho ảnh generic.
2. Khai báo colors (ID, tên, mã, hex), sizes/dung tích, cost nullable, giá mặc định và currency. Chọn các tổ hợp hợp lệ trong ma trận; không tái tạo ID khi đổi tên.
3. Khai báo `surfaces`: kích thước mm, DPI, safe inset, gap gần quai đối với wrap và view sử dụng. `sizes[].surfaceOverrides` ghi đè kích thước cho size/dung tích cần thiết.
4. Áo dùng các bề mặt flat trước/sau. Cốc mới dùng một bề mặt wrap: front nhìn nửa trái, back nhìn nửa phải của cùng canvas trải. Chọn single/opposed/continuous khi áp design; không mirror chữ để làm góc đối diện. Góc mới hoặc hình dáng khác cần source/mapping đã nghiệm thu, không giả định có sẵn.
5. `templateKind` chọn bộ asset đã tích hợp; `templateRevision` giữ revision nguồn. Vùng `quad` là mapping artwork trong ảnh, không phải silhouette/alpha của sản phẩm. Đổi quad không được dùng để vá lẹm biên.
6. Dùng **Áp dụng lên sản phẩm** từ design để chọn nhiều mẫu và màu/size. Product lưu `catalog.typeSnapshot`, layouts và variants; sửa type gốc không tự đổi sản phẩm đã tạo.
7. Dùng cập nhật từ mẫu trong Products để review từng phần giá/palette/vùng in. Giữ giá override, variant ID và SKU; thêm biến thể mới có chủ ý. Đổi artwork/vùng in cần tạo và duyệt mockup mới.
8. Kiểm preview và WebP ở từng góc hỗ trợ, màu sáng/tối và background tương phản. Kiểm chữ không đảo, safe area, vùng gần quai, đổi size, lưu/reload và file đã xuất. Ghi evidence vào thư mục artifact theo đợt.

`shared/catalog-types.ts` là contract dữ liệu; `shared/catalog.mjs` validation/seed/migration; `shared/print-layout.mjs` giới hạn vật lý và profile theo size; `src/lib/product-mockup.ts` render. Ảnh đã duyệt chứa snapshot và không bị render đè khi sửa Product Type. Sync Shopify kiểm fingerprint thị giác trước khi dùng ảnh.

Migration sản phẩm cũ giữ hai flat surfaces và aspect canvas cũ, kể cả cốc. Chỉ mẫu/sản phẩm mới sử dụng wrap mặc định. Điều này bảo toàn ảnh cũ; không coi migration là hành động tự thiết kế lại bố cục đã lưu.
