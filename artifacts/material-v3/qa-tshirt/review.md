# QA native alpha: T-shirt mới

Kết luận: PASS ở output 887 x 887 khi dùng native alpha. Không thấy viền trắng, mảnh rời hoặc lỗ alpha có thể nhận ra trên nền xám, checker hay nền tối.

## Evidence

- `on-dark-887.png`: viền vai, cổ, tay áo và gấu sạch trên nền `#111318`.
- `on-gray-887.png`: không thấy matte sáng hoặc đường cắt tối quanh silhouette.
- `on-checker-887.png`: alpha chuyển đều theo toàn bộ biên ngoài.
- `alpha-887.png`: silhouette liên tục, không có lỗ bên trong.
- `edge-*-dark-3x.png`: crop nearest-neighbor cho cổ, hai tay áo và gấu.

## Measurements

- Nguồn: RGBA 1254 x 1254.
- Ở ngưỡng alpha >= 16 tại output 887: 1 connected component, 0 detached pixel, 0 hole.
- Ở ngưỡng alpha >= 8 tại output 887: 1 component chính và 1 component rời gồm 4 pixel, alpha tối đa 9. Mức này không nhìn thấy trong composite.
- Pixel mép có RGB trắng tại output 887: 123 pixel, alpha tối đa 7. Không có white matte ở alpha trung bình hoặc cao.
- Phần lớn interior dùng alpha 253/254 thay vì 255. Điều này tương đương độ trong suốt tối đa khoảng 0.8%, không tạo lỗi nhìn thấy trên ba nền đã kiểm.

Số liệu đầy đủ nằm trong `alpha-report.json` và `output-887-report.json`.
