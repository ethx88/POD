# POD Studio Customizer

Theme App Extension này thêm form text/ảnh vào product page Shopify. Widget chỉ lưu snapshot và gắn token riêng tư vào line item property `_pod_customization_token`. Nút mua hàng vẫn là nút thật của theme; widget không tự publish product hoặc tạo đơn giả.

## Chạy local để xem trước

Chạy admin app bình thường, lưu sản phẩm có slot rồi gọi `POST /api/customize/publish` với JSON `{ "productId": "..." }`. Response trả URL dạng `http://127.0.0.1:<port>/customize/<token>`. Link local chỉ hoạt động khi tiến trình POD Studio còn chạy và không phù hợp để gắn vào storefront Shopify.

Có thể chạy riêng bề mặt storefront trên loopback với cùng data directory:

```bash
POD_STUDIO_DATA_DIR=/absolute/path/to/data node server/storefront-cli.mjs
```

Không chạy đồng thời desktop app và storefront CLI trên cùng data directory. Storage hiện ghi file database nguyên khối và chưa có khóa liên tiến trình.

## Cấu hình Shopify

1. Cài Theme App Extension bằng Shopify CLI trong một app Shopify hợp lệ.
2. Thêm app block `POD Studio Customizer` vào product template.
3. Điền `POD Studio HTTPS endpoint` và `Public template token` do endpoint đã triển khai trả về.
4. Thêm origin chính xác của shop, ví dụ `https://example.myshopify.com`, vào `POD_STOREFRONT_ORIGINS` trên server.

Widget chặn submit product form cho tới khi snapshot hợp lệ đã được lưu. Shopify vẫn là nguồn sự thật cho variant, giá, giỏ hàng và checkout. Theme tùy biến sâu có thể dùng product form khác selector chuẩn `form[action*="/cart/add"]`; cần kiểm tra theme thật trước khi coi luồng cart đã nghiệm thu.

## Chạy sau reverse proxy HTTPS

Entrypoint public chỉ phục vụ `/customize/*`, `/storefront/*` và `/api/customize/*`. Nó không expose admin state, generic records hoặc generic asset route.

Tạo ba secret độc lập trước khi chạy:

```bash
export POD_STOREFRONT_PUBLIC_URL=https://custom.example.com
export POD_STOREFRONT_ADMIN_TOKEN=<random-secret-at-least-32-characters>
export POD_STOREFRONT_ENCRYPTION_KEY=<32-random-bytes-as-hex-or-base64>
export POD_STOREFRONT_ORIGINS=https://example.myshopify.com
export POD_STOREFRONT_HOST=127.0.0.1
export PORT=4320
node server/storefront-cli.mjs
```

Reverse proxy `https://custom.example.com` tới `http://127.0.0.1:4320`, giữ `Host: custom.example.com`, giới hạn request body và không cache response `/api/customize/*`. Endpoint publish trên cấu hình public bắt buộc bearer token:

```http
POST /api/customize/publish
Authorization: Bearer <POD_STOREFRONT_ADMIN_TOKEN>
Content-Type: application/json

{"productId":"..."}
```

Order line giữ customization token trong property `_pod_customization_token`. Admin UI đọc snapshot bất biến bằng endpoint sau. Local loopback chấp nhận request từ UI local; storefront public bắt buộc cùng bearer token quản trị:

```http
GET /api/customize/snapshots/<customization-token>
Authorization: Bearer <POD_STOREFRONT_ADMIN_TOKEN>
```

Response gồm `id`, `productId`, `createdAt`, snapshot `template`, `values`, `previewUrl` và `expiresIn`. Giá trị text được trả trực tiếp. Giá trị ảnh chỉ có `name`, `mimeType` và URL truy cập tạm thời; response không chứa secret, asset ID hoặc đường dẫn filesystem.

Để bind trực tiếp ra interface public, đặt `POD_STOREFRONT_HOST=0.0.0.0`. CLI sẽ từ chối khởi động nếu thiếu public URL, admin token đủ dài hoặc encryption key. Reverse proxy loopback vẫn là cấu hình đề xuất.

Deployment và Shopify development store không nằm trong artifact này. Để desktop thực sự offline mà customize vẫn chạy, tiến trình CLI, data và asset phải nằm trên host luôn bật; copy link local hoặc chỉ đặt `POD_STOREFRONT_PUBLIC_URL` trong desktop không tạo ra deployment.

## Bridge từ desktop tới storefront luôn bật

Sau khi CLI đã chạy trên host HTTPS, cấu hình hai biến riêng trên tiến trình desktop:

```bash
export POD_CUSTOMIZE_REMOTE_URL=https://custom.example.com
export POD_CUSTOMIZE_REMOTE_TOKEN=<same-value-as-remote-POD_STOREFRONT_ADMIN_TOKEN>
```

Không đặt `POD_STOREFRONT_PUBLIC_URL` hoặc `POD_STOREFRONT_ADMIN_TOKEN` trên desktop chỉ để bật bridge. Nhóm `POD_STOREFRONT_*` cấu hình service nhận public traffic; nhóm `POD_CUSTOMIZE_REMOTE_*` cấu hình desktop gọi service đó. Admin token chỉ được đọc trong Node process và không nằm trong response gửi React.

Khi desktop gọi `POST /api/customize/publish`, local handler thực hiện các bước sau:

1. Đọc product và slot từ local storage, kiểm tra lại template.
2. Chỉ đọc `artworkUrl` và `backArtworkUrl` dạng asset nội bộ hoặc sample đóng gói. Artwork được chuẩn hóa thành PNG; bridge không tải URL bên ngoài.
3. Gửi product snapshot đã lọc cùng byte artwork tới `POST /api/customize/admin/import-publish` trên remote bằng bearer token.
4. Remote lưu asset riêng, đóng băng template và trả public URL. Payload bridge tối đa 18 MB; mỗi artwork sau chuẩn hóa tối đa 12 MB.

Sau bước publish thành công, form và snapshot của khách chạy hoàn toàn trên remote, nên desktop có thể tắt. Khi desktop mở lại và đọc `GET /api/customize/snapshots/<customization-token>`, local handler tìm snapshot local trước; nếu không có, nó proxy request tới remote bằng bearer và chỉ trả contract snapshot đã lọc.

Bridge không tự triển khai server, không copy lịch sử product hàng loạt và không di chuyển snapshot đã tạo local trước khi cấu hình remote. Cần backup data directory trên host và giữ nguyên encryption key qua mỗi lần restart.
