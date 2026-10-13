# Thiết kế lại catalog và UX sản phẩm POD Studio

Ngày: 2026-09-13.

## Trạng thái quyết định

Phạm vi triển khai và bằng chứng hiện tại: `artifacts/catalog-ux/ACCEPTANCE.md`. Bản thiết kế bên dưới còn mô tả hướng mở rộng như heather, tint nhiều vùng và góc nhìn bổ sung; không coi các capability đó đã có khi chưa có asset tương ứng. Luồng hiện tại tạo Product nháp rồi căn từng mẫu trong editor liên kết cùng design.

User đã xác nhận Product Type là một mẫu cụ thể. Một nhóm áo thun có thể chứa nhiều mẫu, mỗi mẫu có chất liệu, bảng màu, giá và vùng in riêng. User yêu cầu bổ sung góc nhìn trước khi bắt đầu implementation. User đã yêu cầu triển khai bằng codex-goal-setter sau khi chốt đặc tả. Tài liệu này là đặc tả được thực thi; evidence được ghi riêng, không suy ra tính năng đã đạt chỉ từ tài liệu.

Yêu cầu trực tiếp: route Product Type; một design áp dụng nhiều sản phẩm; bộ màu theo mẫu; cost và giá bán mặc định theo size; vùng in trước/sau; cơ chế phù hợp cho cốc. Tiếp tục giữ preview 2D, background độc lập, xuất WebP lên Shopify và bảo toàn dữ liệu cũ. Sản xuất/fulfillment nằm ngoài phạm vi, nhưng nhập cost để quản lý giá thuộc yêu cầu mới.

## Mô hình đã chọn

| Đối tượng | Trách nhiệm |
| --- | --- |
| Product family | Nhóm: áo thun, sweatshirt, hoodie, cốc, tote, poster. |
| Product Type | Mẫu cụ thể: form, chất liệu, option, màu, tổ hợp hợp lệ, giá mặc định, vùng in và bộ mockup. |
| Design | Nguồn artwork có phiên bản; có thể có thành phần trước/sau và bản cho nền sáng/tối. |
| Product | Một cấu hình bán của design trên một Product Type, với biến thể và bố cục riêng. |
| Variant | Tổ hợp option hợp lệ được bật bán; ID ổn định, SKU, cost và giá. |
| Store listing | Liên kết Product tới một store; nội dung, giá và trạng thái đồng bộ độc lập. |

Một design áp lên áo regular, hoodie và cốc tạo ba Product theo đề xuất mặc định. Cho phép nhiều Product dùng cùng cặp design/type khi bố cục hoặc nội dung bán khác nhau; batch phải cảnh báo bản tương tự để tránh tạo trùng ngoài ý muốn.

Product Type nội bộ không dùng chung danh tính với trường phân loại productType/category của Shopify. Không dùng tên màu, tên size hoặc vị trí trong mảng làm ID.

## Các cách tổ chức luồng

1. Đi từ Design, chọn nhiều mẫu rồi tạo một bộ sản phẩm: đề xuất làm lối vào chính vì phù hợp thao tác tái sử dụng artwork.
2. Đi từ Product Type, chọn design rồi tạo sản phẩm: giữ làm lối vào phụ cho lúc thử một mẫu mới.
3. Đi từ bảng SKU và nhập hàng loạt: chỉ dùng trong tab biến thể/giá; nếu làm luồng chính sẽ khó kiểm tra bố cục và hình ảnh.

Hai lối vào đầu dùng chung một workspace cấu hình, tránh có hai editor hành xử khác nhau.

## Điều hướng

| Route logic | Màn hình | Thao tác chính |
| --- | --- | --- |
| /product-types | Catalog mẫu sản phẩm | Tạo mẫu, nhân bản, lọc theo nhóm/trạng thái. |
| /product-types/:id | Cấu hình một mẫu | Thông tin; màu và tùy chọn; giá; vùng in; mockup. |
| /designs | Thư viện design | Chọn design, áp dụng lên nhiều mẫu. |
| /designs/:id/apply | Workspace áp design | Chọn mẫu/biến thể, căn chỉnh, kiểm tra, tạo Products. |
| /products | Catalog sản phẩm bán | Tìm/lọc, nhóm theo design/type/store, thao tác hàng loạt. |
| /products/:id | Chi tiết sản phẩm | Thiết kế; biến thể và giá; mockup; nội dung và cửa hàng. |

Route phải giữ được khi reload/back/forward và mở lại cửa sổ desktop. Chọn hash routing tương thích Electron nếu không bổ sung router; không coi việc đổi biến page trong React là đã đáp ứng route.

Sidebar giữ các khu vực AI, prompt, mockup, cá nhân hóa, cửa hàng và đơn hàng hiện có.

## Product Type

### Thông tin và vòng đời

Tên, mã nội bộ, nhóm, mô tả, chất liệu, form, size chart, phân loại Shopify, trạng thái draft/ready/archived. Không tự đặt tên nhà cung cấp hoặc thông số thực cho nguồn ảnh generic hiện có.

Mẫu chỉ ready khi option hợp lệ, giá cần thiết đầy đủ, vùng in hợp lệ và mockup hỗ trợ các hình dáng được bật. Archive mẫu đã được sử dụng thay vì xóa liên kết.

### Màu và option

Mỗi màu có ID, mã, tên, swatch và tham chiếu vật liệu. Bộ màu dùng lại được bằng thao tác sao chép hoặc cập nhật có review; thay palette gốc không âm thầm đổi catalog.

Các option có nhãn theo sản phẩm: Size, Color, Capacity, Dimensions. Màu của cốc hai tông là một cấu hình có body/handle/interior, ví dụ White / Black; không nhất thiết tạo ba option Shopify cho ba vùng tint.

Màu heather cần texture thích hợp. Nếu renderer hoặc asset chưa hỗ trợ, hiển thị thiếu template và không giả lập như màu trơn đã đạt.

Ma trận thể hiện size/dung tích theo hàng, màu theo cột; bật/tắt từng tổ hợp. Đổi tên giữ ID. Không tự sinh lại SKU hoặc tạo biến thể mới chỉ do sắp xếp hàng.

### Cost và giá

Cost và giá bán mặc định nhập theo size, có thể ghi đè theo tổ hợp màu/size. Giá có tiền tệ; lưu số tiền theo quy tắc làm tròn của tiền tệ, không cộng trừ trực tiếp bằng chuỗi giao diện.

UI có chỉnh hàng loạt: giá cố định, cộng số tiền, tăng phần trăm; luôn preview kết quả. Giá bán thấp hơn cost cảnh báo; giá thiếu hoặc không hợp lệ chặn trạng thái ready. Cost chưa biết khác cost bằng 0.

Thứ tự nguồn giá: mặc định type tại phiên bản được chọn, điều chỉnh Product, điều chỉnh store. Không tự quy đổi tiền tệ khi chưa có chính sách tỷ giá rõ ràng. Store khác tiền tệ yêu cầu giá đã xác định cho store đó.

Hiển thị lãi gộp ước tính trước phí nếu cost và giá cùng tiền tệ. Cost không xuất vào mô tả công khai. Nếu đồng bộ cost lên Shopify, ánh xạ tới inventory item của variant.

### Vùng in

Bề mặt in là dữ liệu: ID, tên, kích thước thực, safe area, vùng cấm, độ phân giải khuyến nghị, preset căn chỉnh. Bề mặt có thể có nhiều vùng in định sẵn. Kích thước và asset có thể thay đổi theo size/dung tích.

Một bề mặt có nhiều góc xem. Góc xem tham chiếu mapping của bề mặt lên ảnh, không sở hữu một bản artwork độc lập.

Áo: trước/sau; poster: một bề mặt; tote: các mặt đã có template. Giới hạn transform phải kiểm cả hình sau xoay; không cho vượt vùng hợp lệ. Giữ tỷ lệ hình khi fit, cảnh báo độ phân giải thấp theo kích thước sử dụng thực tế.

Cốc: vùng trải phẳng quanh thân với vùng tránh quai và mép. Ba preset: một phía, hai phía đối diện, wrap liên tục. Góc quai trái/phải/chính diện lấy từ cùng bố cục wrap; không tự mirror chữ. Hai phía dùng hai instance artwork, có thể liên kết nội dung nhưng giữ placement riêng. Dung tích khác phải khai báo profile kích thước tương ứng.

Không suy diễn một cặp ảnh cốc hiện tại là đủ mọi góc wrap. Thiếu ảnh hoặc mapping thì đánh dấu view chưa hỗ trợ và bổ sung asset trước nghiệm thu.

## Workspace áp design hàng loạt

1. Chọn design và phiên bản. Cho gán artwork theo vai trò trước/sau, nền sáng/tối.
2. Chọn nhiều Product Type từ catalog ready, hiển thị số mẫu đã chọn.
3. Chọn các màu/size hợp lệ và xem tổng số biến thể trước khi tạo.
4. Chuyển qua từng mẫu để căn chỉnh; dùng preset theo vùng in, không sao chép mù tọa độ phần trăm giữa các loại.
5. Kiểm tra giá, ảnh và lỗi; tạo các Product nháp bằng một thao tác.

Batch có bản nháp lưu được, tiến độ, lỗi theo mục và thử lại không nhân đôi mục đã thành công. Không tạo Product bán thật khi chỉ tick mẫu. Người dùng có thể quay lại bước trước mà giữ các điều chỉnh.

Mỗi mục có trạng thái: chưa căn chỉnh, thiếu artwork, độ phân giải thấp, thiếu template, sẵn sàng. Chỉnh chung phải cho biết phạm vi: mẫu đang mở hay các mẫu được chọn. Không đổi bố cục riêng ngoài phạm vi đó.

## Bố cục editor

```text
Breadcrumb / Product title                         Save state
Design | Variants & pricing | Mockups | Content & stores
----------------------------------------------------------------
Selected products      Large product preview       Context tools
  Regular tee          View / color / size           Artwork
  Hoodie               switcher                     Align / fit
  Mug                                               Layers
                       Flat print view toggle        Advanced
----------------------------------------------------------------
Validation summary                                  Next action
```

Mockup là canvas chính ở chế độ preview; chuyển sang mặt in phẳng khi chỉnh chi tiết. Cho bật split view để đối chiếu và điều chỉnh tỷ lệ hai vùng. Kích thước sản phẩm tận dụng vùng nhìn; không để hai cột trống lớn với preview nhỏ như hiện tại.

Màu sản phẩm chọn bằng swatch được khai báo; color picker tùy ý chỉ dành cho background hoặc lúc cấu hình type. Size selector đổi đúng print profile/mockup nếu có khác biệt hình dáng.

Thông tin giá, tag, SEO và store ra các tab tương ứng. Inspector chỉ chứa công cụ của đối tượng đang chọn. Phím tắt có nhãn phù hợp macOS/Windows, focus bàn phím rõ và thao tác undo/redo cho layout.

Hiển thị đang lưu/đã lưu/lưu lỗi. Refresh state nền hiện chạy mỗi 3 giây không được ghi đè bản nháp đang sửa. Dùng revision check và lựa chọn giải quyết xung đột khi dữ liệu đã thay đổi.

## Catalog Products, mockup và listing

Products có bảng và lưới: ảnh, tên, design, type, số màu/biến thể, khoảng giá, trạng thái từng store. Bulk action chỉ tác động mục được chọn, thông báo số mục thành công/thất bại.

Mockup gắn với revision Product, màu hoặc appearance profile, view và template revision. Size chung hình dáng dùng chung ảnh; profile hình dáng khác cần ảnh riêng. Cho chọn ảnh hero, thứ tự gallery, bộ nền và xuất WebP. Ảnh nguồn/PNG artwork vẫn giữ riêng.

Đổi background giữ native-alpha-v4: background, shadow, product độc lập; áp coverage đúng một lần. Không threshold màu nền hoặc co/nở alpha. Preview và WebP phải dùng cùng recipe.

Listing mỗi store giữ remote product/variant IDs và SKU ổn định. Tách trạng thái nội bộ draft/ready khỏi trạng thái sync/publication. Có diff trước sync, tiến độ media, thử lại theo store và báo dữ liệu local mới hơn lần sync. Không tự xóa variant remote khi tắt một ô trong ma trận local.

Không coi gắn ảnh featured theo variant là đã có gallery lọc toàn bộ theo màu; hành vi gallery cần kiểm tra theme của store.

## Cá nhân hóa và phiên bản

Giữ các slot khách nhập text/upload ở vị trí định sẵn, với font, giới hạn ký tự, ảnh và fit policy. Nội dung khách nhập lưu theo line item và bản chụp cấu hình đơn, không sinh variant cho mỗi tên hoặc ảnh khách.

Product giữ phiên bản type/design/print profile đã áp dụng. Sửa type mở bảng ảnh hưởng và thao tác áp dụng có chọn lọc. Ảnh đã duyệt hoặc đã dùng trong listing không được tự render đè.

Migration giữ IDs Product, artwork, placement, slots, background, mockup và remoteMaps. Dữ liệu cũ có thể tạo type tương thích theo cấu hình riêng, không gộp khác biệt dựa vào kind. Cost cũ chưa biết để trống; không bịa cost. Migration có backup, version marker, chạy lặp không nhân đôi và kiểm rollback trên dữ liệu disposable.

## Phạm vi tích hợp và nghiệm thu

Các điểm mã hiện tại cần thay trong implementation: shared/types.ts; src/studio.tsx; src/App.tsx; src/lib/api.ts; src/pages/Products.tsx; src/pages/Library.tsx; src/editor/*; src/lib/product-surfaces.*; src/lib/product-mockup.ts; server/storage.mjs; server/index.mjs; server/shopify.mjs. Kiểm tra thêm flow Customize và Mockups vì chúng đang dùng Product/recipe cũ.

Thực hiện theo phụ thuộc: contract và migration; type catalog; batch và editor; mockup/listing integration; runtime và đóng gói. Giữ stack React/TypeScript/Electron/Node/SQLite hiện có. Không thêm renderer 3D, fulfillment connector hoặc thay provider AI cho công việc này.

Các kịch bản bắt buộc:

- Hai type cùng nhóm áo thun có palette, vùng in và giá khác nhau, reload vẫn đúng.
- Một design tạo ba Products; thay bố cục một Product không đổi hai Product còn lại.
- Ma trận thiếu một số tổ hợp màu/size không tạo biến thể ngoài danh sách.
- Giá theo size và override giữ nguyên sau sửa mặc định type, trừ mục được chọn cập nhật.
- Cốc hai phía/wrap hiển thị chữ đúng hướng, tránh quai, đổi dung tích lấy đúng profile.
- Xoay/kéo/resize bị chặn tại vùng in; DPI tính theo kích thước cuối.
- Đổi màu sản phẩm/nền trên preview và WebP; xem full-size, mép áo và lỗ quai phóng lớn. Test số học không thay nghiệm thu thị giác.
- Batch bị gián đoạn/thử lại không tạo trùng; đổi route không mất bản nháp đã lưu.
- Migration chạy lặp giữ danh tính, ảnh đã duyệt, customize và remoteMaps.
- Sync hai store có lỗi riêng, đổi tên màu không tạo trùng variant, ảnh đúng màu; kiểm live chỉ trong quyền đã cấp và phạm vi store được xác định.
- Kiểm desktop macOS thực tế; Windows build và Windows runtime báo riêng, không suy ra runtime từ build.

## Nguồn đối chiếu

- https://shopify.dev/docs/api/admin-graphql/latest/objects/Product
- https://help.shopify.com/en/manual/products/variants/add-variants
- https://shopify.dev/docs/api/admin-graphql/latest/objects/inventoryitem
- https://help.shopify.com/en/manual/products/product-media/add-images-variants
- https://shopify.dev/docs/storefronts/themes/architecture/templates/product/overview

Tài liệu nội bộ liên quan: docs/PRODUCT-TEMPLATE-WORKFLOW.md, docs/PHOTO-ASSETS.md, docs/SHOPIFY-SYNC.md. Khi triển khai, cập nhật workflow tạo template để phân biệt family, type, print surface và view theo contract mới; CLI asset hiện tại chưa tự cung cấp các khả năng đó.
