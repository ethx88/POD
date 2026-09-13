# Đồng bộ Shopify

POD Studio dùng Shopify Admin GraphQL API `2026-07`. Ứng dụng desktop lưu credential qua storage adapter mã hóa cục bộ. `/api/state` không bao giờ trả secret.

## Kết nối

Mở **Kết nối > Cửa hàng > Kết nối Shopify** và nhập domain cố định `*.myshopify.com`. Chọn một chế độ credential:

- **Admin API access token**: dán access token được cấp cho app đã cài.
- **Client credentials**: nhập client ID và client secret của app. Shopify chỉ hỗ trợ grant này cho app đủ điều kiện và store thuộc cùng organization với app.

Access token từ client credentials hết hạn sau 24 giờ. Adapter cache token trong bộ nhớ và làm mới trước khi hết hạn một phút, thay vì đổi client secret trước từng operation GraphQL.

App đã cài cần tối thiểu các Admin API scope sau:

- `write_products` để đọc và ghi product, option, variant, staged product media và customizer metafield do product sở hữu.
- `read_orders` để đọc order cùng line item trong 60 ngày gần nhất.
- `read_all_orders` cần Shopify phê duyệt riêng và chỉ cần khi app phải đọc order cũ hơn 60 ngày.

Sau khi lưu kết nối, dùng **Kiểm tra**. Thao tác này chạy query chỉ đọc `shop { id name myshopifyDomain }` để xác nhận credential thuộc đúng shop đã chọn.

## Đồng bộ product nháp

Luồng chuẩn:

1. Tạo hoặc sửa product cục bộ, gắn design, đặt giá và size rồi tạo mockup.
2. Duyệt ít nhất một mockup và chuyển product sang **Sẵn sàng**.
3. Trong **Kết nối > Cửa hàng**, chọn **Đồng bộ bản nháp**, chọn product rồi gửi.
4. POD Studio preflight toàn bộ mockup đã chọn trước lần ghi Shopify đầu tiên. Ảnh PNG và JPEG được chuẩn hóa sang WebP; WebP đã duyệt và đủ điều kiện được giữ nguyên byte.
5. Adapter tạo hoặc cập nhật đúng một Shopify product ở trạng thái `DRAFT`, đồng bộ chính xác Size option value và variant, cập nhật giá rồi tải media đã duyệt lên.

Mapping cục bộ dùng key `<storeId>:<productId>`. Ở lần đầu, adapter tìm product hiện có qua handle ổn định trước khi tạo, nên retry không chủ động tạo product thứ hai. Media checkpoint ngăn retry tải lại media đã biết Shopify media ID. Media bị Shopify đánh dấu `FAILED` được bỏ khỏi checkpoint để lần retry sau có thể thay thế.

Mỗi WebP dùng staged filename `pod-studio-<sha256>.webp`, lấy từ chính byte sẽ tải lên; alt text vẫn là tên mockup dễ đọc. Adapter ghi marker vào checkpoint trước mutation đăng ký media. Nếu client mất response sau khi Shopify đã tạo media, lần retry duyệt product media và khôi phục đúng media ID qua filename hash, không staged upload hay đăng ký lần hai. Nếu Shopify không trả đủ URL để xác minh marker, adapter trả `409` và yêu cầu review/reconcile, thay vì đoán rồi tải trùng.

Mỗi request lấy access token, gọi Admin GraphQL hoặc tải staged media có timeout nội bộ 20 giây và vẫn nhận tín hiệu hủy từ caller. Lấy access token và query chỉ đọc được retry tối đa hai lần khi Shopify trả `429`, `5xx` hoặc GraphQL `THROTTLED`; `Retry-After` được tôn trọng nhưng giới hạn tối đa 5 giây. Mutation và staged media upload không tự retry vì response bị mất có thể che một lần ghi đã thành công.

POD Studio không xóa ảnh đã tải lên Shopify khi mockup cục bộ bị bỏ duyệt về sau. Quy tắc này tránh âm thầm xóa product media mà merchant đã chỉnh trên Shopify.

## Conflict và recovery

Sau mỗi sync thành công, adapter lưu `updatedAt` cùng fingerprint chuẩn hóa của các trường mà POD Studio sở hữu: title, description HTML, tags, status, handle, option/value và selected option/price của variant. Nếu Shopify đổi `updatedAt` muộn do xử lý media nhưng fingerprint vẫn khớp tuyệt đối, retry được tiếp tục. Nếu fingerprint khác, hoặc mapping cũ chưa có fingerprint, server trả HTTP `409` mà không mutation. Dùng **Kiểm tra thay đổi trên Shopify**, xem title, status và timestamp hiện tại rồi xác nhận đúng timestamp đó qua reconcile trước khi retry.

Khi cập nhật giá của variant hiện hữu, adapter đọc và gửi lại chính `inventoryPolicy` hiện tại, thay vì dựa vào cách Shopify diễn giải field bị bỏ qua trong update. `ProductVariantsBulkInput` ghi mặc định là `DENY`; live QA hiện vẫn giữ `CONTINUE` sau các price update cũ đã bỏ field này, nên thay đổi là biện pháp bảo toàn dữ liệu phòng ngừa. Variant mới tiếp tục dùng mặc định Shopify; POD Studio v0.1 không quản lý inventory quantity hoặc fulfillment.

Process bị ngắt sẽ để lại `syncInProgress`; cùng luồng review và reconcile sẽ xóa cờ này. Lỗi xảy ra sau remote mutation ghi `needsReconcile`, remote timestamp mới nhất quan sát được và lỗi cuối. Media còn `PROCESSING` trả lỗi dịch vụ có thể retry nhưng vẫn giữ media ID.

## Customizer metafield

`attachShopifyCustomizer(storeRecord, product, storage, { endpoint, token, signal? })` chỉ chạy khi `remoteMaps` có Shopify Product GID hợp lệ cho store và product cục bộ. Hàm ghi một metafield do product sở hữu bằng `metafieldsSet`:

```json
{
  "namespace": "pod_studio",
  "key": "customizer",
  "type": "json",
  "value": {
    "endpoint": "https://customizer.example.com/session",
    "token": "public-token"
  }
}
```

Hàm yêu cầu endpoint HTTPS, coi token là cấu hình storefront được chủ động công khai và trả `{ id, productId }`. Caller không được truyền Admin API access token hoặc credential bí mật khác làm public token.

Nếu storefront đọc giá trị qua Storefront API, Shopify app phải cài thêm PRODUCT metafield definition `pod_studio.customizer`, type `json`, với storefront public read access. Theme Liquid có thể đọc metafield trên product resource sau khi giá trị được gắn.

## Order

**Lấy đơn từ Shopify** đọc mọi trang order mà token được phép truy cập và theo toàn bộ line-item cursor trước khi lưu order cục bộ. `reviewStatus` hiện có được giữ khi refresh. Line-item attribute `_pod_customization_token` được hash trước khi POD Studio tra private snapshot reference cục bộ.

Live acceptance phải kiểm các bề mặt sau trên đúng store đích:

1. Kiểm tra kết nối bằng app đã cài và chính xác store domain.
2. Lần sync đầu tạo một draft product có đúng title, description, giá, Size variant và WebP media đã duyệt.
3. Lần sync thứ hai với dữ liệu không đổi cập nhật cùng product và không nhân đôi media đã hoàn tất.
4. Thay đổi giá, thêm hoặc bỏ size đều hội tụ đúng về dữ liệu cục bộ, gồm chuyển từ không có Size option sang nhiều size.
5. Sửa product thủ công trên Shopify gây `409`; review và reconcile đúng timestamp cho phép sync cục bộ về sau.
6. Mô phỏng process bị ngắt, media còn processing và mất response sau đăng ký media; xác nhận resume không tạo product khác hay tải lại media đã biết.
7. Customizer metafield được gắn vào mapped Product GID và chỉ chứa public endpoint cùng token dự kiến.
8. Refresh order đọc được order thật, toàn bộ line item, status, total và customization attribute trong khi giữ review state cục bộ.

Tài liệu schema: [product options và variants](https://shopify.dev/docs/apps/build/product-merchandising/products-and-collections/add-data), [productOptionsCreate strategies](https://shopify.dev/docs/api/admin-graphql/2026-07/enums/ProductOptionCreateVariantStrategy), [metafieldsSet](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/metafieldsSet) và [orders](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/orders).
