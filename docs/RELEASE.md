# Desktop release

Hai workflow tách kiểm tra thường xuyên khỏi phát hành có ký:

- `Desktop CI` chạy trên `macos-15` và `windows-2025`. Cả hai runner đều cài dependency từ lockfile, chạy toàn bộ test và build frontend. Windows tạo `win-unpacked` cùng ZIP rồi mở chính executable đã đóng gói, ghi một record, đóng app, mở lại với cùng profile và kiểm tra record vẫn còn. macOS tạo app ad hoc và xác minh cấu trúc chữ ký.
- `Release Desktop` chạy khi đẩy tag `v*` hoặc được gọi thủ công. Job Windows lặp lại smoke runtime trước khi tải artifact lên. Job macOS nhập Developer ID certificate vào keychain tạm, ký bằng `scripts/sign-macos.mjs`, gửi Apple notarization bằng `scripts/notarize-macos.mjs`, staple ticket và kiểm tra bằng `stapler`, Gatekeeper cùng `codesign` trước khi tạo ZIP cuối.

## GitHub secrets cho macOS

Repository cần đủ các secret sau trước khi chạy `Release Desktop`:

| Secret | Nội dung |
| --- | --- |
| `MACOS_CERTIFICATE_BASE64` | Developer ID Application certificate dạng `.p12`, mã hóa base64 một dòng |
| `MACOS_CERTIFICATE_PASSWORD` | Mật khẩu của `.p12` |
| `MACOS_KEYCHAIN_PASSWORD` | Mật khẩu ngẫu nhiên dùng cho keychain tạm trên runner |
| `CSC_NAME` | Tên đầy đủ của identity, ví dụ `Developer ID Application: ... (...)` |
| `APPLE_ID` | Apple ID được phép notarize cho team |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password của Apple ID |
| `APPLE_TEAM_ID` | Team ID gắn với Developer ID certificate |

Workflow chỉ kiểm tra tên secret và truyền giá trị qua environment. Script notarization không ghi credential vào evidence hoặc log. Nếu thiếu secret, job dừng trước khi build release và nêu chính xác tên bị thiếu.

## Chạy kiểm tra cục bộ

Kiểm tra logic release trên mọi hệ điều hành:

```sh
node --test tests/release-pipeline.test.mjs
```

Trên Windows, sau khi build package:

```powershell
npx electron-builder --win dir zip --x64
New-Item -ItemType Directory -Force artifacts/release | Out-Null
node scripts/qa/windows-packaged-smoke.mjs "release/win-unpacked/POD Studio.exe" "artifacts/release/windows-runtime.json" "artifacts/release/windows-runtime.png"
```

Smoke này là kiểm tra runtime thật. Một lần chạy pass phải chứng minh executable mở được, renderer tải xong heading `Tổng quan` cùng nội dung trang chủ ở content viewport desktop tối thiểu 1000 x 640, API hoạt động, ghi dữ liệu thành công và dữ liệu vẫn tồn tại sau khi tiến trình được mở lại. Ngưỡng content viewport đã trừ native window frame khỏi `BrowserWindow` tối thiểu 1050 x 700. CDP chụp renderer thành `windows-runtime.png` để người review kiểm tra trực quan.

Trên macOS, sau khi build package và đã có Developer ID identity trong Keychain:

```sh
app_path="$(find release -maxdepth 2 -type d -name 'POD Studio.app' -print -quit)"
node scripts/sign-macos.mjs "$app_path" "$CSC_NAME" artifacts/release/macos-signing.json
node scripts/notarize-macos.mjs "$app_path" artifacts/release/macos-notarization.json
```

`scripts/notarize-macos.mjs` cũng hỗ trợ `NOTARYTOOL_PROFILE` cho máy local đã lưu credential bằng `xcrun notarytool store-credentials`. GitHub workflow dùng ba biến `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` và `APPLE_TEAM_ID` vì keychain profile không tồn tại trên runner mới.

## Artifact và giới hạn bằng chứng

Mỗi job chỉ tải artifact sau khi tất cả bước xác minh liên quan đã pass. `windows-runtime.json` ghi bằng chứng renderer, startup, API, persist và restart; `windows-runtime.png` là ảnh chụp UI sau restart. Windows ZIP được chuẩn hóa thành `POD-Studio-Windows-x64.zip` thay vì phụ thuộc tên output theo version của electron-builder. macOS app luôn được nén bằng `ditto --keepParent` trước khi upload để giữ executable mode và symlink trong bundle. `macos-signing.json` liệt kê Mach-O đã xác minh; `macos-notarization.json` ghi submission ID, trạng thái Accepted, staple, Gatekeeper và signature verification.

CI local hoặc macOS ad hoc không chứng minh notarization. Chỉ `Release Desktop` pass trên runner có credential mới chứng minh bản macOS đã được Apple chấp nhận và staple. Workflow hiện tạo artifact để tải từ Actions, chưa tự tạo GitHub Release hoặc publish ra bên ngoài.
