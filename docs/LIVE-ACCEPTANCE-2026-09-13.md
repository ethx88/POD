# Live acceptance ngày 2026-09-13

Tài liệu này ghi trạng thái nghiệm thu live cho nhánh [`codex/shopify-production-flows`](https://github.com/thuongtin/POD-Shopify/tree/codex/shopify-production-flows). Runtime Shopify cuối được kiểm ở commit [`787fb32`](https://github.com/thuongtin/POD-Shopify/commit/787fb32); commit tổng hợp test và tài liệu [`4f39a61`](https://github.com/thuongtin/POD-Shopify/commit/4f39a61) đã pass CI trên cả macOS và Windows. Tài liệu không chép secret, cart ID, access grant, token snapshot hoặc dữ liệu khách hàng.

## Kết quả

| Luồng | Trạng thái | Kết luận |
| --- | --- | --- |
| Shopify product sync | **Pass** | Product thật hội tụ về 2 WebP `READY`, size S/M/L giá `26.00`, retry giữ cùng remote ID, conflict title bên ngoài được chặn và recovery thành công. Inventory policy được giữ qua sync. |
| Cloudflare storefront | **Pass** | HTTPS, auth guard, snapshot bất biến, idempotency, rate limit, preview khi desktop đã dừng và persistence qua redeploy đều đạt. Hai personalization khác nhau đã đi qua checkout vào đơn test và được đọc lại trong app. |
| Desktop và CI | **Pass** | Bản macOS local đã ký chạy bằng data directory mặc định, giữ dữ liệu cũ và cấu hình mã hóa qua restart. Windows packaged runtime đã được xác minh trên CI. |

Cả ba luồng đã đạt tiêu chí nghiệm thu trong phạm vi local và development store. Sau khi user yêu cầu tự hoàn tất, Test payment gateway được kích hoạt trên eCuzy và tạo đơn test `#ECZ21001`. Shopify xác nhận `test=true`, gateway `bogus`, không có thanh toán thật; hai snapshot được đọc lại đúng trong app đã ký.

## 1. Shopify product sync

Nghiệm thu dùng Shopify Admin GraphQL API `2026-07` trên product QA thật:

- Hai ảnh WebP đều đạt `READY`; media cũ được giữ và media mới giữ filename SHA-256. Hai lần retry thành công, không tăng media count và giữ cùng remote product ID.
- Ba variant S, M và L đều có giá `26.00`.
- Một title được sửa trực tiếp ngoài POD Studio tạo conflict HTTP `409`. Sau review/reconcile, recovery trả HTTP `200` và title hội tụ về giá trị do POD Studio quản lý.
- Trước sync và sau hai lần sync trên `787fb32`, cả ba variant vẫn là `inventoryPolicy = CONTINUE`, inventory bằng 0; remote ID không đổi, hai media vẫn `READY`. Product được trả lại `UNLISTED` sau QA.

Snapshot cũ trong `shopify-sync.json` từng ghi `DENY`. Kiểm tra read-only mới xác nhận cả ba variant là `CONTINUE`; reset về `DENY` không tái hiện qua price sync cũ. Snapshot cũ không được dùng làm bằng chứng cho trạng thái hiện tại. Adapter vẫn bảo toàn policy để phòng ngừa default `DENY` của Shopify input. Nghi vấn này đã giải quyết.

Evidence: [`shopify-sync.json`](../artifacts/live-shopify-20260913/shopify-sync.json), [`shopify-media-current.json`](../artifacts/live-shopify-20260913/shopify-media-current.json), [`shopify-final-retry.json`](../artifacts/live-shopify-20260913/shopify-final-retry.json), [`shopify-live-conflict.json`](../artifacts/live-shopify-20260913/shopify-live-conflict.json), [`shopify-inventory.json`](../artifacts/live-shopify-20260913/shopify-inventory.json), [`shopify-inventory-preservation.json`](../artifacts/live-shopify-20260913/shopify-inventory-preservation.json) và [WebP QA](<../artifacts/live-shopify-20260913/POD Studio QA _ Slow Morning · mặt trước.webp>).

## 2. Cloudflare storefront và checkout

Endpoint live là [pod-shopify-storefront.ho-31c.workers.dev](https://pod-shopify-storefront.ho-31c.workers.dev). Admin request thiếu bearer hợp lệ trả `403`; public token sai trả `404`. Import template, tạo snapshot và đọc snapshot hợp lệ trả `201`, `201`, `200`. Replay cùng `attemptId` và payload trả cùng snapshot mà không tạo thêm snapshot hoặc asset; dùng lại `attemptId` với payload khác trả `409`. Request thứ 21 trong cửa sổ rate limit trả `429` cùng `Retry-After` và không ghi thêm snapshot hoặc asset.

Hai personalization tạo hai snapshot riêng và đi từ cart QA cô lập vào đơn `#ECZ21001`, gồm hai line quantity 1. Token và payload từng snapshot khớp bản trước checkout; app hiển thị đúng “Gia đình Việt”, “Nhà mình vui”, preview và ảnh upload. Tổng mô phỏng 72 USD gồm 52 USD sản phẩm và 20 USD vận chuyển. Shopify ghi `AUTHORIZED`, `UNFULFILLED`, `test=true`, gateway `bogus`; chưa fulfillment hay thu tiền thật. Artifact `storefront-checkout.json` giữ nguyên trạng thái payment bị chặn trước đó, còn `shopify-test-order.json` là bằng chứng cuối đã vượt qua bước này.

Preview được tạo khi desktop đã dừng. Sau redeploy Cloudflare, URL cũ vẫn trả HTTP `200`, đủ 240.183 bytes và cùng SHA-256, chứng minh snapshot/asset không phụ thuộc disk tạm của Container. Máy vật lý không được tắt, nên đây không phải phép thử mất điện. `wrangler r2 bucket info` vẫn báo `object_count = 0`; metric R2 có độ trễ nên không thể hiện số object tức thời.

Hai line QA đã được xóa khỏi cart gốc; line Carton quantity 120 được giữ nguyên. Đơn QA được giữ trong app để user xem lại; gateway test vẫn bật trên development store.

Evidence: [`shopify-test-order.json`](../artifacts/live-shopify-20260913/shopify-test-order.json), [`cloud-guards.json`](../artifacts/live-shopify-20260913/cloud-guards.json), [`storefront-checkout.json`](../artifacts/live-shopify-20260913/storefront-checkout.json), [`cloud-persistence.json`](../artifacts/live-shopify-20260913/cloud-persistence.json), [`cloud-preview-desktop-off.png`](../artifacts/live-shopify-20260913/cloud-preview-desktop-off.png) và [`cart-cleanup.json`](../artifacts/live-shopify-20260913/cart-cleanup.json).

## 3. Desktop macOS và Windows CI

Bản macOS đã được cài tại `/Users/ethan/Applications/POD Studio.app` từ bundle đã ký và xác minh trong `release-live/mac-arm64/POD Studio.app`. Tám lần kiểm tra Shopify/Cloudflare qua hai lần mở app dùng lại credential cũ, không có hộp thoại Keychain; đơn QA còn sau restart. Bản `release/mac-arm64` cũ chỉ ký ad hoc và không phải bản dùng thường ngày. App và các Mach-O đã ký bằng certificate local `Apple Development` của `ho@thuongtin.com`; signature verification đạt. App thực chạy không có `POD_DATA_DIR` hoặc debug override, dùng data directory mặc định hiện có tại `~/Library/Application Support/POD Studio Personal`. Existing records được giữ, credential Shopify và cấu hình Cloudflare được lưu qua storage mã hóa, và sau restart cả test Shopify lẫn storefront HTTPS đều trả HTTP `200`.

Notarization, staple và Gatekeeper distribution acceptance được chủ động hoãn đến lúc phát hành chính thức. Đây là giới hạn phân phối của build development, không phải blocker của outcome live hiện tại.

CI cuối cho [`4f39a61`](https://github.com/thuongtin/POD-Shopify/commit/4f39a61) đã pass trên cả macOS và Windows tại [GitHub Actions 34746850386](https://github.com/thuongtin/POD-Shopify/actions/runs/34746850386). Toàn bộ 97 test và build đạt. Windows executable khởi động, renderer và API hoạt động, record test còn sau khi đóng/mở lại app; artifact runtime bên dưới lấy từ đúng run này. Screenshot ghi dashboard sau restart khi các product card vẫn đang render, nên không dùng làm bằng chứng hoàn tất mọi luồng UI trên Windows.

Bổ sung ngày 2026-09-13: quy trình ký local và tránh ký lại dư thừa được kiểm trên commit `f2c0c74`. [CI 34747829317](https://github.com/thuongtin/POD-Shopify/actions/runs/34747829317) đã pass 105 test, build, đóng gói và runtime Windows, cùng ký ad hoc/xác minh trên macOS. Xem [`signing-ci.json`](../artifacts/live-shopify-20260913/signing-ci.json). Bản local đã cài được xác minh riêng bằng chứng chỉ của `ho@thuongtin.com`; lần gọi lại script ghi `signingPerformed=false`. Quy trình đóng gói local mới đã qua unit test, parser config và preflight bảo vệ app đang chạy; chưa chạy lại một lần build/ký mới hoàn chỉnh để tránh truy cập private key thêm trong phiên này.

Evidence: [`macos-installed-signature.json`](../artifacts/live-shopify-20260913/macos-installed-signature.json), [`keychain-installed-app.json`](../artifacts/live-shopify-20260913/keychain-installed-app.json), [`desktop-ci.json`](../artifacts/live-shopify-20260913/desktop-ci.json), [`macos-package-source.json`](../artifacts/live-shopify-20260913/macos-package-source.json), [`macos-signature.json`](../artifacts/live-shopify-20260913/macos-signature.json), [`local-default-configuration.json`](../artifacts/live-shopify-20260913/local-default-configuration.json), [`windows-runtime.json`](../artifacts/live-shopify-20260913/windows-runtime.json) và [`windows-runtime.png`](../artifacts/live-shopify-20260913/windows-runtime.png).

## Quyết định hiện tại

Shopify sync, Cloudflare snapshot/storefront đến đơn test và desktop persistence đã đạt các tiêu chí live nêu trên. Phát hành/notarization macOS vẫn được hoãn theo yêu cầu. Chữ ký ổn định tránh thay identity mỗi build, nhưng không thay thế quyền mở khóa Keychain của macOS khi người dùng chủ động khóa hoặc đăng xuất.
