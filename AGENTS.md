# POD Studio

## Product template workflow

- Khi tạo mới, thay ảnh mẫu, thêm loại sản phẩm hoặc thay đổi cơ chế mockup, đọc `docs/PRODUCT-TEMPLATE-WORKFLOW.md` và phần hiện tại trong `docs/PHOTO-ASSETS.md` trước.
- Dùng `scripts/product-templates/build.mjs --spec <repo-relative-json>` để build nguồn native RGBA thành artifact review. Ví dụ spec nằm trong `scripts/product-templates/specs/`.
- Runtime hiện dùng native-alpha-v4: background, shadow và sản phẩm độc lập. Ghép màu/artwork/optical của sản phẩm trước, áp native coverage đúng một lần. Không dò màu background, vẽ lại contour SVG hoặc co/nở alpha để che lỗi source.
- Source bị cắt, quai/lỗ sai, hạt rời nhìn thấy hoặc background bị bake phải tạo lại. Giữ source gốc, provenance và SHA-256. Chỉ bỏ alpha=1 ngoài cửa sổ bố cục theo contract compiler và ghi evidence.
- Nghiệm thu hình ảnh bằng full-size và biên phóng lớn trên nhiều màu sản phẩm/nền, cùng WebP thực xuất từ app. Compile hoặc test pass không thay thế chất lượng hình ảnh.
- Phân biệt thay template hiện có, thêm style cùng kind và thêm ProductKind mới. Không coi CLI build asset là đã tích hợp catalog, validation, vùng in, recipe hoặc Shopify. Không thêm GLB vào runtime hoặc ép loại mới qua test GLB lịch sử.
- Giữ nguyên dữ liệu và ảnh mockup đã lưu. Khi đổi nguồn hoặc hợp đồng ghép ảnh, xử lý revision/recipe cũ rõ ràng; không âm thầm ghi đè ảnh đã duyệt.
