# Preview 2D và ảnh WebP cho Shopify

User quyết định thay toàn bộ mockup 3D bằng 2D. Artwork vẫn chịu ảnh hưởng bề mặt, nếp vải và ánh sáng. Shopify nhận ảnh đã xuất, không nhận model.

## Thiết kế

- Ảnh mẫu trước/sau cho áo thun, sweatshirt, hoodie, cốc, tote; poster là giấy/khung 2D.
- Preview và export dùng cùng hàm kết xuất. Canvas in phẳng và metadata placement giữ nguyên, bao gồm giới hạn xoay và tỷ lệ pixel.
- Vùng in được hiệu chỉnh theo mỗi ảnh. Vải có biến dạng theo nếp và sắc độ bề mặt; cốc có độ cong và phản xạ. Đây là xấp xỉ từ ảnh tĩnh.
- Theo phản hồi mới nhất, bỏ tô màu trực tiếp lên RGB của ảnh. Mỗi mẫu có một lớp RGBA vật liệu cố định, chứa bóng, nếp và phản sáng. Runtime ghép lớp màu phẳng phủ toàn khung, artwork đã warp, rồi một ảnh alpha bằng source-over. Ảnh alpha chứa nền xám đục bên ngoài sản phẩm và các mức trong suốt giữ chất liệu bên trong. Không dùng silhouette mask khi đổi màu. Đổi màu chỉ thay lớp màu phẳng; alpha vật liệu không tính lại theo màu.
- Mockup tiêu chuẩn lưu snapshot sản phẩm và mặt ảnh, xuất WebP. Mockup người mẫu giữ recipe cũ, chuyển đầu ra sang WebP.
- Chỉ ảnh đã duyệt được đồng bộ. Backend chuẩn hóa payload WebP thật và chặn non-image trước ghi Shopify; giữ checkpoint và xử lý conflict.
- Bộ Blender cũ được giữ làm lịch sử, không nạp hoặc đóng gói trong bản mới.

## Nghiệm thu

1. Kiểm tra từng sản phẩm, trước/sau, màu sáng/tối, chữ và hình tròn.
2. Preview, ảnh lưu và WebP xuất phải cùng placement; mặt sau không lấy nhầm artwork trước.
3. Xoay hoặc nhập vị trí sát biên không vượt vùng in; resize app không cắt preview.
4. Fixture Shopify kiểm MIME, filename, bytes WebP và retry; không ghi store thật trong task.
5. Build macOS/Windows; chạy app macOS đóng gói với dữ liệu QA cô lập, xác minh lưu/export/restart. Ký lại bằng chứng chỉ local đã được user cho phép. Windows chỉ báo runtime pass khi thực chạy được Windows.
