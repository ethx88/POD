# Nghiệm thu catalog UX

Ngày: 2026-09-13. Dữ liệu kiểm thử nằm riêng trong thư mục artifact. Không ghi dữ liệu Shopify live, không commit/push/deploy.

## Phạm vi đã triển khai

- Route Product Type và cấu hình mẫu cụ thể: palette, size/dung tích, ma trận tổ hợp, cost nullable, giá mặc định, currency, vùng in và profile theo size.
- Một Design áp dụng lên nhiều Product Type qua workspace chọn mẫu/biến thể và tạo các Product nháp. Sau đó căn từng sản phẩm trong editor liên kết cùng design.
- Editor mới gồm thiết kế, biến thể/giá, mockup và nội dung/store; preview lớn, mặt in và chia đôi; chọn màu/size, artwork riêng theo màu, trước/sau, các chế độ cốc.
- Danh sách sản phẩm dạng lưới/bảng, lọc design/type/store, chỉnh giá hàng loạt và cập nhật từ revision của mẫu có preview tác động.
- Snapshot Product Type không tự đổi khi sửa mẫu gốc. ID/SKU giữ ổn định khi cập nhật; nhân bản tạo identity riêng và remap giá store.
- Shopify adapter dùng Color và nhãn option của type, giá/cost từng variant, giá riêng theo store và mapping local/remote ổn định. Chỉ dùng ảnh catalog đã duyệt còn đúng fingerprint thị giác.
- Giữ nguyên native-alpha-v4, tách background, sản phẩm và shadow. Không thay nguồn ảnh hoặc dùng silhouette mới để vá biên.

## Kiểm chứng tự động và review

- Bộ test backend/domain, migration, Shopify adapter, route persistence và các regression hiện có đạt 128/128 (tests.log).
- Review độc lập đã xác nhận sửa các lỗi batch CAS/retry, reset giá, ảnh duyệt cũ, media ownership, SKU copy, Product Type revision, design lineage và gỡ store còn override.
- Shopify tests dùng API doubles có kiểm payload, thứ tự gọi, retry và zero remote mutation khi bị guard. Đây không phải bằng chứng Shopify live.
- `migration-visual-evidence.json`: 6 nhóm, 11 góc nhìn; so render trước/sau migration có max pixel-channel delta bằng 0. Mẫu legacy giữ aspect và bố cục cũ, kể cả cốc.
- `render-evidence.json`: 18 ảnh render qua engine trình duyệt, gồm áo thun/cốc/hoodie, hai góc và ba background. Kết quả không thay thế việc người dùng duyệt chất lượng thẩm mỹ.

## Luồng UI đã thao tác thực

1. Nhân bản type áo, đặt tên Áo regular 180gsm QA; nhập cost S/M/L/XL = 10/11/12/13, giá XL = 35.
2. Áp Slow Morning Club lên áo/cốc/hoodie; tạo 3 Product với 6/3/12 variant, tổng 21.
3. Chỉnh placement áo, lưu hai lần và reload, giá trị giữ nguyên. Màu/size không được chọn bị khóa trong editor.
4. Chọn cốc hai phía đối diện, đổi background sang #df4394, xem trước/sau và mặt in trải.
5. Lưu mockup màu đen qua UI; đọc lại WebP thật 1024 × 1024, 19.298 byte (`ui-evidence.json`).
6. Nhập override QA EU, currency EUR, giá 27/28/29; lưu và nhân bản cốc. ID/SKU của bản sao độc lập và bảng giá remap đúng (`copy-evidence.json`).
7. Chỉnh giá hàng loạt cộng 2 cho cốc copy và hoodie; giá đổi 19→21 và 49→51, giá EUR giữ nguyên (`bulk-price-evidence.json`).
8. Chuẩn bị revision type mới bằng API dữ liệu disposable, thêm màu San hô QA. Trong modal UI, submit bị khóa tới khi nhập giá EUR mới. Lưu thành công: 4 variants, giá EUR 30 cho màu mới, giữ giá override 21 và background #df4394 (`type-update-evidence.json`).
9. Mở app macOS đã ký/cài, kiểm route Product Types, Products và Mockups. Xuất WebP qua nút tải trong app: 1024 × 1024, 26.976 byte (`packaged-download-evidence.json`).
10. Thoát hoàn toàn app, mở lại với cổng API mới: tự khôi phục đúng Product editor, title và dữ liệu đã lưu (`restart-evidence.json`). Bản chạy kiểm thử đã được quit sau khi xong.

## Bản đóng gói và giới hạn

- macOS arm64: `/Users/ethan/Applications/POD Studio.app`. Chữ ký Apple Development local, verified deep/strict, TeamIdentifier được ghi trong signature.txt. Bản cũ giữ cạnh app với tên backup theo timestamp.
- Windows x64: `release/POD Studio-0.1.0-win.zip`. Đóng gói trên macOS; chưa chạy trên Windows thật, không khẳng định Windows signing/notarization.
- Không test mutation với cửa hàng Shopify live.
- Asset hiện có hỗ trợ mặt trước/sau; poster một mặt. Chưa có góc cốc thứ ba, chất liệu heather hoặc tint độc lập body/handle/interior. Các mẫu hình dáng mới cần asset và mapping đã nghiệm thu theo PRODUCT-TEMPLATE-WORKFLOW.md.
- Workspace tạo draft trước rồi mở editor để căn từng sản phẩm. Không xuất listing Shopify khi chỉ chọn mẫu.
- WebP giữ độ phân giải thực của source; bộ ảnh photo hiện tại xuất 1024, không upscale giả lên 2048. Artwork PNG xuất theo vùng in là output riêng.

## Artifact UI

- product-type.png, batch-variants.png, editor.png
- mug-wrap.png, mug-opposite.png, store-pricing.png
- bulk-price.png, type-update-prices.png
- packaged-product-types.png, packaged-products.png, packaged-mockup.png
- packaged-editor.png, packaged-editor-restarted.png

Kết quả cuối: 128/128 test pass, build và cả hai package pass, macOS deep/strict signature pass, cold restart pass. SHA-256 của app.asar và Windows ZIP nằm trong package-evidence.json. Windows runtime và Shopify live chưa kiểm.
