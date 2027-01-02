import {useMemo, useState} from 'react';
import {AlertTriangle, Check, CheckCircle2, Copy, ExternalLink, Layers3, Plus, RefreshCw, Shirt, SlidersHorizontal, Trash2, X} from 'lucide-react';
import type {CatalogVariant, ProductType} from '../../shared/catalog-types';
import type {Product} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, hasCatalogSnapshot, createCatalogProduct, duplicateCatalogProduct, duplicateProductTitle, variantSku, productHasInk, validateCatalogProduct, validateStoreOverrides} from '../../shared/catalog.mjs';
import {constrainSurfacePlacement, fitLayerToSurfaces, resolvePrintSurface} from '../../shared/print-layout.mjs';
import {createCalendarLayers, normalizeCalendarYear} from '../../shared/calendar.mjs';
import {CURRENT_MOCKUP_RECIPE_REVISION, catalogVisualState, countCurrentApprovedMockups} from '../../shared/mockup-readiness.mjs';
import {dateLabel, deleteRecord, newId, saveRecord} from '../lib/api';
import {Chips, Empty, IconButton, Modal, PageHeader, StatusPill, TableWrap, ViewToggle} from '../components/ui';
import type {StatusTone} from '../components/ui';
import {ProductPreview} from '../editor/ProductPreview';
import {byNewest, matches, now, useStudio} from '../studio';
import './products-catalog.css';

const STATUS_LABEL: Record<Product['status'], string> = {draft: 'Nháp', ready: 'Sẵn sàng', synced: 'Đã đồng bộ'};
const STATUS_TONE: Record<Product['status'], StatusTone> = {draft: 'draft', ready: 'ready', synced: 'synced'};

export const blankColor = (kind: Product['kind']) =>
  kind === 'hoodie' ? '#7f8574' : kind === 'tote' ? '#c9b68e' : kind === 'mug' ? '#f7f5ef' : kind === 'poster' ? '#f4efe4' : '#e3ded0';

interface ProductFacts {colors: number; variants: number; minPrice: number; maxPrice: number; currency: string; blockers: string[];}

function readableCatalog(product: Product) {return hasCatalogSnapshot(product) ? product.catalog : undefined;}
function needsCatalogRepair(product: Product) {return Boolean(product.catalog) && !hasCatalogSnapshot(product);}

// The grid previews the stored physical surface, preferring front when that surface supports it.
function productCardPreviewProps(product: Product) {
  const catalog = readableCatalog(product);
  const surfaceId = catalog?.selectedSurfaceId;
  const surface = catalog?.typeSnapshot.surfaces.find(item => item.id === surfaceId);
  const view: 'front' | 'back' = surface?.views.includes('back') && !surface.views.includes('front') ? 'back' : 'front';
  // Authoritative catalog layouts still win in the renderer. Without a layout, pair the
  // selected view with its own flat artwork and placement (an empty back stays empty).
  return {catalog, surfaceId, view,
    artworkUrl: view === 'back' ? product.backArtworkUrl ?? '' : product.artworkUrl,
    placement: view === 'back' ? product.backPlacement ?? product.placement : product.placement};
}

function productFacts(product: Product, approved: number): ProductFacts {
  const catalog = readableCatalog(product);
  const enabled = catalog?.variants.filter((variant) => variant.enabled) ?? [];
  const prices = enabled.length ? enabled.map((variant) => variant.price) : [product.price];
  const blockers: string[] = [];
  if (needsCatalogRepair(product)) blockers.push('Catalog đã lưu không hợp lệ. Cần sửa dữ liệu rõ ràng trước khi tiếp tục.');
  if (!productHasInk(product)) blockers.push('Thiếu artwork');
  if (!approved) blockers.push('Chưa có ảnh mockup duyệt phù hợp hiện tại');
  if (!enabled.length && catalog) blockers.push('Không có biến thể được bật');
  if (prices.some((price) => !Number.isFinite(price) || price <= 0)) blockers.push('Giá bán chưa hợp lệ');
  return {colors: catalog ? new Set(enabled.map((variant) => variant.colorId)).size : 1, variants: catalog ? enabled.length : (product.sizes?.length ?? 1), minPrice: Math.min(...prices), maxPrice: Math.max(...prices), currency: catalog?.typeSnapshot.currency ?? 'USD', blockers};
}

function priceLabel(facts: ProductFacts) {
  const format = new Intl.NumberFormat('vi-VN', {style: 'currency', currency: facts.currency, maximumFractionDigits: facts.currency === 'VND' ? 0 : 2});
  return facts.minPrice === facts.maxPrice ? format.format(facts.minPrice) : `${format.format(facts.minPrice)} - ${format.format(facts.maxPrice)}`;
}

function stableSuffix(value: string) {
  let hash = 2166136261;
  for (const character of value) {hash ^= character.codePointAt(0) ?? 0; hash = Math.imul(hash, 16777619);}
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function typeUpdateVisualSignature(product: Product) {
  if (!product.catalog) return undefined;
  const catalog = product.catalog;
  return catalog.variants.filter(variant => variant.enabled).map(variant => ({
    pair: `${variant.colorId}:${variant.sizeId}`,
    surfaces: catalog.typeSnapshot.surfaces.flatMap(surface => surface.views.map(view => {
      const candidate = {...product, catalog: {...catalog, selectedColorId: variant.colorId, selectedSizeId: variant.sizeId, selectedSurfaceId: surface.id}};
      return {surfaceId: surface.id, view, visual: catalogVisualState(candidate, CURRENT_MOCKUP_RECIPE_REVISION, view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, surface.id)};
    })).sort((left, right) => `${left.surfaceId}:${left.view}`.localeCompare(`${right.surfaceId}:${right.view}`)),
  })).sort((left, right) => left.pair.localeCompare(right.pair));
}

function typeUpdateChangesVisualState(before: Product, after: Product) {
  try {
    const previous = typeUpdateVisualSignature(before), next = typeUpdateVisualSignature(after);
    return previous === undefined || next === undefined || JSON.stringify(previous) !== JSON.stringify(next);
  } catch {return true;}
}

function projectTypeUpdateGroups(current: ProductType, target: ProductType, palette: boolean, prices: boolean, surfaces: boolean): {snapshot: ProductType; error?: string} {
  let snapshot = structuredClone(current);
  if (palette) {
    if (!prices && target.sizes.some(size => !current.sizes.some(existing => existing.id === size.id))) return {snapshot, error: 'Size mới chưa có giá trong sản phẩm. Chọn Giá mặc định cùng Palette & option để cập nhật.'};
    snapshot = {...snapshot, colors: structuredClone(target.colors), sizeLabel: target.sizeLabel,
      sizes: target.sizes.map(size => {
        const existing = current.sizes.find(item => item.id === size.id);
        return {id: size.id, name: size.name, cost: existing ? existing.cost : size.cost, price: existing ? existing.price : size.price, ...(existing?.surfaceOverrides ? {surfaceOverrides: structuredClone(existing.surfaceOverrides)} : {})};
      }),
      combinations: target.combinations.map(combination => {
        const existing = current.combinations.find(item => item.colorId === combination.colorId && item.sizeId === combination.sizeId);
        return {colorId: combination.colorId, sizeId: combination.sizeId, enabled: combination.enabled,
          ...(existing && Object.hasOwn(existing, 'cost') ? {cost: existing.cost} : {}),
          ...(existing && Object.hasOwn(existing, 'price') ? {price: existing.price} : {})};
      })};
  }
  if (prices && target.currency !== current.currency && (snapshot.sizes.some(size => !target.sizes.some(source => source.id === size.id))
    || snapshot.combinations.some(combination => (Object.hasOwn(combination, 'price') || Object.hasOwn(combination, 'cost'))
      && !target.combinations.some(source => source.colorId === combination.colorId && source.sizeId === combination.sizeId)))) {
    return {snapshot, error: 'Không thể đổi tiền tệ khi còn size hoặc tổ hợp thiếu giá đích. Chọn Palette & option cùng Giá mặc định hoặc giữ tiền tệ hiện tại.'};
  }
  if (prices) snapshot = {...snapshot, currency: target.currency,
    sizes: snapshot.sizes.map(size => {const source = target.sizes.find(item => item.id === size.id); return source ? {...size, cost: source.cost, price: source.price} : size;}),
    combinations: snapshot.combinations.map(combination => {
      const source = target.combinations.find(item => item.colorId === combination.colorId && item.sizeId === combination.sizeId);
      if (!source) return combination;
      const next = {...combination};
      if (Object.hasOwn(source, 'cost')) next.cost = source.cost; else delete next.cost;
      if (Object.hasOwn(source, 'price')) next.price = source.price; else delete next.price;
      return next;
    })};
  if (surfaces) snapshot = {...snapshot, sizes: snapshot.sizes.map(size => ({...size, surfaceOverrides: target.sizes.find(item => item.id === size.id)?.surfaceOverrides ? structuredClone(target.sizes.find(item => item.id === size.id)!.surfaceOverrides) : undefined}))};
  return {snapshot};
}

function variantsForTypeUpdate(product: Product, target: ProductType, prices = false) {
  const existing = new Map((product.catalog?.variants ?? []).map((variant) => [`${variant.colorId}:${variant.sizeId}`, variant]));
  return target.combinations.filter((combination) => combination.enabled).map((combination) => {
    const color = target.colors.find((item) => item.id === combination.colorId)!;
    const size = target.sizes.find((item) => item.id === combination.sizeId)!;
    const retained = existing.get(`${color.id}:${size.id}`);
    if (retained) return {...retained, colorName: color.name, colorHex: color.hex, sizeName: size.name, ...(prices ? {cost: Object.hasOwn(combination, 'cost') ? combination.cost ?? null : size.cost, ...(retained.priceOverride ? {} : {price: combination.price ?? size.price})} : {})};
    const candidate = `${product.id}:${color.id}:${size.id}`;
    return {
      id: candidate.length <= 128 ? candidate : `${product.id.slice(0, 64)}:${stableSuffix(product.id)}:${stableSuffix(color.id)}:${stableSuffix(size.id)}`,
      colorId: color.id, sizeId: size.id, colorName: color.name, colorHex: color.hex, sizeName: size.name,
      sku: variantSku(product.id, target.id, color.code, size.id), enabled: true,
      cost: Object.hasOwn(combination, 'cost') ? combination.cost ?? null : size.cost,
      price: Object.hasOwn(combination, 'price') ? combination.price! : size.price,
    } satisfies CatalogVariant;
  });
}

export function ProductsPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [filter, setFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [designFilter, setDesignFilter] = useState('all');
  const [storeFilter, setStoreFilter] = useState('all');
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [priceEditing, setPriceEditing] = useState(false);
  const [updating, setUpdating] = useState<Product | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const listings = state.listingSummaries ?? [];
  const approved = (id: string) => {
    const product = state.products.find((item) => item.id === id);
    return product ? countCurrentApprovedMockups(product, state.mockups, state.mockupApprovals) : 0;
  };
  const all = byNewest(state.products);
  const counts = {all: all.length, draft: all.filter((item) => item.status === 'draft').length, ready: all.filter((item) => item.status === 'ready').length, synced: all.filter((item) => item.status === 'synced').length};
  const products = all
    .filter((product) => filter === 'all' || product.status === filter)
    .filter((product) => typeFilter === 'all' || product.catalog?.typeId === typeFilter)
    .filter((product) => designFilter === 'all' || product.designId === designFilter)
    .filter((product) => storeFilter === 'all' || listings.some((listing) => listing.productId === product.id && listing.storeId === storeFilter))
    .filter((product) => matches(search, product.title, product.tags, readableCatalog(product)?.typeSnapshot.title, PRODUCT_LABELS[product.kind], state.designs.find((design) => design.id === product.designId)?.title));
  const visibleIds = products.map((product) => product.id);
  const visibleSelected = visibleIds.filter((id) => selected.has(id));
  const selectedProducts = all.filter((product) => selected.has(product.id) && !needsCatalogRepair(product));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  function toggleSelected(id: string) {setSelected((current) => {const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next;});}
  function toggleVisible() {setSelected((current) => {const next = new Set(current); if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id)); else visibleIds.forEach((id) => next.add(id)); return next;});}

  async function changeStatus(product: Product, status: Product['status']) {
    if (needsCatalogRepair(product)) {studio.notify('Catalog đã lưu cần sửa dữ liệu rõ ràng.', {error: true}); return;}
    if (status === 'synced') {studio.notify('Trạng thái đồng bộ được cập nhật từ listing của cửa hàng.', {error: true}); return;}
    const facts = productFacts(product, approved(product.id));
    if (status === 'ready' && facts.blockers.length) {studio.notify(`Chưa thể sẵn sàng: ${facts.blockers.join(', ')}.`, {error: true}); return;}
    try {await saveRecord('products', {...product, status}); await studio.refresh(); studio.notify(`Đã chuyển “${product.title}” sang ${STATUS_LABEL[status]}`);}
    catch (cause) {studio.notify((cause as Error).message, {error: true});}
  }

  async function duplicate(product: Product) {
    if (needsCatalogRepair(product)) {studio.notify('Catalog đã lưu cần sửa dữ liệu rõ ràng.', {error: true}); return;}
    try {
      const copied = product.catalog
        ? duplicateCatalogProduct(product, {id: newId(), now: now()})
        : {...structuredClone(product), id: newId(), title: duplicateProductTitle(product.title), revision: undefined, status: 'draft' as const, createdAt: now(), slots: product.slots?.map((slot) => ({...slot, id: newId()})) ?? []};
      await saveRecord('products', copied); await studio.refresh(); studio.notify('Đã nhân bản sản phẩm');
    } catch (cause) {studio.notify((cause as Error).message, {error: true});}
  }

  function remove(product: Product) {
    studio.ask({title: 'Xóa sản phẩm?', description: `“${product.title}” và các mockup đã lưu của nó sẽ bị xóa khỏi studio. Sản phẩm đã đồng bộ trên Shopify không bị ảnh hưởng.`, action: 'Xóa sản phẩm', onConfirm: async () => {
      try {await deleteRecord('products', product.id); setSelected((current) => {const next = new Set(current); next.delete(product.id); return next;}); await studio.refresh(); studio.notify('Đã xóa sản phẩm');}
      catch (cause) {studio.notify((cause as Error).message, {error: true});}
    }});
  }

  async function markSelectedReady() {
    const drafts = selectedProducts.filter((product) => product.status === 'draft');
    if (!drafts.length) {studio.notify('Các sản phẩm đã chọn đã sẵn sàng hoặc đã đồng bộ.'); return;}
    const eligible = drafts.filter((product) => !productFacts(product, approved(product.id)).blockers.length);
    if (!eligible.length) {studio.notify('Các sản phẩm đã chọn chưa đủ artwork, giá và mockup duyệt.', {error: true}); return;}
    setBulkBusy(true);
    const results: PromiseSettledResult<unknown>[] = [];
    for (const product of eligible) {
      try {results.push({status: 'fulfilled', value: await saveRecord('products', {...product, status: 'ready'})});}
      catch (reason) {results.push({status: 'rejected', reason});}
    }
    const failures = drafts.filter((product) => !eligible.includes(product)).map((product) => `${product.title}: ${productFacts(product, approved(product.id)).blockers.join(', ')}`);
    results.forEach((result, index) => {if (result.status === 'rejected') failures.push(`${eligible[index].title}: ${result.reason instanceof Error ? result.reason.message : 'Lưu thất bại'}`);});
    await studio.refresh(); setBulkBusy(false);
    studio.notify(failures.length ? `Đã cập nhật ${results.filter((result) => result.status === 'fulfilled').length}/${drafts.length}. Lỗi: ${failures.join('; ')}` : `Đã chuyển ${eligible.length} sản phẩm sang Sẵn sàng.`, failures.length ? {error: true} : undefined);
  }

  return <>
    <PageHeader title="Sản phẩm" description="Quản lý từng cấu hình bán theo design và mẫu sản phẩm, với biến thể, giá và mockup độc lập." actions={<button type="button" className="button primary" onClick={() => setCreating(true)}><Plus size={16} />Tạo sản phẩm</button>} />
    <div className="pc-overview"><div><strong>{all.length}</strong><span>Tổng sản phẩm</span></div><div><strong>{counts.ready}</strong><span>Sẵn sàng</span></div><div><strong>{all.reduce((sum, product) => sum + productFacts(product, approved(product.id)).variants, 0)}</strong><span>Biến thể đang bật</span></div><div><Layers3 size={17} /><span>Giá và bố cục được giữ riêng theo từng Product</span></div></div>
    <div className="pc-toolbar"><div className="pc-status-tabs"><Chips value={filter} onChange={setFilter} options={[{id: 'all', label: 'Tất cả', count: counts.all}, {id: 'draft', label: 'Nháp', count: counts.draft}, {id: 'ready', label: 'Sẵn sàng', count: counts.ready}, {id: 'synced', label: 'Đã đồng bộ', count: counts.synced}]} /></div><span className="spacer" /><ViewToggle value={studio.view} onChange={studio.setView} /></div>
    <div className="pc-filters"><SlidersHorizontal size={15} /><label>Mẫu<select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="all">Tất cả Product Type</option>{state.productTypes.map((type) => <option key={type.id} value={type.id}>{type.title}</option>)}</select></label><label>Design<select value={designFilter} onChange={(event) => setDesignFilter(event.target.value)}><option value="all">Tất cả design</option>{state.designs.map((design) => <option key={design.id} value={design.id}>{design.title}</option>)}</select></label><label>Cửa hàng<select value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}><option value="all">Tất cả cửa hàng</option>{state.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>{(typeFilter !== 'all' || designFilter !== 'all' || storeFilter !== 'all') && <button type="button" className="text-button" onClick={() => {setTypeFilter('all'); setDesignFilter('all'); setStoreFilter('all');}}><X size={13} />Xóa lọc</button>}</div>
    {selected.size > 0 && <div className="pc-bulkbar"><label><input type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} />{selected.size} sản phẩm đã chọn</label><span>{visibleSelected.length} trong kết quả hiện tại</span><div className="spacer" /><button type="button" className="button small" disabled={bulkBusy || !selectedProducts.length} onClick={() => setPriceEditing(true)}>Chỉnh giá</button><button type="button" className="button small primary" disabled={bulkBusy || !selectedProducts.length} onClick={() => void markSelectedReady()}><CheckCircle2 size={14} />Đánh dấu sẵn sàng</button><button type="button" className="icon-button" aria-label="Bỏ chọn" onClick={() => setSelected(new Set())}><X size={15} /></button></div>}
    {!products.length ? <Empty icon={<Shirt size={26} />} title={all.length ? 'Không có sản phẩm phù hợp' : 'Bộ sưu tập bắt đầu từ đây'} description={all.length ? 'Thử bỏ bớt bộ lọc hoặc xóa từ khóa tìm kiếm.' : 'Chọn Product Type, design và tạo bộ biến thể đầu tiên.'} action="Tạo sản phẩm" onAction={() => setCreating(true)} /> : studio.view === 'grid' ?
      <div className="pc-grid">{products.map((product) => <ProductCard key={product.id} product={product} approved={approved(product.id)} designName={state.designs.find((design) => design.id === product.designId)?.title} listings={listings.filter((listing) => listing.productId === product.id)} selected={selected.has(product.id)} latestType={readableCatalog(product) ? state.productTypes.find((type) => type.id === product.catalog?.typeId) : undefined} onSelect={() => toggleSelected(product.id)} onOpen={() => {if (!needsCatalogRepair(product)) studio.openEditor(product);}} onStatus={(status) => void changeStatus(product, status)} onDuplicate={() => void duplicate(product)} onDelete={() => remove(product)} onUpdateType={() => setUpdating(product)} />)}</div> :
      <TableWrap minWidth={1120} head={<><th className="pc-check"><input type="checkbox" aria-label="Chọn kết quả hiện tại" checked={allVisibleSelected} onChange={toggleVisible} /></th><th>Sản phẩm</th><th>Mẫu / design</th><th>Màu</th><th>Biến thể</th><th>Khoảng giá</th><th>Sẵn sàng</th><th>Cửa hàng</th><th>Trạng thái</th><th className="right">Thao tác</th></>}>
        {products.map((product) => {const count = approved(product.id); const facts = productFacts(product, count); const latest = readableCatalog(product) ? state.productTypes.find((type) => type.id === product.catalog?.typeId) : undefined; const productListings = listings.filter((listing) => listing.productId === product.id); return <tr key={product.id} className={selected.has(product.id) ? 'pc-row-selected' : ''}><td className="pc-check"><input type="checkbox" aria-label={`Chọn ${product.title}`} checked={selected.has(product.id)} onChange={() => toggleSelected(product.id)} /></td><td><button type="button" className="cell-lead" disabled={needsCatalogRepair(product)} onClick={() => {if (!needsCatalogRepair(product)) studio.openEditor(product);}}>{product.artworkUrl ? <img className="cell-thumb" src={product.artworkUrl} alt="" /> : <span className="cell-thumb" />}<span>{product.title}</span></button></td><td><strong className="pc-table-primary">{readableCatalog(product)?.typeSnapshot.title ?? PRODUCT_LABELS[product.kind]}</strong><small className="pc-table-secondary">{state.designs.find((design) => design.id === product.designId)?.title ?? 'Design chưa liên kết'}</small></td><td>{facts.colors}</td><td>{facts.variants}</td><td>{priceLabel(facts)}</td><td><Readiness blockers={facts.blockers} /></td><td><ListingStatus listings={productListings} stores={state.stores} /></td><td><select className="table-select" aria-label="Trạng thái" disabled={needsCatalogRepair(product)} value={product.status} onChange={(event) => void changeStatus(product, event.target.value as Product['status'])}><option value="draft">Nháp</option><option value="ready" disabled={facts.blockers.length > 0}>Sẵn sàng</option><option value="synced" disabled>Đã đồng bộ</option></select></td><td className="actions-cell">{latest && product.catalog && latest.revision > product.catalog.typeRevision && <IconButton label="Cập nhật từ mẫu" onClick={() => setUpdating(product)}><RefreshCw size={15} /></IconButton>}<IconButton label="Mở editor" disabled={needsCatalogRepair(product)} onClick={() => {if (!needsCatalogRepair(product)) studio.openEditor(product);}}><ExternalLink size={15} /></IconButton><IconButton label="Nhân bản" disabled={needsCatalogRepair(product)} onClick={() => void duplicate(product)}><Copy size={15} /></IconButton><IconButton label="Xóa" danger onClick={() => remove(product)}><Trash2 size={15} /></IconButton></td></tr>;})}
      </TableWrap>}
    {creating && <CreateProductModal onClose={() => setCreating(false)} />}
    {priceEditing && <BulkPriceModal products={selectedProducts} onClose={() => setPriceEditing(false)} onSaved={() => {setPriceEditing(false); setSelected(new Set()); void studio.refresh();}} />}
    {updating?.catalog && <UpdateTypeModal product={updating} latest={state.productTypes.find((type) => type.id === updating.catalog?.typeId)} onClose={() => setUpdating(null)} onSaved={() => {setUpdating(null); void studio.refresh();}} />}
  </>;
}

export function CreateProductModal({onClose}: {onClose: () => void}) {
  const studio = useStudio(); const types = studio.state.productTypes.filter((type) => type.status === 'ready');
  return <Modal title="Chọn mẫu sản phẩm" width={820} onClose={onClose}><p className="subtle">Mỗi mẫu có bảng màu, kích cỡ và vùng in riêng. Chọn design ở bước tiếp theo.</p><div className="pc-create-grid">{types.map((type) => {
    try {
      const first = type.combinations.find(combination => combination.enabled);
      if (!first) throw new Error('No enabled combination');
      const preview = createCatalogProduct(type, {id: 'preview-design', title: 'Preview', imageUrl: '', createdAt: '', tags: []}, {id: 'preview', colorIds: [first.colorId], sizeIds: [first.sizeId]});
      return <button type="button" className="pc-create-card" key={type.id} onClick={() => {onClose(); studio.applyDesign(undefined, type.id);}}><span><ProductPreview catalog={preview.catalog} surfaceId={preview.catalog?.selectedSurfaceId} kind={preview.kind} color={preview.color} mockupBackgroundColor={preview.mockupBackgroundColor} artworkUrl={preview.artworkUrl} placement={preview.placement} /></span><div><small>{PRODUCT_LABELS[type.kind]}</small><strong>{type.title}</strong><p>{type.colors.length} màu · {type.sizes.length} {type.sizeLabel.toLowerCase()}</p></div><Plus size={16} /></button>;
    } catch {
      return <button type="button" className="pc-create-card" key={type.id} disabled title="Mẫu cần cập nhật trước khi dùng."><span aria-hidden="true"><AlertTriangle size={20} /></span><div><small>Chưa thể sử dụng</small><strong>{type.title}</strong><p>Mở Loại sản phẩm để cập nhật mẫu.</p></div></button>;
    }
  })}</div>{!types.length && <div className="pc-create-empty"><p>Chưa có Product Type sẵn sàng.</p><button type="button" className="button primary" onClick={() => {onClose(); studio.goto('product-types');}}>Cấu hình mẫu sản phẩm</button></div>}</Modal>;
}

type ListingSummary = NonNullable<ReturnType<typeof useStudio>['state']['listingSummaries']>[number];

export function ProductCard({product, approved, designName, listings = [], selected = false, latestType, onSelect = () => {}, onOpen, onStatus, onDuplicate, onDelete, onUpdateType = () => {}}: {product: Product; approved: number; designName?: string; listings?: ListingSummary[]; selected?: boolean; latestType?: ProductType; onSelect?: () => void; onOpen: () => void; onStatus: (status: Product['status']) => void; onDuplicate: () => void; onDelete: () => void; onUpdateType?: () => void;}) {
  const studio = useStudio(); const facts = productFacts(product, approved); const outdated = Boolean(latestType && readableCatalog(product) && latestType.revision > product.catalog!.typeRevision);
  const preview = productCardPreviewProps(product);
  return <article className={`pc-card ${selected ? 'selected' : ''}`}>
    <div className="pc-card-image">
      <button type="button" className="pc-select" aria-label={`Chọn ${product.title}`} aria-pressed={selected} onClick={onSelect}>{selected ? <Check size={14} /> : null}</button>
      <span className="pc-card-status"><StatusPill tone={STATUS_TONE[product.status]}>{STATUS_LABEL[product.status]}</StatusPill></span>
      <button type="button" className="pc-preview-button" disabled={needsCatalogRepair(product)} onClick={onOpen} aria-label={`Mở ${product.title}`}><ProductPreview {...preview} templateAssetRevision={product.templateAssetRevision} kind={product.kind} color={product.color} mockupBackgroundColor={product.mockupBackgroundColor} exportWidth={product.exportWidth} exportHeight={product.exportHeight} /></button>
      {outdated && <button type="button" className="pc-update-badge" aria-label={`Cập nhật ${product.title} từ Product Type revision mới`} title="Cập nhật từ mẫu" onClick={onUpdateType}><RefreshCw size={12} />Mẫu có revision mới</button>}
    </div>
    <div className="pc-card-body"><div className="pc-card-title"><div><small>{readableCatalog(product)?.typeSnapshot.title ?? PRODUCT_LABELS[product.kind]}</small><h3 title={product.title}>{product.title}</h3><p>{designName ?? 'Design chưa liên kết'}</p></div><button type="button" className="pc-open" disabled={needsCatalogRepair(product)} aria-label={`Mở editor ${product.title}`} title="Mở editor" onClick={onOpen}><ExternalLink size={15} /></button></div><div className="pc-facts"><span><b>{facts.colors}</b>Màu</span><span><b>{facts.variants}</b>Biến thể</span><span className="price"><b>{priceLabel(facts)}</b>Giá bán</span></div><Readiness blockers={facts.blockers} /><ListingStatus listings={listings} stores={studio.state.stores} compact /><div className="pc-card-actions"><select className="table-select" aria-label="Trạng thái" disabled={needsCatalogRepair(product)} value={product.status} onChange={(event) => onStatus(event.target.value as Product['status'])}><option value="draft">Nháp</option><option value="ready" disabled={facts.blockers.length > 0}>Sẵn sàng</option><option value="synced" disabled>Đã đồng bộ</option></select><span className="spacer" /><IconButton label="Nhân bản" disabled={needsCatalogRepair(product)} onClick={onDuplicate}><Copy size={15} /></IconButton><IconButton label="Xóa" danger onClick={onDelete}><Trash2 size={15} /></IconButton></div></div>
  </article>;
}

function Readiness({blockers}: {blockers: string[]}) {return blockers.length ? <div className="pc-readiness warning" title={blockers.join(' · ')}><AlertTriangle size={13} /><span>{blockers[0]}{blockers.length > 1 ? ` +${blockers.length - 1}` : ''}</span></div> : <div className="pc-readiness"><CheckCircle2 size={13} /><span>Đủ dữ liệu để sẵn sàng</span></div>;}

function ListingStatus({listings, stores, compact}: {listings: ListingSummary[]; stores: ReturnType<typeof useStudio>['state']['stores']; compact?: boolean}) {
  if (!listings.length) return compact ? null : <span className="pc-no-listing">Chưa có listing</span>;
  return <div className={`pc-listings ${compact ? 'compact' : ''}`}>{listings.slice(0, compact ? 2 : 3).map((listing) => <span key={listing.storeId} className={listing.status === 'error' || listing.status === 'failed' || listing.status === 'outdated' ? 'error' : ''} title={listing.status === 'outdated' ? 'Cần đồng bộ lại' : listing.status}><i />{stores.find((store) => store.id === listing.storeId)?.name ?? listing.storeId}</span>)}{listings.length > (compact ? 2 : 3) && <small>+{listings.length - (compact ? 2 : 3)}</small>}</div>;
}

type BulkPriceMode = 'fixed' | 'add' | 'percent';

function bulkProductPrice(price: number, mode: BulkPriceMode, value: number) {
  // A literal relative zero is an identity, even for historical sub-cent values.
  if (mode !== 'fixed' && value === 0) return price;
  return Math.max(0, Math.round((mode === 'fixed' ? value : mode === 'add' ? price + value : price * (1 + value / 100)) * 100) / 100);
}

function planProductBulkPricing(products: Product[], mode: BulkPriceMode, rawValue: string) {
  const value = Number(rawValue);
  const valid = rawValue.trim() !== '' && Number.isFinite(value);
  let invalidResult = false;
  const previews = products.map((product) => {
    const variants = product.catalog?.variants.filter((variant) => variant.enabled) ?? [];
    const hasTarget = !product.catalog || variants.length > 0;
    const oldPrices = variants.length ? variants.map((variant) => variant.price) : [product.price];
    const transform = (price: number) => valid ? bulkProductPrice(price, mode, value) : price;
    const newPrices = hasTarget ? oldPrices.map(transform) : oldPrices;
    if (valid && hasTarget && newPrices.some((price) => !Number.isFinite(price))) invalidResult = true;
    const actionable = valid && hasTarget && (mode === 'fixed' || newPrices.some((price, index) => price !== oldPrices[index]));
    return {product, before: [Math.min(...oldPrices), Math.max(...oldPrices)] as const,
      after: valid ? [Math.min(...newPrices), Math.max(...newPrices)] as const : null, transform, actionable};
  });
  return invalidResult
    ? {valid: false, invalidResult, previews: previews.map((item) => ({...item, after: null, transform: (price: number) => price, actionable: false}))}
    : {valid, invalidResult, previews};
}

function bulkPriceProduct(product: Product, transform: (price: number) => number, changedOnly = false): Product {
  if (needsCatalogRepair(product)) throw new Error('Catalog đã lưu cần sửa dữ liệu rõ ràng.');
  const variants: CatalogVariant[] | undefined = product.catalog?.variants.map((variant) => {
    if (!variant.enabled) return variant;
    const price = transform(variant.price);
    return changedOnly && price === variant.price ? variant : {...variant, price, priceOverride: true};
  });
  const enabledPrices = variants?.filter((variant) => variant.enabled).map((variant) => variant.price) ?? [];
  const price = variants ? (enabledPrices.length ? Math.min(...enabledPrices) : product.price) : transform(product.price);
  if (!Number.isFinite(price) || (['ready', 'synced'].includes(product.status) && [price, ...enabledPrices].some((value) => !Number.isFinite(value) || Number(value.toFixed(2)) <= 0))) {
    throw new Error('Sản phẩm sẵn sàng cần giá bán lớn hơn 0 sau khi làm tròn.');
  }
  const next = variants ? {...product, price, catalog: {...product.catalog!, variants}} : {...product, price};
  if (next.catalog) validateCatalogProduct(next);
  return next;
}

function BulkPriceModal({products, onClose, onSaved}: {products: Product[]; onClose: () => void; onSaved: () => void}) {
  const studio = useStudio();
  const [mode, setMode] = useState<BulkPriceMode>('fixed');
  const [rawValue, setRawValue] = useState('');
  const [busy, setBusy] = useState(false);
  const {valid, invalidResult, previews} = useMemo(() => planProductBulkPricing(products, mode, rawValue), [mode, products, rawValue]);
  const actionableCount = previews.filter((item) => item.actionable).length;
  async function apply() {
    const actionable = previews.filter((item) => item.actionable);
    if (busy || !actionable.length) return;
    setBusy(true);
    const results: PromiseSettledResult<unknown>[] = [];
    for (const {product, transform} of actionable) {
      try {results.push({status: 'fulfilled', value: await saveRecord('products', bulkPriceProduct(product, transform, mode !== 'fixed'))});}
      catch (reason) {results.push({status: 'rejected', reason});}
    }
    const failures: string[] = [];
    results.forEach((result, index) => {if (result.status === 'rejected') failures.push(`${actionable[index].product.title}: ${result.reason instanceof Error ? result.reason.message : 'Lưu thất bại'}`);});
    const skipped = previews.length - actionable.length;
    const skipNotice = skipped ? ` Không đổi: ${skipped} sản phẩm.` : '';
    setBusy(false);
    studio.notify(failures.length ? `Đã lưu ${results.length - failures.length}/${results.length}.${skipNotice} Lỗi: ${failures.join('; ')}` : `Đã cập nhật giá cho ${results.length} sản phẩm.${skipNotice}`, failures.length ? {error: true} : undefined);
    onSaved();
  }
  const range = (pair: readonly [number, number], currency: string) => priceLabel({colors: 0, variants: 0, minPrice: pair[0], maxPrice: pair[1], currency, blockers: []});
  return <Modal title={`Chỉnh giá ${products.length} sản phẩm`} width={680} onClose={onClose}>
    <div className="pc-price-modes">{([['fixed', 'Đặt giá'], ['add', 'Cộng số tiền'], ['percent', 'Tăng phần trăm']] as const).map(([id, label]) => <button type="button" key={id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
    <label className="field">{mode === 'fixed' ? 'Giá mới' : mode === 'add' ? 'Số tiền cộng thêm' : 'Phần trăm tăng'}<div className="pc-bulk-value"><input type="number" step="0.01" value={rawValue} onChange={(event) => setRawValue(event.target.value)} /><span>{mode === 'percent' ? '%' : 'theo tiền tệ từng sản phẩm'}</span></div></label>
    <div className="pc-price-preview"><header><span>Sản phẩm</span><span>Hiện tại</span><span>Sau cập nhật</span></header>{previews.map(({product, before, after}) => <div key={product.id}><strong>{product.title}</strong><span>{range(before, product.catalog?.typeSnapshot.currency ?? 'USD')}</span><b>{after ? range(after, product.catalog?.typeSnapshot.currency ?? 'USD') : '—'}</b></div>)}</div>
    <p className="subtle" role="status">{invalidResult ? 'Giá sau cập nhật vượt giới hạn tính toán. Hãy nhập giá trị nhỏ hơn.' : !valid ? 'Nhập giá trị để xem trước.' : !actionableCount ? 'Không có giá nào thay đổi.' : `Sẽ xử lý ${actionableCount}/${products.length} sản phẩm; bỏ qua ${products.length - actionableCount} không đổi.`}</p>
    <div className="warn-card">Khi cộng hoặc tăng phần trăm, chỉ variant có giá thay đổi được đánh dấu là giá ghi đè. Đặt giá là thao tác chủ động. Sản phẩm lỗi không ảnh hưởng các mục còn lại.</div>
    <div className="modal-foot"><button type="button" className="button" disabled={busy} onClick={onClose}>Hủy</button><button type="button" className="button primary" disabled={busy || !actionableCount} onClick={() => void apply()}>{busy ? 'Đang lưu...' : 'Xác nhận cập nhật'}</button></div>
  </Modal>;
}

function UpdateTypeModal({product, latest, onClose, onSaved}: {product: Product; latest?: ProductType; onClose: () => void; onSaved: () => void}) {
  const studio = useStudio(); const current = product.catalog!.typeSnapshot; const [palette, setPalette] = useState(true); const [prices, setPrices] = useState(true); const [surfaces, setSurfaces] = useState(true); const [busy, setBusy] = useState(false); const [storePrices, setStorePrices] = useState<Record<string, string>>({});
  if (!latest) return <Modal title="Không tìm thấy Product Type" onClose={onClose}><p className="inline-error">Mẫu gốc không còn trong catalog hiện tại.</p></Modal>;
  const target = latest;
  const isRecord = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const overrides = product.storeOverrides;
  const overridesNeedRepair = overrides != null && (!isRecord(overrides) || Object.values(overrides).some(override => !isRecord(override)
    || typeof override.currency !== 'string' || !isRecord(override.prices)
    || [override.title, override.description, override.descriptionHtml].some(value => value != null && typeof value !== 'string')));
  const orphanOverrides = overrides != null && isRecord(overrides) && Object.keys(overrides).some(storeId => !studio.state.stores.some(store => store.id === storeId));
  if (overridesNeedRepair || orphanOverrides) return <Modal title="Cần sửa cấu hình cửa hàng" onClose={onClose}>
    <p className="inline-error" role="alert">Cấu hình cửa hàng đã lưu cần sửa trong Nội dung &amp; cửa hàng trước khi cập nhật mẫu. Dữ liệu và lịch sử được giữ nguyên cho tới khi bạn chọn sửa và lưu.</p>
    <div className="modal-foot"><button type="button" className="button" onClick={onClose}>Đóng</button><button type="button" className="button primary" onClick={() => {onClose(); studio.openEditor(product);}}>Mở editor để sửa</button></div>
  </Modal>;
  const projectedGroups = projectTypeUpdateGroups(current, target, palette, prices, surfaces);
  const prospectiveVariants = palette && !projectedGroups.error ? variantsForTypeUpdate(product, projectedGroups.snapshot, prices) : product.catalog!.variants;
  const prospectiveCurrency = prices ? target.currency : current.currency;
  const missingForeignPrices = Object.entries(product.storeOverrides ?? {}).flatMap(([storeId, override]) => override.currency === prospectiveCurrency ? [] : prospectiveVariants.filter((variant) => variant.enabled && !Object.hasOwn(override.prices, variant.id)).map((variant) => ({storeId, override, variant, key: `${storeId}|${variant.id}`})));
  const missingForeignPrice = missingForeignPrices.some((item) => storePrices[item.key] === undefined || storePrices[item.key].trim() === '' || !Number.isFinite(Number(storePrices[item.key])) || Number(storePrices[item.key]) < 0);
  const changes = [{id: 'palette', label: 'Palette & option', before: `${current.colors.length} màu · ${current.sizes.length} ${current.sizeLabel.toLowerCase()}`, after: `${target.colors.length} màu · ${target.sizes.length} ${target.sizeLabel.toLowerCase()}`, value: palette, set: setPalette}, {id: 'prices', label: 'Giá mặc định', before: priceRangeForType(current), after: priceRangeForType(target), value: prices, set: setPrices}, {id: 'surfaces', label: 'Vùng in', before: surfaceSummary(current), after: surfaceSummary(target), value: surfaces, set: setSurfaces}];
  async function apply() {
    const projection = projectTypeUpdateGroups(current, target, palette, prices, surfaces);
    if (projection.error) {studio.notify(projection.error, {error: true}); return;}
    setBusy(true);
    try {
      const isRecord = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
      const overrides = product.storeOverrides;
      if (overrides != null && (!isRecord(overrides) || Object.values(overrides).some(override => !isRecord(override)
        || typeof override.currency !== 'string' || !isRecord(override.prices)
        || [override.title, override.description, override.descriptionHtml].some(value => value != null && typeof value !== 'string'))
        || Object.keys(overrides).some(storeId => !studio.state.stores.some(store => store.id === storeId)))) {
        throw new Error('Cấu hình cửa hàng đã lưu cần sửa trong Nội dung & cửa hàng trước khi cập nhật mẫu.');
      }
      let adjustedLayouts = 0;
      let snapshot = projection.snapshot; let variants = product.catalog!.variants.map((variant) => ({...variant})); let layouts = product.catalog!.layouts.map((layout) => structuredClone(layout));
      if (palette) {variants = variantsForTypeUpdate(product, snapshot, prices); if (!variants.length) throw new Error('Palette mới không có tổ hợp nào được bật.'); const colorIds = new Set(snapshot.colors.map(color => color.id)); layouts = layouts.map(layout => layout.colorArtworks ? {...layout, colorArtworks: Object.fromEntries(Object.entries(layout.colorArtworks).filter(([colorId]) => colorIds.has(colorId)))} : layout);}
      if (prices) {variants = variants.map((variant) => {const size = target.sizes.find((item) => item.id === variant.sizeId); if (!size) return variant; const combination = target.combinations.find((item) => item.colorId === variant.colorId && item.sizeId === variant.sizeId); return {...variant, cost: combination && Object.hasOwn(combination, 'cost') ? combination.cost ?? null : size.cost, ...(variant.priceOverride ? {} : {price: combination?.price ?? size.price})};});}
      if (surfaces) {
        if (current.kind === 'calendar' && target.kind !== 'calendar') layouts = layouts.map(layout => ({...layout, ...(layout.layers ? {layers: layout.layers.filter(layer => layer.type !== 'text' || !/^calendar-(?:date-(?:[1-9]|[12]\d|3[01])|weekday-[0-6]|month-title|cover-title)$/.test(layer.id))} : {})}));
        const calendarYear=target.kind==='calendar'?normalizeCalendarYear(current.kind==='calendar'?current.calendarYear:target.calendarYear):undefined;
        snapshot = {...snapshot, kind:target.kind, calendarYear, surfaces: structuredClone(target.surfaces), templateKind: target.templateKind, templateRevision: target.templateRevision, templateAssetRevision: target.templateAssetRevision, defaultBackground: target.defaultBackground};
        const initialSurface = current.surfaces.find(surface => surface.kind === 'wrap' || surface.views.includes('front')) ?? current.surfaces[0];
        const initialLayout = layouts.find(layout => layout.surfaceId === initialSurface?.id);
        const targetInitialSurface = target.surfaces.find(surface => surface.kind === 'wrap' || surface.views.includes('front')) ?? (target.surfaces.length === 1 ? target.surfaces[0] : undefined);
        const selectedFlatSurface = current.kind !== 'calendar' && !calendarYear ? current.surfaces.find(surface => surface.id === product.catalog!.selectedSurfaceId && surface.views.includes('front') && !layouts.some(layout => layout.surfaceId === surface.id) && target.surfaces.some(next => next.id === surface.id && next.views.includes('front'))) : undefined;
        const selectedFlatBackSurface = current.kind !== 'calendar' && !calendarYear && current.kind === target.kind ? current.surfaces.find(surface => surface.id === product.catalog!.selectedSurfaceId && surface.kind === 'flat' && surface.views.includes('back') && !surface.views.includes('front') && !layouts.some(layout => layout.surfaceId === surface.id) && target.surfaces.some(next => next.id === surface.id && next.kind === 'flat' && next.views.includes('back') && !next.views.includes('front'))) : undefined;
        layouts = target.surfaces.map((surface) => {
          const previousSurface=calendarYear&&current.kind==='calendar'?current.surfaces.find(item=>item.pageRole===surface.pageRole&&(surface.pageRole==='cover'||item.month===surface.month)):current.surfaces.find(item=>item.id===surface.id);
          const retained=layouts.find(layout=>layout.surfaceId===previousSurface?.id) ?? (calendarYear && current.kind !== 'calendar' && surface.pageRole === 'cover' ? initialLayout : undefined);
          if (retained && (!calendarYear || current.kind === 'calendar')) return {...retained, surfaceId: surface.id};
          if (retained && calendarYear) {
            const personalLayers = retained.layers ?? [];
            // layoutWithLayers binds the flat artwork to the first image, not to every image overlay.
            const firstImage = personalLayers.find(layer => layer.type === 'image');
            const basePhoto = firstImage?.type === 'image' && firstImage.src === retained.artworkUrl && firstImage.designId === retained.designId ? firstImage : undefined;
            const generated = createCalendarLayers(surface, calendarYear, retained.artworkUrl, retained.designId)
              .filter(layer => layer.type !== 'image' || !(basePhoto || personalLayers.some(personal => personal.type === 'image' && personal.id === 'calendar-photo')))
              .map(layer => layer.type === 'image' && layer.id === 'calendar-photo' ? {...layer, ...Object.fromEntries(['x', 'y', 'width', 'height', 'rotation'].map(key => [key, retained.placement[key as keyof typeof retained.placement]]))} : layer);
            const overlays = personalLayers.filter(layer => layer !== basePhoto);
            return {...retained, surfaceId: surface.id, layers: [...(basePhoto ? [basePhoto] : []), ...generated, ...overlays]};
          }
          if (surface.id === selectedFlatSurface?.id) return {surfaceId: surface.id, artworkUrl: product.artworkUrl, designId: product.designId, placement: structuredClone(product.placement), ...(surface.kind === 'wrap' ? {mode: 'single' as const} : {})};
          if (surface.id === selectedFlatBackSurface?.id) return {surfaceId: surface.id, artworkUrl: product.backArtworkUrl ?? '', placement: structuredClone(product.backPlacement ?? product.placement)};
          const isInitialSurface = surface.id === targetInitialSurface?.id;
          if (!calendarYear && isInitialSurface && initialLayout) return {...structuredClone(initialLayout), surfaceId: surface.id, ...(surface.kind === 'wrap' ? {mode: 'single' as const} : {})};
          return {surfaceId: surface.id, artworkUrl: calendarYear || (isInitialSurface && !selectedFlatSurface) ? product.artworkUrl : '', designId: product.designId, placement: constrainSurfacePlacement({x: .2, y: .2, width: .6, height: .6, rotation: 0},surface), ...(surface.kind === 'wrap' ? {mode: 'single' as const} : {}), ...(calendarYear?{layers:createCalendarLayers(surface,calendarYear,product.artworkUrl,product.designId)}:{})};
        });
      }
      if (surfaces) {
        const sizeIds = [...new Set(variants.map((variant) => variant.sizeId))];
        const layerSizeIds = [...new Set(variants.filter((variant) => variant.enabled).map((variant) => variant.sizeId))];
        if (!layerSizeIds.length) layerSizeIds.push(variants[0]?.sizeId ?? product.catalog!.selectedSizeId);
        layouts = layouts.map((layout) => {
          const surface = snapshot.surfaces.find((item) => item.id === layout.surfaceId);
          if (!surface) return layout;
          const before = JSON.stringify({placement: layout.placement, secondaryPlacement: layout.secondaryPlacement, layers: layout.layers});
          let placement = layout.placement;
          let secondaryPlacement = layout.secondaryPlacement;
          for (const sizeId of sizeIds) {
            const dimensions = snapshot.sizes.find((size) => size.id === sizeId)?.surfaceOverrides?.[surface.id];
            const resolved = dimensions ? {...surface, ...dimensions} : surface;
            placement = constrainSurfacePlacement(placement, resolved);
            if (secondaryPlacement) secondaryPlacement = constrainSurfacePlacement(secondaryPlacement, resolved);
          }
          const layerSurfaces = layerSizeIds.map(sizeId => ({...surface, ...snapshot.sizes.find(size => size.id === sizeId)?.surfaceOverrides?.[surface.id]}));
          const layers = layout.layers?.map(layer => fitLayerToSurfaces(layer, layerSurfaces));
          const next = {...layout, placement, ...(secondaryPlacement ? {secondaryPlacement} : {}), ...(layers ? {layers} : {})};
          if (JSON.stringify({placement: next.placement, secondaryPlacement: next.secondaryPlacement, layers: next.layers}) !== before) adjustedLayouts += 1;
          return next;
        });
      }
      const appliedRevision = palette && prices && surfaces ? target.revision : product.catalog!.typeRevision;
      snapshot = {...snapshot, revision: appliedRevision, updatedAt: appliedRevision === target.revision ? target.updatedAt : current.updatedAt}; const selected = variants.find((variant) => variant.enabled && variant.colorId === product.catalog!.selectedColorId && variant.sizeId === product.catalog!.selectedSizeId) ?? variants.find(variant => variant.enabled) ?? variants[0]; const enabledPrices = variants.filter((variant) => variant.enabled).map((variant) => variant.price);
      const retainedVariantIds = new Set(variants.map((variant) => variant.id));
      const storeOverrides = product.storeOverrides && Object.fromEntries(Object.entries(product.storeOverrides).map(([storeId, override]) => [storeId, {...override, prices: {...Object.fromEntries(Object.entries(override.prices).filter(([variantId]) => retainedVariantIds.has(variantId))), ...Object.fromEntries(missingForeignPrices.filter((item) => item.storeId === storeId).map((item) => [item.variant.id, Number(storePrices[item.key])]))}}]));
      if (storeOverrides) {
        const enabledIds = variants.filter((variant) => variant.enabled).map((variant) => variant.id);
        const missingStore = Object.entries(storeOverrides).find(([, override]) => override.currency !== snapshot.currency && enabledIds.some((variantId) => !Object.hasOwn(override.prices, variantId)));
        if (missingStore) {
          const storeName = studio.state.stores.find((store) => store.id === missingStore[0])?.name ?? missingStore[0];
          throw new Error(`Bổ sung giá ${missingStore[1].currency} cho mọi biến thể của ${storeName} trong Nội dung & cửa hàng trước khi cập nhật mẫu.`);
        }
      }
      const previousSelectedSurface = current.surfaces.find(surface => surface.id === product.catalog!.selectedSurfaceId);
      const selectedSurfaceId = snapshot.surfaces.find(surface => surface.id === product.catalog!.selectedSurfaceId)?.id
        ?? (surfaces && current.kind === 'calendar' && target.kind === 'calendar' && previousSelectedSurface
          ? snapshot.surfaces.find(surface => surface.pageRole === previousSelectedSurface.pageRole && (surface.pageRole === 'cover' || surface.month === previousSelectedSurface.month))?.id
          : undefined)
        ?? snapshot.surfaces[0]?.id;
      const catalog={...product.catalog!, typeRevision: appliedRevision, typeSnapshot: snapshot, variants, layouts, selectedSurfaceId, selectedColorId: selected.colorId, selectedSizeId: selected.sizeId};
      const selectedFrontSurfaceId=snapshot.surfaces.find(surface=>surface.id===selectedSurfaceId&&surface.views.includes('front'))?.id;
      const frontSurface=resolvePrintSurface(catalog,'front',selectedFrontSurfaceId)??snapshot.surfaces[0];
      const backSurface=resolvePrintSurface(catalog,'back');
      const frontLayout=layouts.find(layout=>layout.surfaceId===frontSurface?.id);
      const backLayout=backSurface&&backSurface.id!==frontSurface?.id?layouts.find(layout=>layout.surfaceId===backSurface.id):undefined;
      const next: Product = {...product, kind:snapshot.kind, storeOverrides, color: selected.colorHex, price: enabledPrices.length ? Math.min(...enabledPrices) : product.price, sizes: [...new Set(variants.map((variant) => variant.sizeName))], catalog,
        artworkUrl:frontLayout?.artworkUrl??product.artworkUrl,designId:frontLayout?.designId??product.designId,placement:frontLayout?.placement??product.placement,
        backArtworkUrl:backLayout?.artworkUrl,backPlacement:backLayout?.placement,
        ...(frontSurface?{exportWidth:Math.round(frontSurface.widthMm*frontSurface.dpi/25.4),exportHeight:Math.round(frontSurface.heightMm*frontSurface.dpi/25.4)}:{}),
      };

      // Catalog snapshots own the asset revision; legacy-only top-level fields must not survive type transitions.
      delete next.templateAssetRevision;

      if (product.status === 'ready' && countCurrentApprovedMockups(next, studio.state.mockups ?? []) === 0 && typeUpdateChangesVisualState(product, next)) next.status = 'draft';

      validateCatalogProduct(next);
      validateStoreOverrides(next, studio.state.stores.map((store) => store.id));
      await saveRecord('products', next); studio.notify(`Đã áp dụng các nhóm đã chọn từ revision ${target.revision} cho “${product.title}”${appliedRevision < target.revision ? '; các nhóm bỏ qua vẫn chờ cập nhật' : ''}${adjustedLayouts ? ` và căn lại ${adjustedLayouts} layout theo vùng an toàn` : ''}.`); onSaved();
    } catch (cause) {studio.notify((cause as Error).message, {error: true});} finally {setBusy(false);}
  }
  return <Modal title="Cập nhật từ Product Type" width={760} onClose={onClose}>
    <div className="pc-revision-head"><div><span>Đang dùng</span><strong>Revision {product.catalog!.typeRevision}</strong></div><RefreshCw size={18} /><div><span>Mới nhất</span><strong>Revision {target.revision}</strong></div></div>
    <p className="subtle">Chọn nhóm dữ liệu cần áp dụng. Bố cục và giá ghi đè của Product được giữ lại khi ID tương ứng còn tồn tại.</p>
    <div className="pc-impact"><header><span>Phạm vi</span><span>Hiện tại</span><span>Sau cập nhật</span></header>{changes.map((change) => <label key={change.id}><input type="checkbox" checked={change.value} onChange={(event) => change.set(event.target.checked)} /><strong>{change.label}</strong><span>{change.before}</span><b>{change.after}</b></label>)}</div>
    {projectedGroups.error && <p className="inline-error">{projectedGroups.error}</p>}
    {missingForeignPrices.length > 0 && <section className="pc-foreign-prices"><header><div><strong>Giá cho cửa hàng ngoại tệ</strong><p>Nhập giá cho variant mới trước khi áp dụng revision. Giá này được lưu trực tiếp vào override của cửa hàng.</p></div><span>{missingForeignPrices.length} giá còn thiếu</span></header><div>{missingForeignPrices.map((item) => <label key={item.key}><span><b>{studio.state.stores.find((store) => store.id === item.storeId)?.name ?? item.storeId}</b><small>{item.variant.colorName} · {item.variant.sizeName}</small></span><span className="pc-foreign-input"><i>{item.override.currency}</i><input type="number" min="0" step="0.01" aria-label={`Giá ${item.override.currency} cho ${item.variant.colorName} ${item.variant.sizeName}`} value={storePrices[item.key] ?? ''} onChange={(event) => setStorePrices((currentPrices) => ({...currentPrices, [item.key]: event.target.value}))} /></span></label>)}</div></section>}
    <div className="warn-card">Màu hoặc size đã bị xóa khỏi mẫu mới sẽ loại các variant tương ứng. Variant còn lại giữ nguyên ID; giá ghi đè không bị reset.</div>
    <div className="modal-foot"><button type="button" className="button" onClick={onClose} disabled={busy}>Hủy</button><button type="button" className="button primary" disabled={busy || Boolean(projectedGroups.error) || missingForeignPrice || !changes.some((change) => change.value)} onClick={() => void apply()}>{busy ? 'Đang cập nhật...' : missingForeignPrice ? 'Nhập đủ giá để tiếp tục' : 'Áp dụng mục đã chọn'}</button></div>
  </Modal>;
}

function priceRangeForType(type: ProductType) {const values = type.combinations.filter(combination => combination.enabled).map(combination => combination.price ?? type.sizes.find(size => size.id === combination.sizeId)?.price).filter((value): value is number => value !== undefined && Number.isFinite(value)); if (!values.length) return 'Chưa có giá'; return priceLabel({colors: 0, variants: 0, minPrice: Math.min(...values), maxPrice: Math.max(...values), currency: type.currency, blockers: []});}
function surfaceSummary(type: ProductType) {return type.surfaces.map((surface) => `${surface.name} ${surface.widthMm}×${surface.heightMm} mm`).join(' · ');}
