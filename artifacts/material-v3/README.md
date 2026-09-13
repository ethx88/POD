# Bộ nguồn mockup 2D thiết kế lại

Bộ ảnh cũ và contour SVG đã bị user từ chối. Không sửa tiếp hoặc lấy các kiểm tra cũ làm bằng chứng nghiệm thu bộ mới.

## Pipeline hiện tại

- Tạo ảnh sản phẩm graphite gray mới với native RGBA alpha.
- Giữ nguyên source và SHA-256 từ imagegen; chỉ crop ô front/back hoặc vùng hoàn toàn trong suốt, resize và đặt lên stage. Không vẽ, threshold, dilate hay erode alpha sản phẩm. Cửa sổ bố cục có thể bỏ hạt rời alpha=1, có count và alphaSum trong manifest.
- Compile nguồn thành optical RGBA, native coverage và shadow RGBA độc lập. Runtime tô nền tùy chọn, ghép shadow, rồi sản phẩm màu/artwork/optical được mask native coverage đúng một lần.
- Nếp, texture và độ sáng lấy từ nguồn mới; artwork vẫn bị giới hạn trong quad, biến dạng theo gradient vật liệu và độ cong cốc.
- `scripts/material-v3/compile-cloth.mjs` tái tạo cloth/tote outputs. `publish.mjs` ghép các view đã kiểm thành assets `public/mockup-templates/v4/`.
- `create-proof.mjs` tạo trang HTML độc lập để trực tiếp đổi màu và xem alpha.

## Candidate không sử dụng

- White mug imagegen: alpha debris.
- Mug native glossy diptych: phản xạ dọc cứng, cảm giác faceted.
- Blender mug optical passes: alpha đăng ký đúng nhưng thẩm mỹ chưa đủ tự nhiên.
- Hoodie đầu có dây: dây cắt ngang vùng in; thay bằng mẫu hoodie không dây.
- Hoodie cordless đầu: đỉnh hood chạm biên, loại.
- Tshirt back reference-edit: checkerboard bị bake, loại.

Việc test pass hoặc có bản đóng gói không thay thế kiểm tra hình ảnh. Xem `docs/ACCEPTANCE.md` để biết trạng thái bàn giao thực tế.
