# POD Studio

Desktop studio dành cho một người, chạy trên macOS và Windows. Quản lý design, dựng sản phẩm POD, preview chất liệu, tạo mockup người mẫu 2D, dùng Claude/Codex và kết nối nhiều cửa hàng Shopify. Sản xuất và fulfillment không thuộc phạm vi.

## Chạy ứng dụng

Trên Windows x64, giao diện chính dùng NSH 0.11.1. Cài Rust stable và Visual Studio Build Tools với C++ nếu máy chưa có trình biên dịch cho các điều khiển native. Chạy `./scripts/nsh-windows.ps1` trong PowerShell để lấy CLI đã kiểm tra SHA-256 vào `release/tools`. Giữ cùng phiên PowerShell cho các lệnh npm. Có thể đặt `NSH_CLI` tới tệp `nsh.exe` 0.11.1 có sẵn. Lần build đầu có thể kéo dài vài phút.

Yêu cầu Node.js 22.12 trở lên và npm. Windows cần WebView2 để hiển thị trình dựng Canvas và các công cụ chuyên sâu. Ứng dụng Windows khởi động bằng NSH và chạy dịch vụ Node đi kèm. Electron được dùng cho macOS và một số bài kiểm thử lịch sử.

```bash
npm ci
npm run build
npm run desktop
```

Trên Windows, dùng **Thiết kế → Nhập ảnh → Chọn thiết kế**, chọn một trong 51 loại sản phẩm rồi tạo bản nháp. Chỉnh vị trí hình in phẳng ở mặt trước, màu nền và tiêu đề trong cửa sổ NSH. **Xuất WebP** tạo tệp mới trong Downloads. **Mở chi tiết** mở cửa sổ NSH WebView2 cho layer, wrap, lịch, bề mặt riêng và xuất PNG. **Mở công cụ** dẫn tới toàn bộ công cụ của mục đang xem. **Tiếp tục** trở lại công cụ vừa dùng.

Dữ liệu Windows dùng thư mục `%APPDATA%/POD Studio Personal` hoặc `POD_DATA_DIR` nếu đã đặt. Đóng ứng dụng cũ trước khi mở cùng thư mục dữ liệu. Phiên bản NSH giữ nguyên bảng mã hóa Electron và tệp Local State. Khi chọn dịch vụ cần xác thực lại, dùng **Kết nối lại** để nhập thông tin mới hoặc **Để sau** để tiếp tục chỉnh sửa ngoại tuyến. Windows DPAPI bảo vệ thông tin mới theo tài khoản Windows hiện tại và lưu trong bảng `nsh_secrets`. Khi DPAPI không khả dụng, thao tác lưu báo lỗi. Không chuyển khóa cũ sang NSH.

Dùng `npm run package:win` để build gói Windows x64, sau đó chạy `node scripts/qa-native.mjs` và `node scripts/qa/nsh-packaged-smoke.mjs`. Hai bài kiểm tra dùng dữ liệu tạm. Tệp phân phối đầy đủ là `release/POD-Studio-NSH-Windows-x64.zip`. Giải nén toàn bộ và mở `POD Studio.exe`. ZIP do CLI tạo trong thư mục con `release/nsh` chỉ chứa runner trước khi ghép dịch vụ. Sau khi thay đổi các thành phần Rust của NSH, dùng `npm run native:build -- --fresh` để tạo lại runner.

Phát triển renderer và server với hot reload:

```bash
npm run dev
```

Mở `http://127.0.0.1:5173`. Server dev độc lập chỉ giữ credential trong phiên nếu chưa cấp cơ chế mã hóa. Bản macOS dùng `safeStorage` của hệ điều hành và lưu dữ liệu trong thư mục userData. Tên namespace là `POD Studio Dev` khi chạy từ source và `POD Studio Personal` trong bản đóng gói.

## Luồng sử dụng

1. Vào **Thư viện design**, upload PNG/JPEG/WebP/SVG hoặc thêm bộ design mẫu. SVG được rasterize thành PNG trước khi nhập.
2. Tạo áo thun, sweatshirt, hoodie, cốc, tote hoặc poster. Chỉnh artwork trong vùng in, metadata, giá và size. Di chuyển, scale và xoay đều được giữ trong giới hạn. Có undo/redo, mặt trước/sau và export artwork PNG trong suốt.
3. Trong **Mockup studio**, dùng ảnh mẫu 2D trước/sau hoặc upload ảnh người mẫu và thiết lập vùng in, nếp/ánh sáng, mask che khuất. Xuất/lưu WebP rồi duyệt ảnh trước khi đồng bộ Shopify. Preview tiêu chuẩn và ảnh xuất dùng cùng bộ kết xuất.
4. Thêm **Codex ACP**, **Claude ACP**, **OpenAI API** hoặc **Claude API** tại **Kết nối & cài đặt**. ACP dùng phiên CLI đã đăng nhập trên máy. Không cần nhập API key cho ACP. Claude dùng để chat; OpenAI API/Codex ACP hỗ trợ tạo ảnh.
5. Lưu prompt thành template có biến và phiên bản. Chọn ảnh tham chiếu trong Trợ lý AI, tạo ảnh rồi lưu vào thư viện.
6. Thêm từng Shopify store, kiểm tra credential, chọn sản phẩm rồi **Đồng bộ bản nháp**. Khi store có thay đổi từ ngoài hoặc lần sync bị ngắt, app dừng. Dùng “Kiểm tra thay đổi trên Shopify”, đối chiếu phiên bản và xác nhận dùng bản local trước khi đồng bộ lại.
7. Vào **Cá nhân hóa** để đặt các ô chữ/ảnh cố định. Khách chỉ điền nội dung, không thay geometry. Preview và snapshot giữ nguyên template tại thời điểm tạo.
8. **Đơn hàng** đọc dữ liệu Shopify, hiển thị từng dòng hàng và mở nội dung cá nhân hóa theo token riêng tư. Đánh dấu đã kiểm tra là trạng thái local.

## AI

Adapter ACP và binary đúng hệ điều hành được đóng gói cùng app. Codex dùng thư mục runtime riêng để không bị ảnh hưởng bởi cấu hình Codex toàn cục; thông tin đăng nhập CLI được tham chiếu từ máy. Không sửa cấu hình agent toàn cục. Agent chạy trong thư mục công việc riêng, không phải thư mục database.

Tác vụ AI cần ứng dụng/máy đang chạy. Hủy yêu cầu sẽ gửi tín hiệu hủy tới provider; tác vụ đang chạy khi ứng dụng đóng được đánh dấu gián đoạn lúc mở lại. Phần chat giữ ngữ cảnh gần đây theo kết nối. API và gói đăng nhập CLI có hạn mức riêng.

## Shopify và storefront

Mỗi store có domain, credential, mapping sản phẩm và dữ liệu đơn riêng. Có thể dùng Admin API access token hoặc client credentials nếu app/store đáp ứng điều kiện Shopify. Cần cấp quyền phù hợp để đọc/ghi sản phẩm và đọc đơn; phạm vi đơn cũ còn phụ thuộc quyền của app.

Luồng đồng bộ mặc định chỉ tạo/cập nhật bản nháp. Chỉ dùng mockup đã duyệt cho listing. App không tự đăng sản phẩm công khai, tạo đơn hoặc gửi thông tin sang nhà sản xuất.

Preview local phục vụ việc soạn template. Khách trên Shopify cần dịch vụ HTTPS luôn bật và Theme App Extension. Xem [hướng dẫn storefront](extensions/pod-customizer/README.md). Việc tạo link local không triển khai dịch vụ lên Internet.

## Build và kiểm tra

```bash
npm test
npm run build
npm run package:mac
npm run package:win
```

Artifact nằm trong `release/`. Build macOS hiện theo kiến trúc máy build; lệnh Windows tạo ZIP x64. Đóng gói chéo hệ điều hành không thay thế kiểm tra chạy trên Windows. Bản macOS dùng chữ ký ad-hoc để chạy local, chưa notarize; bản Windows chưa ký bằng chứng chỉ phát hành. Hạ tầng Shopify thật chưa được cấu hình.

## Dữ liệu và giới hạn

- SQLite và asset nằm local. Sao lưu toàn bộ thư mục dữ liệu khi app đã đóng; không chạy hai tiến trình trên cùng database.
- API key được tách khỏi state gửi cho renderer. Dữ liệu khách upload ở storefront dùng URL truy cập có thời hạn.
- Preview và mockup là 2D: template ảnh, vùng in cố định, hiệu ứng nếp vải/ánh sáng hoặc độ cong cốc. Đây là xấp xỉ bề mặt từ ảnh, không phải mô phỏng vải động hay ảnh đo của SKU thật. Tài nguyên Blender cũ được giữ riêng và không đóng gói vào app mới.
- Mockup ảnh người mẫu dùng phép warp, luminance và displacement có thể điều chỉnh. Cần duyệt trực quan; mức chân thực phụ thuộc ảnh nền, góc đặt và mask.
- Không có tích hợp sản xuất, tồn kho nhà in hoặc fulfillment.

Chi tiết phạm vi: [PRD](docs/PRD-v0.1.md). Kết quả kiểm tra: [Acceptance](docs/ACCEPTANCE.md).

Bản ad-hoc có thể cần cấp lại quyền Keychain sau khi build lại vì chữ ký thay đổi. App không hạ cấp sang lưu plaintext; thao tác credential báo lỗi nếu kho bảo mật không phản hồi, các phần design vẫn hoạt động. Bản phân phối ổn định cần cùng chứng chỉ ký qua các bản cập nhật.

### Nền mockup độc lập

Trong editor, chọn **Màu nền mockup** riêng với **Màu sản phẩm**. Màu nền được lưu cùng sản phẩm và recipe, dùng cho preview và file WebP. Nguồn native-alpha-v4 tách bóng, optical và coverage để đổi nền không cần cắt lại đường biên. Xem `docs/PHOTO-ASSETS.md` và `artifacts/material-v3/material-proof.html`.

### Thêm sản phẩm hoặc template mới

Đọc [quy trình product template](docs/PRODUCT-TEMPLATE-WORKFLOW.md). Tạo spec theo `scripts/product-templates/specs/tshirt.json`, sau đó chạy `node scripts/product-templates/build.mjs --spec <đường-dẫn-spec>`. Lệnh chỉ tạo bộ lớp và manifest để kiểm tra; tài liệu ghi rõ các bước nối catalog, validation, vùng in, recipe và QA vào app.
