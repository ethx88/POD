import {createCatalogProduct, duplicateCatalogProduct, hasCatalogSnapshot} from '../../shared/catalog.mjs';
import {useState} from 'react';
import {ArrowRight, Plus, RefreshCw, Sparkles, Store as StoreIcon} from 'lucide-react';
import type {Product, Store} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {copyName, dateLabel, deleteRecord, newId, saveRecord} from '../lib/api';
import {PageHeader} from '../components/ui';
import {ProductPreview} from '../editor/ProductPreview';
import {byNewest, now, useStudio} from '../studio';
import type {Page} from '../studio';
import {blankColor, ProductCard} from './Products';
import {SyncDraftModal} from './Connections';

const KINDS = Object.keys(PRODUCT_LABELS) as Product['kind'][];
const PROMPTS = [
  'Thiết kế typography vintage cho áo thun',
  'Họa tiết hoa lá tối giản cho tote',
  'Ảnh nền studio ánh sáng dịu cho mockup',
];

export function HomePage() {
  const studio = useStudio();
  const {state} = studio;
  const [syncStore, setSyncStore] = useState<Store | null>(null);

  const requiresCatalogRepair = (id: string) => {const product = state.products.find((item) => item.id === id); return Boolean(product?.catalog) && !hasCatalogSnapshot(product);};
  const approved = (id: string) => requiresCatalogRepair(id) ? 0 : state.mockups.filter((mockup) => mockup.productId === id && (mockup.status === 'approved' || (!state.products.find((product) => product.id === id)?.catalog && mockup.status === 'ready'))).length;
  const readyToSync = state.products.filter((product) => (product.status === 'ready' || product.status === 'synced') && approved(product.id) > 0).length;
  const pendingMockups = state.mockups.filter((mockup) => requiresCatalogRepair(mockup.productId) || (mockup.status !== 'approved' && (Boolean(state.products.find((product) => product.id === mockup.productId)?.catalog) || mockup.status !== 'ready'))).length;
  const approvedMockups = state.mockups.length - pendingMockups;
  const unseenOrders = state.orders.filter((order) => order.reviewStatus !== 'reviewed').length;
  const runningJobs = state.jobs.filter((job) => job.status === 'running' || job.status === 'queued').length;
  const recent = byNewest(state.products).slice(0, 3);
  function tilePreview(kind: Product['kind']): Product | undefined {
    // Match App.createProduct's first ready type; never opt legacy records into a new asset revision.
    const type = state.productTypes.find(type => type.kind === kind && type.status === 'ready');
    if (!type) return {id: 'preview', title: 'Preview', kind, color: blankColor(kind), artworkUrl: '',
      placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, price: 0, createdAt: '', status: 'draft'};
    try {return createCatalogProduct(type, {id: 'preview-design', title: 'Preview', imageUrl: '', createdAt: '', tags: []}, {id: 'preview'});}
    catch {return undefined;}
  }

  async function duplicate(product: Product) {
    try {
      await saveRecord('products', product.catalog ? duplicateCatalogProduct(product) : {...product,id:newId(),title:copyName(product.title),status:'draft',createdAt:now()});
      await studio.refresh();
      studio.notify('Đã nhân bản sản phẩm');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  async function changeStatus(product: Product, status: Product['status']) {
    try {
      await saveRecord('products', {...product, status});
      await studio.refresh();
      studio.notify(`Đã chuyển “${product.title}” sang ${status === 'draft' ? 'Nháp' : status === 'ready' ? 'Sẵn sàng' : 'Đã đồng bộ'}`);
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  function remove(product: Product) {
    studio.ask({
      title: 'Xóa sản phẩm?',
      description: `“${product.title}” và các mockup đã lưu của nó sẽ bị xóa khỏi studio.`,
      action: 'Xóa sản phẩm',
      onConfirm: async () => {
        try {
          for (const mockup of state.mockups.filter((item) => item.productId === product.id)) {
            await deleteRecord('mockups', mockup.id);
          }
          await deleteRecord('products', product.id);
          await studio.refresh();
          studio.notify('Đã xóa sản phẩm');
        } catch (cause) {
          studio.notify((cause as Error).message, {error: true});
        }
      },
    });
  }

  return (
    <>
      <PageHeader
        title="Tổng quan"
        description="Tiếp tục công việc đang dở hoặc bắt đầu một sản phẩm mới."
      />

      <div className="auto-grid metrics">
        <Metric page="designs" label="Design" value={state.designs.length} hint="trong thư viện" goto={studio.goto} />
        <Metric page="products" label="Sản phẩm" value={state.products.length} hint={`${readyToSync} sẵn sàng đồng bộ`} goto={studio.goto} />
        <Metric page="mockups" label="Mockup chờ duyệt" value={pendingMockups} hint={`${approvedMockups} đã duyệt cho listing`} goto={studio.goto} />
        <Metric page="orders" label="Đơn chưa xem" value={unseenOrders} hint={`${state.stores.length} cửa hàng đã kết nối`} goto={studio.goto} />
      </div>

      {recent.length > 0 && (
        <>
          <div className="section-head">
            <h2>Tiếp tục làm việc</h2>
            <button type="button" className="text-button" onClick={() => studio.goto('products')}>Tất cả sản phẩm<ArrowRight size={14} /></button>
          </div>
          <div className="auto-grid">
            {recent.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                approved={approved(product.id)}
                onOpen={() => studio.openEditor(product)}
                onStatus={(status) => changeStatus(product, status)}
                onDuplicate={() => duplicate(product)}
                onDelete={() => remove(product)}
              />
            ))}
          </div>
        </>
      )}

      <div className="section-head"><h2>Tạo sản phẩm mới</h2></div>
      <div className="auto-grid tight" style={{gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))'}}>
        {KINDS.map((kind) => {
          const preview = tilePreview(kind);
          const surface = preview?.catalog?.typeSnapshot.surfaces.find(surface => surface.id === preview.catalog?.selectedSurfaceId)
            ?? preview?.catalog?.typeSnapshot.surfaces[0];
          return (
          <button type="button" key={kind} className="tile-card" onClick={() => void studio.createProduct(kind)}>
            <span className="tile-image">
              {preview ? <ProductPreview catalog={preview.catalog} surfaceId={surface?.id} templateAssetRevision={preview.templateAssetRevision}
                kind={preview.kind} color={preview.color} mockupBackgroundColor={preview.mockupBackgroundColor} artworkUrl={preview.artworkUrl}
                placement={preview.placement} view={surface && !surface.views.includes('front') ? 'back' : 'front'} />
                : <span>Chưa dựng được mẫu. Kiểm tra cấu hình loại sản phẩm.</span>}
            </span>
            <span className="tile-label">{PRODUCT_LABELS[kind]}<Plus size={15} /></span>
          </button>
        );})}
      </div>

      <div className="auto-grid wide" style={{marginTop: 20}}>
        <section className="panel">
          <div className="section-head" style={{marginTop: 0}}>
            <h2>Cửa hàng</h2>
            <button type="button" className="text-button" onClick={() => studio.goto('stores')}>Quản lý<ArrowRight size={14} /></button>
          </div>
          {state.stores.length ? (
            <div className="shortcut-list">
              {state.stores.slice(0, 3).map((store) => (
                <div className="shortcut-row" key={store.id}>
                  <StoreIcon size={16} />
                  <span className="grow">
                    <strong>{store.name || store.domain}</strong>
                    <small>{store.lastSync ? `Đồng bộ ${dateLabel(store.lastSync)}` : 'Chưa đồng bộ lần nào'} · {readyToSync} sản phẩm sẵn sàng</small>
                  </span>
                  <button
                    type="button"
                    className="button small"
                    disabled={!readyToSync}
                    title={!readyToSync ? 'Cần sản phẩm Sẵn sàng và có mockup đã duyệt' : undefined}
                    onClick={() => setSyncStore(store)}
                  ><RefreshCw size={14} />Đồng bộ</button>
                </div>
              ))}
            </div>
          ) : (
            <>
              <p className="subtle">Chưa có cửa hàng nào. Kết nối Shopify để đẩy bản nháp sản phẩm và theo dõi đơn.</p>
              <button type="button" className="button primary" style={{marginTop: 12}} onClick={() => studio.goto('stores')}><Plus size={15} />Kết nối Shopify</button>
            </>
          )}
        </section>

        <section className="panel">
          <div className="section-head" style={{marginTop: 0}}>
            <h2>Trợ lý AI</h2>
            <button type="button" className="text-button" onClick={() => studio.goto('ai')}>Mở trợ lý<ArrowRight size={14} /></button>
          </div>
          <p className="subtle">
            {runningJobs} tác vụ đang chạy · {state.connections.length} kết nối · {state.templates.length} prompt template
          </p>
          <div className="prompt-chips">
            {PROMPTS.map((prompt) => (
              <button type="button" key={prompt} onClick={() => studio.sendToAI(prompt, 'design')}>
                <Sparkles size={13} style={{marginRight: 6, verticalAlign: '-2px'}} />{prompt}
              </button>
            ))}
          </div>
        </section>
      </div>

      {syncStore && <SyncDraftModal store={syncStore} onClose={() => setSyncStore(null)} />}
    </>
  );
}

function Metric({page, label, value, hint, goto}: {page: Page; label: string; value: number; hint: string; goto: (page: Page) => void}) {
  return (
    <button type="button" className="metric-card" onClick={() => goto(page)}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      <span className="hint">{hint}</span>
    </button>
  );
}
