import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BookOpen, Camera, Layers, ChevronRight, CloudOff, Command, LoaderCircle, LayoutGrid, Maximize2, Minimize2,
  PanelLeftClose, PanelLeftOpen, Search, Settings, Shirt, ShoppingBag, SlidersHorizontal, Sparkles,
  Square, Store as StoreIcon,
} from 'lucide-react';
import type {AppState, Product, ProductKind} from '../shared/types';
import {INITIAL_PLACEMENT, PRODUCT_LABELS} from '../shared/types';
import {productsInBatchOf, hasCatalogSnapshot} from '../shared/catalog.mjs';
import {api, deleteRecord, downloadBlob, EMPTY_STATE, newId, saveRecord} from './lib/api';
import {isPollingPaused} from './lib/poll-pause';
import {Confirm, Segmented, Toast} from './components/ui';
import type {ConfirmRequest, ToastState, ViewMode} from './components/ui';
import {StudioContext, now} from './studio';
import type {AiDraft, AiMode, LayoutMode, Page, SidebarMode, Studio} from './studio';
import {ProductEditor} from './editor/ProductEditor';
import {ProductTypesPage} from './pages/ProductTypes';
import {ApplyDesignPage} from './pages/ApplyDesign';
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
  {id: 'product-types', label: 'Loại sản phẩm', icon: Layers},
  {id: 'products', label: 'Sản phẩm', icon: Shirt},
  {id: 'mockups', label: 'Mockup studio', icon: Camera},
  {id: 'ai', label: 'Trợ lý AI', icon: Sparkles},
  {id: 'templates', label: 'Prompt template', icon: Command},
  {id: 'customize', label: 'Cá nhân hóa', icon: SlidersHorizontal},
  {id: 'stores', label: 'Cửa hàng', icon: StoreIcon},
  {id: 'orders', label: 'Đơn hàng', icon: ShoppingBag},
] as const;

const OPERATIONS_FROM = 8;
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
  const [route, setRoute] = useState(() => window.location.hash.slice(1) || window.localStorage.getItem('pod-studio-route') || '/home');
  const navigate = useCallback((path:string) => { window.location.hash=path; setRoute(path); }, []);
  useEffect(() => { const change=()=>setRoute(window.location.hash.slice(1)||'/home'); window.addEventListener('hashchange',change); return ()=>window.removeEventListener('hashchange',change); }, []);
  useEffect(()=>{window.localStorage.setItem('pod-studio-route',route);},[route]);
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

  const refreshOrdinalRef = useRef(0);
  const refreshAppliedOrdinalRef = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const ordinal = ++refreshOrdinalRef.current;
    try {
      const next = await api<AppState>('/api/state', undefined, undefined, signal);
      if (ordinal < refreshAppliedOrdinalRef.current) return;
      // A pending or aborted newer read must not hide an otherwise usable outcome.
      refreshAppliedOrdinalRef.current = ordinal;
      setState({...EMPTY_STATE, ...next});
      setError('');
    } catch (cause) {
      if (ordinal < refreshAppliedOrdinalRef.current || (cause as Error).name === 'AbortError') return;
      refreshAppliedOrdinalRef.current = ordinal;
      setError((cause as Error).message);
    } finally {
      if (ordinal >= refreshAppliedOrdinalRef.current) setLoading(false);
    }
  }, []);

  // Polling pauses while the editor holds an unsaved draft or a live drag so the fetch never lands mid interaction.
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => { if (!isPollingPaused()) void refresh(controller.signal); }, 3000);
    return () => { controller.abort(); clearInterval(timer); };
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
  // The switcher strip lists the batch the user actually configured, not every product ever made from the design.
  const relatedProducts = productsInBatchOf(state.products, editing);
  const canFocus = editing !== null || FOCUS_PAGES.includes(page);
  const focusActive = focus && canFocus;

  const notify = useCallback<Studio['notify']>((message, options) => {
    setToast({message, error: options?.error, undo: options?.undo});
  }, []);

  const goto = useCallback((next: Page) => {
    navigate('/'+next);
    setPage(next);
    setEditing(null);
    setSearch('');
    setFocus(false);
  }, [navigate]);

  const applyDesign = useCallback((designId?:string,typeId?:string) => { navigate('/designs/'+encodeURIComponent(designId||'select')+'/apply'+(typeId?'?type='+encodeURIComponent(typeId):'')); setEditing(null); }, [navigate]);

  const openEditor = useCallback((product: Product) => {
    if (product.catalog && !hasCatalogSnapshot(product)) {
      setEditing(null);
      navigate('/products');
      setPage('products');
      setSearch('');
      return;
    }
    setEditing(product);
    navigate('/products/'+encodeURIComponent(product.id));
    setPage('products');
    setSearch('');
  }, [navigate]);

  useEffect(() => {
    const parts=route.split('?')[0].split('/').filter(Boolean);
    const next=parts[0] as Page;
    if(NAV.some(item=>item.id===next)||next==='settings') setPage(next);
    if(next==='products'&&parts[1]) {
      const found=state.products.find(p=>p.id===decodeURIComponent(parts[1]));
      setEditing(found?.catalog && !hasCatalogSnapshot(found) ? null : found??null);
    } else setEditing(null);
  }, [route,state.products]);

  const createProduct = useCallback(async (kind: ProductKind, extra?: Partial<Product>) => {
    const type=state.productTypes.find(t=>t.kind===kind&&t.status==='ready');
    if(type)applyDesign(extra?.designId,type.id);
    else goto('product-types');
  }, [state.productTypes,applyDesign,goto]);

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
    applyDesign,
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
  }), [applyDesign, aiDraft, collapsed, createProduct, focusActive, goto, notify, openEditor, page, prefs, refresh, removeWithUndo, rootWidth, search, sendToAI, setView, state]);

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
        <span className="window-drag" aria-hidden="true" />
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
                <button type="button" onClick={() => void refresh()}>Thử lại</button>
              </div>
            )}
            {loading ? (
              <div className="loading"><LoaderCircle className="spin" />Đang mở studio…</div>
            ) : editing ? (
              <ProductEditor
                key={editing.id}
                product={editing}
                designs={state.designs}
                relatedProducts={relatedProducts}
                onSwitchProduct={async (draft,target)=>{await saveRecord('products',draft);await refresh();openEditor(target);}}
                onBack={() => goto('products')}
                onMockups={async (draft) => { try { await saveRecord('products',draft); await refresh(); navigate('/mockups?product='+encodeURIComponent(draft.id)); } catch(error){notify((error as Error).message,{error:true});} }}
                onStores={async (draft) => { try { await saveRecord('products',draft); await refresh(); navigate('/stores?product='+encodeURIComponent(draft.id)); } catch(error){notify((error as Error).message,{error:true});} }}
                onSave={async (product) => {
                  const saved = await saveRecord<Product>('products', product);
                  setEditing(saved);
                  await refresh();
                  notify('Đã lưu sản phẩm');
                  return saved;
                }}
                onExport={(blob, name, noticeDetail) => {
                  downloadBlob(blob, name);
                  const isZip = name.endsWith('.zip');
                  const success = isZip ? 'Đã xuất bộ artwork ZIP' : 'Đã xuất PNG artwork';
                  notify(isZip && noticeDetail ? `${success}. ${noticeDetail}` : success);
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
                {page === 'designs' && (route.split('?')[0].endsWith('/apply') ? <ApplyDesignPage key={route} designId={route.split('/')[2]==='select'?undefined:decodeURIComponent(route.split('/')[2])} typeId={new URLSearchParams(route.split('?')[1]).get('type')??undefined} onBack={()=>goto('designs')}/> : <LibraryPage />)}
                {page === 'product-types' && <ProductTypesPage typeId={route.split('/')[2] ? decodeURIComponent(route.split('/')[2]) : undefined} onOpen={id=>navigate('/product-types/'+encodeURIComponent(id))} onBack={()=>goto('product-types')} onUse={id=>applyDesign(undefined,id)}/>}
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
