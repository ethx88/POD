# Mục tiêu triển khai và nghiệm thu

Hoàn thiện POD Studio để người dùng tạo sản phẩm từ design và mockup WebP đã duyệt, đồng bộ bản nháp lên eCuzy đúng ảnh, màu/size và giá, cập nhật và retry không tạo trùng, phát hiện xung đột và đọc đơn đúng dữ liệu. Storefront HTTPS cùng tích hợp theme cho khách nhập text/ảnh vào slot cố định, xem preview, thêm giỏ hàng và giữ snapshot riêng theo dòng đơn kể cả khi desktop tắt. Bản Windows phải chạy thực tế, lưu và khôi phục dữ liệu; bản macOS chạy local bằng cấu hình tài khoản hiện có, ký và xác minh local; CI tự chạy test, build và kiểm tra bản đóng gói trên hai OS.

Nghiệm thu qua ứng dụng chạy thật, Shopify eCuzy trong in-app browser user chỉ định, endpoint HTTPS, snapshot/đơn kiểm thử và Windows runtime và bản macOS local thực. Ghi artifact và pass/fail/chưa kiểm cho từng luồng; không dùng fixture hay build thay bằng chứng live. Giữ dữ liệu hiện có, chỉ dùng sản phẩm và dữ liệu kiểm thử riêng; không thu tiền, gửi thông báo cho khách, sửa sản phẩm/theme hiện có ngoài phần tích hợp cần thiết, hoặc in credential. Hoàn thành cả ba luồng và sửa failure trong scope; khi thiếu quyền hoặc hạ tầng bắt buộc, chuẩn bị phần reviewable còn làm được và nêu chính xác bước cần user.

Đây là bản mục tiêu làm việc. User yêu cầu triển khai qua skill nhưng chưa yêu cầu rõ activate persistent goal; không gọi create_goal.

Cập nhật user: dùng tài khoản local ho@thuongtin.com trên máy trước; notarization và phát hành chính thức để sau. Cloudflare đích là Ho@thuongtin.com, account 31c6286f65f3f17c109c51e75c4a228e.
