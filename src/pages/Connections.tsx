import {useState} from 'react';
import {
  CheckCircle2, ExternalLink, KeyRound, Pencil, PlugZap, Plus, RefreshCw, ShieldCheck,
  ShoppingBag, Store as StoreIcon, Trash2, Type,
} from 'lucide-react';
import type {AppState, Connection, Mockup, Order, Product, Store} from '../../shared/types';
import {api, dateLabel, dateTimeLabel, deleteRecord, newId, saveRecord} from '../lib/api';
import {StorefrontConnection} from '../components/StorefrontConnection';
import {Chips, Empty, IconButton, Modal, PageHeader, StatusPill, Submit, TableWrap, ViewToggle} from '../components/ui';
import {NumberField} from '../components/fields';
import {ROTATE_SNAP_OPTIONS, setDisplaySettings, useDisplaySettings} from '../lib/display-settings';
import {matches, useStudio} from '../studio';
import type {LayoutMode, SidebarMode} from '../studio';
import {countCurrentApprovedMockups} from '../../shared/mockup-readiness.mjs';
import {hasCatalogSnapshot} from '../../shared/catalog.mjs';

const PROVIDER_LABEL: Record<Connection['provider'], string> = {
  'codex-acp': 'Codex · ACP',
  'claude-acp': 'Claude · ACP',
  openai: 'OpenAI · API',
  anthropic: 'Claude · API',
};

const isClaude = (provider: Connection['provider']) => provider === 'anthropic' || provider === 'claude-acp';

/* ===================== Kết nối & cài đặt ===================== */

export function ConnectionsPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [edit, setEdit] = useState<Connection | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);

  const connections = state.connections.filter((item) => matches(search, item.name, item.model, PROVIDER_LABEL[item.provider]));

  const add = () => { setEdit({id: newId(), name: 'Codex ACP', provider: 'codex-acp', model: ''}); setSecret(''); };
  const preset = (current: Connection, provider: Connection['provider']) => {
    if (current.provider !== provider) setSecret('');
    setEdit({
    ...current,
    provider,
    hasSecret: current.provider === provider ? current.hasSecret : false,
    name: PROVIDER_LABEL[provider].replace(' · ACP', ' ACP').replace(' · API', ' API'),
    model: provider === 'openai' ? 'gpt-4.1' : provider === 'anthropic' ? 'claude-sonnet-4-6' : '',
    command: undefined,
    args: undefined,
    });
  };

  async function test(connection: Connection) {
    setBusy(true);
    try {
      const result = await api<{message?: string}>(`/api/connections/test/${connection.id}`, {});
      studio.notify(result.message ?? 'Kết nối đã được kiểm tra');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      await studio.refresh();
      setBusy(false);
    }
  }

  function remove(connection: Connection) {
    studio.ask({
      title: 'Gỡ kết nối AI?',
      description: `“${connection.name}” sẽ bị xóa khỏi studio cùng credential đã lưu. Các tác vụ đã chạy vẫn giữ nguyên kết quả.`,
      action: 'Gỡ kết nối',
      onConfirm: async () => {
        try {
          await deleteRecord('connections', connection.id);
          await studio.refresh();
          studio.notify('Đã gỡ kết nối AI');
        } catch (cause) {
          studio.notify((cause as Error).message, {error: true});
        }
      },
    });
  }

  return (
    <>
      <PageHeader
        title="Kết nối & cài đặt"
        description="Dùng API key của bạn hoặc kết nối agent chạy trên máy."
        actions={<button type="button" className="button primary" onClick={add}><Plus size={16} />Thêm kết nối AI</button>}
      />

      <StorefrontConnection />

      <div className="section-head">
        <h2>Kết nối AI</h2>
        <ViewToggle value={studio.view} onChange={studio.setView} />
      </div>

      {!connections.length ? (
        <Empty
          icon={<KeyRound size={26} />}
          title={state.connections.length ? 'Không có kết nối phù hợp' : 'Mang trợ lý AI vào studio'}
          description="Thêm Codex/Claude qua ACP hoặc nhập API key để bắt đầu tạo ảnh và trò chuyện."
          action="Thêm kết nối"
          onAction={add}
        />
      ) : studio.view === 'grid' ? (
        <div className="auto-grid wide">
          {connections.map((connection) => (
            <article className="connection-card" key={connection.id}>
              <div className="top">
                <span className={`provider-mark ${isClaude(connection.provider) ? 'claude' : ''}`}>{isClaude(connection.provider) ? '✳' : '◎'}</span>
                <StatusPill tone={connection.connected ? 'ready' : 'draft'}>{connection.connected ? 'Đã kiểm tra' : 'Chưa kiểm tra'}</StatusPill>
              </div>
              <h3>{connection.name}</h3>
              <p>{connection.provider.includes('acp')
                ? 'Agent Client Protocol · phiên CLI trên máy'
                : `${PROVIDER_LABEL[connection.provider]} · ${connection.model || 'Chưa chọn model'}`}</p>
              {connection.error && <p className="inline-error">{connection.error}</p>}
              <div className="row">
                <button type="button" className="button dark" disabled={busy} onClick={() => test(connection)}><PlugZap size={15} />Kiểm tra</button>
                <span className="spacer" />
                <IconButton label="Cấu hình" onClick={() => { setEdit({...connection}); setSecret(''); }}><Pencil size={15} /></IconButton>
                <IconButton label="Gỡ kết nối" danger onClick={() => remove(connection)}><Trash2 size={15} /></IconButton>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <TableWrap minWidth={640} head={<><th>Kết nối</th><th>Loại</th><th>Model</th><th>Trạng thái</th><th className="right">Thao tác</th></>}>
          {connections.map((connection) => (
            <tr key={connection.id}>
              <td><strong>{connection.name}</strong></td>
              <td>{PROVIDER_LABEL[connection.provider]}</td>
              <td>{connection.provider.includes('acp') ? 'Mặc định của agent' : connection.model || '-'}</td>
              <td><StatusPill tone={connection.connected ? 'ready' : 'draft'}>{connection.connected ? 'Đã kiểm tra' : 'Chưa kiểm tra'}</StatusPill></td>
              <td className="actions-cell">
                <IconButton label="Kiểm tra" disabled={busy} onClick={() => test(connection)}><PlugZap size={15} /></IconButton>
                <IconButton label="Cấu hình" onClick={() => { setEdit({...connection}); setSecret(''); }}><Pencil size={15} /></IconButton>
                <IconButton label="Gỡ kết nối" danger onClick={() => remove(connection)}><Trash2 size={15} /></IconButton>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      <DisplaySettings />

      <div className="section-head"><h2>Bảo mật & dữ liệu</h2></div>
      <div className="security-note">
        <ShieldCheck size={22} />
        <div>
          <strong>Credential được giữ ngoài giao diện và prompt.</strong>
          <p>Bản desktop dùng kho bảo mật của hệ điều hành. Khi chạy server dev độc lập, secret chỉ giữ trong phiên nếu chưa cấu hình mã hóa.</p>
          <p style={{marginTop: 8}}>Design, sản phẩm và template lưu trong SQLite trên máy; ảnh lưu thành file riêng. Nút kiểm tra gọi provider thật: lưu cấu hình chưa đồng nghĩa kết nối thành công.</p>
        </div>
      </div>

      {edit && (
        <Modal title="Cấu hình kết nối AI" width={520} onClose={() => setEdit(null)}>
          <form onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              await saveRecord('connections', {...edit, ...(secret ? {secret} : {})});
              await studio.refresh();
              setEdit(null);
              studio.notify('Đã lưu cấu hình. Bấm Kiểm tra để xác minh kết nối.');
            } catch (cause) {
              studio.notify((cause as Error).message, {error: true});
            } finally {
              setBusy(false);
            }
          }}>
            <label className="field">Loại kết nối
              <select value={edit.provider} onChange={(event) => preset(edit, event.target.value as Connection['provider'])}>
                {Object.entries(PROVIDER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="field">Tên hiển thị
              <input required value={edit.name} onChange={(event) => setEdit({...edit, name: event.target.value})} />
            </label>
            {!edit.provider.includes('acp') ? (
              <>
                <label className="field">Model
                  <input value={edit.model ?? ''} onChange={(event) => setEdit({...edit, model: event.target.value})} placeholder="Model ID của provider" />
                </label>
                <label className="field">API key
                  {edit.needsReconnect && <span>Cần kết nối lại trước khi dùng dịch vụ này. Có thể đóng để tiếp tục làm việc ngoại tuyến.</span>}
                  <input type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={edit.hasSecret ? 'Đã có key, để trống để giữ nguyên' : 'Nhập API key'} />
                </label>
              </>
            ) : (
              <div className="note-card">Adapter ACP dùng model mặc định của agent và phiên đăng nhập CLI trên máy, không cần API key. Kết nối Codex/Claude cần agent tương ứng đã đăng nhập. Bấm Kiểm tra sau khi lưu.</div>
            )}
            <div className="modal-foot"><Submit busy={busy}>Lưu kết nối</Submit></div>
          </form>
        </Modal>
      )}
    </>
  );
}

function DisplaySettings() {
  const studio = useStudio();
  const display = useDisplaySettings();
  return (
    <>
      <div className="section-head"><h2>Hiển thị</h2><span className="note">{studio.workspaceWidth}px · thanh bên {studio.sidebar === 'auto' ? 'tự động' : studio.sidebar === 'open' ? 'luôn mở' : 'luôn thu gọn'}</span></div>
      <div className="panel display-settings">
        <div className="group">
          <span className="eyebrow">Bố cục nội dung</span>
          <div className="chip-row" style={{marginBottom: 0}}>
            <Chips
              value={studio.layout}
              onChange={(id) => studio.setLayout(id as LayoutMode)}
              options={[
                {id: 'fluid', label: 'Fluid - tràn toàn chiều rộng'},
                {id: 'fixed', label: 'Fixed - tối đa 1280px, căn giữa'},
              ]}
            />
          </div>
        </div>
        <div className="group">
          <span className="eyebrow">Thanh bên</span>
          <div className="chip-row" style={{marginBottom: 0}}>
            <Chips
              value={studio.sidebar}
              onChange={(id) => studio.setSidebar(id as SidebarMode)}
              options={[
                {id: 'auto', label: 'Tự động (thu gọn dưới 1100px)'},
                {id: 'open', label: 'Luôn mở'},
                {id: 'closed', label: 'Luôn thu gọn'},
              ]}
            />
          </div>
        </div>
        <div className="group">
          <span className="eyebrow">Thao tác trong editor</span>
          <div className="field-row">
            <NumberField label="Ngưỡng bám (px)" value={display.snapPx} min={2} max={20} step={1} suffix="px" onChange={(value) => setDisplaySettings({snapPx: Math.round(value)})} />
            <NumberField label="Nhịp preview (fps)" value={display.previewFps} min={2} max={30} step={1} suffix="fps" onChange={(value) => setDisplaySettings({previewFps: Math.round(value)})} />
          </div>
          <div className="chip-row" style={{marginBottom: 0}}>
            <Chips
              value={String(display.rotateSnap)}
              onChange={(id) => setDisplaySettings({rotateSnap: Number(id)})}
              options={ROTATE_SNAP_OPTIONS.map((step) => ({id: String(step), label: step === 0 ? 'Xoay tự do' : `Bám ${step}°`}))}
            />
          </div>
        </div>
        <p className="subtle">Chế độ Focus ẩn thanh bên và thanh trên cho editor, Mockup studio và Cá nhân hóa. Nhấn Esc để thoát. Cài đặt hiển thị được lưu theo máy.</p>
      </div>
    </>
  );
}

/* ===================== Cửa hàng ===================== */

const approvedCount = (mockups: Mockup[], product: Product, approvals?: AppState['mockupApprovals']) =>
  countCurrentApprovedMockups(product, mockups, approvals);
const productCanSync = (status: Product['status']) => status === 'ready' || status === 'synced';
const productNeedsCatalogRepair = (product: Product) => Boolean(product.catalog) && !hasCatalogSnapshot(product);
const productEligibleForSync = (mockups: Mockup[], product: Product, approvals?: AppState['mockupApprovals']) =>
  !productNeedsCatalogRepair(product) && productCanSync(product.status) && approvedCount(mockups, product, approvals) > 0;

const storeIdentity = (store: Store) => JSON.stringify([
  store.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, ''),
  store.authMode ?? 'token',
  store.authMode === 'client_credentials' ? (store.clientId ?? '').trim() : '',
]);

function normalizeOrderDomain(domain: string) {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
}

function orderStoreScope(order: Order & {remoteStoreDomain?: string; remoteId?: unknown}, stores: Store[]) {
  const domain = typeof order.remoteStoreDomain === 'string' ? normalizeOrderDomain(order.remoteStoreDomain) : '';
  const current = stores.find(store => store.id === order.storeId);
  const provenOrder = typeof order.remoteId === 'string' && /^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(order.remoteId);
  if (domain && current && provenOrder && normalizeOrderDomain(current.domain) === domain) return {id: current.id, label: current.name};
  return domain
    ? {id: JSON.stringify(['history', order.storeId, domain]), label: domain}
    : {id: JSON.stringify(['legacy', order.storeId]), label: `Không rõ cửa hàng (${order.storeId})`};
}

export function StoresPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [edit, setEdit] = useState<Store | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncStore, setSyncStore] = useState<Store | null>(null);

  const stores = state.stores.filter((store) => matches(search, store.name, store.domain));
  const eligible = state.products.filter((product) => productEligibleForSync(state.mockups, product, state.mockupApprovals));
  const needsRepair = state.products.filter(productNeedsCatalogRepair);
  const blockedSyncMessage = needsRepair.length
    ? 'Có sản phẩm cần sửa catalog. Hãy mở sản phẩm để sửa trước khi đồng bộ; dữ liệu và ảnh đã lưu được giữ nguyên.'
    : 'Cần sản phẩm sẵn sàng và ít nhất một mockup đã duyệt';
  const openSync = (store: Store) => {
    if (!eligible.length) {studio.notify(blockedSyncMessage, {error: true}); return;}
    setSyncStore(store);
  };

  const add = () => { setEdit({id: newId(), name: '', domain: '', authMode: 'token'}); setSecret(''); };

  const editIdentity = (current: Store, patch: Partial<Store>) => {
    const next = {...current, ...patch};
    if (storeIdentity(current) !== storeIdentity(next)) {
      next.hasSecret = false;
      setSecret('');
    }
    setEdit(next);
  };

  async function test(store: Store) {
    setBusy(true);
    try {
      const result = await api<{message?: string}>(`/api/stores/test/${store.id}`, {});
      studio.notify(result.message ?? 'Kết nối Shopify thành công');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      await studio.refresh();
      setBusy(false);
    }
  }

  function remove(store: Store) {
    studio.ask({
      title: 'Gỡ cửa hàng?',
      description: `“${store.name}” sẽ bị xóa khỏi studio cùng credential và các đơn xác định thuộc cửa hàng hiện tại. Lịch sử thuộc cửa hàng cũ hoặc chưa rõ nguồn được giữ lại. Dữ liệu trên Shopify không bị ảnh hưởng.`,
      action: 'Gỡ cửa hàng',
      onConfirm: async () => {
        try {
          await deleteRecord('stores', store.id);
          await studio.refresh();
          studio.notify('Đã gỡ cửa hàng');
        } catch (cause) {
          studio.notify((cause as Error).message, {error: true});
        }
      },
    });
  }

  const readOrders = (id: string) => state.orders.filter((order) => orderStoreScope(order, state.stores).id === id && order.reviewStatus === 'reviewed').length;

  return (
    <>
      <PageHeader
        title="Cửa hàng"
        description="Một bộ sưu tập, nhiều nơi để được khám phá."
        actions={<>
          <ViewToggle value={studio.view} onChange={studio.setView} />
          <button type="button" className="button primary" onClick={add}><Plus size={16} />Kết nối Shopify</button>
        </>}
      />

      {!stores.length ? (
        <Empty
          icon={<StoreIcon size={26} />}
          title={state.stores.length ? 'Không có cửa hàng phù hợp' : 'Kết nối cửa hàng đầu tiên'}
          description="Nhập domain và credential Shopify của bạn. Sản phẩm và đơn được quản lý riêng cho từng store."
          action="Kết nối Shopify"
          onAction={add}
        />
      ) : studio.view === 'grid' ? (
        <div className="auto-grid wide">
          {stores.map((store) => (
            <article className="connection-card" key={store.id}>
              <div className="top">
                <span className="provider-mark store"><ShoppingBag size={19} /></span>
                <StatusPill tone={store.connected ? 'ready' : 'draft'}>{store.connected ? 'Đã kết nối' : 'Chưa kiểm tra'}</StatusPill>
              </div>
              <h3>{store.name || store.domain}</h3>
              <p>{store.domain}</p>
              {store.error && <p className="inline-error">{store.error}</p>}
              <dl className="store-dl">
                <div><dt>Đồng bộ gần nhất</dt><dd>{store.lastSync ? dateLabel(store.lastSync) : 'Chưa đồng bộ'}</dd></div>
                <div><dt>Đơn đã đọc</dt><dd>{readOrders(store.id)}</dd></div>
                <div><dt>Sản phẩm đủ điều kiện</dt><dd>{eligible.length}</dd></div>
              </dl>
              <div className="row">
                <button
                  type="button"
                  className="button dark"
                  disabled={!eligible.length}
                  title={!eligible.length ? blockedSyncMessage : undefined}
                  onClick={() => openSync(store)}
                ><RefreshCw size={15} />Đồng bộ</button>
                <button type="button" className="text-button" disabled={busy} onClick={() => test(store)}>Kiểm tra</button>
                <span className="spacer" />
                <IconButton label="Sửa cửa hàng" onClick={() => { setEdit({...store}); setSecret(''); }}><Pencil size={15} /></IconButton>
                <IconButton label="Gỡ cửa hàng" danger onClick={() => remove(store)}><Trash2 size={15} /></IconButton>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <TableWrap minWidth={720} head={<><th>Cửa hàng</th><th>Domain</th><th>Trạng thái</th><th>Đồng bộ gần nhất</th><th>Đơn đã đọc</th><th className="right">Thao tác</th></>}>
          {stores.map((store) => (
            <tr key={store.id}>
              <td><strong>{store.name || store.domain}</strong></td>
              <td>{store.domain}</td>
              <td><StatusPill tone={store.connected ? 'ready' : 'draft'}>{store.connected ? 'Đã kết nối' : 'Chưa kiểm tra'}</StatusPill></td>
              <td>{store.lastSync ? dateLabel(store.lastSync) : '-'}</td>
              <td>{readOrders(store.id)}</td>
              <td className="actions-cell">
                <IconButton label="Đồng bộ" disabled={!eligible.length} onClick={() => openSync(store)}><RefreshCw size={15} /></IconButton>
                <IconButton label="Kiểm tra" disabled={busy} onClick={() => test(store)}><PlugZap size={15} /></IconButton>
                <IconButton label="Sửa cửa hàng" onClick={() => { setEdit({...store}); setSecret(''); }}><Pencil size={15} /></IconButton>
                <IconButton label="Gỡ cửa hàng" danger onClick={() => remove(store)}><Trash2 size={15} /></IconButton>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      {needsRepair.length > 0 && <p className="inline-error" role="alert">{needsRepair.length} sản phẩm cần sửa catalog trước khi đồng bộ. Dữ liệu và ảnh đã lưu được giữ nguyên.</p>}

      <p className="note-card" style={{marginTop: 16}}>
        <strong>Đồng bộ có kiểm soát.</strong> Mỗi sản phẩm cần ở trạng thái Sẵn sàng và có ít nhất một mockup WebP đã duyệt. Luồng mặc định thêm hoặc cập nhật ảnh đã duyệt trên bản nháp Shopify. Bỏ duyệt trong studio không tự xóa ảnh đã có trên Shopify.
      </p>

      {edit && (
        <Modal title={edit.name ? 'Sửa cửa hàng' : 'Kết nối Shopify'} width={520} onClose={() => setEdit(null)}>
          <form onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              await saveRecord('stores', {...edit, ...(secret ? {secret} : {})});
              await studio.refresh();
              setEdit(null);
              studio.notify('Đã lưu cửa hàng. Bấm Kiểm tra để xác minh quyền truy cập.');
            } catch (cause) {
              studio.notify((cause as Error).message, {error: true});
            } finally {
              setBusy(false);
            }
          }}>
            <label className="field">Tên cửa hàng
              <input required value={edit.name} onChange={(event) => setEdit({...edit, name: event.target.value})} placeholder="Thương hiệu của tôi" />
            </label>
            <label className="field">Shopify domain
              <input required value={edit.domain} onChange={(event) => editIdentity(edit, {domain: event.target.value})} placeholder="your-store.myshopify.com" />
            </label>
            <label className="field">Xác thực
              <select value={edit.authMode ?? 'token'} onChange={(event) => editIdentity(edit, {authMode: event.target.value as Store['authMode']})}>
                <option value="token">Admin API access token</option>
                <option value="client_credentials">Client ID + Client secret</option>
              </select>
            </label>
            {edit.authMode === 'client_credentials' && (
              <label className="field">Client ID
                <input required value={edit.clientId ?? ''} onChange={(event) => editIdentity(edit, {clientId: event.target.value})} />
              </label>
            )}
            <label className="field">{edit.authMode === 'client_credentials' ? 'Client secret' : 'Admin API access token'}
              {edit.needsReconnect && <span>Cần kết nối lại trước khi dùng dịch vụ này. Có thể đóng để tiếp tục làm việc ngoại tuyến.</span>}
                  <input type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={edit.hasSecret ? 'Để trống để giữ credential hiện tại' : 'Credential riêng của store'} />
            </label>
            <p className="subtle">Đổi domain, phương thức xác thực hoặc Client ID cần nhập credential mới. Token cần quyền đọc/ghi sản phẩm và đọc đơn cho tính năng tương ứng. Client credentials chỉ áp dụng khi app/store đáp ứng điều kiện Shopify.</p>
            <div className="modal-foot"><Submit busy={busy}>Lưu cửa hàng</Submit></div>
          </form>
        </Modal>
      )}

      {syncStore && <SyncDraftModal store={syncStore} onClose={() => setSyncStore(null)} />}
    </>
  );
}

export function SyncDraftModal({store, onClose}: {store: Store; onClose: () => void}) {
  const studio = useStudio();
  const {state} = studio;
  const candidates = state.products.filter((product) => productEligibleForSync(state.mockups, product, state.mockupApprovals));
  const [productId, setProductId] = useState(()=>new URLSearchParams(window.location.hash.split('?')[1]).get('product')??candidates[0]?.id??'');
  const [reconcile, setReconcile] = useState<{remoteTitle?: string; remoteUpdatedAt?: string; status?: string; localTitle: string; pendingCreate?: boolean; recoverable?: boolean; requiresRemoteConfirmation?: boolean} | null>(null);
  const [busy, setBusy] = useState(false);

  const product = state.products.find((item) => item.id === productId);
  const needsRepair = Boolean(product && productNeedsCatalogRepair(product));
  const approved = product && !needsRepair ? approvedCount(state.mockups, product, state.mockupApprovals) : 0;
  const canSync = Boolean(product && productEligibleForSync(state.mockups, product, state.mockupApprovals));

  return (
    <Modal title={`Đồng bộ bản nháp → ${store.domain}`} width={560} onClose={onClose}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (!canSync) return;
        setBusy(true);
        try {
          const result = await api<{message?: string}>(`/api/stores/${store.id}/sync`, {productId, publish: false});
          await studio.refresh();
          studio.notify(result.message ?? 'Đã đồng bộ bản nháp Shopify');
          onClose();
        } catch (cause) {
          studio.notify((cause as Error).message, {error: true});
        } finally {
          setBusy(false);
        }
      }}>
        <label className="field">Sản phẩm
          <select required value={productId} onChange={(event) => { setProductId(event.target.value); setReconcile(null); }}>
            <option value="" disabled>Chọn sản phẩm</option>
            {state.products.map((item) => (
              <option key={item.id} value={item.id} disabled={productNeedsCatalogRepair(item)}>
                {item.title} · {productNeedsCatalogRepair(item) ? 'Cần sửa catalog' : productCanSync(item.status) ? (item.status === 'synced' ? 'Đã đồng bộ' : 'Sẵn sàng') : 'Chưa sẵn sàng'} · {productNeedsCatalogRepair(item) ? 0 : approvedCount(state.mockups, item, state.mockupApprovals)} ảnh duyệt
              </option>
            ))}
          </select>
        </label>
        <dl className="dl-grid">
          <div><dt>Trạng thái</dt><dd>{product ? (productCanSync(product.status) ? (product.status === 'synced' ? 'Đã đồng bộ' : 'Sẵn sàng') : 'Chưa sẵn sàng') : '-'}</dd></div>
          <div><dt>Media WebP</dt><dd>{approved} ảnh đã duyệt</dd></div>
          <div><dt>Giá</dt><dd>{product?.price ?? 0} · theo tiền tệ store</dd></div>
        </dl>
        {needsRepair ? <p className="inline-error" role="alert">Catalog đã lưu không hợp lệ. Hãy mở sản phẩm để sửa catalog trước khi đồng bộ; dữ liệu và ảnh đã lưu được giữ nguyên.</p> : !canSync && <p className="inline-error">Hãy đánh dấu sản phẩm Sẵn sàng và duyệt ít nhất một mockup WebP trước khi đồng bộ.</p>}
        <p className="subtle">Thao tác này tạo hoặc cập nhật bản nháp sản phẩm và thêm các ảnh đã duyệt lên đúng cửa hàng đã chọn. Ảnh đã bỏ duyệt không tự bị xóa khỏi Shopify.</p>
        <button type="button" className="text-button" disabled={busy || !canSync} onClick={async () => {
          if (!canSync) return;
          setBusy(true);
          try {
            setReconcile(await api(`/api/stores/${store.id}/reconcile`, {productId}));
          } catch (cause) {
            studio.notify((cause as Error).message, {error: true});
          } finally {
            setBusy(false);
          }
        }}>Kiểm tra thay đổi trên Shopify</button>
        {reconcile && (
          <div className="warn-card">
            <strong>Đối chiếu trước khi tiếp tục</strong>
            <p>Bản local: {reconcile.localTitle}<br />Trên Shopify: {reconcile.remoteTitle ?? 'Chưa tìm thấy listing của lần tạo đang chờ'} · {reconcile.status ?? 'Pending'}<br />Cập nhật: {reconcile.remoteUpdatedAt ? dateTimeLabel(reconcile.remoteUpdatedAt) : 'Chưa có'}</p>
            {reconcile.pendingCreate && <p>Lần tạo trước đang chờ xác minh. Khôi phục sẽ giữ listing đúng handle nếu đã tạo, hoặc chuẩn bị lần tạo mới nếu Shopify xác nhận chưa có listing. Thao tác này không ghi nội dung lên Shopify.</p>}
            <p>Xác nhận cho phép lần đồng bộ kế tiếp dùng nội dung, giá và size trong app. Bạn vẫn cần bấm Đồng bộ bản nháp để ghi lên store.</p>
            <button type="button" className="button small" style={{marginTop: 8}} disabled={busy || !canSync} onClick={async () => {
              if (!canSync) return;
              setBusy(true);
              try {
                if (reconcile.pendingCreate) {
                  const recovered = await api<typeof reconcile>(`/api/stores/${store.id}/reconcile`, {productId, recoverPendingCreate: true});
                  setReconcile(recovered?.requiresRemoteConfirmation ? recovered : null);
                  studio.notify(recovered?.requiresRemoteConfirmation ? 'Đã khôi phục liên kết. Hãy xác nhận phiên bản Shopify trước khi đồng bộ.' : 'Đã chuẩn bị lại lần tạo. Có thể đồng bộ bản local.');
                } else {
                  await api(`/api/stores/${store.id}/reconcile`, {productId, expectedRemoteUpdatedAt: reconcile.remoteUpdatedAt});
                  setReconcile(null);
                  studio.notify('Đã xác nhận phiên bản Shopify. Có thể đồng bộ lại bản local.');
                }
                await studio.refresh();
              } catch (cause) {
                studio.notify((cause as Error).message, {error: true});
              } finally {
                setBusy(false);
              }
            }}>{reconcile.pendingCreate ? 'Khôi phục lần tạo đang chờ' : 'Xác nhận dùng bản local'}</button>
          </div>
        )}
        <div className="modal-foot">
          <button type="button" className="button" onClick={onClose}>Hủy</button>
          <button className="button primary" type="submit" disabled={busy || !canSync}>{busy ? 'Đang đồng bộ…' : 'Đồng bộ bản nháp'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ===================== Đơn hàng ===================== */

export function OrdersPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [busy, setBusy] = useState(false);
  const [storeFilter, setStoreFilter] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<Order | null>(null);

  const storeOptions = new Map(state.stores.map(store => [store.id, store.name]));
  for (const order of state.orders) {
    const scope = orderStoreScope(order, state.stores);
    storeOptions.set(scope.id, scope.label);
  }
  const orderTimestamp = (order: Order) => typeof order.createdAt === 'string' && Number.isFinite(Date.parse(order.createdAt)) ? order.createdAt : '';
  const scoped = state.orders.filter((order) => !storeFilter || orderStoreScope(order, state.stores).id === storeFilter)
    .sort((a, b) => orderTimestamp(b).localeCompare(orderTimestamp(a)));
  const counts = {
    all: scoped.length,
    unseen: scoped.filter((order) => order.reviewStatus !== 'reviewed').length,
    reviewed: scoped.filter((order) => order.reviewStatus === 'reviewed').length,
  };
  const orders = scoped
    .filter((order) => filter === 'all' || (filter === 'reviewed' ? order.reviewStatus === 'reviewed' : order.reviewStatus !== 'reviewed'))
    .filter((order) => matches(search, order.name, order.financialStatus));

  const storeName = (order: Order) => orderStoreScope(order, state.stores).label;

  async function fetchOrders() {
    setBusy(true);
    const stores = storeFilter ? state.stores.filter((store) => store.id === storeFilter) : state.stores;
    let success = 0;
    for (const store of stores) {
      try {
        await api(`/api/stores/${store.id}/orders`, {});
        success += 1;
      } catch (cause) {
        studio.notify(`${store.name}: ${(cause as Error).message}`, {error: true});
      }
    }
    await studio.refresh();
    setBusy(false);
    if (success) studio.notify(`Đã đọc đơn từ ${success} cửa hàng`);
  }

  async function setReview(order: Order, reviewed: boolean) {
    try {
      await saveRecord('orders', {id: order.id, reviewStatus: reviewed ? 'reviewed' : 'new'});
      await studio.refresh();
      setSelected(null);
      studio.notify(reviewed ? 'Đã đánh dấu kiểm tra nội dung' : 'Đã chuyển đơn về Chưa xem');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  return (
    <>
      <PageHeader
        title="Đơn hàng"
        description="Theo dõi đơn Shopify và nội dung cá nhân hóa ở cùng một nơi."
        actions={(
          <button type="button" className="button primary" disabled={busy || !state.stores.length} onClick={fetchOrders}>
            <RefreshCw size={16} className={busy ? 'spin' : ''} />Lấy đơn từ Shopify
          </button>
        )}
      />
      <div className="chip-row">
        <Chips
          value={filter}
          onChange={setFilter}
          options={[
            {id: 'all', label: 'Tất cả', count: counts.all},
            {id: 'unseen', label: 'Chưa xem', count: counts.unseen},
            {id: 'reviewed', label: 'Đã kiểm tra', count: counts.reviewed},
          ]}
        />
        <span className="spacer" />
        <select className="table-select" aria-label="Lọc cửa hàng" value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}>
          <option value="">Tất cả cửa hàng</option>
          {[...storeOptions].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>

      {!orders.length ? (
        <Empty
          icon={<ShoppingBag size={26} />}
          title={state.orders.length ? 'Không có đơn phù hợp' : 'Đơn hàng sẽ xuất hiện ở đây'}
          description="Kết nối cửa hàng và lấy dữ liệu Shopify để xem đơn thật. Nội dung upload và text được gắn theo từng dòng hàng."
        />
      ) : (
        <TableWrap minWidth={720} head={<><th>Đơn</th><th>Cửa hàng</th><th>Tạo lúc</th><th>Thanh toán</th><th>Dòng hàng</th><th className="right">Tổng</th><th>Kiểm tra</th></>}>
          {orders.map((order) => (
            <tr key={order.id} className="clickable" onClick={() => setSelected(order)}>
              <td><strong>{order.name}</strong></td>
              <td>{storeName(order)}</td>
              <td>{dateTimeLabel(order.createdAt)}</td>
              <td>{order.financialStatus ?? 'Chưa rõ'}</td>
              <td>{order.lineItems?.length ?? 0}{order.lineItemsIncomplete ? ' (chưa đủ)' : ''}</td>
              <td className="right">{order.total} {order.currency}</td>
              <td>
                <StatusPill tone={order.reviewStatus === 'reviewed' ? 'ready' : 'pending'}>
                  {order.reviewStatus === 'reviewed' ? 'Đã kiểm tra' : 'Chưa xem'}
                </StatusPill>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      {selected && (
        <Modal title={`Đơn ${selected.name}`} width={680} onClose={() => setSelected(null)}>
          <dl className="dl-grid">
            <div><dt>Cửa hàng</dt><dd>{storeName(selected)}</dd></div>
            <div><dt>Tạo lúc</dt><dd>{dateTimeLabel(selected.createdAt)}</dd></div>
            <div><dt>Thanh toán</dt><dd>{selected.financialStatus ?? 'Chưa rõ'}</dd></div>
            <div><dt>Giao hàng</dt><dd>{selected.fulfillmentStatus ?? 'Chưa có'}</dd></div>
            <div><dt>Tổng</dt><dd>{selected.total} {selected.currency}</dd></div>
          </dl>
          {selected.lineItemsIncomplete && (
            <p className="inline-error" style={{marginTop: 12}}>Đơn này chưa tải đủ dòng hàng. Hãy kiểm tra đầy đủ trên Shopify trước khi đánh dấu đã xem.</p>
          )}
          <OrderItems items={selected.lineItems ?? []} />
          <div className="modal-foot">
            {selected.reviewStatus === 'reviewed' ? (
              <button type="button" className="button" onClick={() => setReview(selected, false)}>Chuyển về Chưa xem</button>
            ) : (
              <button type="button" className="button primary" disabled={selected.lineItemsIncomplete} onClick={() => setReview(selected, true)}>
                <CheckCircle2 size={16} />Đã kiểm tra nội dung
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

interface OrderLine {
  id?: string;
  title?: string;
  name?: string;
  quantity?: number;
  sku?: string;
  variantTitle?: string;
  customAttributes?: {key: string; value: string}[];
  customizationSnapshotId?: string;
  customizationReviewReason?: string;
}

interface CustomizationSnapshot {
  createdAt: string;
  template: {slots: {id: string; label: string}[]};
  values: Record<string, {type: string; value?: string; name?: string; url?: string}>;
  previewUrl: string;
}

function customizationReviewLabel(reason: string) {
  const labels: Record<string, string> = {
    snapshot_binding_missing: 'Snapshot cũ chưa có liên kết Shopify để xác minh.',
    snapshot_store_mismatch: 'Snapshot thuộc cửa hàng Shopify khác.',
    snapshot_product_mismatch: 'Snapshot thuộc sản phẩm Shopify khác.',
    snapshot_variant_mismatch: 'Snapshot không khớp variant của dòng đơn hàng.',
    order_identity_missing: 'Dòng đơn hàng thiếu thông tin sản phẩm hoặc variant để xác minh.',
    snapshot_not_found: 'Không tìm thấy snapshot đã ghi nhận.',
    snapshot_resolution_failed: 'Không xác minh được snapshot từ dịch vụ cá nhân hóa. Hãy thử đọc lại đơn.',
  };
  return labels[reason] ?? 'Liên kết snapshot chưa được xác minh.';
}

function OrderItems({items}: {items: unknown[]}) {
  const [snapshots, setSnapshots] = useState<Record<string, CustomizationSnapshot>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState('');

  async function load(token: string) {
    if (!(items as OrderLine[]).some(item => item.customizationSnapshotId && !item.customizationReviewReason && item.customAttributes?.some(attribute => attribute.key === '_pod_customization_token' && attribute.value === token))) return;
    setLoading(token);
    try {
      const result = await api<CustomizationSnapshot>(`/api/customize/snapshots/${encodeURIComponent(token)}`);
      setSnapshots((previous) => ({...previous, [token]: result}));
      setErrors((previous) => ({...previous, [token]: ''}));
    } catch (cause) {
      setErrors((previous) => ({...previous, [token]: (cause as Error).message}));
    } finally {
      setLoading('');
    }
  }

  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16}}>
      {(items as OrderLine[]).map((item, index) => {
        const rawToken = item.customAttributes?.find((attribute) => attribute.key === '_pod_customization_token')?.value;
        const token = item.customizationSnapshotId && !item.customizationReviewReason ? rawToken : undefined;
        const snapshot = token ? snapshots[token] : undefined;
        return (
          <article className="order-line" key={item.id ?? index}>
            <div className="head">
              <div>
                <h4>{item.title ?? item.name ?? 'Sản phẩm'}</h4>
                <small>{item.variantTitle}{item.sku ? ` · SKU ${item.sku}` : ''}</small>
              </div>
              <span className="tag-chip">× {item.quantity ?? 1}</span>
            </div>
            {item.customAttributes?.filter((attribute) => !attribute.key.startsWith('_')).map((attribute) => (
              <div className="order-custom" key={attribute.key}>
                <span className="value"><Type size={14} /><strong>{attribute.key}</strong> {attribute.value}</span>
              </div>
            ))}
            {token && (
              <button type="button" className="text-button" disabled={loading === token} onClick={() => load(token)}>
                <ExternalLink size={14} />{loading === token ? 'Đang mở…' : 'Xem nội dung cá nhân hóa'}
              </button>
            )}
            {rawToken && !token && <p className="inline-error">Nội dung cá nhân hóa cần đối chiếu thủ công vì chưa có liên kết snapshot hợp lệ với dòng đơn hàng này.{item.customizationReviewReason && <small> Lý do: {customizationReviewLabel(item.customizationReviewReason)}</small>}</p>}
            {token && errors[token] && (
              <p className="inline-error">{errors[token]} Nội dung cần nằm trên cùng dịch vụ đã nhận upload của khách.</p>
            )}
            {snapshot && (
              <div className="order-custom">
                <img src={snapshot.previewUrl} alt="Artwork khách đã xác nhận" />
                {Object.entries(snapshot.values).map(([id, value]) => (
                  <div className="value" key={id}>
                    <Type size={14} />
                    <strong>{snapshot.template.slots.find((slot) => slot.id === id)?.label ?? 'Nội dung'}</strong>
                    {value.type === 'text' ? <span>{value.value}</span> : <span>{value.name}{value.url && <img src={value.url} alt={value.name ?? 'Ảnh khách upload'} />}</span>}
                  </div>
                ))}
                <small className="subtle">Đã lưu {dateLabel(snapshot.createdAt)}</small>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
