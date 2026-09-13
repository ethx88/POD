# Mug satin native-alpha and visual QA

Kết luận front: PASS. Kết luận back khi xét riêng: PASS. Kết luận pair nguyên bản: chưa đạt strict matched framing vì back lớn hơn front; pair dùng được nếu compiler chủ động chuẩn hóa scale theo silhouette.

Hai source đều là native RGBA vuông 1254 x 1254. Front có quai phải, back có quai trái. Cả hai giữ bề mặt satin-matte charcoal với gradient khuếch tán mềm, không có dải phản xạ dọc, window panel hoặc plastic shine như candidate diptych bị loại. Thân thẳng, vành mảnh, artwork area trống và tự nhiên. Quai cong liên tục, hai điểm nối không bị đứt.

Alpha kỹ thuật sạch ở cả hai file. Tại alpha >= 16, mỗi ảnh có đúng một connected component, không detached pixel và đúng một lỗ quai. Pixel RGB trắng bán trong suốt có alpha tối đa 2. Composite xám/tối ở 887 không cho thấy white matte, fringe hoặc cast shadow.

Framing front tại alpha >= 16 có bbox 908 x 811 pixel, tương đương 72,4% chiều rộng và 64,7% chiều cao canvas. Back có bbox 1024 x 931 pixel, tương đương 81,7% chiều rộng và 74,2% chiều cao. Back lớn hơn front khoảng 12,8% theo chiều rộng và 14,8% theo chiều cao. Không có chỉnh sửa scale nào được áp vào source.

Số liệu đầy đủ: `mug-satin-front-qa-report.json`, `mug-satin-back-qa-report.json`. Evidence: `mug-satin-{front,back}-{gray,dark}-887.png`.
