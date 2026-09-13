import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BookOpen, Camera, ChevronRight, CloudOff, Command, LoaderCircle, LayoutGrid, Maximize2, Minimize2,
  PanelLeftClose, PanelLeftOpen, Search, Settings, Shirt, ShoppingBag, SlidersHorizontal, Sparkles,
  Square, Store as StoreIcon,
} from 'lucide-react';
import type {AppState, Product, ProductKind} from '../shared/types';
import {INITIAL_PLACEMENT, PRODUCT_LABELS} from '../shared/types';
import {api, deleteRecord, downloadBlob, EMPTY_STATE, newId, saveRecord} from './lib/api';
import {Confirm, Segmented, Toast} from './components/ui';
import type {ConfirmRequest, ToastState, ViewMode} from './components/ui';
import {StudioContext, now} from './studio';
import type {AiDraft, AiMode, LayoutMode, Page, SidebarMode, Studio} from './studio';
import {ProductEditor} from './editor/ProductEditor';
import {HomePage} from './pages/Home';
import {ProductsPage} from './pages/Products';
import {LibraryPage} from './pages/Library';
import {AIPage, TemplatesPage} from './pages/AI';
import {ConnectionsPage, StoresPage, OrdersPage} from './pages/Connections';
import {CustomizePage} from './pages/Customize';
import {MockupsPage} from './pages/Mockups';

const NAV = [
  {id: 'home', label: 'Tổng quan', icon: LayoutGrid},
  {id: 'designs', label: 'Thư viện design', icon: BookOpen},
  {id: 'products', label: 'Sản phẩm', icon: Shirt},
  {id: 'mockups', label: 'Mockup studio', icon: Camera},
  {id: 'ai', label: 'Trợ lý AI', icon: Sparkles},
  {id: 'templates', label: 'Prompt template', icon: Command},
  {id: 'customize', label: 'Cá nhân hóa', icon: SlidersHorizontal},
  {id: 'stores', label: 'Cửa hàng', icon: StoreIcon},
  {id: 'orders', label: 'Đơn hàng', icon: ShoppingBag},
] as const;

const OPERATIONS_FROM = 7;
const FOCUS_PAGES: Page[] = ['mockups', 'customize'];
const SEARCH_PLACEHOLDER: Partial<Record<Page, string>> = {
  designs: 'Tìm design, tag…',
  products: 'Tìm sản phẩm…',
  templates: 'Tìm template…',
  stores: 'Tìm cửa hàng…',
  orders: 'Tìm mã đơn…',
  settings: 'Tìm kết nối…',
  mockups: 'Tìm mockup…',
};
const PREFS_KEY = 'pod-studio-display';

interface DisplayPrefs {
  layout: LayoutMode;
  sidebar: SidebarMode;
  view: Partial<Record<Page, ViewMode>>;
}

function readPrefs(): DisplayPrefs {
  const fallback: DisplayPrefs = {layout: 'fluid', sidebar: 'auto', view: {}};
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? {...fallback, ...JSON.parse(raw) as DisplayPrefs} : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [page, setPage] = useState<Page>('home');
  const [editing, setEditing] = useState<Product | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [search, setSearch] = useState('');
  const [prefs, setPrefs] = useState<DisplayPrefs>(readPrefs);
  const [focus, setFocus] = useState(false);
  const [rootWidth, setRootWidth] = useState(1440);
  const [aiDraft, setAiDraft] = useState<AiDraft | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api<AppState>('/api/state');
      setState({...EMPTY_STATE, ...next});
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // display preferences are best-effort only
    }
  }, [prefs]);

  useEffect(() => {
    const element = rootRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => setRootWidth(entries[0].contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const collapsed = prefs.sidebar === 'closed' || (prefs.sidebar === 'auto' && rootWidth - 240 < 1100);
  const canFocus = editing !== null || FOCUS_PAGES.includes(page);
  const focusActive = focus && canFocus;

  const notify = useCallback<Studio['notify']>((message, options) => {
    setToast({message, error: options?.error, undo: options?.undo});
  }, []);

  const goto = useCallback((next: Page) => {
    setPage(next);
    setEditing(null);
    setSearch('');
    setFocus(false);
  }, []);

  const openEditor = useCallback((product: Product) => {
    setEditing(product);
    setPage('products');
    setSearch('');
  }, []);

  const createProduct = useCallback(async (kind: ProductKind, extra?: Partial<Product>) => {
    const product: Product = {
      id: newId(),
      title: `${PRODUCT_LABELS[kind]} mới`,
      kind,
      color: kind === 'mug' ? '#f7f5ef' : '#d8d2b9',
      mockupBackgroundColor: '#e8e6e2',
      price: kind === 'poster' ? 19 : 29,
      artworkUrl: '',
      placement: {...INITIAL_PLACEMENT},
      createdAt: now(),
      status: 'draft',
      sizes: kind === 'mug' ? ['11 oz'] : kind === 'poster' ? ['A3'] : ['S', 'M', 'L', 'XL'],
      exportWidth: 1800,
      exportHeight: 2400,
      slots: [],
      ...extra,
    };
    try {
      await saveRecord('products', product);
      await refresh();
      openEditor(product);
    } catch (cause) {
      notify((cause as Error).message, {error: true});
    }
  }, [notify, openEditor, refresh]);

  const removeWithUndo = useCallback<Studio['removeWithUndo']>(async (collection, record, message) => {
    try {
      await deleteRecord(collection, record.id);
      await refresh();
      notify(message, {
        undo: async () => {
          try {
            await saveRecord(collection, record);
            await refresh();
          } catch (cause) {
            notify((cause as Error).message, {error: true});
          }
        },
      });
    } catch (cause) {
      notify((cause as Error).message, {error: true});
    }
  }, [notify, refresh]);

  const setView = useCallback((mode: ViewMode) => {
    setPrefs((current) => ({...current, view: {...current.view, [page]: mode}}));
  }, [page]);

  const sendToAI = useCallback((prompt: string, mode: AiMode = 'chat') => {
    setAiDraft({prompt, mode});
    goto('ai');
  }, [goto]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (confirmRequest) {
        setConfirmRequest(null);
        event.stopPropagation();
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (focusActive) setFocus(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [confirmRequest, focusActive]);

  const studio = useMemo<Studio>(() => ({
    state,
    refresh,
    notify,
    ask: setConfirmRequest,
    goto,
    openEditor,
    createProduct,
    search,
    view: prefs.view[page] ?? 'grid',
    setView,
    focus: focusActive,
    setFocus,
    layout: prefs.layout,
    setLayout: (layout) => setPrefs((current) => ({...current, layout})),
    sidebar: prefs.sidebar,
    setSidebar: (sidebar) => setPrefs((current) => ({...current, sidebar})),
    workspaceWidth: Math.round(rootWidth - (collapsed ? 64 : 240)),
    aiDraft,
    sendToAI,
    clearAiDraft: () => setAiDraft(null),
    removeWithUndo,
  }), [aiDraft, collapsed, createProduct, focusActive, goto, notify, openEditor, page, prefs, refresh, removeWithUndo, rootWidth, search, sendToAI, setView, state]);

  const pendingMockups = state.mockups.filter((mockup) => mockup.status !== 'approved' && mockup.status !== 'ready').length;
  const unseenOrders = state.orders.filter((order) => order.reviewStatus !== 'reviewed').length;
  const badge = (id: Page) => {
    if (id === 'designs') return state.designs.length ? {value: state.designs.length, gold: false} : null;
    if (id === 'products') return state.products.length ? {value: state.products.length, gold: false} : null;
    if (id === 'mockups') return pendingMockups ? {value: pendingMockups, gold: true} : null;
    if (id === 'orders') return unseenOrders ? {value: unseenOrders, gold: true} : null;
    return null;
  };

  const pageLabel = editing ? editing.title : (NAV.find((item) => item.id === page)?.label ?? 'Kết nối & cài đặt');
  const searchPlaceholder = editing ? undefined : SEARCH_PLACEHOLDER[page];

  return (
    <StudioContext.Provider value={studio}>
      <div className={`app-shell ${focusActive ? 'focus' : ''}`} ref={rootRef}>
        {!focusActive && (
          <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
            <a className="brand" href="#" onClick={(event) => { event.preventDefault(); goto('home'); }}>
              <span className="brand-symbol">p<span /></span>
              {!collapsed && (
                <span>
                  <span className="brand-text">POD<em>studio</em></span>
                  <span className="brand-sub">Không gian cá nhân</span>
                </span>
              )}
            </a>
            <nav>
              {NAV.map(({id, label, icon: Icon}, index) => {
                const info = badge(id);
                return (
                  <div key={id}>
                    {index === OPERATIONS_FROM && <span className="nav-heading">Vận hành</span>}
                    {index === 0 && <span className="nav-heading">Sáng tạo</span>}
                    <button
                      type="button"
                      title={collapsed ? label : undefined}
                      className={`nav-item ${page === id && !editing ? 'active' : ''}`}
                      onClick={() => goto(id)}
                    >
                      <Icon size={18} strokeWidth={1.8} />
                      <span className="nav-label">{label}</span>
                      {info && <span className={`nav-badge ${info.gold ? 'gold' : ''}`}>{info.value}</span>}
                    </button>
                  </div>
                );
              })}
            </nav>
            <div className="sidebar-bottom">
              <div className="local-status" title={error ? 'Dịch vụ chưa sẵn sàng' : 'Dữ liệu lưu trên máy'}>
                <span className={error ? 'status-dot offline' : 'status-dot'} />
                <div>{error ? 'Dịch vụ chưa sẵn sàng' : 'Dữ liệu lưu trên máy'}</div>
              </div>
              <button
                type="button"
                title={collapsed ? 'Kết nối & cài đặt' : undefined}
                className={`nav-item ${page === 'settings' ? 'active' : ''}`}
                onClick={() => goto('settings')}
              >
                <Settings size={18} strokeWidth={1.8} />
                <span className="nav-label">Kết nối & cài đặt</span>
              </button>
              <button
                type="button"
                className="nav-item"
                title={collapsed ? 'Mở rộng thanh bên' : undefined}
                onClick={() => setPrefs((current) => ({...current, sidebar: collapsed ? 'open' : 'closed'}))}
              >
                {collapsed ? <PanelLeftOpen size={18} strokeWidth={1.8} /> : <PanelLeftClose size={18} strokeWidth={1.8} />}
                <span className="nav-label">Thu gọn</span>
              </button>
            </div>
          </aside>
        )}

        <div className="workspace">
          {!focusActive && (
            <div className="topbar">
              <div className="breadcrumb">
                {editing ? <span>Sản phẩm</span> : <span>Không gian cá nhân</span>}
                <ChevronRight size={13} />
                <strong>{pageLabel}</strong>
              </div>
              <div className="topbar-right">
                {searchPlaceholder && (
                  <label className="topbar-search">
                    <Search size={15} />
                    <input placeholder={searchPlaceholder} value={search} onChange={(event) => setSearch(event.target.value)} />
                  </label>
                )}
                <Segmented<LayoutMode>
                  ariaLabel="Bố cục nội dung"
                  value={prefs.layout}
                  onChange={(layout) => setPrefs((current) => ({...current, layout}))}
                  options={[
                    {id: 'fluid', label: <><Maximize2 size={14} /> Fluid</>, title: 'Tràn toàn chiều rộng'},
                    {id: 'fixed', label: <><Square size={14} /> Fixed</>, title: 'Tối đa 1280px, căn giữa'},
                  ]}
                />
                {canFocus && (
                  <button type="button" className="button small" onClick={() => setFocus(true)}>
                    <Maximize2 size={15} />Focus
                  </button>
                )}
                <span className="profile-avatar">E</span>
              </div>
            </div>
          )}

          <main className={`main-content ${prefs.layout === 'fixed' ? 'fixed' : ''} ${editing ? 'editor-main' : ''}`}>
            {error && (
              <div className="error-banner">
                <CloudOff size={18} />{error}
                <button type="button" onClick={refresh}>Thử lại</button>
              </div>
            )}
            {loading ? (
              <div className="loading"><LoaderCircle className="spin" />Đang mở studio…</div>
            ) : editing ? (
              <ProductEditor
                key={editing.id}
                product={editing}
                designs={state.designs}
                onBack={() => setEditing(null)}
                onSave={async (product) => {
                  await saveRecord('products', product);
                  setEditing(product);
                  await refresh();
                  notify('Đã lưu sản phẩm');
                }}
                onExport={(blob, name) => {
                  downloadBlob(blob, name);
                  notify('Đã xuất PNG artwork');
                }}
                onNotify={notify}
                onDuplicate={async (product) => {
                  await saveRecord('products', product);
                  await refresh();
                  openEditor(product);
                  notify('Đã nhân bản sản phẩm');
                }}
                onDelete={(product) => setConfirmRequest({
                  title: 'Xóa sản phẩm?',
                  description: `“${product.title}” và các mockup đã lưu của nó sẽ bị xóa khỏi studio. Sản phẩm đã đồng bộ trên Shopify không bị ảnh hưởng.`,
                  action: 'Xóa sản phẩm',
                  onConfirm: async () => {
                    try {
                      for (const mockup of state.mockups.filter((item) => item.productId === product.id)) {
                        await deleteRecord('mockups', mockup.id);
                      }
                      await deleteRecord('products', product.id);
                      setEditing(null);
                      await refresh();
                      notify('Đã xóa sản phẩm');
                    } catch (cause) {
                      notify((cause as Error).message, {error: true});
                    }
                  },
                })}
              />
            ) : (
              <>
                {page === 'home' && <HomePage />}
                {page === 'designs' && <LibraryPage />}
                {page === 'products' && <ProductsPage />}
                {page === 'mockups' && <MockupsPage />}
                {page === 'ai' && <AIPage />}
                {page === 'templates' && <TemplatesPage />}
                {page === 'customize' && <CustomizePage />}
                {page === 'stores' && <StoresPage />}
                {page === 'orders' && <OrdersPage />}
                {page === 'settings' && <ConnectionsPage />}
              </>
            )}
          </main>
        </div>

        {focusActive && (
          <button type="button" className="exit-focus" onClick={() => setFocus(false)}>
            <Minimize2 size={15} />Thoát Focus
          </button>
        )}
        {confirmRequest && <Confirm request={confirmRequest} onCancel={() => setConfirmRequest(null)} />}
        {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
      </div>
    </StudioContext.Provider>
  );
}
