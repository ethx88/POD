# Blender và tài nguyên 3D

## Môi trường local

- Blender 5.2.1 LTS Apple Silicon tại `/Applications/Blender.app`.
- Blender MCP 1.9.1, cài bằng `uv tool install blender-mcp==1.9.1` từ dự án [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp).
- Add-on: `~/Library/Application Support/Blender/5.2/scripts/addons/blender_mcp.py`.
- Codex có entry `mcp_servers.blender`, chạy `~/.local/bin/blender-mcp`, host `127.0.0.1`, port `9876`. Config cũ đã được backup trước khi thêm entry.
- Telemetry tắt ở cả MCP process (`BLENDER_MCP_DISABLE_TELEMETRY=1`) và Blender add-on preferences.
- MCP đã thực hiện initialize, list tools, đọc scene và mở scene cốc bằng `execute_blender_code`. Evidence: `artifacts/blender/mcp-handshake.json`, `mcp-open-mug.json`.

Phiên Codex đang chạy chưa nạp tool mới trực tiếp. Trong phiên này, `scripts/blender/mcp_client.py` dùng MCP Python SDK để gọi chính server đã cài qua stdio. Khi Codex nạp lại cấu hình, entry Blender có thể dùng trực tiếp. Blender phải mở để server có scene điều khiển.

Khởi động Blender cùng MCP:

```sh
BLENDER_MCP_DISABLE_TELEMETRY=1 /Applications/Blender.app/Contents/MacOS/Blender --python scripts/blender/start_mcp.py
```

Kiểm tra kết nối ngay, không cần khởi động lại Codex:

```sh
~/.local/share/uv/tools/blender-mcp/bin/python scripts/blender/mcp_client.py
```

## Nguồn model

- Cốc và tote: mesh gốc tạo bằng `scripts/blender/accessories.py` trong dự án.
- Áo thun: chỉnh từ `toigo_basic_tucked_t-shirt` của Margaret Toigo (header tác giả MRT), giấy phép CC0.
- Sweatshirt: chỉnh từ `toigo_fisherman_sweater` của Margaret Toigo, CC0. Hoodie dùng thân này cùng phần mũ/túi tự dựng.
- Nguồn gói áo: [MakeHuman Community shirts01](https://static.makehumancommunity.org/assets/assetpacks/shirts01.html), [gói CC0](https://files2.makehumancommunity.org/asset_packs/shirts01/shirts01_cc0.zip). Header giấy phép trong source được giữ nguyên.

Các model áo là tài nguyên đã chỉnh từ mesh nền có giấy phép mở; không gọi chúng là tự dựng hoàn toàn từ đầu. Không dùng tài nguyên dịch vụ trả phí, không cần API key dịch vụ tạo 3D.

## Hợp đồng với ứng dụng

GLB dùng Y up, mặt trước hướng +Z. Material `PrintFront` và `PrintBack` nhận artwork theo UV của thân áo, `Fabric` và `Rib` nhận màu sản phẩm. GLB được nạp từ `public/models/`, Vite sao chép sang `dist/models/` khi build.

Vùng in giữ cấu hình trong `src/editor/geometry.mjs`. Nếp lớn thuộc mesh; chi tiết sợi vải thuộc bump map của shader. Artwork nhận chung biến dạng hình học, normals và ánh sáng với vải. Nếp được dựng hoặc tính trước, không có mô phỏng vải thời gian thực trong desktop app. Model là blank đại diện, chưa phải bản đo của một SKU nhà cung cấp cụ thể.

File `.blend` và render kiểm tra nằm trong `artifacts/blender/`. Blender chỉ cần trên máy dựng tài nguyên; người dùng app macOS/Windows không cần cài Blender để xem GLB.

## Ký bản macOS ngày 13/09/2026

Bản `release-blender/mac-arm64/POD Studio.app` đã được ký bằng chứng chỉ local `Developer ID Application: Dat Tran (ZZUFQ976MV)`, có timestamp và Hardened Runtime. `codesign --verify --deep --strict` pass; 20 Mach-O bên trong cũng được xác minh riêng. Evidence: `artifacts/blender/signing-evidence.json`.

POD Studio đã thoát hoàn toàn và không được mở lại sau khi ký theo yêu cầu. Chưa notarize với Apple. Cấu hình build trong `package.json` vẫn dùng ad-hoc; kết quả ký này áp dụng cho bundle nêu trên, không tự áp dụng cho lần build tiếp theo.
