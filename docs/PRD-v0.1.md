# POD Studio: PRD v0.1

Cập nhật: 2026-09-13. User đã yêu cầu triển khai; quyết định mới nhất là preview và mockup 2D cho toàn bộ catalog, xuất WebP cho Shopify. Quyết định này thay thế hướng 3D ngày 12/09.

Cập nhật catalog ngày 13/09: user xác nhận Product Type là mẫu cụ thể trong một nhóm sản phẩm; yêu cầu bộ màu, cost và giá mặc định theo size, nhiều sản phẩm dùng cùng design và vùng in phù hợp từng mẫu. Xem [đặc tả UX catalog](plans/2026-09-13-product-catalog-ux-design.md). Phần cost nhập tay để quản lý giá thuộc phạm vi mới; sản xuất/fulfillment vẫn nằm ngoài phạm vi. Đặc tả phân biệt quyết định đã xác nhận với đề xuất UX, chưa phải evidence implementation.

## 1. Định hướng sản phẩm

Desktop app cho macOS và Windows giúp seller biến ý tưởng thành design POD, bố trí trên sản phẩm, tạo mockup, đăng lên nhiều store Shopify và xử lý đơn hàng, bao gồm đơn cá nhân hóa.

Giá trị chính: một design có thể dùng cho nhiều sản phẩm và store mà vẫn truy được file gốc, phiên bản in, mockup, listing và đơn hàng liên quan. AI hoạt động ngay trong ngữ cảnh công việc, giảm chuyển qua lại giữa ứng dụng.

Đã xác nhận: phiên bản đầu phục vụ một người dùng cá nhân vận hành nhiều store. Ưu tiên thư viện local, cấu hình AI/store của chính người dùng và workflow nhanh. Phân quyền đội ngũ, SaaS đa khách, billing và licensing không thuộc phiên bản đầu. Backend vẫn cần cho storefront customize và nhận webhook khi desktop tắt.

Đã xác nhận thêm: sản xuất nằm ngoài phạm vi hiện tại. PRD tập trung vào thiết kế, preview, mockup, Shopify, customize và quản lý dữ liệu đơn hàng. Không cần chọn nhà in, tích hợp fulfillment, routing sản xuất, tính giá vốn sản xuất hoặc nghiệm thu mẫu in thật để tiếp tục thiết kế sản phẩm phần mềm. Catalog và vùng thiết kế được cấu hình trực tiếp trong app, độc lập với nhà cung cấp.

## 2. Những yêu cầu đã nhận

- Chạy trên macOS và Windows.
- Tích hợp AI qua API và Agent Client Protocol (ACP); sinh ảnh bằng Codex; chat với Claude và Codex.
- Kết nối nhiều store Shopify, có màn hình nhập cấu hình API.
- Quản lý và tạo design POD.
- Sáu nhóm sản phẩm của phiên bản đầu: áo thun, sweatshirt, hoodie, cốc, tote và poster. Cả sáu nhóm dùng preview và mockup 2D. Ảnh listing xuất WebP, không upload mô hình lên Shopify.
- Upload design, chọn sản phẩm, căn chỉnh vị trí in trong vùng được ràng buộc cứng; không cho di chuyển, phóng to hoặc xoay artwork ra ngoài vùng hợp lệ.
- Khi hiển thị trên sản phẩm, design phải bám theo bề mặt: biến dạng theo nếp nhăn/độ cong, chịu ánh sáng và thể hiện chất liệu vải. Đây là yêu cầu cốt lõi từ phiên bản đầu.
- Có nút đồng bộ lên tài khoản và nút tạo mockup có người.
- Người mẫu chỉ cần ảnh 2D. Không cần model người 3D, rig hay animation người mẫu trong phiên bản đầu.
- Quản lý prompt template, đơn hàng và sản phẩm cho khách upload ảnh hoặc nhập text.
- Customize của khách dùng các vị trí định sẵn: khách chỉ nhập nội dung hoặc thay ảnh; seller thiết lập vị trí, kích thước, góc xoay và quy tắc trình bày trong template.

Đã xác nhận: tham khảo Printify/Redbubble/TeePublic nghĩa là trải nghiệm upload, vùng thiết kế bị giới hạn và căn chỉnh. Không phải yêu cầu tích hợp các marketplace đó. “Đồng bộ lên tài khoản” được mô tả trong phạm vi hiện tại là đồng bộ sản phẩm/listing Shopify.

## 3. Phạm vi đã chọn

Studio cá nhân, local-first, có backend nhỏ cho webhook và customize. Store adapter và AI provider adapter phục vụ nhiều kết nối của một người dùng. Catalog nội bộ chứa mẫu sản phẩm, màu/size, asset preview và vùng thiết kế có thể cấu hình.

Sản xuất/fulfillment, SaaS đa khách và tích hợp marketplace không thuộc yêu cầu hiện tại; không đưa vào dependency, tiêu chí nghiệm thu hoặc roadmap bắt buộc.

## 4. Luồng cốt lõi

Ý tưởng → brief → AI hoặc upload → duyệt design → chọn sản phẩm và vùng thiết kế → lưu artwork/placement → tạo mockup → chuẩn bị listing → chọn store → duyệt thay đổi → đồng bộ → quản lý đơn và dữ liệu customize từ Shopify.

Với sản phẩm customize: seller đặt sẵn các slot text/ảnh trong template → khách nhập chữ/upload ảnh vào slot trên Shopify → preview → thêm giỏ hàng → đặt hàng → backend đóng băng dữ liệu cá nhân hóa → lưu artwork/preview theo đơn → người dùng xem hoặc tải file. Khách không tự di chuyển, resize hoặc rotate slot. Luồng kết thúc ở quản lý dữ liệu, không gửi sang hệ thống sản xuất.

## 5. Phạm vi chức năng

### 5.1 Workspace và kết nối

- Danh sách store, nhãn thương hiệu, tiền tệ, trạng thái kết nối và lần đồng bộ gần nhất.
- Form kết nối có shop domain, loại xác thực, credential tương ứng và nút kiểm tra quyền truy cập.
- Store cùng Shopify organization có thể dùng client credentials grant khi đáp ứng điều kiện Shopify. Store của merchant khác cần luồng xác thực và phân phối phù hợp, không giả định một API key hoạt động cho mọi store. [Shopify authentication](https://shopify.dev/docs/apps/build/authentication-authorization)
- Credential của người dùng được bảo vệ bằng kho bí mật hệ điều hành; secret chung của ứng dụng thương mại phải nằm ở backend. Không gửi Shopify Admin token vào storefront hoặc ngữ cảnh AI.
- Hồ sơ thương hiệu riêng: ngôn ngữ, phong cách viết, bảng màu, preset giá và mockup.

### 5.2 Design Library và AI Studio

- Import nhiều file; thư mục, collection, tag, tìm kiếm, phát hiện file trùng theo hash.
- Phân biệt ảnh tham chiếu, file gốc, bản chỉnh sửa, file in và ảnh quảng cáo.
- Lưu phiên bản, nguồn tạo, prompt, provider, thời gian và chi phí khi provider cung cấp.
- Chat gắn với design hoặc collection; chọn ảnh tham chiếu, tạo biến thể, chỉnh sửa và so sánh kết quả.
- Claude/Codex có thể chuẩn bị brief, prompt, metadata và thao tác qua tool của app. Thao tác đăng bán đi qua bước duyệt của người dùng.
- Job sinh ảnh có trạng thái, hủy, retry, lưu kết quả và phục hồi sau restart; khi trạng thái nhà cung cấp chưa rõ, không tự chạy lại gây tính phí hai lần.

### 5.3 Product Composer

- Chọn sản phẩm nền trong catalog nội bộ, màu, size và các mặt thiết kế.
- Canvas kéo thả, resize, rotate, căn giữa, snap, layer, undo/redo và lưu preset.
- Mỗi vùng thiết kế có kích thước, pixel mục tiêu, vùng an toàn và bleed tùy chọn do người dùng cấu hình; có preset ban đầu trong app.
- Upload xong tự fit artwork vào vùng được phép, giữ tỉ lệ. Đề xuất mặc định tính cả khung ảnh; có thao tác trim phần trong suốt không phá hủy file gốc để tránh khó căn chỉnh.
- Ràng buộc nằm ở tọa độ mặt thiết kế chuẩn, không phụ thuộc góc chụp, zoom màn hình hay độ nhăn của mockup. Vùng cho đặt artwork lấy từ template nội bộ, có thể trừ đường may, cổ áo, túi hoặc phần cấm khác.
- Khi kéo chạm biên, artwork dừng ở vị trí hợp lệ. Resize và rotate bị giới hạn tại trạng thái cuối còn hợp lệ. Nhập tọa độ/kích thước bằng số, phím mũi tên, paste, thao tác nhóm và AI dùng chung bộ kiểm tra.
- Mặc định toàn bộ khung artwork sau biến đổi phải nằm trong vùng cho phép. Vùng bất quy tắc cần kiểm tra toàn hình với các phần cấm, không chỉ bốn góc hoặc bounding box của vùng.
- Mask chỉ bảo vệ khâu hiển thị/xuất; cắt ẩn phần vượt biên không thay thế ràng buộc cứng. Không tự làm mất một phần thiết kế để thao tác trông có vẻ hợp lệ.
- Đổi sản phẩm, mặt in hoặc size làm placement không còn hợp lệ thì chặn lưu/publish bản mới, đề xuất fit lại để người dùng duyệt. Giữ nguyên bản trước đó.
- Kiểm tra effective DPI khi có kích thước vật lý và transparency; ngưỡng lấy từ preset người dùng cấu hình. Bleed được quản lý theo template, không mở quyền kéo artwork ra ngoài vùng đã định nghĩa.
- Xuất file in độc lập với preview màn hình. Chọn áo màu khác không tự sửa artwork gốc.
- Một design có nhiều bố cục sản phẩm. Đổi design không tự áp lên listing đã bán nếu chưa duyệt phiên bản mới.
- Giao diện đề xuất: bên trái là asset/layer, giữa là sản phẩm và vùng in, bên phải là kích thước/căn chỉnh. Chế độ chỉnh mặt in phẳng và preview sản phẩm dùng cùng placement; kéo/resize phải cập nhật preview bề mặt ngay, không cần gọi AI mỗi thao tác.

**Ngữ cảnh lớp in hiện tại khi xuất PNG (30/12/2026).** Nếu mặt/trang đang chọn có danh sách lớp nhưng không có lớp ảnh đang bật với nguồn ảnh hoặc lớp chữ đang bật có nội dung, Editor hiển thị lưu ý nhẹ cho PNG của mặt/trang đó. Kiểm tra đúng danh sách lớp đã resolve theo mặt in và màu đang chọn, không đọc pixel và không kết luận ảnh có nguồn trong suốt là thiếu lớp. Người dùng vẫn có thể xuất PNG trống có chủ ý; giữ nguyên nút, thông báo xuất/lỗi, yêu cầu font, DPI, dữ liệu PNG, thứ tự và nội dung ZIP lịch. Lưu ý chỉ nói về PNG của mặt/trang đang chọn, không phải toàn bộ ZIP.

**Mật độ PNG xuất artwork (30/12/2026).** Với vùng in có DPI được cấu hình và biểu diễn được trong PNG, tệp PNG phẳng xuất từ Editor mang mật độ điểm ảnh theo mét (pHYs), làm tròn từ DPI của mặt in đã resolve; mỗi trang trong ZIP lịch dùng DPI riêng khớp manifest. Đây là metadata, không đổi số pixel, bố cục, màu hay alpha; không bảo đảm trình đọc hoặc máy in sẽ áp dụng kích thước vật lý. Đường preview, ảnh WebP listing và sản phẩm legacy không có DPI vùng in tường minh giữ nguyên; DPI lịch sử nằm ngoài miền biểu diễn của pHYs không tạo metadata giả. Giới hạn kích thước và tổng byte xuất hiện có vẫn áp dụng.

**Tên tệp artwork tải xuống (30/12/2026).** Chỉ phần tên sản phẩm trong tên ngoài của PNG hoặc ZIP lịch từ Editor được chuyển sang chữ thường ASCII: giữ chữ cái gốc khi có dấu tổ hợp (NFD), map riêng Đ/đ thành d, sau đó dùng cùng quy tắc dấu gạch nối và fallback artwork hiện có. Hai cách gõ Unicode tương đương của “Áo Đỏ” đều cho ao-do-front.png, khác “Áo Đá” (ao-da-front.png). Giữ hậu tố mặt/trang hoặc năm đã có, kể cả khi tiêu đề đã chứa năm. Không sửa tiêu đề, artwork, render, metadata/manifest, tên bên trong ZIP, tên media Shopify hoặc tệp đã xuất; không bảo đảm mọi tên khác nhau là duy nhất và không đặc tả ghi đè ở hệ điều hành.

**Lịch sử thao tác trên canvas (30/12/2026).** Chọn layer bằng một lần nhấn, nhấn tay nắm mà không đổi hình học, hoặc kéo rồi trả chính xác về vị trí/kích thước/góc ban đầu không tạo mục Hoàn tác, không xóa Làm lại và không làm mất mục cũ ở giới hạn 40. Mỗi thao tác kéo thực sự đổi hình học đi qua đường sửa layer hiện có, thêm một mục Hoàn tác và xóa nhánh Làm lại khi commit; layer khóa vẫn không sửa được. Quy tắc này chỉ đặc tả một thao tác con trỏ thông thường; không thay đổi chính sách pointercancel, phím tắt, đường lưu hoặc ràng buộc vùng in.

**Lịch sử theo bản nguồn của sản phẩm (30/12/2026).** Khi Editor thực sự nhận bản nguồn cùng ID có revision khác trong lúc bản nháp không còn chỉnh sửa chưa lưu, hoặc người dùng chủ động chọn “Tải bản mới” để bỏ bản nháp sau cảnh báo, xóa cả Hoàn tác và Làm lại của bản nguồn cũ. Không cho khôi phục snapshot toàn sản phẩm cũ rồi đóng dấu revision mới. Bản nháp đang sửa và lịch sử vẫn được giữ khi chỉ hiện cảnh báo; lịch sử sửa cục bộ vẫn hữu ích sau một lần Lưu thành công của chính Editor, kể cả khi prop bản đã lưu đến trong lúc chờ refresh hoàn tất, hoặc App đọc lại cùng revision sau callback. Sửa mới sau khi nhận bản nguồn tạo lịch sử mới như trước. Không đổi đường lưu, luật dirty, API, chính sách con trỏ hay xác thực revision trên server; chỉ áp dụng khi Editor đã nhận và chấp nhận bản nguồn, không bảo đảm trước mọi thay đổi đồng thời chưa quan sát.

**Hoàn tác nhanh khi xóa layer (31/12/2026).** Thông báo hoàn tác trong 7 giây chỉ được khôi phục lớp đã xóa vào đúng sản phẩm và danh sách layer của vùng in vật lý ban đầu, và chỉ khi ID đó chưa có trong danh sách. Đổi sang vùng in khác, chấp nhận bản nguồn mới (kể cả Tải bản mới), hoặc thực sự Hoàn tác/Làm lại bằng lịch sử sẽ bỏ thông báo cũ. Chuyển góc trước/sau của cùng vùng in quanh thân, cảnh báo nguồn chưa được chấp nhận và Lưu của chính Editor vẫn giữ khả năng hoàn tác nhanh đúng vùng. Thao tác hoàn tác nhanh hợp lệ giữ vị trí lớp trong thứ tự và thêm đúng một mục lịch sử như trước; không đổi bộ ghép ảnh, xuất file, server hoặc Shopify.

**Focus bàn phím phía dưới thanh trên của Editor (31/12/2026).** Khi ở chế độ Editor bình thường có thanh trên cố định cao 56px, vùng cuộn dành khoảng trên 64px để Tab/Shift+Tab làm lộ điều khiển nhận focus, có thêm khoảng trống cho viền focus. Không đổi thứ tự bàn phím, thanh trên, cuộn bằng chuột, vùng in, bản nháp, lưu hay hộp thoại; không áp dụng khi ở danh sách hoặc chế độ Focus. Tham khảo khái niệm nội dung sticky che focus và scroll padding của [W3C WCAG](https://github.com/w3c/wcag/blob/d319a6c62f7fd585e4bbbf549f07a15bdeadcd71/understanding/22/focus-not-obscured-minimum.html) ([W3C Document License](https://github.com/w3c/wcag/blob/d319a6c62f7fd585e4bbbf549f07a15bdeadcd71/LICENSE.md)), không sao chép mã và không tuyên bố đạt toàn bộ WCAG hoặc native.

**Tay nắm vùng in và đường chỉnh bằng bàn phím (31/12/2026).** Tám tay nắm đổi cỡ và một tay nắm xoay là điểm kéo con trỏ, không phải nút nhận Tab hay kích hoạt Enter/Space; giữ nguyên hit, hình học kéo, bắt con trỏ, Shift, khóa và lịch sử hiện có. Khi chọn lớp không khóa, Thuộc tính chỉ rõ dùng Rộng, Cao và Góc xoay để chỉnh bằng bàn phím; phím tắt lớp trên danh sách vẫn giữ nguyên. Chỉnh số không được mô tả là tương đương mọi cách neo cạnh/góc khi kéo. Kiểm tra App thật bằng Chromium/Linux, không tuyên bố đạt toàn bộ WCAG, native hoặc hỗ trợ mọi trình đọc màn hình.

**Hit target tay nắm phía trên (01/01/2027).** Đường nối trang trí của tay nắm xoay vẫn hiện đúng màu, kích thước và vị trí nhưng không nhận hit con trỏ; điểm giữa tay nắm phía trên không bị đường nối che. Kéo thật tại điểm giữa phía trên dùng đúng cơ chế đổi cỡ hiện có, không vô tình gọi xoay. Không đổi hit trực tiếp của nút xoay, hình học/Shift, bắt con trỏ, khóa, lịch sử hay đường chỉnh bàn phím. Kiểm tra Chromium/Linux với hai kích thước tổng hợp và bản đồ điểm ở lớp đã xoay; không tuyên bố mọi góc kéo, trình duyệt hoặc native.

**Lịch sử Góc xoay trong Thuộc tính (31/12/2026).** Điều khiển góc xoay riêng ghi một mục Hoàn tác cho mỗi lần chỉnh thực sự bằng bàn phím, hoặc ở lần thay đổi được chấp nhận đầu tiên của mỗi thao tác kéo thanh trượt con trỏ. Các giá trị tiếp theo trong cùng thao tác con trỏ cập nhật hình học mà không thêm mục; kết thúc/huỷ, mất bắt con trỏ, blur, bàn phím hoặc đổi lớp/vùng in/chủ bản nháp kết thúc phiên cũ. Sửa mới có lịch sử sẽ xóa Làm lại cũ; giá trị không đổi (kể cả hai cách biểu diễn ±180° cùng hướng) không tạo mục. Không cam kết tự hoàn tác cả giao dịch đã thật sự thay đổi rồi kéo trở lại; không đổi thanh trượt khác, hình học canvas, khóa, dữ liệu lưu, API hoặc native.

**Quay lại từ Editor (31/12/2026).** Mũi tên Quay lại danh sách sản phẩm đi thẳng khi bản nháp sạch. Khi có thay đổi chưa lưu, hộp thoại riêng ưu tiên Tiếp tục chỉnh sửa; Escape hoặc Tiếp tục chỉnh sửa giữ nguyên bản nháp, vùng in, lớp được chọn và lịch sử, đưa focus về mũi tên. Chỉ Bỏ thay đổi mới quay về danh sách và mở lại dữ liệu đã lưu; không tự lưu. Khi thao tác Lưu sản phẩm còn đang chờ, mũi tên bị vô hiệu hóa, không hủy việc lưu. Hộp thoại giữ focus và chặn phím sửa phía sau; không đổi thanh điều hướng, browser Back, đóng cửa sổ, API hoặc cơ chế lưu. Tham khảo khái niệm focus/Escape của [W3C APG Modal Dialog](https://github.com/w3c/aria-practices/blob/cd214bd34a458293874367971d546c7c08c0e5d7/content/patterns/dialog-modal/dialog-modal-pattern.html) ([W3C Software and Document License](https://github.com/w3c/aria-practices/blob/cd214bd34a458293874367971d546c7c08c0e5d7/LICENSE.md)), không sao chép mã.

**Chỉnh giá nhiều sản phẩm (31/12/2026).** Modal danh sách Sản phẩm bắt đầu với ô giá trống; xóa giá đã nhập không biến thành lệnh đặt giá 0. Preview và áp dụng dùng cùng kế hoạch. Cộng/tăng phần trăm bằng 0 giữ nguyên giá, kể cả giá dưới một cent; với lượng khác 0, chỉ variant bật có giá thực sự đổi sau cách làm tròn hiện có mới trở thành giá ghi đè. Sản phẩm không đổi hoặc catalog không có variant bật không phát sinh lưu, revision hay refresh khi cả đợt không đổi. Đặt giá cùng số vẫn là thao tác chủ động cho sản phẩm có đích hợp lệ; đặt 0 cho nháp và từ chối giá đã làm tròn không dương của Sẵn sàng/Đồng bộ theo luật cũ. Thống kê bỏ qua tách khỏi số thử lưu và lỗi từng sản phẩm; không ảnh hưởng các mục hợp lệ còn lại. Không đổi chỉnh giá bên trong Editor, validate, tiền tệ, API hay cửa hàng.

**Tải artwork khi đang chỉnh sửa (31/12/2026).** Sau khi cả ảnh và design đã được lưu vào thư viện, kết quả tải được xử lý lần lượt trên bản nháp thực sự đang mở. Với sản phẩm catalog hợp lệ có danh sách layer, nếu tại lúc xử lý kết quả vẫn là cùng sản phẩm, vùng in vật lý, biến thể và bản nguồn đã chấp nhận, thêm lớp vào cuối danh sách hiện tại, giữ các lớp người dùng vừa thêm và thứ tự hoàn tất; mỗi lớp thêm thành công có một mục Hoàn tác chứa bản nháp ngay trước đó. Nếu đích đang chỉnh sửa không còn tương thích hoặc đã chấp nhận bản nguồn khác, giữ artwork đã lưu trong thư viện và báo chưa đặt vào vùng in, không tự sửa bản nháp. Cảnh báo nguồn chưa chấp nhận, đổi góc của cùng vùng wrap và Lưu của chính Editor không tự đổi quyền sở hữu. Chỉ kiểm tra đích tương thích tại lúc xử lý kết quả, không bổ sung chính sách hủy khi đổi đi rồi quay lại; đường ghi ảnh đơn của sản phẩm legacy không đổi. Lỗi tải giữ thông báo hiện có; không đổi API, bộ ghép ảnh hoặc xuất file, không bảo đảm mọi tình huống đồng thời hoặc native. Tham khảo khái niệm snapshot khi xử lý bất đồng bộ của [React State as a Snapshot](https://github.com/reactjs/react.dev/blob/3d9862bce9612a3aefb110d6e1f623e907e8bce2/src/content/learn/state-as-a-snapshot.md#L253-L255) (CC BY 4.0, chỉ tham khảo khái niệm, không sao chép mã).

**Hiệu chỉnh tọa độ vùng in của Product Type (30/12/2026).** Bốn trường phần trăm Trái/Trên/Phải/Dưới trong “Tọa độ nâng cao” chỉ chỉnh cạnh được nhập, không tự dời ba cạnh còn lại. Mỗi cạnh bị giới hạn trong ảnh mẫu và không vượt qua cạnh đối diện; khung bình thường giữ khoảng tối thiểu 5% như công cụ kéo. Vùng chữ nhật đã hợp lệ hẹp hơn 5% (catalog chấp nhận từ 2%) giữ khoảng hiện có hoặc được nới, không tự phình khi chỉnh trục kia. Với tứ giác đã hiệu chỉnh hẹp dưới 2%, chỉ chuyển thành chữ nhật nếu người dùng chủ động nới đúng chiều tới vùng hợp lệ; không xóa tứ giác khi nhập không thay đổi hoặc không đủ điều kiện. Trường số hiển thị lại giá trị chuẩn sau commit, kể cả khi không phát sinh sửa bản nháp. Đây là quy tắc hiệu chỉnh template, không thay đổi giới hạn kéo artwork, renderer hoặc API.

**Chỉnh giá biến thể hàng loạt (30/12/2026).** Chưa nhập số tiền/phần trăm thì không hiển thị khoảng giá giả định. Với “Cộng tiền” và “Tăng %”, chỉ áp dụng cho biến thể đang bật có giá thực sự đổi sau phép tính hiện có; giá không đổi không trở thành ghi đè giá mẫu, không tạo thay đổi bản nháp/lịch sử nếu toàn bộ giữ nguyên. Delta bằng 0 luôn giữ nguyên giá hiện có, kể cả giá có độ chính xác nhỏ hơn một cent. Nút áp dụng ghi số biến thể thực sự bị tác động; nếu không có thay đổi, nút tắt và giải thích lý do. Chế độ “Đặt giá” vẫn là lựa chọn chủ động ghi đè giá cho mọi biến thể đang bật, kể cả đặt bằng giá cũ; giữ quy tắc làm tròn, mức giá 0 của bản nháp và giới hạn sẵn có của catalog.

### 5.3.1 Catalog phiên bản đầu

| Nhóm sản phẩm | Editor/preview | Vùng in cần cấu hình theo sản phẩm thực | Yêu cầu bề mặt |
| --- | --- | --- | --- |
| Áo thun | Mặt in phẳng liên kết ảnh mockup 2D trước/sau | Mặt trước/sau; tay áo chỉ mở nếu template trong app đã cấu hình vùng tương ứng | Form áo, thớ vải, nếp gấp và ánh sáng tác động lên artwork |
| Sweatshirt | Mặt in phẳng liên kết ảnh mockup 2D trước/sau | Mặt trước/sau; loại trừ bo cổ, bo tay, bo gấu theo template | Profile vải và nếp gấp riêng, không chỉ đổi tên model áo thun |
| Hoodie | Mặt in phẳng liên kết ảnh mockup 2D trước/sau | Mặt trước/sau; vùng quanh túi, dây và khóa tùy mẫu | Mũ, dây và túi ảnh hưởng hình học/che khuất; không tự giả định được in xuyên túi hoặc khóa |
| Cốc | Mặt in trải phẳng liên kết ảnh mockup 2D trước/sau | Vùng in quanh thân theo template; khoảng tránh quai/mép cốc | Artwork uốn theo thân cốc và chịu phản xạ vật liệu; không áp texture/nếp nhăn vải |
| Tote | Mặt in phẳng liên kết ảnh mockup 2D trước/sau | Một/hai mặt theo template; giới hạn đường may và chỗ gắn quai | Thớ vải, độ cong/nếp gấp và vùng quai che khuất |
| Poster | Editor và preview 2D | Kích thước giấy, trim, safe area và bleed theo thông số in | Giữ tỉ lệ và độ sắc nét; mockup khung/tường 2D là lựa chọn thêm |

Danh sách nhóm đã chốt; mẫu sản phẩm, kích thước, vật liệu và màu được cấu hình trong app. Mỗi mẫu được kích hoạt cần có vùng thiết kế đã cấu hình, profile bề mặt và asset preview được kiểm tra. Không cần catalog của nhà in. Không cam kết mọi kiểu dáng thuộc sáu nhóm đều phù hợp với một model chung.

Quyết định ngày 13/09/2026: chuyển toàn bộ preview sang ảnh 2D với vùng in đã hiệu chỉnh, biến dạng và sắc độ bề mặt. Bộ model Blender được giữ làm tài nguyên lịch sử, không còn là preview hoặc media listing. Không cần Blender trong luồng sử dụng sản phẩm.

Đề xuất có nút “Áp dụng design sang sản phẩm khác”: tái sử dụng artwork và đề xuất placement theo vùng đích, giữ tỉ lệ, yêu cầu duyệt trước khi đăng. Không sao chép nguyên tọa độ giữa áo, cốc và poster. Với poster cần tràn nền, bố cục nằm trong canvas xuất có bleed đã định nghĩa; text/nội dung quan trọng vẫn ở safe area, không mở quyền vượt biên tùy ý.

### 5.4 Mockup Studio

- Mockup sản phẩm tiêu chuẩn và mockup lifestyle có người là hai chế độ riêng.
- Đã chốt: mockup người mẫu là ảnh 2D, có thể upload ảnh hoặc tạo ảnh bằng AI. Editor sản phẩm cũng dùng 2D, với template ảnh cố định cho từng mặt.
- Nút “Tạo mockup có người” cho chọn bối cảnh, kiểu người mẫu, tư thế và tỉ lệ khung ảnh.
- Artwork phải biến dạng theo độ cong và nếp gấp lớn; vùng sáng/tối và texture vải phải tác động hợp lý lên hình in. Tay, tóc, dây áo hoặc phần vải ở phía trước phải che hình in đúng thứ tự.
- Profile hiển thị gồm texture, độ che phủ, độ bóng và mức ảnh hưởng của nếp nhăn, được cấu hình theo vật liệu trong app. Không dùng một phép Multiply duy nhất cho mọi màu áo/bề mặt. Không yêu cầu chọn kỹ thuật sản xuất để tạo preview.
- AI có thể tạo ảnh người mẫu/bối cảnh. Ảnh mới phải có template bề mặt được thiết lập và kiểm tra trước khi ghép artwork chính xác; không giả định mọi ảnh AI có sẵn thông tin hình học đáng tin cậy.
- Nếu AI chỉnh trực tiếp ảnh có artwork, phải đối chiếu chữ, bố cục, màu và vị trí trước khi duyệt. Không dùng AI redraw làm cơ chế duy nhất để giữ nguyên design.
- Mockup gắn với đúng design version, product variant và print placement. Artwork phẳng và ảnh mockup được lưu riêng.
- Batch mockup và bộ người mẫu nhất quán là phần mở rộng sau khi kiểm chứng chất lượng bản đơn.

### 5.4.1 Editor sản phẩm và mockup người mẫu

Editor sản phẩm và mockup tiêu chuẩn dùng cùng bộ kết xuất 2D. Artwork được đặt vào canvas in phẳng đúng tỷ lệ, sau đó ánh xạ vào vùng in của ảnh. Template vải giữ nếp và texture; cốc dùng độ cong và phản xạ. Mockup người mẫu upload riêng vẫn cần người dùng thiết lập vùng in và vùng che.

Luồng đề xuất: upload design → căn chỉnh trong vùng hợp lệ trên sản phẩm → chọn/tạo ảnh người mẫu 2D → ghép design theo bề mặt áo và vùng che → duyệt → xuất ảnh listing. Dựng người mẫu 3D không thuộc luồng này.

| Cách | Khả năng | Đánh đổi |
| --- | --- | --- |
| Ghép bề mặt trên ảnh 2D, được chọn cho mọi sản phẩm | Ảnh sản phẩm/người mẫu thật hoặc AI đã duyệt; surface warp, displacement, lớp ánh sáng và occlusion giúp artwork bám vải | Đầu ra là ảnh 2D; chất lượng mapping mỗi ảnh cần được kiểm tra |
| Sản phẩm 3D, đã loại khỏi hướng triển khai | Xoay/zoom, thay ánh sáng; artwork gắn vào UV bề mặt, PBR cho chất liệu | Cần model, UV và material đúng sản phẩm; chất lượng asset quyết định độ thật |
| 3D có cloth simulation, ngoài phạm vi | Nếp vải thay đổi khi có chuyển động/tương tác | Phức tạp về mesh, va chạm, tính toán và kiểm chứng; chưa có yêu cầu chuyển động từ người dùng |

Phương pháp ghép thường gọi là 2.5D vẫn tạo đầu ra ảnh 2D; thuật ngữ này chỉ mô tả cách uốn artwork và tái hiện bề mặt bên trong renderer. Yêu cầu về chất liệu/nếp nhăn vẫn bắt buộc cho mockup và editor sản phẩm. Cần phân biệt việc render trên bề mặt có nếp nhăn sẵn với mô phỏng động lực học tạo nếp nhăn mới; chưa đưa cloth simulation vào phạm vi phiên bản đầu.

Template 2.5D cần: ảnh nền, ánh xạ từ mặt in phẳng sang bề mặt trong ảnh, garment mask, occlusion mask, displacement/warp data, lớp ánh sáng/texture và profile in. Không tạo displacement trực tiếp từ ảnh màu mà bỏ qua ảnh hưởng màu sắc/ánh sáng. Với nếp gấp sâu và vùng bị che, cần mapping và mask phù hợp, displacement đơn lẻ không đủ.

Luồng xuất gồm hai nhánh từ cùng artwork và placement: artwork phẳng ở kích thước được cấu hình trong app; mockup được warp và phủ hiệu ứng bề mặt. Không đưa nếp nhăn, bóng đổ hoặc texture áo vào artwork phẳng.

Chất lượng preview được đối chiếu với bộ ảnh/model tham chiếu đã duyệt. Nghiệm thu hiện tại là chất lượng trực quan, độ trung thực của artwork và tính nhất quán placement; không bao gồm dự đoán hoặc kiểm chứng kết quả sản xuất thực tế.

### 5.5 Prompt Templates

- Template riêng cho ý tưởng, design, chỉnh sửa, mockup và listing.
- Biến có kiểu và giá trị mặc định, ví dụ `{niche}`, `{product}`, `{style}`, `{language}`.
- Lưu phiên bản, provider/capability tương thích, ảnh tham chiếu và ví dụ đầu ra được duyệt.
- Preview prompt đã điền trước khi chạy; thiếu biến bắt buộc thì báo ngay.
- Ghi nhận template nào tạo ra design nào để đo hiệu quả theo thời gian.

### 5.6 Listings và đồng bộ

- Một product nội bộ ánh xạ tới nhiều listing Shopify; mỗi store có thể khác title, description, tags, media, giá và collection.
- Nút “Đồng bộ lên store” mở bảng chọn store, preview thay đổi và kết quả từng store.
- Tách lưu draft, cập nhật listing và publish. Retry không tạo thêm sản phẩm trùng.
- Nếu store đã được sửa bên ngoài, hiển thị xung đột để chọn giá trị phù hợp; không ghi đè im lặng.
- Một store lỗi không làm mất kết quả ở store đã thành công. Lưu remote ID ngay khi nhận được.
- App trực tiếp tạo/cập nhật listing Shopify từ catalog nội bộ; không phụ thuộc đồng bộ nhà in.

### 5.7 Orders

- Inbox đơn đa store, lọc theo store, ngày, trạng thái thanh toán và trạng thái đơn lấy từ Shopify.
- Hiển thị trạng thái fulfillment/tracking đã có trên Shopify như dữ liệu chỉ đọc; không điều phối hoặc ghi thay đổi fulfillment.
- Hiển thị thông tin đơn, biến thể, design version và dữ liệu customize/ảnh upload của từng dòng hàng.
- Trạng thái xử lý nội dung riêng: chưa xem, cần kiểm tra, đã kiểm tra; không diễn giải thành trạng thái sản xuất.
- Hàng chờ ngoại lệ: thiếu file, ảnh thấp chất lượng, render lỗi hoặc dữ liệu customize không hợp lệ.
- Xem/tải artwork, preview, ảnh khách upload và nội dung cá nhân hóa theo đơn.
- Webhook chống xử lý trùng, có đối soát lại; retry không nhân bản order, snapshot hoặc render job.

### 5.8 Customize trên storefront

- Đã chốt: khách chỉ nhập text/upload ảnh vào các vị trí định sẵn. Không có thao tác kéo, resize hoặc rotate artwork trên storefront.
- Seller tạo template trên desktop: chọn slot text/ảnh, đặt vị trí, kích thước, góc xoay và thứ tự layer; slot luôn nằm trong vùng thiết kế hợp lệ. Seller có quyền chỉnh bố cục, khách chỉ có quyền thay nội dung slot.
- Mỗi slot có định danh ổn định, nhãn hiển thị, hướng dẫn và trạng thái bắt buộc/tùy chọn. Template có thể có nhiều slot, tùy cấu hình sản phẩm.
- Slot text có font, màu, căn lề, cỡ chữ, số dòng và giới hạn ký tự do seller đặt. Đề xuất mặc định giữ style cố định; nếu text vượt khung thì báo lỗi để khách sửa, không cắt mất nội dung hoặc tự di chuyển slot. Có thể bổ sung tùy chọn tự giảm cỡ chữ trong khoảng seller cho phép sau khi chốt UX.
- Slot ảnh có khung/mask, quy tắc fit, định dạng/kích thước file cho phép và yêu cầu chất lượng do seller đặt. Đề xuất mặc định fit toàn ảnh và giữ tỉ lệ; nếu seller chọn fill/crop giữa thì preview phải hiển thị đúng phần bị cắt. Không mặc định thêm công cụ crop thủ công cho khách.
- Khách nhập nội dung trong form Shopify bằng storefront extension/widget; preview cập nhật tại đúng slot. Cho phép thay/xóa ảnh hoặc sửa text trước khi thêm giỏ hàng.
- Trường bắt buộc chưa hợp lệ, upload chưa xong hoặc xử lý ảnh lỗi thì chặn thêm giỏ hàng với thông báo cụ thể. Lỗi preview có nút thử lại, không âm thầm dùng bản preview cũ cho nội dung mới.
- Preview và artwork xuất dùng cùng template version, font, bố cục và quy tắc fit/crop; server render từ template và dữ liệu, không dùng screenshot trình duyệt làm artwork.
- Backend nhận slot ID và nội dung của khách, lấy hình học/style từ template đã phát hành; không tin tọa độ/kích thước/góc xoay do client gửi. Kiểm tra lại slot, quyền truy cập file và dữ liệu trước khi lưu snapshot. Hiệu ứng chất liệu chỉ thuộc preview, không được bake vào artwork phẳng.
- Order giữ snapshot bất biến của template version, text, ảnh và vị trí; sửa template sau đó không đổi đơn cũ.
- File upload nằm trong object storage với quyền truy cập có giới hạn. Giỏ hàng/đơn chứa định danh tham chiếu, không chỉ chứa link tạm sẽ hết hạn.
- Khách vẫn upload và đặt hàng khi desktop offline. Job cần agent local sẽ chờ máy online; không được hiển thị là đang chạy cloud.

## 6. Kiến trúc AI

Hai đường tích hợp dùng chung ngữ cảnh sản phẩm nhưng có cơ chế xác thực, capability và giới hạn riêng:

| Đường | Mục đích | Yêu cầu |
| --- | --- | --- |
| API provider | Claude chat; API sinh ảnh; job có thể chạy ở backend nếu được cấp credential | Người dùng nhập key, kiểm tra kết nối, theo dõi usage và ngân sách |
| ACP client | Kết nối Codex và Claude Agent qua adapter | Quản lý tiến trình/session, stream sự kiện, approval, hủy và nhận artifact |

ACP hiện liệt kê Claude Agent qua Zed SDK adapter và Codex CLI qua ACP adapter. Đây là bằng chứng có đường tích hợp, chưa chứng minh mọi tool và artifact của hai agent được expose giống nhau. [ACP agents](https://agentclientprotocol.com/get-started/agents)

Codex có tài liệu sinh ảnh tích hợp và đường API cho sinh ảnh lập trình. Phải thử riêng luồng prompt → ảnh → nhận file → lưu design qua adapter trên cả hai hệ điều hành trước khi cam kết tính năng. Không gộp quota Codex với ngân sách API. [Codex image generation](https://learn.chatgpt.com/docs/image-generation)

Codex App Server là lựa chọn cần đánh giá nếu ACP thiếu capability; tài liệu mô tả history, auth, approvals và streamed events. Không mặc định chuyển sang WebSocket production vì tài liệu đánh dấu transport này experimental/unsupported. [Codex App Server](https://learn.chatgpt.com/docs/app-server)

Claude API dùng Messages API cho hội thoại. Chat qua API và Claude Agent qua ACP là hai lựa chọn, không tự dùng chung credential hoặc quota. [Claude API](https://platform.claude.com/docs/en/api/overview)

App cần bảng capability thực tế: chat, image input, image output, edit image, tools, resume và cancel. Provider thiếu capability thì nút tương ứng bị vô hiệu hóa với lý do cụ thể. Đổi provider gửi bản tóm tắt context phù hợp, không giả định chuyển nguyên session được.

## 7. Tech stack đề xuất, chưa chốt

| Thành phần | Đề xuất | Lý do và điều cần thử |
| --- | --- | --- |
| Desktop | Electron + React + TypeScript | Electron đóng gói Chromium và Node.js, hỗ trợ macOS/Windows; thuận lợi cho canvas và tiến trình agent. Chấp nhận footprint lớn hơn để giảm khác biệt runtime. [Electron](https://www.electronjs.org/docs/latest/) |
| Phương án thay thế | Tauri 2 + React + TypeScript + Rust | Đáng cân nhắc nếu ưu tiên bộ cài/tài nguyên. Dùng WKWebView trên macOS và WebView2 trên Windows nên cần thử tính nhất quán canvas, font và sidecar. [Tauri process model](https://v2.tauri.app/concept/process-model/) |
| Canvas | Konva/react-konva, scene schema do app quản lý | Có React binding cho canvas tương tác; cần prototype text, crop, scale và export thực tế. [React Konva](https://konvajs.org/docs/react/index.html) |
| Render mockup 2.5D | PixiJS/WebGL với mesh warp, mask và shader phù hợp | Filters và blend modes là công cụ nền; renderer bám bề mặt và bộ template vẫn phải tự thiết kế/kiểm chứng. [PixiJS filters](https://pixijs.com/8.x/guides/components/filters) |
| Preview sản phẩm và mockup 2D | Canvas 2D với template ảnh, vùng in, ánh xạ bề mặt và sắc độ | Artwork gốc giữ nguyên; nếp vải là xấp xỉ từ ảnh nền, không phải mô phỏng vật lý động. Backend Sharp chuẩn hóa WebP trước upload Shopify. |
| Local data | SQLite cho metadata và job journal; filesystem cho asset | Làm việc với thư viện local; không nhét ảnh lớn vào database |
| Agent runtime | Tiến trình riêng, adapter ACP; adapter trực tiếp khi cần | Không để việc sinh ảnh hoặc agent làm treo UI |
| Backend | TypeScript service; object storage; database quan hệ | Nhận webhook, phục vụ customize và lưu snapshot đơn của cá nhân |
| Điều phối cloud | Có thể dùng Cloudflare Workers + Workflows và object storage | Workflows hỗ trợ durable multi-step jobs. Render nặng/CLI dài cần worker hoặc container riêng, chưa chọn runtime trước benchmark. [Cloudflare Workflows](https://developers.cloudflare.com/workflows/) |
| Shopify | GraphQL Admin API, webhook và storefront extension | API version được pin khi triển khai; auth và scope theo loại phân phối |

Không chọn stack chỉ vì mới. Quyết định Electron/Tauri dựa trên prototype cùng một design có text, ảnh lớn, export file in, render bề mặt và chạy agent trên hai OS. Chuẩn hóa placement độc lập với Konva/PixiJS/Three.js để composer, preview và export không tự giữ ba bộ tọa độ khác nhau. Mockup người mẫu luôn xuất ảnh 2D. Preview tiêu chuẩn và ảnh xuất dùng chung bộ kết xuất 2D; mockup người mẫu có mapping riêng theo ảnh. Không nạp model 3D trong runtime.

Backend là nguồn sự thật cho order và snapshot customize. Shopify là nguồn sự thật của thanh toán và dữ liệu đơn gốc. Local database là cache và nơi chứa draft chưa đồng bộ. Mỗi bên có revision riêng để phát hiện xung đột.

## 8. Mô hình dữ liệu cốt lõi

Workspace, StoreConnection, AIConnection, BrandProfile, Design, DesignVersion, Asset, PromptTemplateVersion, ProductBlueprint, ProductVariant, PrintPlacement, ProductDraft, StoreListing, Mockup, CustomizationTemplateVersion, CustomizationSnapshot, Order, OrderLine, RenderJob và SyncJob.

Bổ sung cho bề mặt/ràng buộc: PrintAreaDefinitionVersion, MockupTemplateVersion, SurfaceMapping và SurfaceAppearanceProfile. Mockup ghi phiên bản mapping/material; print area ghi kích thước, phần cấm và quy tắc containment. Các tên miền dữ liệu PrintArea/PrintPlacement chỉ mô tả vùng đặt artwork, không tạo phụ thuộc hệ thống sản xuất. Sản phẩm tương tự không mặc định dùng chung mapping nếu form/size khác nhau.

Các ràng buộc: order line tham chiếu snapshot cố định; listing tham chiếu product/design version; job ghi idempotency key và remote ID; credentials tách khỏi nội dung AI và asset metadata.

## 9. Phân kỳ đề xuất

### M0: Kiểm chứng những rủi ro quyết định kiến trúc

- Chat Claude/Codex qua đường API/ACP đã chọn; sinh ảnh Codex và lấy artifact trên macOS/Windows.
- Xuất cùng một design có text và transparency trên hai OS đúng kích thước dự kiến.
- Prototype ràng buộc kéo/resize/rotate và preview bám nếp vải trên một sản phẩm; nghiệm thu bằng chữ, lưới và hình tròn qua vùng phẳng, nếp gấp và vùng bị che. Đo tương tác trên GPU tích hợp và màn hình HiDPI trước khi đặt mục tiêu hiệu năng.
- Bổ sung mẫu cốc để kiểm chứng mặt in trải phẳng → thân cong và giới hạn gần quai; mẫu poster 2D để kiểm chứng tỉ lệ, kích thước xuất, safe area và bleed. Ba mẫu M0 là đại diện kiểm chứng kỹ thuật, không thu hẹp sáu nhóm sản phẩm của M1.
- Từ cùng artwork/placement tạo một mockup người mẫu 2D, đối chiếu kích thước tương đối, vị trí và nội dung hình in. Ảnh có mapping chưa đạt không được đánh dấu sẵn sàng xuất listing.
- Kết nối hai Shopify development store và tạo/cập nhật cùng một product mà retry không nhân bản.
- Một sản phẩm customize với text và ảnh ở slot định sẵn, từ nhập nội dung tới order snapshot và artwork khi desktop tắt; kiểm tra cả text tràn khung, ảnh sai tỉ lệ và trường bắt buộc bị thiếu.

### M1: Luồng tạo và bán hoàn chỉnh

Kết nối nhiều store cho một người dùng; library/versioning; AI; template; composer với ràng buộc cứng; preview và mockup có chất liệu/nếp nhăn trên bộ template sản phẩm được chọn; lifestyle có duyệt; draft/publish/sync; inbox đơn Shopify; customize bằng các slot text/ảnh định sẵn; lưu/tải artwork và dữ liệu customize. Số slot được cấu hình trong template, giới hạn kỹ thuật xác định sau prototype.

M1 bao gồm đủ áo thun, sweatshirt, hoodie, cốc, tote và poster. Đề xuất bắt đầu mỗi nhóm bằng một mẫu nội bộ có thông số được cấu hình, rồi mở rộng màu/size trong app. Tất cả nhóm có preview 2D và ảnh WebP xuất từ mockup đã duyệt. Số mẫu và vùng thiết kế bổ sung được chốt theo nhu cầu sử dụng, không phụ thuộc nhà in.

### M2: Tăng năng suất

Batch design/listing/mockup, preset thương hiệu, nhiều loại customize, thêm template bề mặt, báo cáo usage/chi phí AI và cải thiện tìm kiếm thư viện. Không đưa phân quyền đội ngũ vào kế hoạch cá nhân.

Chưa ước lượng thời gian trước khi chốt mức chi tiết editor/customize, OS/CPU mục tiêu và kết quả M0.

## 10. Tiêu chí nghiệm thu đề xuất

- Build đã ký/cài được trên ma trận OS được chốt; mở lại app khôi phục draft và job journal. Hiện chưa có build để kiểm.
- Chat và sinh ảnh có kết quả thực, cancel/resume hoặc thông báo giới hạn rõ, không chỉ nhận event giả lập.
- Artwork xuất đúng kích thước pixel, transparency và placement đã cấu hình; đối chiếu bằng file xuất thực và template trong app.
- Không tạo trạng thái artwork vượt vùng bằng drag, resize, rotate, nhập số, thao tác nhóm, paste hoặc AI. Kiểm tra cả vùng bất quy tắc và phần cấm; che bằng mask nhưng dữ liệu vẫn vượt vùng là fail.
- Artwork bám độ cong/nếp nhăn ở mockup, có ánh sáng và texture phù hợp; vùng tay/tóc che được xử lý đúng. Chữ không bị AI đổi nội dung, không trượt khỏi placement khi đổi preview và không xuất hiện ở vùng bị che.
- Cùng một placement phải ánh xạ nhất quán giữa mặt thiết kế phẳng và từng mockup template; kiểm tra bằng mẫu lưới có mốc chuẩn. Artwork phẳng không có bóng đổ, nếp nhăn hoặc texture áo.
- Đủ sáu nhóm sản phẩm có ít nhất mẫu đã chốt được kiểm tra upload, ràng buộc vùng, preview và file xuất. Hoodie kiểm tra túi/dây/mũ; tote kiểm tra quai; cốc kiểm tra vùng gần quai và thân cong; poster kiểm tra tỉ lệ/kích thước/bleed trên editor 2D.
- Lỗi ở một trong hai store có thể retry mà không tạo listing trùng; thay đổi bên ngoài được phát hiện.
- Chất lượng mockup được duyệt trên artwork có chữ nhỏ, hình đối xứng và màu đặc trưng; không chấp nhận lỗi chỉ vì ảnh trông đẹp.
- Đơn customize giữ nguyên snapshot sau khi sửa template; hai dòng hàng cùng SKU với customize khác nhau không bị trộn.
- Khách chỉ thay nội dung slot; sửa request để thay vị trí/kích thước/góc xoay không làm đổi bố cục template. Preview và artwork phải khớp nội dung, font và fit/crop đã cấu hình. Thiếu trường bắt buộc hoặc nội dung không vừa khung thì báo lỗi, không cắt bỏ im lặng.
- Nhận webhook trùng không tạo thêm job; ứng dụng phục hồi trạng thái sau mất mạng hoặc bị đóng đột ngột.
- Storefront upload/đặt hàng vẫn hoạt động khi desktop offline; phần việc local chờ đúng trạng thái.
- Không lộ credential trong UI renderer, storefront, log hoặc prompt; người dùng nhìn rõ store đích trước khi ghi.

Đo hiệu quả bằng thời gian từ design được duyệt tới listing, tỉ lệ đăng thành công, thời gian xử lý đơn customize, số lỗi phải sửa tay và chi phí AI trên design được duyệt. Chưa đặt target số trước khi có baseline.

## 11. Ý tưởng bổ sung đáng brainstorm

- Collection recipe: một brief + style + product preset tạo thành bộ sản phẩm có liên kết, để người vận hành duyệt hàng loạt.
- Brand kit theo store giúp tái sử dụng design nhưng thay nội dung và cách trình bày theo thương hiệu.
- Preflight trước publish: ảnh in, vùng an toàn, mockup đúng variant, SKU và giá.
- Bảng usage và chi phí AI theo job, design hoặc collection khi provider cung cấp dữ liệu; không mở rộng sang tính giá vốn sản xuất.
- Design lineage: từ đơn hàng mở được file, placement, prompt và phiên bản đã bán.
- Review nội dung customize: người dùng đánh dấu đơn cần kiểm tra và xem lại ảnh/text/preview của khách ngay trong app.
- Smart inbox ưu tiên các đơn bị kẹt thay vì chỉ hiển thị danh sách theo ngày.

## 12. Những quyết định còn mở

1. Mẫu/kiểu dáng đầu tiên cho từng nhóm; hoodie có khóa kéo hay chui đầu, cốc hình dáng nào?
2. Size, màu, kích thước artwork xuất và số mẫu trong catalog nội bộ?
3. Quy mô store, design, job đồng thời và đơn/ngày?
4. Với hai đường API và ACP đều cần hỗ trợ, đường nào được ưu tiên mặc định khi cả hai đã kết nối?
5. Có cần xử lý AI khi desktop tắt hoặc đồng bộ giữa các máy cá nhân từ phiên bản đầu?

Đã chốt qua brainstorm: một người dùng cá nhân; tham khảo thao tác upload/căn chỉnh của các nền tảng; artwork không được vượt vùng; preview phải thể hiện đặc tính bề mặt; người mẫu chỉ dùng ảnh 2D; sáu nhóm sản phẩm gồm áo thun, sweatshirt, hoodie, cốc, tote và poster. Toàn bộ sáu nhóm dùng 2D theo quyết định mới nhất; Shopify chỉ nhận ảnh WebP đã kết xuất. Sản xuất nằm ngoài phạm vi hiện tại; catalog và vùng thiết kế độc lập với nhà in. Khách customize bằng text/ảnh ở vị trí định sẵn, không được tự kéo/resize/rotate. Còn mở nguồn asset, mẫu sản phẩm và yêu cầu vận hành AI; các mặc định fit ảnh/xử lý text trong mục 5.8 là đề xuất UX.

Nguồn kỹ thuật được đọc trong ngày ghi ở đầu tài liệu. Chưa chạy proof of concept, chưa kiểm chứng credential/account/provider thực và chưa chốt stack.

### Ràng buộc media Shopify ngày 13/09/2026

Phải có ít nhất một mockup đã duyệt trước đồng bộ. Ảnh được giải mã và mã hóa WebP thực sự, với MIME image/webp, filename .webp và payload ảnh; không đổi đuôi file đơn thuần. Tệp không phải ảnh hợp lệ bị chặn trước khi ghi remote. Giữ checkpoint ảnh để retry không nhân bản. Shopify có thể tối ưu định dạng phân phối trên CDN theo trình duyệt; yêu cầu WebP áp dụng cho file upload từ app. [Shopify media formats](https://shopify.dev/docs/apps/build/product-merchandising/products-and-collections/manage-media).

**Mật độ ước tính của artwork đã đặt (31/12/2026).** Với ảnh PNG/JPEG/WebP từ đường dẫn asset cục bộ hợp lệ và lớp ảnh đang chọn, đang hiện trên vùng in phẳng có kích thước vật lý tường minh (không phải lịch), Editor hiển thị PPI ước tính theo hai chiều rộng/cao từ kích thước nội tại ảnh trình duyệt đã tải và kích thước đặt chưa làm tròn. Phân biệt với DPI xuất đã cấu hình. Không tải ảnh lần nữa, không chặn xuất, không khẳng định độ phân giải tệp gốc hay chất lượng in vật lý. Khi chưa tải, nguồn lỗi, không còn thuộc lựa chọn hiện tại hoặc không đủ điều kiện, hiển thị chưa xác định; lớp chữ không áp dụng PPI ảnh.

### ZIP lịch 13 trang: lưu ý trang không có lớp có nội dung (01/01/2027)
- Sau khi xuất ZIP thành công, nếu trang nào không có lớp ảnh/chữ có nội dung đang bật trong stack đã resolve của màu được chọn, liệt kê tên vai trò/trang theo thứ tự Bìa, Tháng 1…12 trong thông báo thành công hiện có. Giữ nguyên thông báo cũ khi không có trang như vậy. Không quét pixel, không dự đoán mực/in, không coi ảnh có nguồn nhưng trong suốt là trang thiếu lớp.
- Vẫn cho xuất trang trống có chủ ý đầy đủ 13 PNG và manifest; giữ đúng logic font, lỗi nguồn, kích thước/DPI, giới hạn raster/byte, màu và layer, dữ liệu/lịch sử và lưu ý PNG riêng cho mặt/trang đang chọn. Không thay đổi quy trình lưu sản phẩm hay Shopify.

### Hiển thị lưu ý trang lịch ngay trong toast sau xuất ZIP (01/01/2027)
- Khi xuất ZIP có trang không có lớp ảnh/chữ có nội dung đang bật, đưa cùng chi tiết trang đã resolve vào toast thành công hiện có (chỉ một toast), để người dùng vẫn thấy lưu ý khi vùng thông tin bền nằm ngoài khung nhìn. Giữ nguyên thông báo chi tiết bền tại Editor, toast chung khi không có trang như vậy hoặc xuất PNG, thời gian/toàn bộ cơ chế toast cũ, không tự đổi focus/cuộn. Không chặn trang trống có chủ ý, không đổi nội dung ZIP/PNG/manifest/DPI hay luồng lỗi/lưu.

**Lịch sử nội dung lớp chữ trong Thuộc tính (01/01/2027).** Khi chỉnh ô Nội dung của lớp chữ không khóa, lần thay đổi thực sự được Editor chấp nhận đầu tiên trong phiên focus tạo một mục Hoàn tác và xóa Làm lại cũ. Các lần gõ tiếp theo trong cùng phiên, cùng chủ lớp/vùng in vật lý/biến thể/bản nguồn và không có thay đổi bản nháp xen vào, cập nhật nội dung và tên lớp như trước nhưng không tạo mục cho mỗi ký tự. Blur, focus mới, mất hoặc đổi chủ lớp/bản nguồn, khóa lớp và thay đổi bản nháp xen vào tách phiên. Ctrl/⌘Z khi con trỏ đang trong ô vẫn do trình duyệt xử lý; thay đổi nội dung thực sự từ thao tác đó vẫn đi qua cùng đường cập nhật. Không cam kết tự gộp lại giao dịch đã thay đổi rồi quay về nội dung cũ, hay mọi hành vi IME/OS/native; không chỉnh lịch sử trường mô tả/tên sản phẩm, thanh trượt khác, hình học canvas, xuất file hoặc API.

**Mockup thẻ sản phẩm theo vùng in đã chọn (01/01/2027).** Trong lưới Sản phẩm, khi catalog đọc được và vùng in đã chọn tồn tại, dùng góc xem tương thích với vùng đó: ưu tiên mặt trước nếu vùng hỗ trợ mặt trước; mặt sau nếu vùng chỉ hỗ trợ mặt sau. Khi thiếu layout chính thức của vùng in sau, dùng ảnh và placement mặt sau đã lưu; nếu không có ảnh sau, mặt sau phải trống, không lấy nhầm ảnh trước. Placement dự phòng khi chưa có placement sau vẫn theo quy tắc hiện có. Layout chính thức của catalog (kể cả lớp và màu) vẫn quyết định hình in; không chuyển lựa chọn, không sửa mockup renderer, bảng danh sách, luồng tạo mẫu, editor, API hoặc xuất file. Giữ nguyên lỗi/khóa sửa dữ liệu của catalog không đọc được hoặc vùng chọn không tồn tại.

### Giữ ngày nhuận mới ẩn khi toàn bộ ngày cũ đã được ẩn (01/01/2027)
- Khi chuyển Tháng 2 từ một năm hợp lệ có 28 ngày sang năm có 29 ngày, nếu có ít nhất một lớp chữ ngày đã lưu thuộc lịch cũ và tất cả các lớp ngày đó đều được đặt ẩn tường minh, chỉ lớp ngày 29 mới được sinh ra cũng khởi tạo ẩn. Vẫn tạo đúng ngày, chữ, tọa độ và trạng thái khóa; đặt ngày mới theo thứ tự hiện có, không dịch chuyển lớp người dùng.
- Mặc định, trạng thái ẩn/hiện hỗn hợp, thiếu cờ hiện, không có lớp ngày đã lưu, hoặc ngày 29 đã thuộc lịch cũ: giữ cơ chế sinh ngày hiện có. Ngày thường từng bị xóa và được sinh lại vẫn theo quy tắc cũ; không thay đổi tiêu đề/thứ/ảnh, trang khác, cập nhật năm, lịch sử Editor hay cơ chế xuất/lưu. Đây là hành vi model, không khẳng định pixel hoặc chất lượng in.

### Chỉ chấp nhận năm lịch nguyên khi chốt ô nhập (01/01/2027)
- Riêng ô Năm lịch yêu cầu giá trị số nguyên khi chốt: số hữu hạn có phần lẻ không gọi đổi năm, khôi phục giá trị hiện tại của trường như trường hợp trống/không hữu hạn, trước khi giới hạn 1900–9999. Số nguyên kể cả dạng 2028.0 vẫn dùng đường cập nhật và giới hạn hiện có; giá trị không đổi không tạo cập nhật. Không tự cắt phần lẻ để sinh lại nội dung hoặc ghi đè tiêu đề tháng đã chỉnh.
- Không thay đổi các trường số khác (giá, vị trí, kích thước chữ, v.v.), bộ sinh lịch được gọi tường minh, quy tắc giữ ngày nhuận ẩn, lịch sử Editor hoặc xuất/lưu. Phạm vi được kiểm bằng logic của callback nguồn và model tổng hợp, không khẳng định trải nghiệm phím/IME/UI native hay in vật lý.

### Giá biến thể: kiểm tra kết quả số hữu hạn trước khi cập nhật (01/01/2027)
- Riêng bảng biến thể của một sản phẩm, khi chốt giá từng ô: nếu kết quả sau giới hạn không âm và làm tròn không còn hữu hạn, khôi phục giá đã có và không gọi cập nhật. Giá đầu vào hữu hạn chưa đủ, vì phép tính có thể tràn số.
- Phần chỉnh hàng loạt: nếu bất kỳ biến thể đang bật nào tính ra giá không hữu hạn, từ chối toàn bộ kế hoạch xem trước/Áp dụng, không cập nhật một phần. Biến thể tắt vẫn không tham gia. Giữ đúng công thức, làm tròn, ngữ nghĩa đặt giá có chủ ý, giá hữu hạn lớn, không đổi sau tính hoặc mức giảm về 0; không thêm trần giá và không thay đổi chỉnh giá nhiều sản phẩm, validator, lưu/xuất hoặc dữ liệu cửa hàng.

### Phím mũi tên: chỉ ghi lịch sử khi vị trí lớp thật sự đổi (01/01/2027)
- Riêng thao tác dịch lớp bằng phím mũi tên, kể cả Shift: vẫn chặn hành vi mặc định như trước và dùng đúng phép fit hiện có. Nếu kết quả cuối của mọi lớp sau fit có x/y/rộng/cao/góc xoay giống hệt trước đó, không ghi cập nhật/lịch sử; giữ nhánh Redo và trạng thái chưa đổi. Không dùng tọa độ yêu cầu chưa fit hoặc ngưỡng xấp xỉ để bỏ qua thao tác thật.
- Khi dịch vào vùng in, dịch một phần đến giới hạn, hoặc phép fit thật sự thay đổi kích thước/góc, tiếp tục đi đúng đường cập nhật/lịch sử hiện có. Giữ kiểm tra lớp khóa, vùng nhập chữ/số, các biến thể kích thước và vị trí legacy, thao tác kéo/resize/xoay/text/Properties, lưu và xuất. Phạm vi là logic phím mũi tên, không khẳng định kiểm thử bàn phím trình duyệt/native.

### Nhân bản sản phẩm catalog từ danh sách dùng đúng tên đã tạo (02/01/2027)
- Cả danh sách và editor dùng chính kết quả duplicateCatalogProduct cho sản phẩm có catalog, bao gồm tên có hậu tố “ (bản sao)” và giới hạn 240 đơn vị UTF-16 theo quy tắc tên dùng chung. Tên dài được rút gọn theo cụm chữ Unicode như bộ sinh hiện có, không cắt tự ý emoji/dấu và không sửa tên bản gốc.
- Giữ toàn bộ quy tắc bản sao hiện tại về ID/SKU, slot, giá riêng theo cửa hàng, hình in, mô tả/tag, bỏ batch và thông tin đồng bộ/mockup cũ. Không đổi bộ sinh chung, validator, đường lưu, nhân bản legacy hay hành vi editor.

## Tên nhân bản sản phẩm legacy ở ba điểm vào (02/01/2027)
- Nhân bản sản phẩm chưa có catalog từ danh sách, editor hoặc sản phẩm gần đây ở trang Tổng quan dùng cùng tên bản sao giới hạn 240 đơn vị UTF-16 theo quy tắc cụm chữ Unicode đang dùng cho catalog. Giữ nguyên hậu tố “ (bản sao)”, tên ngắn/đúng giới hạn và tên bản gốc; tên dài được rút gọn như catalog.
- Giữ nguyên khác biệt hiện tại giữa các điểm vào về ID, revision, slot, artwork/mặt in, giá, metadata và trạng thái; không đổi quy tắc nhân bản catalog, validator, tên nhân bản design/template, luồng lưu, giao diện hay quyền kết nối.

## Nhận diện artwork mặt sau ở sản phẩm legacy (02/01/2027)
- Với sản phẩm chưa có catalog, giữ nguyên quy tắc có artwork mặt trước. Nếu mặt trước trống, mặt sau chỉ được tính khi loại sản phẩm đã khai báo hỗ trợ góc sau trong profile hiện có và đường dẫn artwork mặt sau là chuỗi không rỗng. Không thêm khả năng in/mô phỏng mặt sau cho profile chỉ có mặt trước hoặc loại không được khai báo. Không coi giá trị sai kiểu là artwork.
- Danh sách/bảng và lệnh chuyển sang Sẵn sàng đơn lẻ/hàng loạt vẫn tuân thủ các kiểm tra mockup được duyệt phù hợp hiện tại, revision/chủ sở hữu, giá, catalog và xử lý lỗi lưu hiện có. Chỉ sửa chẩn đoán “Thiếu artwork” sai cho đúng sản phẩm legacy có ảnh mặt sau, không tự duyệt hay tự đổi trạng thái, không sửa renderer, migration, API hoặc Shopify.

## Thứ tự cập nhật dữ liệu studio (02/01/2027)
- Khi nhiều lần gọi refresh chồng nhau, chỉ kết quả lấy dữ liệu hoặc lỗi không do hủy mới nhất đã thực sự cập nhật màn hình được dùng làm mốc. Phản hồi cũ về sau không ghi đè danh sách hoặc thông báo lỗi mới hơn; lỗi cũ cũng không xuất hiện lại sau lần tải thành công mới hơn.
- Kết quả cũ vẫn có thể hiển thị nếu lần mới hơn còn chờ hoặc bị hủy (`AbortError` được ném từ transport). Giữ nguyên cách kết thúc trạng thái loading của lần phù hợp, đường báo lỗi/thử lại và chờ refresh trong lưu. Không thay đổi API/server, thời gian poll 3 giây, pause khi kéo lớp hoặc các guard revision/bản nháp. Không hứa bảo đảm độ tươi snapshot tại server hay hủy quá trình đọc body.

## Editor interaction — canceled stage gestures

- A stage move, resize or rotation is a transient interaction until its ordinary release. A cancel of the active pointer ends it without changing print placement, draft/history or the local edit generation. Canceling a different pointer or an inactive interaction has no effect.
- Stop pending paint and clear temporary drag/guide state. Restore the current visible layer geometry only on the same captured physical owner/stage and registered layer node; do not paint a stale seed or another surface's placement. This is deliberately not a new general policy for other pointer or renderer lifecycles.
- Keep ordinary release, selection, fitting, keyboard and slider routes, save/export and polling contracts unchanged. Acceptance is the exact source/geometry/model and synthetic paint/event boundary suite, separate from real device/browser or accessibility conformance validation.

## Studio refresh — canceled response bodies

- A standard AbortError during JSON body consumption must leave the API as that same cancellation, including when the response headers arrived successfully or carried a non-OK status.
- Keep the current refresh ordering policy: abort is not an applied state or error outcome; an older eligible non-aborted result remains usable. Do not turn an interrupted read into an empty collection display or a misleading HTTP error. Preserve existing loading treatment, non-abort malformed-response fallback, successful/HTTP response behavior, request arguments, caller and route contracts.
- Acceptance uses native local response/stream objects with a synthetic fetch and setter boundary. Actual network/browser behavior, native UI and server persistence require separate evidence.

## Color editing — one pending commit

- Focusing and leaving an unchanged color field must not trigger a model update, disable automatic text contrast or create an undo entry. Once the existing trailing timer has committed a change, leaving the field must not send that same commit again.
- Keep the existing 120 ms trailing schedule; a blur while a change is pending cancels that schedule and commits the existing blur value immediately. Explicit color events remain intentional even when the RGB text is equal. Preserve local paint, prop synchronization, callback identity, and unmount cancellation. No broader owner or history policy change.
- Acceptance checks actual shared field and all five current consumers through extracted source/model callbacks and deterministic synthetic timer/setter boundaries. Mounted browser, native picker timing and server persistence remain separate.

## Editor interaction — release belongs to the active pointer

- A stage release carrying a different pointer identity must not end an active move, resize or rotation, cancel pending paint or create an undo entry. Keep the active owner's latest geometry until that same pointer releases or cancels; background deselection remains its existing independent action.
- Preserve ordinary matching release, cancellation, selection, fitting, guide and history policy, and existing cleanup when no lease is active. Do not add a global multi-pointer or owner-switch policy.
- Acceptance verifies actual extracted stage JSX, geometry and model/RAF/setter boundaries with a paired synthetic no-foreign reference. Mounted hardware/browser behavior and persistence require separate evidence.

## Product type calibration — keep the last valid zone

- Validate the rounded rectangle from the existing calibration drag by the shared catalog contract: finite normalized edges within the image; both spans at least 0.02 with the existing tolerance. Do not discard a valid authored quad or existing rectangular zone for an invalid result.
- When rejected, leave the draft, status, dirty and edit generation unchanged, restore the frame from the current zone prop and show one actionable error. Keep legal rounded expansion, existing snapping/movement/cleanup/cancel and numeric calibration unchanged; this is not a new pointer lifecycle policy.
- Acceptance verifies actual extracted JSX/model/validator and synthetic RAF/style boundaries. Mounted hardware/browser, physical calibration and persistence remain separate.

## Product type palette — patch the current stable color

- Picker and direct name, code and HEX edits must merge into the current color with the selected stable ID. Preserve later unrelated row/field changes, current order, sizes and matching combination flags, prices and costs. A retained edit of a missing color must not recreate it.
- Preserve existing timer/blur behavior, deliberate same-color events, same-field event order, row keys, unmount cleanup and add/remove behavior. The existing outer edit bookkeeping remains unchanged; no global owner or concurrency policy.
- Acceptance checks actual extracted keyed JSX callbacks and the shared model/validator through deterministic synthetic timers and setter boundaries; mounted picker/event sequences and server persistence are separate.

## Product list bulk prices — validate the calculated result before apply

- Reject the whole price plan when any final enabled variant or legacy product target calculation is non-finite, even with a finite input. Hide invalid after-price ranges, disable confirmation and give specific calculation-limit guidance. No partial write or completion side effects from such an invalid plan.
- Keep disabled/no-target records, raw blank/invalid feedback, currency formatting, ordinary finite pricing and rounding, deliberate fixed same/zero, relative zero, and final finite clamped values unchanged. Preserve existing partial handling of ordinary finite validation or save errors; do not introduce a currency cap or a general transaction policy.
- Acceptance checks actual extracted modal/parent JSX, real shared models and in-memory validation, synthetic setters/save boundaries and full before/after proof. Mounted UI and real persistence remain separate.

## Product type editor — older cached source must not undo a saved revision

- Retain the acknowledged draft and base revision if the existing clean-adoption effect encounters an older revision of the same current product type. An unchanged older cache after a refresh failure or an older successful refresh must not cause a subsequent save to submit the wrong revision.
- Preserve existing equal/newer adoption, dirty/in-flight save checks, other-owner lower revisions, explicit server reload, actual error/retry and notification behavior. No global revision maximum or new navigation/concurrency policy.
- Acceptance verifies the actual detail and App source callbacks, real local model and revision acceptance contract through transparent synthetic hooks and deferred save/refresh boundaries. Mounted UI, actual server and persistence are separate.

## Product type updates — retain selected stored back artwork

- A same-kind non-calendar surface update retaining the exact selected flat back-only surface must preserve that surface's stored back artwork and placement when an authoritative layout is missing. Use the existing side-specific fallback for absent fields, not the front artwork or design link; then apply the existing fitting and validation.
- Authoritative layouts (including intentional blanks), other surface IDs and view/kind changes retain their existing behavior. Keep first-side/top-level mirror, readiness, group selection, price/palette, fitting and persistence policies unchanged. The scoped behavior concerns selected surface layout materialization during a surface update, not other top-level mirror scenarios.
- Acceptance checks the actual extracted group and save callbacks, real shared model and geometry, and exact synthetic save/parent boundaries. Mounted UI, rendering and real server/store persistence remain separate.
