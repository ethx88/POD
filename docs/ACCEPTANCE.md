# POD Studio v0.1: kết quả nghiệm thu local

### Hit target tay nắm phía trên (01/01/2027)
- Baseline 94c45f9cbaf28811ef9ca447ff82b3213c0dd9eb: App thật Chromium/Linux, 8 ca tổng hợp ở 1440×900 và 1024×660. Phía trên có 7/9 điểm hit riêng ở góc0; chính giữa thực tế thuộc tay nắm xoay. Kéo thẳng lên tại điểm giữa được bắt bởi xoay và không đổi bản nháp/lịch sử; kéo tại điểm một phần tư đã chọn, tay nắm Đông và xoay thật là nhóm đối chứng. Bản đồ sau xoay15° ghi riêng, không thử kéo phía trên đã xoay. Runtime phục hồi sau khi workspace reset, lỗi công cụ giải nén root của gói @types được lưu riêng; 8 gate thực thi baseline đều xanh.
- Gate sửa: editor-north-grip.test.mjs, nhóm liên quan, cùng 8 ca thật; chỉ bỏ hit của pseudo-element đường nối trang trí, giữ toàn bộ màu/kích thước/vị trí và xử lý của tay nắm. Kiểm đúng chủ bắt con trỏ phía trên ở điểm giữa, hình học và một mục Hoàn tác/Làm lại, đối chứng/khóa và ảnh pixel vùng stage với cùng bố cục. Không tuyên bố ảnh toàn màn hình giống từng pixel hoặc đã kiểm native/mọi góc kéo, không đổi dữ liệu/lưu/export.

### Lịch sử Góc xoay trong Thuộc tính (31/12/2026)
- Baseline b63e09119843918771800122a40bcd65f79f5c7a: App thật Chromium/Linux, dữ liệu tổng hợp, 10 ca hai kích thước. Chỉnh góc 1° làm bản nháp đổi nhưng Hoàn tác vẫn tắt; sau sửa Rộng rồi Hoàn tác, chỉnh góc vẫn giữ Làm lại cũ, kích hoạt Làm lại khôi phục Rộng60.5% và xóa góc1°. Kéo thanh trượt thật nhiều giá trị 28→37° và24→32° cũng không có lịch sử. Đối chứng phím ở giới hạn/khóa và xoay canvas thật có một mục Hoàn tác. Dừng công cụ đầu tiên do oracle thiếu bốn trường đồng bộ catalog có sẵn được lưu riêng; dùng oracle đầy đủ và quãng kéo đã prereg trước ca slider để chứng minh. Không ghi dữ liệu thực.
- Gate sửa: editor-rotation-history.test.mjs, nhóm liên quan và cùng các đường thật. Một lần phím thay đổi hoặc một phiên kéo có thay đổi thực tạo một mục lịch sử từ lúc chấp nhận thay đổi đầu tiên, xóa Làm lại cũ, từng giá trị kéo tiếp theo không thêm mục; người dùng vẫn thấy hình học đang chỉnh. Giá trị không đổi/hướng ±180° tương đương không tạo sửa; kết thúc/đổi phiên giữ đúng phạm vi. Không tuyên bố rollback giao dịch đã đổi rồi kéo về, không đổi thanh trượt khác, lưu/API/export hoặc native.

### Tay nắm vùng in và đường bàn phím (31/12/2026)
- Baseline c689ca9d6ce73dd79aebf1af1e161594f031c7f7: App thật trên Chromium/Linux với dữ liệu tổng hợp 1440×900 và 1024×660. Sáu ca thật: cả hai kích thước có 9 tay nắm nhận Tab; 8 lần Enter/Space thật trên tay nắm phía đông và xoay tạo click bàn phím nhưng không chỉnh lớp, trong khi 4 lần tương ứng trên nút Thiết kế thật đều kích hoạt. Rộng/Cao/Góc xoay trong Thuộc tính chỉnh được bằng phím; mũi tên/Delete tại tay nắm đi theo phím tắt lớp chung. Kéo thật, bắt con trỏ và Hoàn tác/Làm lại là đối chứng. Vòng 16:42 dừng trước khi đủ ca do công cụ phát phím/quan sát chưa sẵn sàng, không phải kết quả nghiệm thu sản phẩm.
- Gate sửa: editor-grip-keyboard.test.mjs, nhóm liên quan và cùng đường thao tác thật. Tay nắm con trỏ không còn chiếm Tab/AX như nút, vẫn hiện/kéo đúng; Thuộc tính ghi chú đường chỉnh bằng bàn phím, trạng thái lớp khóa và hình học/lịch sử khi kéo giữ nguyên. Không tuyên bố chỉnh số tương đương mọi cạnh/góc; không đổi khuôn mẫu, nguồn, dữ liệu lưu, xuất hoặc native.

### Focus bàn phím dưới thanh trên Editor (31/12/2026)
- Baseline a4e83c06c3e0aab2b8d098d0349fdbeef4957c99: App thật trên Chromium/Linux, sạch và dữ liệu tổng hợp, 8 ca cuộn ở 1440×660/1024×660 với 24 lần Tab/Shift+Tab thật, thêm 3 lần Tab ở wide 1440×900 không cuộn. 8 lần nhận focus có điểm giữa bị thanh trên che, gồm 7 điều khiển che toàn bộ theo bbox và 9/9 điểm mẫu, một ô tiêu đề bị che một phần 6/9 điểm (19/30px). Một điều khiển khác có bbox chồng 3px nhưng không thấy điểm mẫu bị che. Kích thước sạch 1440×900 ban đầu không có vùng cuộn nên lưu riêng raw dừng trước phím; không phải lỗi thao tác bàn phím ở ca đó. Không thay đổi bản nháp hoặc POST.
- Gate sửa: editor-sticky-focus.test.mjs, nhóm liên quan và cùng bộ ca thật, kiểm điểm hit, hình chữ nhật, chỉ báo focus và cuộn tự nhiên; kiểm riêng phạm vi danh sách/chế độ Focus. CSS dành khoảng cho thanh trên chỉ ở Editor bình thường, không đổi JSX, dữ liệu hoặc cơ chế lưu/thoát Editor. Không tuyên bố kiểm WCAG toàn bộ, mọi trình duyệt, WebView2 hay native.

### Quay lại từ Editor (31/12/2026)
- Baseline 7703b9205135408ea269a13890ea254aed8e8b1e: 12 ca ở hai kích thước Chromium/Linux trên App/ProductsPage/ProductEditor thật, dữ liệu tổng hợp và API mô phỏng localhost trong bộ nhớ, validator catalog thật. Mũi tên Quay lại làm mất lớp chữ chưa lưu và lịch sử ở cả hai mặt/hai kích thước, không phát sinh lưu. Ca lưu tường minh/ACK giữ đúng revision; thanh điều hướng là đường riêng. Lỗi chuẩn bị tar và tọa độ click bị topbar che được giữ làm bằng chứng công cụ; không phải lỗi lưu sản phẩm hay lần kiểm tra đầu tiên đều xanh.
- Gate sửa: editor-back-confirm.test.mjs và nhóm liên quan; cùng 12 ca thật kiểm tra focus, Escape/Tab, phím sửa khi hộp thoại mở, model/lịch sử và đúng payload/revision của lưu tường minh. Bỏ thay đổi có chủ động, Tiếp tục chỉnh sửa/Escape giữ bản nháp; khi đang Lưu mũi tên không rời editor. Chỉ mũi tên thường, không đổi đường điều hướng khác, API, dữ liệu cửa hàng, lưu bền thật hoặc native.

### Chỉnh giá nhiều sản phẩm (31/12/2026)
- Baseline e6730359a60714f1bac42f07ad357628e94bb7da: 20 ca ở hai kích thước Chromium/Linux trên BulkPriceModal thật và callback kết thúc của ProductsPage, các sản phẩm tổng hợp và lưu/validator giả lập trong bộ nhớ. Ô trống ban đầu hoặc xóa số vẫn cho đặt 0, cộng/phần trăm 0 và lượng làm tròn không đổi vẫn đánh dấu override và lưu (có cả việc tính lại giá tổng hợp cũ dù các giá variant không đổi). Catalog không có variant bật có preview sai và vẫn phát sinh revision. Không phải ghi dữ liệu cửa hàng thật.
- Gate sửa: products-bulk-price-noop.test.mjs, pr5-bulk-price.test.mjs, catalog-variant-bulk-noop.test.mjs và nhóm test liên quan; cùng 20 ca thật, oracle Decimal độc lập cho giá/flag/payload/revision. Chỉ có hành động có đích hoặc đặt giá chủ động mới thử lưu; khác biệt dưới cent theo cách làm tròn hiện có, 0 tương đối giữ nguyên, dữ liệu không đổi giữ nguyên kể cả aggregate, và các sản phẩm lỗi được báo riêng. Không đổi global validator, store, Shopify, ứng dụng đầy đủ hoặc native.

### Tải artwork khi đang chỉnh sửa (31/12/2026)
- Baseline bed7b277ec490321a46a403ed46a8d5589c64d0c: 18 ca ở hai kích thước Chromium/Linux trên file input/LayersPanel và callback ProductEditor thật, FileReader cùng hai POST giả lập localhost chỉ dùng PNG tổng hợp. Hai lần mỗi trường hợp tải chậm sau lớp chữ mới, đổi góc wrap/cảnh báo nguồn chưa nhận, hai upload trả theo thứ tự E rồi D, đổi mặt/biến thể và nhận nguồn mới cho thấy callback cũ làm mất lớp/snapshot hoặc đổi lại đích; hai payload lưu giả lập revision cũ bị từ chối. Gate tức thời và lỗi design 507 giữ đúng hành vi. Không phải dữ liệu thư viện hay server thật.
- Gate sửa: editor-upload-owner.test.mjs, editor-source-history.test.mjs và nhóm test liên quan, strict phần trích và cùng 18 ca thật. Hai POST và nội dung PNG/design của mỗi upload giữ nguyên; với catalog hợp lệ có danh sách layer, xử lý kết quả đã lưu theo thứ tự hoàn tất, đặt đúng owner tương thích tại lúc xử lý và tạo lịch sử từ bản ngay trước khi thêm; trường hợp khác vùng/biến thể/bản nguồn giữ đúng bản nháp và hiển thị chưa đặt. Không thay đổi đường ghi ảnh đơn legacy, không tuyên bố hủy khi chuyển đi rồi quay lại hoặc bảo đảm mọi tình huống đồng thời. Không thử người dùng thật, Shopify, xuất PNG, ứng dụng đầy đủ hay native.

### Hoàn tác nhanh khi xóa layer (31/12/2026)
- Baseline dac5f23405ba2d9f223c8af656ad53a956be0a0e: 18 ca thực tại hai kích thước Chromium/Linux trên LayersPanel, stage và các callback ProductEditor trích đúng mã; lưu dùng bộ xác thực catalog thật với phản hồi nguồn giả lập trong bộ nhớ. Hai ca khôi phục lớp mặt trước vào mặt sau vẫn qua xác thực, hai ca Hoàn tác rồi khôi phục nhanh tạo ID lớp trùng và bị xác thực từ chối; hai ca Tải bản mới và hai ca nhận bản nguồn sạch sau Lưu làm sống lại lớp đã xóa trong bản nguồn mới. Fixture khác ID không gắn key chỉ là đối chứng phòng vệ, App thật đã gắn key theo ID. Không phải mất dữ liệu server đã quan sát.
- Gate sửa: editor-delete-toast.test.mjs, editor-source-history.test.mjs và nhóm test catalog/hình học/export/PPI liên quan, cùng 18 ca giao diện thật. Thông báo cũ không hiện/không được phép ghi sang vùng khác, sau lịch sử hay nhận bản nguồn mới; khôi phục cùng vùng hợp lệ giữ lớp và thứ tự, một mục lịch sử, giữ thời hạn 7 giây, cùng vùng wrap đổi góc, cảnh báo chưa tải mới và Lưu chính mình. Không chạy xuất PNG hoặc store thật trong fixture này, không đổi compositor, dữ liệu xuất, API hoặc native.

## Vòng tên tệp artwork tiếng Việt, 30/12/2026

- Mục tiêu: tên ngoài PNG/ZIP nhận được từ Editor dễ nhận biết theo tiêu đề có dấu, và giống nhau cho hai cách biểu diễn Unicode tương đương. Chỉ thay helper tên file; giữ title gốc, đường xuất/ảnh/manifest/tên trang trong ZIP, hậu tố mặt/trang/năm, tên media Shopify và lịch sử Editor. NFD là phép chuẩn hoá tương đương chính tắc theo [Unicode UAX #15 rev.58](https://www.unicode.org/reports/tr15/tr15-58.html); bỏ dấu trong tên ASCII và map riêng Đ/đ là lựa chọn của POD, không phải quy tắc chuẩn hoá Unicode. [Microsoft: naming files](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file) chỉ tham khảo giới hạn tên; không suy diễn chính sách ghi đè/native.
- Baseline 37fd7d135677304c3ddfe1e124aaea267c04073d: 38 lần tải xuống thật ở 1440×900 và 1024×660 Chromium/Linux, dùng đúng phần ProductEditor và callback App trích từ nguồn, dữ liệu catalog/marker mẫu. Đọc tên gợi ý từ Browser.downloadWillBegin và đối chiếu Browser.downloadProgress completed trong khi trình chạy lưu bằng GUID riêng. “Áo Đỏ” và “Áo Đá” NFC cùng o-front.png, NFC/NFD cùng tiêu đề lại khác tên; ZIP “Đỏ”/“Đá” cùng artwork-2027.zip, còn “Lịch Tết 2027” NFC/NFD khác tên. Không chứng minh đã ghi đè/mất tệp của người dùng.
- Gate sửa: tests/editor-download-name.test.mjs và các test liên quan được chọn (không phải toàn bộ npm/Vite/server); cùng 38 lần tải xuống thật và tên gợi ý phải khớp bảng đăng ký trước, 24 tên đổi có chủ đích, 14 đối chứng ASCII/dấu phân cách/fallback/độ dài/hậu tố giữ nguyên. Tiêu đề và model nguồn trước/sau export chính xác; toàn bộ 38 file byte-identical với đối chứng cũ, 158 PNG từ file đơn và ZIP, CRC/RGBA/alpha/pHYs 3780, 632 điểm marker, 10 ZIP với đủ 13 trang+manifest, tên/thứ tự/metadata bên trong giữ nguyên. Tên dài kiểm tra 240 ký tự với hậu tố chuẩn; không thêm cơ chế giới hạn hay duy nhất toàn cục.
- Giới hạn: đây là tên đề xuất thật của Chromium cho dữ liệu tổng hợp, không phải tên thực tế do hệ điều hành chọn, toàn bộ app/native Windows/macOS, Shopify hay kiểm tra lưu/xuất trên thiết bị người dùng. Không có dữ liệu người dùng/cửa hàng thật.

## Vòng sở hữu lịch sử theo bản nguồn, 30/12/2026

- Mục tiêu: không phục hồi toàn bộ snapshot của bản nguồn cũ sau khi Editor tự nhận revision khác cùng ID khi sạch, hoặc sau “Tải bản mới” chủ động bỏ bản nháp. Chỉ xóa hai ngăn lịch sử lúc chấp nhận nguồn; cảnh báo khi dirty không xóa bản nháp/lịch sử. Lưu do Editor khởi tạo và phản hồi revision của chính lần lưu không làm mất lịch sử; sửa mới tạo Undo/Redo bình thường. Giữ nguyên dirty, phím tắt, đường lưu, layer/geometry, quyền/API và thao tác no-op trên canvas.
- Baseline 4fa078e42d82ff2f8cfca00da27e7b4ea95fb91b: 14 ca lịch sử thật hai kích thước Chromium/Linux trên phần ProductEditor và đường nhận nguồn App trích đúng mã, với bản nguồn và callback lưu kiểm tra revision giả lập trong bộ nhớ. Bốn ca mục tiêu (hai mỗi kích thước) sau bản nguồn B giá 47,25 đã dùng Hoàn tác/Làm lại thật để tạo payload snapshot A giá 19, metadata/artwork cũ nhưng revision mới; callback giả lập hợp lệ chấp nhận sau lần Lưu chủ động. Không chứng minh mất dữ liệu trên server hay cửa hàng thật. Các ca nguồn đến sớm khi lưu/đợi refresh, nguồn mới khi có hoặc không có sửa thêm, Lưu chính mình, ID khác và no-op đều được giữ nguyên như đối chứng.
- Gate sửa: tests/editor-source-history.test.mjs, các test editor/catalog/geometry liên quan và lặp đúng 14 ca lịch sử riêng trên dữ liệu tổng hợp; hai ngăn rỗng sau chấp nhận nguồn khác, cả nút/phím tắt Undo/Redo không phục hồi bản cũ hoặc tạo Lưu, sửa mới và Lưu đúng revision giữ B, lịch sử bình thường sau Lưu của chính mình. Gate PNG không gộp vào lịch sử: đại diện 6 ca tải xuống thực, 12 PNG trong cả hai kích thước, mẫu nguồn A/B và hình học nguyên gốc, CRC/RGBA/alpha/pHYs 3780 và đối chiếu byte theo trạng thái. Hai cặp cùng trạng thái B sau thao tác phải giống byte; ảnh sau thử replay cũ ở candidate trở thành B theo đúng trạng thái được giữ. Giữ cửa sổ chờ xuất 6 giây của ca đã đăng ký.
- Giới hạn: vòng #5 trước đó dừng ở PNG thứ hai trên cửa sổ compact chờ quá 6 giây; chẩn đoán có thêm trace không tái hiện, chưa xác định nguyên nhân. Vòng #6 là protocol mới tách riêng lịch sử và PNG đại diện, không ghi nhận bộ 24 PNG cũ là đạt. Không phải toàn bộ app, lưu HTTP/đĩa, Shopify thật, native macOS/Windows hoặc mọi race đồng thời; không có dữ liệu người dùng/cửa hàng thật.

## Vòng ngữ cảnh PNG không có lớp in đang bật, 30/12/2026

- Mục tiêu: người dùng thấy lưu ý về lớp ảnh/chữ có nội dung đang bật ở đúng mặt/trang PNG hiện tại, trước và sau khi xuất. Không chặn xuất trống có chủ ý và không suy diễn kết quả pixel, toàn bộ ZIP, lỗi font hoặc lỗi nguồn.
- Baseline 003632fc2efbe889f400abe74f4edeff175c6089: 28 ca thao tác thật Chromium/Linux hai kích thước trên phần export của ProductEditor, callback tải xuống App và compositor/ZIP thật. 10 PNG đơn có danh sách lớp nhưng không có nội dung ảnh/chữ đang bật xuất thành công với RGBA bằng 0 và thông báo bình thường: lớp ẩn, nguồn rỗng, chữ chỉ có khoảng trắng, màu chọn ghi đè ảnh thành rỗng, mặt sau ẩn trong khi mặt trước có ảnh. Hai PNG từ ảnh có nguồn nhưng hoàn toàn trong suốt là đối chứng, không được phân loại thiếu lớp. Hai ZIP có bìa/trang trống có chủ ý và một trang có ảnh.
- Gate sửa: tests/editor-empty-print-context.test.mjs và các gate liên quan, cùng 28 ca thực. Chấp nhận khi lưu ý thụ động chỉ hiện ở trạng thái cấu trúc phù hợp trên đúng mặt/trang đã resolve, thông báo và điều khiển cũ nguyên vẹn; toàn bộ byte PNG gốc, PNG đã ghi DPI, alpha/RGBA và ZIP/manifest không đổi; lỗi danh sách rỗng hoặc nguồn hỏng vẫn không tải xuống. Font Be Vietnam Pro thử bằng tài sản font đóng gói đã pin, không bỏ qua kiểm tra font.
- Giới hạn: thành phần trích đúng mã nguồn và tải xuống thật trong Chromium/Linux với ảnh tổng hợp cục bộ; thử thêm bố cục footer hẹp ~420 px bằng CSS thật, không phải toàn bộ editor/native, trình in, lưu HTTP/đĩa hay Shopify. Không phải chức năng quét pixel hoặc đánh giá chất lượng in.

## Vòng metadata mật độ PNG artwork, 30/12/2026

- Mục tiêu: PNG phẳng từ Editor với vùng in DPI tường minh, kể cả từng trang lịch trong ZIP, ghi mật độ pHYs theo DPI đã resolve, không thay đổi nội dung raster. Giữ nguyên metadata của preview/legacy, đường WebP listing, kích thước, manifest và giới hạn xuất.
- Baseline f9563ccee864df72e3c4bdfb72ab003ed42e12b5: 12 ca thực hai kích thước Chromium/Linux trên thành phần xuất thật trích từ ProductEditor, callback tải xuống của App và compositor/ZIP thật, ảnh tổng hợp cục bộ. 58 PNG tải xuống (56 trang/ảnh có DPI cấu hình, 2 legacy) đều không có pHYs; kích thước, IDAT, RGBA/alpha và bốn ZIP 13 trang + manifest đúng. Không suy diễn thành hỏng ảnh hoặc “96 DPI” khi chunk vắng.
- Gate sửa: tests/png-print-density.test.mjs và các test liên quan; cùng ca thực so từng byte PNG gốc từ Canvas trước tagging, CRC/pHYs/IDAT, toàn bộ RGBA, dấu alpha, tên/thứ tự trang và manifest. Ví dụ A4 300 DPI vẫn 2480 × 3508 px và pHYs 11811 điểm/m; 96 DPI → 3780, 150 DPI → 5906. Trường hợp vượt giới hạn vẫn không cấp phát Canvas hoặc tải xuống; metadata được tính vào byte PNG thực trước kiểm tra ZIP. Không tạo pHYs giả khi DPI lịch sử không biểu diễn được.
- Giới hạn: thành phần và tải xuống thực trong Chromium/Linux, không phải toàn bộ desktop, lưu HTTP/đĩa của bản ghi, native, máy in, khả năng trình đọc metadata hoặc chất lượng in. Không sửa ảnh nguồn, preview hoặc listing/storefront, không dùng dữ liệu cửa hàng/khách hàng thật.

## Vòng lịch sử kéo layer, 30/12/2026

- Mục tiêu: chọn layer hoặc kết thúc thao tác kéo với hình học chính xác như lúc bắt đầu không tiêu thụ lịch sử 40 mục hoặc xóa Làm lại; một thao tác kéo thực sự thay đổi hình học commit một mục qua đường sửa layer hiện có. Giữ nguyên ràng buộc vùng in, layer khóa, phím tắt, pointercancel và đường lưu.
- Baseline de88f1afe9b8bc231315d74d9705bdc0723fa63a: 16 ca thao tác con trỏ/phím thật tại hai kích thước Chromium/Linux trên stage, LayerBox và các callback thật trích từ ProductEditor. Sáu ca mất Làm lại sau khi chọn/kéo trả về/nhấn tay nắm không đổi; hai ca chạm giới hạn 40 rồi chọn layer làm mất mục cũ nhất (chỉ còn 39 lần Hoàn tác). Bản nháp và hình học không đổi khi thao tác no-op.
- Gate sửa: tests/editor-drag-history.test.mjs, các test hình học/catalog/editor liên quan và cùng 16 ca thành phần thực. Chấp nhận nếu lịch sử/dirty/generation, hình học, layer và dữ liệu catalog giữ nguyên ở no-op; Làm lại khôi phục đúng trạng thái, 40 lần Hoàn tác vẫn về đúng ban đầu, kéo thực sự chỉ commit một mục, layer khóa không sửa, nút Lưu no-op không gọi lưu và một sửa thực sự có thể gọi callback Lưu giả lập đúng một lần.
- Giới hạn: callback Lưu trong bộ thử là bộ nhớ cục bộ giả lập; không phải toàn bộ app, lưu HTTP/đĩa, chất lượng mockup, native, thao tác đồng thời khi giữ con trỏ hoặc thiết bị cảm ứng. Không sử dụng dữ liệu cửa hàng/khách hàng thật.

## Vòng chỉnh giá biến thể, 30/12/2026

- Mục tiêu: xem trước đúng khi có số nhập; cộng/tăng tương đối không tạo ghi đè giá hoặc lịch sử khi giá không đổi. Giữ lựa chọn đặt giá tuyệt đối, làm tròn, biến thể tắt bán, ID/SKU, cost và đường lưu hiện tại.
- Baseline 909f79c3c68296d9b8eff31975703708513e4904: 26 ca thực ở hai kích thước Chromium/Linux trên thành phần React CatalogVariants, callback draft/history thật trích từ ProductEditor và helper cập nhật giá mẫu độc lập. 4 preview sai khi trống, 6 ca delta không đổi nhưng tạo draft/history và ghi đè, 2 ca phần trăm hỗn hợp ghi đè cả giá không đổi. Các trạng thái vẫn qua validator catalog; đây là lỗi UX và ý nghĩa ghi đè, không phải hỏng dữ liệu đã lưu.
- Gate sửa: tests/catalog-variant-bulk-noop.test.mjs và test liên quan; chạy lại thành phần thật với blank/clear, delta ±0, số lẻ dưới cent, không đổi sau làm tròn, phần trăm hỗn hợp, đặt giá bằng giá cũ/0 cho draft, giá tăng/giảm hợp lệ, biến thể tắt, sửa từng giá. Chấp nhận khi trạng thái/giá/flag/ID/SKU/cost và helper cập nhật mẫu chính xác, không tạo history/dirty ở no-op, nút và preview phản ánh số bị tác động. Test phòng hồi quy helper với cấu trúc legacy đọc được nhưng ID trùng phải giữ phép tính riêng từng hàng; validator vẫn từ chối record sai đó, không phải hỗ trợ lưu record lỗi.
- Giới hạn: không phải toàn bộ editor/UpdateTypeModal, lưu HTTP, Shopify, kiểm thử full app, rendering mockup, native Windows/macOS. Không có dữ liệu cửa hàng hoặc khách hàng thật.


## Vòng hiệu chỉnh số vùng in, 30/12/2026

- Mục tiêu: không tạo tọa độ vùng in ngoài [0,1] hoặc làm thay đổi cạnh đối diện khi nhập số. Phạm vi duy nhất là Product Type → Tọa độ nâng cao; giữ nguyên trình kéo, validator, dữ liệu mẫu, renderer và đường lưu.
- Baseline ad00a28265566956e88943f979c583996e9ed749: 30 ca thực trên thành phần React trích đúng mã nguồn (2 kích thước Chromium/Linux), 14 ca tạo bản nháp vùng chữ nhật bị catalog validator từ chối và 16 ca hợp lệ/no-op. Dữ liệu hình học giả lập cục bộ, không phải toàn bộ app, lưu HTTP, ảnh mockup hoặc thiết bị native.
- Gate sửa: tests/type-numeric-calibration.test.mjs và các test catalog/hình học/surface có liên quan; chạy lại thành phần thật với bốn cạnh, vùng hẹp, cốc wrap, tứ giác và số lẻ gần biên. Chấp nhận khi mọi bản nháp hợp lệ, giá trị nhập hiển thị chuẩn, ba cạnh còn lại và vùng in khác giữ nguyên, no-op không xóa tứ giác hay làm dirty bản nháp.
- Giới hạn giai đoạn: toàn bộ desktop/build nền tảng, Windows WebView2, macOS, đồ họa mockup thật, lưu lại từ HTTP và Shopify chưa được kiểm chứng trong vòng hiệu chỉnh thành phần này; không dùng các ca này để suy diễn chất lượng in hoặc phát hành desktop.


## Bản thiết kế lại native-alpha-v4, ngày 13/09/2026

Bộ nguồn cũ với contour SVG đã bị user từ chối. Bản hiện tại dùng nguồn RGBA mới, lớp optical và shadow tách nền, native coverage áp đúng một lần. Các artifact `artifacts/alpha/` và `artifacts/2d/` là lịch sử, không chứng minh chất lượng bản mới.

| Hạng mục | Kết quả và evidence |
|---|---|
| Nguồn mới | Áo thun, sweatshirt, hoodie không dây, cốc men mờ và tote, đủ front/back; source/provenance trong `artifacts/material-v3/source/` |
| Layer và vùng in | 65/65 test pass; gồm hash, dựng lại native coverage, optical/shadow tách nền, alpha và 21x21 điểm mỗi vùng in |
| Renderer Electron | 17/17 trường hợp; artwork không ra ngoài vùng, không rò front sang back, lỗ quai/nền giữ đúng; 0 GLB request |
| Thay background | 80/80 tổ hợp gồm 5 loại x 2 mặt x 2 màu sản phẩm x 4 nền; sai số lớn nhất 1.546/255 so với phép ghép alpha từng pixel; poster thêm 2 kiểm tra nền |
| Kiểm tra hình ảnh | Đã xem nguồn mới, full-size, biên phóng lớn và nền tương phản; proof tương tác tại `artifacts/material-v3/material-proof.html` |
| UI macOS đã ký | Màu sản phẩm và màu nền nhập riêng; undo/redo, lưu màu nền, xem mockup, lưu và duyệt WebP đã chạy thực |
| WebP thực | Cốc nền teal 1024x1024; asset đã lưu và file tải cùng byte/SHA; nền đúng. `artifacts/material-v3/native-webp-evidence.json` |
| Quit/restart | Đã Quit hoàn toàn rồi mở lại, giữ nền sản phẩm và mockup đã duyệt. Bản app được Quit sau kiểm tra |
| Recipe cũ | Mở recipe v1 có cảnh báo, đổi mặt vẫn giữ cảnh báo, lưu tạo record mới; tất cả record cũ không đổi. `native-migration-evidence.json` |
| Ký macOS | Developer ID Application: Dat Tran (ZZUFQ976MV), deep/strict verify và các Mach-O pass. Chưa notarize |
| Gói Windows | ZIP x64 đã build, native components và app.asar khớp; chưa chạy trên Windows, chưa có chữ ký Windows |
| Gói app | 24 file hiện tại khớp trong cả Mac/Windows, không GLB/Three hoặc template bị loại. `package-evidence.json` |
| Shopify | Không ghi live store trong lượt này; mockup vẫn xuất/đồng bộ WebP qua flow hiện có |
| Quy trình mở rộng | `docs/PRODUCT-TEMPLATE-WORKFLOW.md`, CLI spec-based và regression tạo lại 6 lớp T-shirt khớp byte |

Artifacts bản hiện tại đều ở `artifacts/material-v3/`; tên thư mục phản ánh giai đoạn tạo nguồn, còn runtime và recipe hiện là v4. Bản đóng gói ở `release-2d/`. Kiểm tra local và đánh giá hình ảnh trên không thay thế đánh giá của user hoặc chứng minh runtime Windows.

## Lịch sử ngày 12/09/2026

Ngày kiểm tra: 12/09/2026. Đây là bản dành cho cá nhân đã chạy trên macOS, kèm ZIP Windows x64. Chưa phát hành store hay triển khai storefront HTTPS. Bản macOS đã được mở bằng workspace sử dụng bình thường, không chứa dữ liệu QA.

| Hạng mục | Kết quả | Evidence và giới hạn |
|---|---|---|
| Build TypeScript + Vite | PASS | Build production thành công; còn cảnh báo chunk Three.js khoảng 866 kB |
| Kiểm thử tự động | PASS | 37/37, gồm API, storage, constraints, snapshot, AI cancellation, Shopify fixture và recovery |
| Dependency audit production | PASS | `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities tại thời điểm kiểm |
| macOS Apple Silicon | PASS | Chạy ứng dụng Electron đóng gói, điều khiển UI thực, Quit bằng menu và mở lại |
| Lưu dữ liệu qua restart | PASS | 3 design, 1 product và 2 slot còn nguyên trong dữ liệu nghiệm thu |
| Credential trên bản cuối | PASS | `safeStorage` async lưu credential kiểm thử trong 44 ms; không thấy plaintext trong database/state; template token mã hóa vẫn đọc được sau Quit/restart |
| Upload và editor | PASS | UI import/upload, chọn design, căn chỉnh, lưu metadata; nhập X=90 với width=60 bị clamp thành 40 |
| Export artwork | PASS | File tải xuống thực tế PNG RGBA 1800 × 2400; bounds alpha nằm trong vùng hợp lệ |
| Preview cũ | Không đạt chất lượng hình ảnh | User đã từ chối model procedural. Việc render chạy được không đủ để nghiệm thu chất lượng. Đang thay bằng mesh Blender GLB; xem `docs/BLENDER.md` và evidence mới trong `artifacts/blender/` |
| Mockup người mẫu 2D | PASS | Upload ảnh người mẫu, sửa quad và surface controls, lưu, mở recipe, approve, export; saved asset và export cùng SHA-256 |
| Customize khách hàng | PASS local | Form thực nhận text `Ethan` và PNG upload, lưu snapshot, render đúng slot; không có controls đổi vị trí/scale/rotate cho khách |
| Desktop tới remote storefront | PASS bằng hai HTTP server local | Asset được chuyển sang database remote riêng, template bất biến, snapshot truy xuất qua bridge; không thay thế kiểm HTTPS thực |
| Codex ACP | PASS live | Chat và sinh ảnh qua backend; chat `POD_DESKTOP_OK` thành công từ app macOS đóng gói |
| Claude ACP | PASS live | Backend adapter trả `ACP_LIVE_OK` qua phiên CLI trên máy |
| OpenAI/Claude API key | Chưa kiểm live | Adapter và fixture đã kiểm; chưa có API key thật dành cho task |
| Shopify sync/orders | PASS fixture, chưa kiểm live | Mapping store/product, giá/size, xóa variant thừa, draft, media đã duyệt, checkpoint, conflict, hard-crash recovery, order ID và customization token |
| Shopify Theme App Extension | Chưa kiểm live theme | Có widget và hướng dẫn tích hợp; cần Shopify app/store thật và HTTPS backend |
| Windows x64 | PASS đóng gói, chưa kiểm runtime | ZIP 413,857,871 bytes. Đã xác minh có Sharp/Codex/Claude native Windows và loại native macOS; không có máy Windows trong phiên để chạy `.exe` |
| Ký phát hành | Chưa thực hiện | macOS ad-hoc, chưa notarize; Windows chưa có chứng chỉ phát hành |

## Artifact

- [Giao diện desktop](../artifacts/desktop-home.png)
- [Editor sản phẩm](../artifacts/editor.png)
- [Mockup Studio](../artifacts/mockup-studio.png)
- [Mockup xuất ra](../artifacts/mockup-final.png)
- [Form khách hàng](../artifacts/customization-preview.png)
- [Artwork cá nhân hóa](../artifacts/customization-artwork.png)
- [Chat từ app đóng gói](../artifacts/packaged-ai-chat.png)
- [Ảnh sinh qua Codex ACP](../artifacts/ai-live-output.png)
- [Evidence vault và restart bản cuối](../artifacts/final-vault-evidence.json)
- [Evidence đóng gói và source match](../artifacts/package-evidence.json)
- [Evidence mockup](../artifacts/mockup-evidence.json)

Các dữ liệu QA được cô lập trong `artifacts/*-data/` và không được đóng gói vào app. `desktop-runtime-evidence.json` ghi cả lượt thử namespace ad-hoc cũ bị Keychain từ chối; evidence bản cuối là `final-vault-evidence.json`.

## Những lỗi đã phát hiện và sửa trong nghiệm thu

- UV đảo chữ, tay áo quay vào trong và biên áo dạng bậc thang.
- Letterbox đen khi Sharp resize artwork trong storefront.
- Cancel trước khi ACP đăng ký callback vẫn spawn provider.
- Variant cũ còn tồn tại khi giảm size; xóa lặp standalone variant.
- Retry upload lại media đã thành công; bỏ qua conflict sau sync gián đoạn.
- Binary native sai nền tảng khi build Windows trên macOS.
- Khởi động treo tại Keychain: chuyển sang lazy async, không decrypt credential khi chỉ đọc state, timeout có thông báo và không fallback plaintext.

Bản ad-hoc có thể cần cấp lại quyền Keychain sau khi build lại do chữ ký thay đổi. Bản phân phối cần chứng chỉ ký ổn định. Sản xuất, nhà in, tồn kho và fulfillment không thuộc phạm vi v0.1.

### PPI ảnh đã đặt (31/12/2026)
- Chọn ảnh asset hợp lệ 600 × 300 trên vùng in phẳng 254 × 254 mm ở kích thước 50% × 50%: ước tính 120 × 60 PPI, khác với DPI xuất 300. Đổi riêng chiều rộng/cao hoặc size vùng in phải dùng kích thước vật lý chưa làm tròn.
- Chỉ đọc ảnh đã tải trên stage đang chọn; chuyển nguồn hoặc biến thể đang chờ, lỗi nguồn, lớp ẩn, đường dẫn không xác định raster, legacy, vùng wrap/lịch không dùng kích thước cũ để báo PPI. Không tải ảnh bổ sung, không thay dữ liệu/history/renderer/Shopify/PNG. Lớp chữ không có PPI ảnh. Kiểm tra trình duyệt Chromium/Linux bằng fixture tổng hợp và PNG thật, không suy ra chất lượng in hay kích thước raw file.

### Lưu ý trang trống cấu trúc sau khi xuất ZIP lịch (01/01/2027)
- Baseline f8c313bf49eeb45d0b439ade7d305065a191abc3: App thật Chromium/Linux trên dữ liệu tổng hợp lịch A4 2027 ở 96 DPI, 8 lần tải ZIP thật tại 1440×900 và 1024×660. Khi đang chọn bìa có nội dung, cả hai ca ẩn toàn bộ Tháng 5 và cả hai ca màu trắng ghi đè nguồn ảnh Tháng 5 thành rỗng vẫn tải đủ 13 PNG và manifest với thông báo thành công chung. Bốn trang Tháng 5 này có toàn bộ RGBA bằng 0 trong bộ mẫu; các trang khác và manifest giống byte. Đối chứng toàn bộ có nội dung và khôi phục riêng ảnh Tháng 5 bằng thao tác thật, giữ chữ ẩn, rồi chọn bìa trước khi xuất.
- Gate sửa: test tập trung dùng đúng handler và predicate lớp của nguồn, đối chứng nhiều/tất cả/không trang thiếu nội dung và lỗi; 138 test liên quan trước đó và 7 test lịch thuần đã chọn; strict renderer + bundle App; cùng 8 ZIP thật trong giới hạn đăng ký 20 giây, so byte chính xác toàn bộ ZIP (104 PNG, CRC/RGBA/alpha/pHYs 3780, tên/trật tự trang và manifest) với baseline, model/lịch sử/dữ liệu bất biến khi xuất. Chỉ bổ sung lưu ý thụ động theo tên trang ở thông báo ZIP thành công khi cần, không mở rộng lưu ý PNG hiện tại hoặc thay đổi cho phép xuất trống.
- Phạm vi: nội dung cấu trúc lớp qua màu đã chọn, không đảm bảo mật độ mực hoặc pixel của ảnh có nguồn, không xác nhận native/Shopify/máy in. Vòng PNG đơn với giới hạn 6 giây trước đây là việc riêng, không thay đổi hoặc thay thế; không suy diễn tốc độ chung.

### Toast xuất ZIP lịch mang tên trang thiếu nội dung (01/01/2027)
- Baseline db9ca2a44eccb70898e13943f34087be7c5b8847: 12 lần tải ZIP thực trên App Chromium/Linux với mẫu A4/96 DPI, hai kích thước 1440×900 và 1024×660; ở cửa sổ compact tại scroll0, footer y941,656 và status chi tiết y1600,156 nằm ngoài viewport khi bìa được chọn và Tháng 5 ẩn/ghi đè nguồn rỗng; chỉ một toast chung hiển thị. Hai đối chứng ảnh bìa được chọn không có status của panel, hai đối chứng toàn bộ 13 trang trống lưu ý dài, giữ nguyên hint PNG trên trang đang chọn. Cả 8 ZIP cơ bản (104 PNG) giống byte bản #18; 4 ZIP đối chứng bổ sung (52 PNG) cùng manifest, 32 trang mẫu RGBA bằng 0. Lần kiểm tra bảng vật lý ban đầu dừng vì tuple/list của bộ so độc lập; sửa đúng phép chuẩn hóa JSON trên dữ liệu đã lưu, không tải lại, không coi là toàn vòng đầu tiên đạt.
- Gate sửa: test tập trung trích đúng handler và callback App; one actual download/notify, PNG/ZIP chung đúng hai đối số, lỗi không toast thành công; giữ 146 test liên quan và 7 calendar thuần trước, strict renderer/bundle; đúng 12 ZIP thực trong giới hạn đăng ký 20 giây, 156 PNG đầy đủ CRC/RGBA/alpha/pHYs và từng ZIP byte-identical, model/lịch sử/focus/cuộn/source không đổi. Toast duy nhất có đúng nội dung, không tràn và vùng chữ/nút đóng nằm trong khung nhìn; đối chứng toàn13 kiểm tra chuỗi dài nhất trong mẫu thực.
- Không đo tốc độ chung, không khẳng định chất lượng in, hỗ trợ AT/native/Electron/server/Shopify hay toàn bộ npm/hosted CI; PNG đơn HOLD 6 giây trước đây là việc riêng, không đổi giới hạn và không chạy lại. Các đường thông báo lỗi/upload và lưu ý PNG hiện tại giữ nguyên.

## Lịch sử nội dung lớp chữ trong Thuộc tính (01/01/2027)
- Baseline d59e7b982b0a29e38535550f20ce53e8a98e8e37: 12 ca App thật Chromium/Linux tại 1440×900 và 1024×660, áo hai mặt và hai lớp chữ dữ liệu tổng hợp. Hai ca gõ hai ký tự thực rồi rời ô vẫn không bật Hoàn tác; hai ca chỉnh rộng 60→60,5%, Hoàn tác, gõ chữ mới rồi Làm lại đã ghi đè nội dung mới. Ctrl+Z thực khi focus trong textarea phát input historyUndo riêng, không chạy lịch sử toàn Editor. Focus/rời không sửa giữ Làm lại; lớp khóa và đổi lớp là đối chứng. Không có POST hoặc lưu thật. Lượt đầu dừng do lỗi cú pháp Python của quan sát viên riêng trước trình duyệt; 8 gate đầu đạt, chỉ sửa hai dấu nháy trong script và chạy gate thực + hậu kiểm chưa chạy, không phải lỗi sản phẩm hay toàn lượt đầu đạt.
- Gate sửa: tests/editor-text-content-history.test.mjs, kiểm tra các test liên quan, renderer strict/full App và lập lại 12 ca thật. Hai ký tự cùng phiên chỉ một mục lịch sử, Làm lại cũ được xóa khi sửa mới; Hoàn tác/Làm lại qua toolbar sau blur phục hồi snapshot đúng (kể cả phiên focus tiếp theo, hai lớp chữ khác nhau). Native Ctrl+Z trong ô vẫn đi qua thay đổi chữ thông thường, không điều khiển lịch sử toàn Editor; no-op và khóa không tạo sửa ngoài thao tác khóa. Đối chiếu dữ liệu, tên, font, hình học, trạng thái in/giữ bản, ngăn lịch sử, dirty/generation, focus và các đối chứng thực tế; không đổi cơ chế Enter/IME, trường chữ khác hoặc xuất PNG/ZIP; không tuyên bố native/macOS/Windows, đầy đủ CI/npm hay lưu server.

## Thẻ lưới sản phẩm: vùng in mặt sau đã lưu (01/01/2027)
- Baseline 55b186f3e9ab97ef3b7c2a8cbe70eb4b125d959a: App thật Chromium/Linux 1440×900 và 1024×660, mười sản phẩm tổng hợp. Ba catalog hợp lệ chọn vùng chỉ mặt sau đều báo Unknown print surface for this view; nhấn thẻ thật vẫn mở đúng editor mặt sau sạch. Sáu thẻ đối chứng ready đúng pixel, vùng chọn không tồn tại giữ lỗi hiện có, bảng giữ ảnh thu nhỏ mặt trước và khóa catalog hỏng. Lượt đầu gate 10 dừng trước mọi trình duyệt do tên metadata stdin riêng của esbuild; chín gate đầu đạt, chỉ sửa đúng tên khóa và chạy gate 10 cùng ba gate chưa chạy, không đổi build hay dữ liệu.
- Gate sửa: tests/products-card-surface-preview.test.mjs, các test liên quan + renderer strict/full App, đúng cùng hai viewport. Ba thẻ mặt sau phải ready và toàn bộ RGBA canvas trùng từng byte với renderProductMockup thật tham chiếu riêng có góc và cặp ảnh/placement đúng ở 620px/DPR1. Layout chính thức xanh khác ảnh phẳng đỏ, thiếu layout dùng ảnh sau đỏ và placement riêng khác ảnh trước; mặt sau trống không dính ảnh trước. Tham chiếu âm chứng thay ảnh/placement sai, ảnh trống hoặc bỏ layout chính thức phải phân biệt được bằng pixel. Giữ nguyên toàn bộ RGBA các mặt trước mặc định/legacy, wrap ưu tiên mặt trước, tháng lịch, catalog cần sửa và lỗi vùng chọn không tồn tại; bảng ảnh thu nhỏ, hành động mở/quay lại và bản ghi tổng hợp giữ nguyên, không POST hoặc lưu thật. Không tuyên bố native/print/Shopify/hiệu năng/hỗ trợ tất cả catalog hay CI/npm đầy đủ.

## Đổi năm lịch: ngày 29/2 mới không làm mất chủ ý ẩn ngày (01/01/2027)
- Baseline ea3dd687c08807d595c21b5b64a40459cf9e3cc0: kiểm thử trực tiếp model catalog tổng hợp A4, Tháng 2/2027 đã ẩn cả 28 ngày và các lớp khác; đổi sang 2028 sinh đúng đủ 29 ngày nhưng ngày 29 mới hiện và là lớp duy nhất thỏa điều kiện có nội dung đang bật. Hai đối chứng ngày cũ ẩn nhưng ảnh/tiêu đề độc lập hiện, và ngày thường 1 đã xóa cần sinh lại, cũng có ngày 29 mới hiện. Ba test hồi quy đỏ đúng cờ visible; tám test đối chứng cùng 46 test thuần hiện có đạt.
- Gate sửa: tests/calendar-hidden-leap.test.mjs, đúng 17 lượt đọc model tổng hợp, giữ nguyên nguồn, metadata/vùng chọn/biến thể, ngày/geometry/style khóa, lớp người dùng và thứ tự, các trang khác; so hash toàn bộ kết quả A/B với duy nhất việc đổi visible của ngày nhuận mới ở ba mục tiêu. Đúng số ngày ở năm nhuận, không nhuận và thế kỷ; giữ mặc định/hỗn hợp/thiếu cờ hiện/không có ngày trước, không thay thế quy tắc sinh lại ngày đã thuộc lịch trước. Giữ riêng ảnh và tiêu đề đang hiện; trang trống chỉ được xét bằng predicate cấu trúc hiện có.
- Kiểm thử model Node thuần và đường thông báo/ZIP với mock trong bộ test hiện có, không khởi động trình duyệt, không tạo PNG/ZIP thật, không xác nhận UI/native, dữ liệu cửa hàng/Shopify, in vật lý, hiệu năng, toàn bộ npm hay CI hosted. HOLD kiểm tra tiêu đề và môi trường trình duyệt trước đây giữ nguyên, không liên quan thay đổi này.

## Năm lịch: chặn số có phần lẻ trước khi chốt (01/01/2027)
- Baseline d9d6aafd9575ffdb16ce83774c276cfb10b038f5: kiểm thử thuần trích đúng NumberField, props Năm lịch, handler/sync/preflight/updateCatalog và model thật trên catalog tổng hợp 13 trang. Với năm2027 và tiêu đề tháng Hai đã sửa, chốt 2027.5 gọi handler làm sinh lại năm2027 và mất tiêu đề tùy chỉnh; 2028.5 tạo năm2028. Giá trị 1899.5/9999.5 bị giới hạn thành 1900/9999. Cả bốn đường đều ghi một lần vào spy applyDraft với đối số lịch sử true; quan sát raw setter tại lúc chốt, không phải UI đã mount hay lịch sử thực tế. Bốn test hồi quy đỏ đúng việc khôi phục raw; năm nhóm đối chứng và 57 test logic/mock trước đạt, 17 model #22 giống hệt.
- Gate sửa: tests/calendar-year-integer.test.mjs, 25 lượt đọc callback/model: bốn giá trị có phần lẻ phải khôi phục raw năm hiện tại, không gọi handler/sync/preflight/generator hoặc biên cập nhật, giữ nguyên toàn bộ model/tiêu đề; giữ giá trị số nguyên, dạng 2028.0, giới hạn, hiện tại/trống/không hữu hạn và phân số giá/vị trí/cỡ chữ đúng hành vi trước. Gọi bộ sinh lịch tường minh cùng năm vẫn sinh lại như trước, #22 giữ nguyên. So A/B toàn bộ đối chứng; opt-in riêng ô Năm lịch.
- Node/source AST và model thuần, state setter/biên write là spy; không mở trình duyệt, không kiểm chứng phím/IME/UI native, lịch sử thực tế, dữ liệu server/cửa hàng, PNG/ZIP thật, in hoặc CI hosted. HOLD trình duyệt/tiêu đề trước đây là việc riêng.

## Giá biến thể: chặn kết quả không hữu hạn (01/01/2027)
- Baseline aaad13cec4fd08f25b0ecd7579fe4af7cb4ef4e1: kiểm thử logic trích đúng CatalogVariants, VariantCell, helper và kiểm tra vị trí gọi trong ProductEditor. Trên catalog tổng hợp hợp lệ, giá đầu vào hữu hạn 1e308 ở đặt/cộng/phần trăm tạo Infinity trong khoảng xem trước và cập nhật hai biến thể; hai trường hợp hỗn hợp có kết quả hữu hạn ở hàng đầu, Infinity ở hàng sau, vẫn gửi cả kế hoạch cũ. Chốt giá riêng tạo raw Infinity, callback một lần. Cả sáu model callback cũ bị validator thật từ chối “Invalid variant price”; sáu test đỏ đúng kỳ vọng sửa, ba nhóm đối chứng đạt. 89 test liên quan có sẵn và 17/25 kết quả model PR #22/#23 không đổi.
- Gate sửa: tests/catalog-variant-finite-price.test.mjs, 37 lượt đọc nguồn/model, sáu mục tiêu phải giữ nguyên toàn bộ model và không có callback: năm kế hoạch từ chối toàn bộ, nút Áp dụng có thuộc tính disabled, ô riêng khôi phục raw 12.25. 31 đối chứng phải giống hệt, gồm biến thể tắt có giá cực lớn, giá hữu hạn lớn không bị thêm trần, đặt giá chủ ý, làm tròn, âm về 0, trống/không hữu hạn, không đổi tương đối và giữ nguyên ID/SKU/cờ override. Chỉnh giá nhiều sản phẩm và validator thật không đổi. Lần đầu checker riêng đếm nhầm tiền tố proof của gate trước; raw năm gate đều đạt, tiếp tục bốn gate chưa chạy sau kiểm chứng, không chạy lại.
- Đây là test Node thuần với JSX/props/callback nguồn được trích, setter và ranh giới cập nhật là spy; gọi trực tiếp callback để kiểm tra guard, không phải thao tác UI/browser. Không có kiểm chứng UI native/phím, lịch sử thực tế, lưu/giá thật, Shopify, PNG/ZIP thật, in, hiệu năng, toàn bộ npm hay CI hosted. HOLD trình duyệt/tiêu đề trước đây giữ nguyên.

## Phím mũi tên ở giới hạn vùng in không ghi lịch sử giả (01/01/2027)
- Baseline c0a2bc37165e1457cf0695853acaa270ac370eb9: trích đúng callback phím/fit/patch/write/update/sync/applyDraft/pushHistory cùng shared fit/validator. Chín fixture tổng hợp: bốn mép gồm Shift, lớp xoay, ảnh nhiều size (gồm size tắt giữ lại), chữ nhiều size, mặt trước/sau legacy. Cả lớp cuối và hash toàn bộ model không đổi, nhưng đường writeLayers vẫn gọi một lần với lịch sử true; setter spy cho thấy past ở mốc 40 bị ghi lại, future từ 2 về 0 và generation/dirty thay đổi dù preventDefault vẫn 1. Chín test đỏ đúng yêu cầu không ghi; ba nhóm đối chứng đạt, 142 test logic/mock liên quan và các proof model 17/25/37 từ PR #22/#23/#24 giữ nguyên.
- Gate sửa: tests/editor-arrow-nudge-noop.test.mjs, 34 lượt đọc nguồn/model. Chín nudge cuối fit giống hệt x/y/rộng/cao/góc xoay phải giữ nguyên full model, past/future, generation/dirty/message setter spy mà vẫn preventDefault; 25 đối chứng phải bằng đúng A/B, gồm dịch một phần đến mép, dịch vào/giữa, xoay/multi-size/legacy, fit thật đổi rộng dù x không đổi, vùng nhập/khóa/tab/hộp thoại, đường Delete/Undo/Redo spy và patch thường cùng/không lịch sử. Chỉ bật điều kiện không đổi vị trí ở caller mũi tên sau chính phép fit của patch; không đổi các đường patch thường.
- Kiểm thử Node nguồn/model thuần với handler sự kiện, setter/state/ref và action boundary spy; không mount React, chưa xác nhận phím/UI native, lịch sử thực tế, lưu/server/cửa hàng, ảnh/ZIP/in, toàn bộ npm hay CI hosted. HOLD trình duyệt/tiêu đề trước đây giữ nguyên.
