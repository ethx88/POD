# POD Studio Implementation Plan

**Goal:** Ứng dụng desktop POD cho cá nhân theo PRD, với editor, dữ liệu bền vững, AI, Shopify và customize.
**Architecture:** Electron main chạy dịch vụ HTTP loopback và bảo vệ credential bằng safeStorage. React renderer chỉ gọi API đã giới hạn; scene placement dùng tọa độ chuẩn chung cho 2D/3D/export. Backend có thể chạy độc lập cho storefront nhưng cần cấu hình origin, secret và HTTPS khi triển khai ngoài máy.
**Tech Stack:** Electron, React, TypeScript, Vite, Three.js, SQLite, Node.js, Sharp, ACP SDK.
**Spec:** docs/PRD-v0.1.md

## Constraints

Tiếng Việt có dấu; không dùng U+2014. Giữ PRD. Không sản xuất. Không publish store/deploy/commit. Native worker chỉ ghi trong ownership. Goal.md là tiêu chí thực thi, chưa kích hoạt native goal vì người dùng chưa yêu cầu activate rõ ràng.

## Hợp đồng tích hợp

- `GET /api/state` trả `{designs,products,templates,stores,connections,orders,jobs,mockups}` đều là array.
- `POST /api/records/:collection` upsert record JSON có id hoặc tự cấp id; `DELETE /api/records/:collection/:id` xóa record local.
- `POST /api/assets` nhận `{name,dataUrl}` trả `{id,url,name}`; URL `/assets/:id` dùng được cho canvas và export.
- `POST /api/ai/run` nhận `{connectionId,prompt,kind:'chat'|'image'|'mockup',referenceAssetIds?:string[]}` trả job, poll GET state; job có id,status,output,error,assetUrl.
- `POST /api/ai/cancel/:id`, `POST /api/connections/test/:id`, `POST /api/stores/test/:id`, `POST /api/stores/:id/sync` nhận `{productId,publish:false}` mặc định draft; `POST /api/stores/:id/orders` đọc đơn.
- Backend errors là `{error:string}` với HTTP phù hợp. Không trả credential đã lưu ra UI; connection/store trả `hasSecret` và nhận trường `secret` chỉ khi save.
- Backend entry `server/index.mjs` export `startServer({port,host,dataDir,staticDir,encrypt,decrypt})` trả `{server,port,close}`. Dev port 4318, Vite 5173 proxy `/api` và `/assets`.
- Editor export `ProductEditor({product,onSave,onExport,onChange?})` từ `src/editor/ProductEditor.tsx`; parent truyền product theo shared/types.ts. Editor quản lý upload hoặc chọn artwork bằng `designs` prop; trả toàn product đã chỉnh.
- `ProductPreview({kind,color,artworkUrl,placement,view?,width?,height?})` export từ `src/editor/ProductPreview.tsx` dùng card/mockup; poster chỉ 2D. `placement` tọa độ normalized [0,1] trong vùng thiết kế.

## Workstreams

- [ ] Backend: `server/**`, `tests/server*.test.mjs`, kết nối thật Shopify/API/ACP, SQLite/assets/credential/jobs. Test isolation, validation, retry, snapshot. Worker 1.
- [ ] Editor: `src/editor/**`, `tests/editor*`, 5 model procedural khác nhau, hard constraints, 2D poster/export, custom slots. Worker 2.
- [ ] Parent: package/runtime, shared contracts, React app và CSS, pages quản lý/AI/Shopify/orders/mockup/templates, electron packaging.
- [ ] Storefront: public customize form cố định, shared template snapshot, widget install artifact và backend validation; nối tiếp khi backend contract sẵn.
- [ ] Nghiệm thu: typecheck, unit/integration, build; mở Electron, upload ảnh thật, chỉnh/kiểm biên, lưu/restart, export, template/preview; kiểm tra connection thật nếu được cấp. Review bảo mật và consistency trước kết luận.

## Evidence bắt buộc

File kết quả trong artifacts; report chỉ rõ live vs local vs fixture. Windows build không bằng Windows runtime. UI render không bằng mockup đạt chất lượng. Sửa lỗi thực tế rồi chạy lại phần bị ảnh hưởng.
