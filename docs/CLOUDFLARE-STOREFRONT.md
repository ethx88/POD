# Cloudflare storefront luôn bật

Storefront customize chạy trong một Cloudflare Container Node.js để giữ nguyên renderer Sharp và `createStorefrontHandler`. Worker public chuyển toàn bộ request vào một Container singleton. Container gọi hostname ảo `http://pod.storage`; `outboundByHost` chặn hostname này trong Workers runtime và dùng D1/R2 bindings. Không có route lưu trữ nào được Worker public expose.

D1 giữ records, metadata asset và secret đã mã hóa. R2 giữ bytes ảnh. Disk của Container chỉ chứa code và static assets đóng trong image, không phải nguồn dữ liệu runtime. Secret trong bảng `secrets` dùng AES-GCM, nonce riêng cho từng lần ghi và AAD theo `scope:id`. Khóa `POD_STORAGE_ENCRYPTION_KEY` chỉ được đọc trong Workers runtime. Mất hoặc thay khóa này sẽ làm các publish token, snapshot token và asset grant cũ không giải mã được.

## Chuẩn bị

Yêu cầu Cloudflare Containers đã được bật cho account `Ho@thuongtin.com` (`31c6286f65f3f17c109c51e75c4a228e`), Node.js/npm và Docker daemon đang chạy. D1 `pod-shopify-storefront` (`037f47d0-14f7-4ef5-8517-be292da79f94`) và R2 `pod-shopify-storefront-assets` đã được tạo. Migration `0001_storefront.sql` đã áp dụng, hai secret độc lập đã cấu hình và Worker/Container đã triển khai ngày 2026-09-13. HTTPS endpoint: `https://pod-shopify-storefront.ho-31c.workers.dev`. Health và admin status đã trả 200 trên dịch vụ thật.

```bash
cd /Users/ethan/VibeCoding/POD-Shopify/deploy/cloudflare
npm ci
npx wrangler whoami
```

Đặt `database_id` trong `wrangler.jsonc` thành `037f47d0-14f7-4ef5-8517-be292da79f94`. Thay `POD_STOREFRONT_PUBLIC_URL` bằng HTTPS origin chính xác sẽ phục vụ storefront, không có path hoặc dấu `/` cuối. Nếu dùng `workers.dev`, giá trị có dạng `https://pod-shopify-storefront.ho-31c.workers.dev`. Sau khi xác minh domain, đặt `POD_STOREFRONT_ORIGINS` thành `https://ecuzy.myshopify.com` để Shopify storefront được phép gọi backend.

Giữ hai giá trị ngẫu nhiên, khác nhau, dài ít nhất 32 ký tự trong password manager. Admin token phải được cấu hình cùng giá trị trong POD Studio để desktop bridge có thể publish. Không ghi hai giá trị này vào repo hoặc command history.

```bash
npx wrangler d1 migrations apply pod-shopify-storefront --remote
npm run check
npm run dry-run
npm run deploy
npx wrangler secret put POD_STOREFRONT_ADMIN_TOKEN
npx wrangler secret put POD_STORAGE_ENCRYPTION_KEY
```

Deploy đầu tiên tạo Worker/Container binding. Không gửi request vào URL cho đến khi cả hai secret đã được đặt; mỗi lệnh `secret put` tạo version Worker mới với secret tương ứng.

`prepare:container` sao chép ba module server, các module shared cần thiết, `public/storefront`, `public/samples` và `assets/storefront-fonts` vào build context bị git-ignore. Image cài Sharp production, Fontconfig và các font/weight của editor; alias ánh xạ tên editor tới bản TTF có glyph giữ nguyên. Provenance và license nằm trong `assets/storefront-fonts`. `max_instances` được khóa ở `1`; D1/R2 vẫn là nguồn dữ liệu khi Container sleep, restart hoặc được thay image.

Artwork từ `/assets/<id>` giữ contract asset của store. Ảnh tĩnh cùng origin, gồm `/samples/...`, `/foo.png` hoặc đường dẫn relative, chỉ được đọc từ file thật nằm trong `public` của runtime; resolver không gọi mạng, chặn traversal, symlink ra ngoài, `/api` và file ngoài PNG/JPEG/WebP, file lớn hơn 12 MB hoặc ảnh vượt 40 triệu pixel. Container chỉ đọc được file đã đóng trong image; file local chưa đóng gói sẽ bị từ chối. Khi publish qua bridge, bytes ảnh tĩnh được sao chép thành asset của backend trước khi render, nên template đã import không phụ thuộc file desktop. Snapshot và ảnh đã lưu được giữ nguyên.

Sau khi cập nhật widget/server có snapshot theo variant, các token Shopify cũ chưa có mapping variant cần gắn lại cá nhân hóa cho đúng cửa hàng. Đồng bộ listing trước nếu mapping cũ chưa có `catalogVariantIds`, sau đó gắn lại để publish token mới ràng buộc mapping của listing đó. Token cũ nhận variant từ widget sẽ trả `409` kèm hướng dẫn gắn lại, vì server chưa đủ dữ liệu để chọn đúng màu hoặc geometry. Trang preview standalone của token bound có lựa chọn màu/size và gửi variant của listing; token unbound vẫn dùng contract cũ. Kiểm khách chọn nhiều màu/size, đổi variant sau khi duyệt và lưu lại trước khi thêm giỏ khi nghiệm thu triển khai.

Catalog có thay đổi nội dung listing được hạ về nháp cho tới khi đồng bộ lại. Lưu không đổi hoặc chỉ sửa slot cá nhân hóa giữ trạng thái synced và revision CAS: slot được publish qua customizer, không được gửi qua sync listing Shopify. Fingerprint listing không tính slot; mapping từ phiên bản cũ còn fingerprint có slot cần sync lại một lần. Mỗi mapping cửa hàng lưu fingerprint của nội dung local đã sync; mapping cũ chưa có fingerprint hoặc nội dung không còn khớp sẽ hiện cần đồng bộ lại và endpoint gắn cá nhân hóa trả `409` trước khi publish. Đồng bộ thành công đúng cửa hàng rồi gắn lại; đồng bộ cửa hàng A không xác nhận mapping cũ của cửa hàng B.

## Kiểm tra sau deploy

Kiểm tra health và lỗi public đã được rút gọn:

```bash
export POD_STOREFRONT_URL='https://pod-shopify-storefront.ho-31c.workers.dev'
curl --fail-with-body "$POD_STOREFRONT_URL/health"
curl --fail-with-body "$POD_STOREFRONT_URL/customize/not-a-valid-token"
```

Lệnh thứ hai phải trả `404` với thông báo chung, không có stack, D1 query, object key hoặc secret. Sau đó cấu hình desktop bridge bằng URL và admin token đã lưu, publish một product có cả slot text và image, rồi mở link HTTPS trên trình duyệt khác:

1. Nhập chữ tiếng Việt và tải PNG/JPEG/WebP nhỏ hơn 12 MB.
2. Tạo snapshot, xác nhận preview render đúng và thêm sản phẩm vào Shopify cart.
3. Xác nhận line item trong cart/order có customization token, rồi dùng luồng admin hiện tại đọc snapshot bằng token đó. Cloud backend lưu snapshot và asset; Shopify giữ cart/order cùng line-item property.
4. Lưu publish URL, customization token và ảnh preview làm evidence, nhưng không lưu admin token hay encryption key.

Client có thể gửi `attemptId` optional bằng `crypto.randomUUID()` trong `POST /api/customize/snapshots`. Giữ cùng UUID khi retry một payload không đổi: backend trả lại kết quả đã hoàn tất hoặc chờ cùng render đang chạy mà không tạo thêm asset/snapshot. Dùng lại UUID với payload khác trả `409`. Backend cho tối đa 2 snapshot render đồng thời, 20 snapshot trong 10 phút cho mỗi IP/template và 120 snapshot mỗi giờ cho mỗi template; request vượt giới hạn trả `429` cùng `Retry-After` trước khi Sharp hoặc asset write chạy.

Để chứng minh không phụ thuộc desktop hoặc disk tạm, tắt POD Studio và máy desktop sau khi publish. Không gửi request trong hơn 10 phút để singleton Container đi vào sleep, sau đó mở lại chính publish URL, tạo snapshot mới và đọc lại snapshot cũ qua luồng admin. Cả dữ liệu chữ, ảnh upload và preview cũ phải còn nguyên. Kiểm tra D1/R2 trực tiếp nếu cần:

```bash
npx wrangler d1 execute pod-shopify-storefront --remote --command "SELECT collection, COUNT(*) AS count FROM records GROUP BY collection ORDER BY collection"
npx wrangler d1 execute pod-shopify-storefront --remote --command "SELECT COUNT(*) AS asset_count FROM assets"
```

Các truy vấn chỉ hiển thị count và metadata, không đọc bảng `secrets`. Không log request body của RPC private hoặc giá trị header authorization.

## Khôi phục và vận hành

Chạy migration trước mỗi phiên bản có schema mới. Migration `0002_asset_grant_expiry.sql` thêm cột TTL `expires_at` và index `(scope, expires_at, id)`; phải apply bằng migration runner trước khi deploy runtime mới. Lệnh `ALTER TABLE` không được chạy thủ công lặp lại; Wrangler theo dõi migration đã apply. Local SQLite tự thêm cột/index khi mở database. R2 object được ghi trước metadata D1; nếu insert metadata thất bại, Worker xóa object vừa ghi để tránh object mồ côi.

Khi đổi admin token, cập nhật Worker secret và cấu hình desktop bridge cùng lúc. Không xoay `POD_STORAGE_ENCRYPTION_KEY` nếu chưa có migration giải mã rồi mã hóa lại toàn bộ bảng `secrets`; thay trực tiếp sẽ vô hiệu hóa dữ liệu mã hóa cũ. D1 Time Travel và R2 retention/versioning nên được cấu hình theo chính sách backup của account trước khi nhận order thật.

Migration `0003_snapshot_write_cancellations.sql` phải được apply trước runtime có rollback snapshot. Mỗi attempt ghi snapshot có UUID riêng và journal ghi trước các asset, record và secret thuộc attempt đó. Khi commit thất bại, backend ghi cancellation fence bền vững trước cleanup; các ghi muộn của attempt đã hủy không được tạo lại metadata hoặc token. Retry dùng UUID mới, còn snapshot/replay đã commit giữ nguyên. Cancellation metadata không hết hạn vì chưa có giới hạn đáng tin cậy cho thời gian một remote write có thể hoàn tất muộn; dung lượng metadata tăng theo số attempt thất bại.

Migration `0004_customization_recovery_indexes.sql` phải được apply trước khi deploy hoặc nâng cấp Worker/Container có truy vấn recovery theo scope. Từ `deploy/cloudflare`, chạy `npx wrangler d1 migrations apply pod-shopify-storefront --remote` và xác nhận runner đã apply `0004` thành công trước `npm run deploy`; không chỉ nâng image rồi để migration chạy sau. Migration bổ sung ba index cho journal theo scope/thứ tự và kiểm tra snapshot tham chiếu, không sửa record lịch sử; JSON lịch sử không hợp lệ được giữ nguyên và loại khỏi các truy vấn này. Runtime đọc tối đa 17 journal để phục hồi 16 owner và phát hiện phần còn lại; kiểm tra snapshot tham chiếu trả kết quả tồn tại thay vì tải toàn bộ snapshot. Local SQLite tạo cùng các index khi mở database. Các bước này chưa chứng minh recovery trên D1/R2 thật, nên vẫn cần gate sau deploy bên dưới.

Bridge mới hỏi endpoint authenticated `GET /api/customize/admin/import-attempt-capabilities` trước import; capability cũ `bridge-capabilities` vẫn giữ schema version 2. Publisher lưu private pending intent trước POST. Nếu mất ACK, retry cùng product, binding, nội dung và credential dùng lại attempt ID, backend trả receipt đã commit cùng token và asset ID mà không ghi lại artwork. Không đổi nội dung hoặc credential để né pending intent. Để bỏ staging chưa activation và chưa có snapshot, gọi app local `POST /api/stores/:id/customize/reconcile` với JSON `{ "productId": "..." }` bằng cùng cấu hình store/backend; route kiểm tra lại product, mapping và credential trước dispatch và trước khi clear pending. Backend ghi tombstone và owner fence trước cleanup, từ chối cleanup nếu activation hoặc snapshot journal đã được admitted. Cleanup lỗi giữ pending và fence để retry explicit reconcile; không tự phát hành lại. Backend cũ trả 404/405 capability chỉ được nhận một POST nếu intent chưa dispatch; mất ACK ở protocol cũ không thể tự khôi phục receipt và cần kiểm tra hoặc nâng cấp backend trước xử lý thủ công. Intent, receipt và auth hash là metadata private, không nằm trong state/public snapshot. Protocol này dùng các bảng/index hiện có, không cần migration mới ngoài `0003` và `0004`; vẫn phải nâng cấp Worker/Container cùng adapter trước sử dụng. Các regression SQLite và compiled D1/R2 không chứng minh deployment live hoặc transaction nguyên tử giữa D1 và R2.

Cleanup D1/R2 gồm nhiều thao tác nối tiếp, không phải transaction nguyên tử xuyên hai dịch vụ. Lỗi cleanup giữ thông tin phục hồi; các request snapshot tiếp theo trong cùng scope xử lý tối đa 16 journal và 16 canceled owner mỗi lượt. Danh sách asset thuộc owner đã hủy được giữ cùng fence; truy vấn có index theo scope và luân phiên lượt kiểm tra để các owner mới không bị bỏ đói. Chưa có recovery lúc startup hoặc timer nền. Không coi response lỗi hoặc journal đã xóa là bằng chứng mọi R2 body đã biến mất ngay lập tức. Chạy kiểm tra retry, lỗi ghi muộn và restart trên deployment thật trước khi nhận order; các regression local với D1/R2 adapter không thay thế gate này.

Tài liệu nền tảng: [Workers bindings qua outbound handler](https://developers.cloudflare.com/containers/configuration/workers-connections/), [Container environment variables và secrets](https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/), [D1 prepared statements](https://developers.cloudflare.com/d1/worker-api/prepared-statements/), [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).


## TTL của asset grant

Mỗi lần tạo preview grant, replay snapshot hoặc đọc snapshot quản trị đều ghi TTL metadata cho scope `storefront-asset-access`. Mỗi lần ghi grant dọn tối đa 64 hàng đã hết hạn bằng truy vấn có index; không giải mã hoặc quét toàn bộ secrets. Session-only storage dùng hàng đợi expiration riêng. Cleanup chạy theo traffic, nên khi không có grant mới thì hàng hết hạn có thể còn lưu tới lần ghi tiếp theo. Publish token, snapshot token, attempt và credential không có TTL cleanup này.

Migration cho riêng grant lịch sử có metadata null thêm grace 30 phút kể từ khi migration chạy, không đọc encrypted JSON và không gia hạn khi restart. Grant cũ còn hiệu lực giữ expiry trong JSON; sau grace, hàng có thể bị dọn. Token opaque cũ trả 410 trước cleanup và có thể trả 404 sau cleanup. Grant mới dùng `g1_<expiresAt>_<random>` để trả 410 từ đúng boundary hết hạn kể cả hàng đã dọn; timestamp không cấp quyền, request còn hiệu lực vẫn phải khớp secret và expiry của JSON. Không tạo tombstone tích lũy.

## Binding của cá nhân hóa trên order

Template mới gắn với Shopify đóng băng `shopifyBinding` gồm ID cửa hàng local và Shopify product GID, cùng mapping variant đã publish. Khi đọc order, backend chỉ gắn preview snapshot nếu store, ordered product và ordered variant khớp binding bất biến này. Token trong line property không đủ chứng minh association. Line không khớp giữ raw custom attributes để audit và có `customizationReviewReason`; snapshot và preview lịch sử không bị sửa. Template cũ thiếu binding cần đồng bộ nếu mapping đã cũ và gắn cá nhân hóa lại để có template mới, không suy binding lịch sử từ mapping hiện tại.

Mapping có `localProductFingerprint` tạo trước quy tắc loại preview selection khỏi projection cần đồng bộ một lần. Đổi selection để xem thử không còn làm listing hợp lệ thành outdated; các input thực sự ảnh hưởng listing vẫn được kiểm tra bằng sync fingerprint.

Snapshot nằm trên remote được xác minh qua `GET /api/customize/admin/snapshot-binding/:token` bằng admin bearer của dịch vụ đã cấu hình. Endpoint chỉ trả binding bất biến, không đọc asset hoặc cấp grant preview. Đọc order memoize lookup theo token trong một lần fetch; lỗi remote đánh dấu `snapshot_resolution_failed` để người dùng thử đọc lại, không tự association hoặc bỏ toàn bộ order. Backend cũ thiếu endpoint/binding cần nâng cấp rồi gắn lại cá nhân hóa.

Publication dùng registry `kind: publication` trong `customizations`, khóa theo cặp `storeId` và Shopify product GID bất biến. Desktop chỉ gọi admin `POST /api/customize/admin/activate-publication` sau khi Shopify nhận metafield. Import chụp ID/version publication hiện tại; activation dùng compare-and-set và retry chỉ idempotent khi target vẫn đang active. Nếu đã có active, template mới chưa activation không được tạo snapshot; template bị thay thế trả 409 cho trang/public template và snapshot mới. Preview standalone trước lần activation đầu vẫn dùng được. Snapshot đã hoàn thành, token/grant ảnh, admin binding, order và replay attempt đã hoàn thành giữ nguyên.

Activation và commit cuối của snapshot dùng chung khóa theo binding; render chạy ngoài khóa, rồi recheck trước khi ghi snapshot, token, attempt và grant. Desktop serialize publish/metafield/activation theo listing remote, đọc lại product/mapping sau khi lấy khóa và kiểm tra product GID trước Shopify write. Metafield thất bại giữ active cũ. Khi activation gặp lỗi transport/server hoặc receipt chưa xác nhận, desktop thử tối đa hai lần với cùng token/binding idempotent; lỗi 4xx xác định không được retry. Nếu vẫn chưa xác nhận, API trả 409 yêu cầu người vận hành reconcile hoặc thử gắn lại khi dịch vụ phục hồi, không rollback metafield/registry vì activation có thể đã thành công ở remote. Outage kéo dài trước khi request tới remote vẫn có thể để Shopify trỏ tới staged token chưa dùng được; retry giới hạn không tự khắc phục outage đó. Backend thiếu activation receipt bị từ chối trước metafield write. Khóa process này dựa trên cấu hình hiện tại `STOREFRONT.getByName('storefront')` với một container và một handler/storage; không phải CAS D1 xuyên nhiều process. Nếu mở rộng replica hoặc writer registry khác, cần cơ chế serialization/transaction dùng chung trước khi vận hành.

Khi sync, media app có ID ownership trong checkpoint nhưng không còn trong danh sách mockup đã chọn được xóa khỏi product gallery sau khi cập nhật variant assignments. Backend chỉ xóa các ID này nếu còn tồn tại trong gallery; media merchant không nằm trong ownership checkpoint được giữ. Pending upload hoặc checkpoint legacy chỉ có asset key nhưng chưa có remote media ID không xác minh được vẫn giữ checkpoint và yêu cầu reconcile. Retry sau mất response kiểm tra gallery trước khi xóa tiếp.
