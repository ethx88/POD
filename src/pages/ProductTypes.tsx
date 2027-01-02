import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Eye,
  Grid3X3,
  Layers3,
  Maximize2,
  Move,
  Palette,
  Plus,
  RotateCcw,
  Ruler,
  Save,
  Shirt,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import type {CatalogColor, CatalogCombination, CatalogSize, PrintSurface, ProductType} from '../../shared/catalog-types';
import type {PrintZone, ProductKind, ProductCatalog} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {createProductType} from '../../shared/catalog.mjs';
import {createCalendarLayers} from '../../shared/calendar.mjs';
import {defaultPrintZone, fitLayerToSurfaces, resolveSurfaceZone, resolveSurfaceProjection} from '../../shared/print-layout.mjs';
import {deleteRecord, saveRecord} from '../lib/api';
import {useDisplaySettings} from '../lib/display-settings';
import {Chips, Empty, Modal, PageHeader, StatusPill, TableWrap, ViewToggle} from '../components/ui';
import type {ViewMode} from '../components/ui';
import {ColorField, NumberField} from '../components/fields';
import {ProductPreview} from '../editor/ProductPreview';
import {PRODUCT_SURFACES} from '../lib/product-surfaces.mjs';
import {matches, useStudio} from '../studio';
import './product-types.css';

type DetailTab = 'info' | 'options' | 'pricing' | 'surfaces' | 'mockups';
type CatalogFilter = 'active' | ProductType['status'];
type ZoneHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface ProductTypesPageProps {
  typeId?: string;
  onOpen: (id: string) => void;
  onBack: () => void;
  onUse?: (typeId: string) => void;
}

const KINDS = Object.keys(PRODUCT_LABELS) as ProductKind[];
const STATUS_LABEL: Record<ProductType['status'], string> = {draft: 'Nháp', ready: 'Sẵn sàng', archived: 'Đã lưu trữ'};
const STATUS_TONE = {draft: 'draft', ready: 'ready', archived: 'pending'} as const;
const VIEW_KEY = 'pod.product-types.view';
const TABS: {id: DetailTab; label: string; icon: typeof Tag}[] = [
  {id: 'info', label: 'Thông tin', icon: Tag},
  {id: 'options', label: 'Màu & kích cỡ', icon: Palette},
  {id: 'pricing', label: 'Giá', icon: Grid3X3},
  {id: 'surfaces', label: 'Vùng in', icon: Ruler},
  {id: 'mockups', label: 'Mockup', icon: Layers3},
];
const HANDLES: ZoneHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_CURSOR: Record<ZoneHandle, string> = {nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize', se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize'};
const MIN_ZONE = .05;
const SAMPLE_PLACEMENT = {x: .12, y: .12, width: .76, height: .76, rotation: 0};
const SAMPLE_ARTWORK = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><rect x="34" y="34" width="532" height="732" rx="34" fill="none" stroke="#2b2f28" stroke-width="12"/><circle cx="300" cy="322" r="146" fill="#d7ad43"/><path d="M300 250l30 58 64 9-46 45 11 64-59-31-59 31 11-64-46-45 64-9z" fill="#2b2f28"/><path d="M176 556h248" stroke="#2b2f28" stroke-width="22" stroke-linecap="round"/><text x="300" y="672" font-family="Georgia, serif" font-size="92" letter-spacing="10" text-anchor="middle" fill="#2b2f28">POD</text></svg>')}`;

const PALETTES: {id: string; name: string; note: string; colors: Omit<CatalogColor, 'id'>[]}[] = [
  {id: 'essentials', name: 'Cơ bản', note: '6 màu bán chạy, dễ phối artwork', colors: [
    {name: 'Trắng', code: 'WHT', hex: '#f4f2eb'}, {name: 'Đen', code: 'BLK', hex: '#242623'},
    {name: 'Navy', code: 'NVY', hex: '#263447'}, {name: 'Xám', code: 'GRY', hex: '#8a8c86'},
    {name: 'Olive', code: 'OLV', hex: '#68705a'}, {name: 'Natural', code: 'NAT', hex: '#d9ccb0'},
  ]},
  {id: 'earth', name: 'Tông đất', note: 'Ấm, dịu và hợp phong cách thủ công', colors: [
    {name: 'Cream', code: 'CRM', hex: '#e8ddc6'}, {name: 'Clay', code: 'CLY', hex: '#aa6952'},
    {name: 'Moss', code: 'MOS', hex: '#5d6851'}, {name: 'Cocoa', code: 'COC', hex: '#6c4d3e'},
    {name: 'Mustard', code: 'MST', hex: '#bf9339'},
  ]},
  {id: 'bright', name: 'Nổi bật', note: 'Màu tươi cho bộ sưu tập trẻ', colors: [
    {name: 'Coral', code: 'COR', hex: '#e56759'}, {name: 'Sun', code: 'SUN', hex: '#e9b73f'},
    {name: 'Sky', code: 'SKY', hex: '#629bb4'}, {name: 'Leaf', code: 'LEF', hex: '#69965f'},
    {name: 'Lilac', code: 'LIL', hex: '#a58aaa'},
  ]},
];

const uid = () => crypto.randomUUID();
const clone = <T,>(value: T): T => structuredClone(value);
const money = (value: number | null | undefined, currency: string) => value == null
  ? 'Chưa có'
  : new Intl.NumberFormat('vi-VN', {style: 'currency', currency, maximumFractionDigits: currency === 'VND' ? 0 : 2}).format(value);

function surfaceView(surface?: PrintSurface): 'front' | 'back' {
  return surface?.views.includes('back') && !surface.views.includes('front') ? 'back' : 'front';
}

function surfaceZone(type: ProductType, surface?: PrintSurface): PrintZone {
  const target = surface ?? type.surfaces[0];
  return resolveSurfaceZone(target, type.templateKind, surfaceView(target));
}

// Keep the camera strap's disposable sample in the proportions of its horizontal pad.
const STRAP_SAMPLE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="160" viewBox="0 0 1080 160"><rect width="1080" height="160" rx="18" fill="#ffce48"/><path d="M42 30v100m32-100v100m32-100v100m868-100v100m32-100v100m32-100v100" stroke="#142438" stroke-width="14"/><text x="540" y="112" text-anchor="middle" font-family="sans-serif" font-size="92" font-weight="700" letter-spacing="5" fill="#142438">FIELD / NOTES</text></svg>')}`;

// Preview catalogs are disposable and never validate or persist an unfinished type draft.
function typePreviewCatalog(type: ProductType, surface = type.surfaces[0], color = type.colors[0]?.hex ?? '#e5e3da', artworkUrl = ''): ProductCatalog {
  if (type.kind === 'camera-neck-strap' && artworkUrl === SAMPLE_ARTWORK) artworkUrl = STRAP_SAMPLE;
  const colorOption = type.colors.find(item => item.hex === color);
  const size = type.sizes[0];
  const colorId = colorOption?.id ?? 'preview-color';
  const sizeId = size?.id ?? 'preview-size';
  return {
    version: 1, typeId: type.id, typeRevision: type.revision, typeSnapshot: type, designVersion: 1,
    selectedColorId: colorId, selectedSizeId: sizeId, selectedSurfaceId: surface?.id,
    variants: [{id: 'preview-variant', colorId, sizeId, colorName: colorOption?.name ?? '', colorHex: color,
      sizeName: size?.name ?? '', sku: '', enabled: true, cost: null, price: 0}],
    layouts: type.surfaces.map(panel => {
      const panelArtwork = panel.id === surface?.id ? artworkUrl : '';
      return {surfaceId: panel.id, artworkUrl: panelArtwork, placement: SAMPLE_PLACEMENT,
        ...(type.kind === 'calendar' ? {layers: createCalendarLayers(panel, type.calendarYear, panelArtwork).map(layer => fitLayerToSurfaces(layer, [{...panel, ...size?.surfaceOverrides?.[panel.id]}]))} : {})};
    }),
  };
}

function priceRange(type: ProductType) {
  const prices = type.combinations.filter((combination) => combination.enabled)
    .map((combination) => combination.price ?? type.sizes.find((size) => size.id === combination.sizeId)?.price)
    .filter((price): price is number => typeof price === 'number' && Number.isFinite(price) && price >= 0);
  if (!prices.length) return 'Chưa đặt giá';
  const low = Math.min(...prices), high = Math.max(...prices);
  return low === high ? money(low, type.currency) : `${money(low, type.currency)} - ${money(high, type.currency)}`;
}

function newProductType(kind: ProductKind, title = `${PRODUCT_LABELS[kind]} mới`): ProductType {
  return {...createProductType(kind, uid(), title), status: 'draft', revision: 0};
}

function buildCombinations(colors: CatalogColor[], sizes: CatalogSize[], current: CatalogCombination[]) {
  return sizes.flatMap((size) => colors.map((color) => {
    const found = current.find((item) => item.colorId === color.id && item.sizeId === size.id);
    return found ?? {colorId: color.id, sizeId: size.id, enabled: true};
  }));
}

function duplicateOf(type: ProductType): ProductType {
  const createdAt = new Date().toISOString();
  const colorIds = new Map(type.colors.map((color) => [color.id, uid()]));
  const sizeIds = new Map(type.sizes.map((size) => [size.id, uid()]));
  const surfaceIds = new Map(type.surfaces.map((surface) => [surface.id, uid()]));
  return {
    ...clone(type), id: uid(), title: `${type.title} (bản sao)`, status: 'draft', revision: 0, createdAt, updatedAt: createdAt,
    colors: type.colors.map((color) => ({...color, id: colorIds.get(color.id)!})),
    sizes: type.sizes.map((size) => ({
      ...size,
      id: sizeIds.get(size.id)!,
      surfaceOverrides: size.surfaceOverrides
        ? Object.fromEntries(Object.entries(size.surfaceOverrides).map(([surfaceId, dimensions]) => [surfaceIds.get(surfaceId) ?? surfaceId, dimensions]))
        : undefined,
    })),
    combinations: type.combinations.map((item) => ({...item, colorId: colorIds.get(item.colorId)!, sizeId: sizeIds.get(item.sizeId)!})),
    surfaces: type.surfaces.map((surface) => ({...surface, id: surfaceIds.get(surface.id)!})),
  };
}

function validation(type: ProductType) {
  const issues: string[] = [];
  if (!type.title.trim()) issues.push('Tên mẫu đang trống.');
  if (type.sizeLabel.trim().toLowerCase() === 'color') issues.push('Nhãn option phải khác Color, vì Color đã dành cho màu sản phẩm.');
  if (!type.colors.length) issues.push('Cần ít nhất một màu.');
  if (!type.sizes.length) issues.push(`Cần ít nhất một ${type.sizeLabel.toLowerCase()}.`);
  if (!type.combinations.some((item) => item.enabled)) issues.push('Cần bật ít nhất một tổ hợp.');
  if (type.sizes.some((size) => !Number.isFinite(size.price) || size.price <= 0)) issues.push('Giá bán mặc định phải lớn hơn 0.');
  if (!type.surfaces.length) issues.push('Cần ít nhất một vùng in.');
  if (type.surfaces.some((surface) => surface.widthMm <= 0 || surface.heightMm <= 0 || surface.dpi <= 0)) issues.push('Kích thước và DPI vùng in phải lớn hơn 0.');
  return issues;
}

export function ProductTypesPage({typeId, onOpen, onBack, onUse}: ProductTypesPageProps) {
  if (typeId) return <ProductTypeDetail typeId={typeId} onBack={onBack} onOpen={onOpen} onUse={onUse} />;
  return <ProductTypeCatalog onOpen={onOpen} />;
}

function metadataText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function ProductTypeCatalog({onOpen}: {onOpen: (id: string) => void}) {
  const studio = useStudio();
  const [filter, setFilter] = useState<CatalogFilter>('active');
  const [view, setView] = useState<ViewMode>(() => (localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'grid'));
  const [creating, setCreating] = useState(false);
  useEffect(() => { localStorage.setItem(VIEW_KEY, view); }, [view]);

  const types = studio.state.productTypes
    .filter((type) => filter === 'active' ? type.status !== 'archived' : type.status === filter)
    .filter((type) => matches(studio.search, type.title, metadataText(type.description), metadataText(type.material), PRODUCT_LABELS[type.kind]))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const counts = studio.state.productTypes.reduce((result, type) => ({...result, [type.status]: result[type.status] + 1}), {draft: 0, ready: 0, archived: 0});
  const usageOf = (typeId: string) => studio.state.products.filter((product) => product.catalog?.typeId === typeId).length;

  async function create(kind: ProductKind) {
    try {
      const saved = await saveRecord<ProductType>('productTypes', newProductType(kind));
      await studio.refresh();
      setCreating(false);
      onOpen(saved.id);
      studio.notify('Đã tạo mẫu sản phẩm');
    } catch (cause) { studio.notify((cause as Error).message, {error: true}); }
  }

  async function duplicate(type: ProductType) {
    try {
      const saved = await saveRecord<ProductType>('productTypes', duplicateOf(type));
      await studio.refresh();
      studio.notify('Đã nhân bản mẫu');
      onOpen(saved.id);
    } catch (cause) { studio.notify((cause as Error).message, {error: true}); }
  }

  async function toggleArchive(type: ProductType) {
    const archived = type.status === 'archived';
    try {
      await saveRecord<ProductType>('productTypes', {...type, status: archived ? 'draft' : 'archived'});
      await studio.refresh();
      studio.notify(archived ? `Đã đưa “${type.title}” trở lại danh sách Nháp` : `Đã lưu trữ “${type.title}”`);
    } catch (cause) { studio.notify((cause as Error).message, {error: true}); }
  }

  function remove(type: ProductType) {
    if (type.id === `generic-${type.kind}`) {
      studio.notify('Mẫu mặc định chỉ có thể lưu trữ. Dùng thao tác Lưu trữ để ẩn mẫu khỏi danh sách tạo sản phẩm.', {error: true});
      return;
    }
    const usage = usageOf(type.id);
    studio.ask({
      title: 'Xóa mẫu sản phẩm?',
      description: `“${type.title}” sẽ bị xóa. ${usage} sản phẩm đang dùng vẫn giữ snapshot riêng, nhưng không tạo được sản phẩm mới từ mẫu này.`,
      action: 'Xóa mẫu',
      onConfirm: () => { void (async () => {
        try {
          await deleteRecord('productTypes', type.id);
          await studio.refresh();
          studio.notify(`Đã xóa “${type.title}”`);
        } catch (cause) {
          const message = (cause as Error).message;
          studio.notify(message.includes('409') || message.toLowerCase().includes('in use')
            ? 'Mẫu đang được sản phẩm sử dụng nên chỉ có thể lưu trữ.'
            : message, {error: true});
        }
      })(); },
    });
  }

  const actions = {onOpen, duplicate, toggleArchive, remove};
  return <>
    <PageHeader
      title="Loại sản phẩm"
      description="Mỗi mẫu là một cấu hình sản phẩm cụ thể, gồm bảng màu, kích cỡ, giá, vùng in và mockup riêng."
      actions={<button type="button" className="button primary" onClick={() => setCreating(true)}><Plus size={16} />Tạo mẫu</button>}
    />
    <div className="pt-toolbar">
      <div className="chips" role="group" aria-label="Lọc trạng thái mẫu">
        <Chips
          value={filter}
          onChange={(id) => setFilter(id as CatalogFilter)}
          options={[
            {id: 'active', label: 'Đang dùng', count: counts.draft + counts.ready},
            {id: 'draft', label: 'Nháp', count: counts.draft},
            {id: 'ready', label: 'Sẵn sàng', count: counts.ready},
            {id: 'archived', label: 'Lưu trữ', count: counts.archived},
          ]}
        />
      </div>
      <ViewToggle value={view} onChange={setView} />
    </div>
    {!types.length ? <Empty icon={<Shirt size={28} />} title="Chưa có mẫu phù hợp" description="Tạo một mẫu cụ thể để định nghĩa màu, kích cỡ, giá và vùng in." action="Tạo mẫu" onAction={() => setCreating(true)} /> : view === 'grid'
      ? <div className="pt-card-grid">{types.map((type) => <ProductTypeCard key={type.id} type={type} usage={usageOf(type.id)} {...actions} />)}</div>
      : <TableWrap minWidth={760} head={<><th>Mẫu</th><th>Nhóm</th><th>Option</th><th>Giá</th><th>Vùng in</th><th>Trạng thái</th><th aria-label="Thao tác" /></>}>
        {types.map((type) => <ProductTypeRow key={type.id} type={type} usage={usageOf(type.id)} {...actions} />)}
      </TableWrap>}
    {creating && <CreateTypeModal onClose={() => setCreating(false)} onCreate={create} />}
  </>;
}

interface CardActions {
  onOpen: (id: string) => void;
  duplicate: (type: ProductType) => Promise<void>;
  toggleArchive: (type: ProductType) => Promise<void>;
  remove: (type: ProductType) => void;
}

function ProductTypeCard({type, usage, onOpen, duplicate, toggleArchive, remove}: CardActions & {type: ProductType; usage: number}) {
  const enabled = type.combinations.filter((item) => item.enabled).length;
  const surface = type.surfaces[0];
  return <article className="pt-card">
    <button type="button" className="pt-card-preview" onClick={() => onOpen(type.id)} aria-label={`Mở ${type.title}`}>
      <ProductPreview catalog={typePreviewCatalog(type)} surfaceId={surface?.id} kind={type.templateKind} color={type.colors[0]?.hex ?? '#e5e3da'} mockupBackgroundColor={type.defaultBackground} artworkUrl="" placement={SAMPLE_PLACEMENT} {...resolveSurfaceProjection(surface, type.templateKind, surfaceView(surface))} view={surfaceView(surface)} />
      <span className="pt-card-status"><StatusPill tone={STATUS_TONE[type.status]}>{STATUS_LABEL[type.status]}</StatusPill></span>
      {surface && <span className="pt-card-size">{surface.widthMm} × {surface.heightMm} mm</span>}
    </button>
    <div className="pt-card-body">
      <span className="pt-card-eyebrow">{PRODUCT_LABELS[type.kind]}</span>
      <h3>{type.title || 'Mẫu chưa đặt tên'}</h3>
      <div className="pt-swatches" aria-label={`${type.colors.length} màu`}>
        {type.colors.slice(0, 7).map((color) => <i key={color.id} title={`${color.name} · ${color.hex}`} style={{background: color.hex}} />)}
        {type.colors.length > 7 && <small>+{type.colors.length - 7}</small>}
      </div>
      <div className="pt-card-meta"><span>{type.sizes.length} {type.sizeLabel.toLowerCase()}</span><span>{enabled} tổ hợp</span><span>{usage} sản phẩm</span></div>
      <div className="pt-card-actions">
        <button type="button" className="button dark small" onClick={() => onOpen(type.id)}>Mở cấu hình</button>
        <button type="button" className="icon-button" title="Nhân bản" aria-label={`Nhân bản ${type.title}`} onClick={() => void duplicate(type)}><Copy size={15} /></button>
        <button type="button" className="icon-button" title={type.status === 'archived' ? 'Bỏ lưu trữ' : 'Lưu trữ'} aria-label={`${type.status === 'archived' ? 'Bỏ lưu trữ' : 'Lưu trữ'} ${type.title}`} onClick={() => void toggleArchive(type)}><Archive size={15} /></button>
        <button type="button" className="icon-button danger" title="Xóa" aria-label={`Xóa ${type.title}`} onClick={() => remove(type)}><Trash2 size={15} /></button>
      </div>
    </div>
  </article>;
}

function ProductTypeRow({type, usage, onOpen, duplicate, toggleArchive, remove}: CardActions & {type: ProductType; usage: number}) {
  const surface = type.surfaces[0];
  return <tr>
    <td>
      <button type="button" className="pt-row-title" onClick={() => onOpen(type.id)}>
        <span className="pt-row-thumb"><ProductPreview catalog={typePreviewCatalog(type)} surfaceId={surface?.id} kind={type.templateKind} color={type.colors[0]?.hex ?? '#e5e3da'} mockupBackgroundColor={type.defaultBackground} artworkUrl="" placement={SAMPLE_PLACEMENT} {...resolveSurfaceProjection(surface, type.templateKind, surfaceView(surface))} view={surfaceView(surface)} width={44} height={44} /></span>
        <span><strong>{type.title || 'Mẫu chưa đặt tên'}</strong><small>{usage} sản phẩm</small></span>
      </button>
    </td>
    <td>{PRODUCT_LABELS[type.kind]}</td>
    <td>{type.colors.length} màu · {type.sizes.length} {type.sizeLabel.toLowerCase()}</td>
    <td>{priceRange(type)}</td>
    <td>{surface ? `${surface.widthMm} × ${surface.heightMm} mm` : 'Chưa có'}</td>
    <td><StatusPill tone={STATUS_TONE[type.status]}>{STATUS_LABEL[type.status]}</StatusPill></td>
    <td>
      <div className="pt-row-actions">
        <button type="button" className="button small" onClick={() => onOpen(type.id)}>Mở</button>
        <button type="button" className="icon-button" title="Nhân bản" aria-label={`Nhân bản ${type.title}`} onClick={() => void duplicate(type)}><Copy size={15} /></button>
        <button type="button" className="icon-button" title={type.status === 'archived' ? 'Bỏ lưu trữ' : 'Lưu trữ'} aria-label={`${type.status === 'archived' ? 'Bỏ lưu trữ' : 'Lưu trữ'} ${type.title}`} onClick={() => void toggleArchive(type)}><Archive size={15} /></button>
        <button type="button" className="icon-button danger" title="Xóa" aria-label={`Xóa ${type.title}`} onClick={() => remove(type)}><Trash2 size={15} /></button>
      </div>
    </td>
  </tr>;
}

function CreateTypeModal({onClose, onCreate}: {onClose: () => void; onCreate: (kind: ProductKind) => Promise<void>}) {
  const [busy, setBusy] = useState<ProductKind | null>(null);
  return <Modal title="Chọn nhóm cho mẫu mới" width={820} onClose={onClose}>
    <p className="subtle">Mẫu mới bắt đầu ở trạng thái Nháp. Thông số mặc định chỉ là điểm khởi đầu và cần được review.</p>
    <div className="pt-kind-grid">{KINDS.map((kind) => <button type="button" key={kind} disabled={busy !== null} onClick={() => {setBusy(kind); void onCreate(kind).finally(() => setBusy(null));}}>
      <span><ProductPreview catalog={typePreviewCatalog(createProductType(kind, `preview-${kind}`), undefined, kind === 'hoodie' ? '#68705a' : '#e8e1d2')} kind={kind} color={kind === 'hoodie' ? '#68705a' : '#e8e1d2'} artworkUrl="" placement={SAMPLE_PLACEMENT} /></span>
      <strong>{PRODUCT_LABELS[kind]}</strong><small>{busy === kind ? 'Đang tạo...' : 'Tạo mẫu cụ thể'}</small>
    </button>)}</div>
  </Modal>;
}

function ProductTypeDetail({typeId, onBack, onOpen, onUse}: ProductTypesPageProps & {typeId: string}) {
  const studio = useStudio();
  const source = studio.state.productTypes.find((item) => item.id === typeId);
  const [draft, setDraft] = useState<ProductType | null>(() => source ? clone(source) : null);
  const [baseRevision, setBaseRevision] = useState(source?.revision ?? 0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const generationRef = useRef(0);
  const activeTypeRef = useRef(typeId);
  activeTypeRef.current = typeId;
  const [conflict, setConflict] = useState(false);
  const [tab, setTab] = useState<DetailTab>('info');
  const [paletteId, setPaletteId] = useState(PALETTES[0].id);
  const [previewColorId, setPreviewColorId] = useState('');
  const [previewSurfaceId, setPreviewSurfaceId] = useState('');

  useEffect(() => {
    if (!source || dirty || savingRef.current) return;
    if (source.id === draft?.id && source.revision < baseRevision) return;
    setDraft(clone(source));
    setBaseRevision(source.revision);
  }, [source, dirty, saving]);

  useEffect(() => {
    if (source?.id === draft?.id) return;
    generationRef.current++;
    setDraft(source ? clone(source) : null);
    setBaseRevision(source?.revision ?? 0);
    setDirty(false);
    setTab('info');
  }, [typeId]);

  const update = useCallback((recipe: (current: ProductType) => ProductType) => {
    generationRef.current++;
    setDraft((current) => current ? recipe(current) : current);
    setDirty(true);
  }, []);

  async function save(next = draft) {
    if (!next || savingRef.current) return false;
    savingRef.current = true;
    const submittedGeneration = generationRef.current;
    const submittedId = next.id;
    setSaving(true);
    try {
      const saved = await saveRecord<ProductType>('productTypes', {...next, revision: baseRevision});
      if (activeTypeRef.current !== submittedId) return false;
      const editedWhileSaving = generationRef.current !== submittedGeneration;
      setDraft(current => editedWhileSaving && current?.id === submittedId ? {...current, revision: saved.revision} : clone(saved));
      setBaseRevision(saved.revision);
      setDirty(true);
      setConflict(false);
      await studio.refresh();
      if (activeTypeRef.current !== submittedId) return false;
      const stillCurrent = generationRef.current === submittedGeneration;
      setDirty(!stillCurrent);
      studio.notify(stillCurrent ? 'Đã lưu mẫu sản phẩm' : 'Đã lưu bản trước. Thay đổi mới vẫn chưa được lưu.');
      return stillCurrent;
    } catch (cause) {
      const message = (cause as Error).message;
      const isConflict = message.toLowerCase().includes('revision') || message.toLowerCase().includes('xung đột');
      if (isConflict) setConflict(true);
      studio.notify(isConflict
        ? 'Mẫu đã được thay đổi ở nơi khác. Bản nháp của bạn vẫn được giữ để đối chiếu.'
        : message, {error: true});
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function useTemplate() {
    if (!draft || !onUse || draft.status !== 'ready' || savingRef.current) return;
    if (!dirty) {onUse(draft.id); return;}
    if (await save()) onUse(draft.id);
  }

  async function duplicate() {
    if (!draft) return;
    try {
      const saved = await saveRecord<ProductType>('productTypes', duplicateOf(draft));
      await studio.refresh();
      studio.notify('Đã nhân bản mẫu');
      onOpen(saved.id);
    } catch (cause) { studio.notify((cause as Error).message, {error: true}); }
  }

  if (!draft) return <Empty icon={<AlertTriangle size={28} />} title="Không tìm thấy mẫu" description="Mẫu có thể đã được lưu trữ hoặc không còn trong dữ liệu hiện tại." action="Về danh sách" onAction={onBack} />;

  const issues = validation(draft);
  const usage = studio.state.products.filter((product) => product.catalog?.typeId === draft.id).length;
  const previewColor = draft.colors.find((color) => color.id === previewColorId) ?? draft.colors[0];
  const previewSurface = draft.surfaces.find((surface) => surface.id === previewSurfaceId) ?? draft.surfaces[0];
  const selectedPalette = PALETTES.find((item) => item.id === paletteId)!;

  function applyPalette() {
    const colors = selectedPalette.colors.map((color) => ({...color, id: uid()}));
    update((current) => ({...current, colors, combinations: buildCombinations(colors, current.sizes, [])}));
    studio.notify(`Đã thay bảng màu bằng preset “${selectedPalette.name}”. Nhấn Lưu để xác nhận.`);
  }

  async function archive() {
    if (!draft || savingRef.current) return;
    generationRef.current++;
    const archived = draft.status === 'archived';
    const next: ProductType = {...draft, status: archived ? 'draft' : 'archived'};
    setDraft(next);
    setDirty(true);
    if (await save(next)) studio.notify(archived ? 'Đã bỏ lưu trữ mẫu' : 'Đã lưu trữ mẫu');
  }

  return <div className="pt-detail">
    {conflict && <div className="pt-conflict" role="alert"><AlertTriangle size={17} /><div><strong>Dữ liệu trên server đã thay đổi</strong><p>Bản nháp hiện tại vẫn được giữ. Tải bản server để bỏ thay đổi cục bộ, hoặc giữ bản nháp để đối chiếu trước khi lưu lại.</p></div><button type="button" className="button small" onClick={() => setConflict(false)}>Giữ bản nháp</button><button type="button" className="button small danger-outline" onClick={() => {if (source) {generationRef.current++; setDraft(clone(source)); setBaseRevision(source.revision); setDirty(false);} setConflict(false);}}>Tải bản server</button></div>}
    <div className="pt-detail-top">
      <button type="button" className="pt-back" onClick={onBack}><ArrowLeft size={17} />Loại sản phẩm</button>
      <input className="pt-title-input" value={draft.title} aria-label="Tên mẫu" placeholder="Mẫu chưa đặt tên" onChange={(event) => update((type) => ({...type, title: event.target.value}))} />
      <div className="pt-save-state"><span className={dirty ? 'dirty' : ''} />{saving ? 'Đang lưu...' : dirty ? 'Có thay đổi chưa lưu' : `Đã lưu revision ${baseRevision}`}</div>
      <div className="pt-detail-actions">
        <button type="button" className="button" onClick={() => void duplicate()}><Copy size={15} />Nhân bản</button>
        <button type="button" className="button primary" disabled={!dirty || saving} onClick={() => void save()}><Save size={15} />{saving ? 'Đang lưu' : 'Lưu'}</button>
      </div>
    </div>
    <nav className="pt-tabs" aria-label="Cấu hình mẫu">{TABS.map(({id, label, icon: Icon}) => <button type="button" key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><Icon size={15} />{label}</button>)}</nav>
    <div className="pt-editor-grid">
      <main className="pt-editor-main">
        {tab === 'info' && <InfoTab draft={draft} issues={issues} update={update} notify={studio.notify} />}
        {tab === 'options' && <OptionsTab draft={draft} update={update} paletteId={paletteId} setPaletteId={setPaletteId} palette={selectedPalette} applyPalette={applyPalette} previewColorId={previewColor?.id ?? ''} setPreviewColorId={setPreviewColorId} />}
        {tab === 'pricing' && <PricingTab draft={draft} update={update} />}
        {tab === 'surfaces' && <SurfacesTab draft={draft} update={update} previewColor={previewColor?.hex ?? '#e5e3da'} selectedId={previewSurface?.id ?? ''} setSelectedId={setPreviewSurfaceId} notify={studio.notify} />}
        {tab === 'mockups' && <MockupsTab draft={draft} />}
      </main>
      <aside className="pt-preview-panel">
        <div className="pt-preview-head"><div><span>Live preview</span><strong>{PRODUCT_LABELS[draft.templateKind]}</strong></div><span className="pt-revision">revision {baseRevision}</span></div>
        <div className="pt-preview-canvas"><ProductPreview catalog={typePreviewCatalog(draft, previewSurface, previewColor?.hex, SAMPLE_ARTWORK)} surfaceId={previewSurface?.id} kind={draft.templateKind} color={previewColor?.hex ?? '#e5e3da'} mockupBackgroundColor={draft.defaultBackground} artworkUrl={SAMPLE_ARTWORK} placement={SAMPLE_PLACEMENT} {...resolveSurfaceProjection(previewSurface, draft.templateKind, surfaceView(previewSurface))} view={surfaceView(previewSurface)} /></div>
        <div className="pt-preview-swatches">{draft.colors.map((color) => <button type="button" key={color.id} className={color.id === previewColor?.id ? 'active' : ''} title={`${color.name} · ${color.hex}`} aria-label={`Xem màu ${color.name}`} style={{background: color.hex}} onClick={() => setPreviewColorId(color.id)} />)}</div>
        <div className="pt-validation">
          <div className="pt-validation-title">{issues.length ? <><AlertTriangle size={16} />Cần hoàn thiện</> : <><Check size={16} />Đủ dữ liệu cơ bản</>}<b>{issues.length}</b></div>
          {issues.slice(0, 4).map((issue) => <p key={issue}>{issue}</p>)}
          {issues.length > 4 && <small>Và {issues.length - 4} mục khác</small>}
        </div>
        <div className="pt-preview-actions">
          {onUse && <button type="button" className="button dark" disabled={draft.status !== 'ready' || saving} title={draft.status === 'ready' ? undefined : 'Chuyển mẫu sang Sẵn sàng trước khi dùng'} onClick={() => void useTemplate()}><Sparkles size={15} />Dùng mẫu này</button>}
          <button type="button" className="button" onClick={() => void archive()}><Archive size={15} />{draft.status === 'archived' ? 'Bỏ lưu trữ' : 'Lưu trữ mẫu'}</button>
        </div>
        <p className="pt-usage-note">{usage} sản phẩm đang dùng mẫu này.</p>
      </aside>
    </div>
  </div>;
}

type UpdateType = (recipe: (current: ProductType) => ProductType) => void;
type Notify = (message: string, options?: {error?: boolean}) => void;

function InfoTab({draft, issues, update, notify}: {draft: ProductType; issues: string[]; update: UpdateType; notify: Notify}) {
  function setKind(kind: ProductKind) {
    if (kind === draft.kind) return;
    update((type) => {
      const defaults = createProductType(kind, type.id, type.title);
      const next = {
        ...type, kind, templateKind: kind, status: 'draft' as const, templateRevision: defaults.templateRevision, templateAssetRevision: defaults.templateAssetRevision, calendarYear: defaults.calendarYear,
        surfaces: clone(defaults.surfaces),
        sizes: type.sizes.map((size) => {const next = {...size}; delete next.surfaceOverrides; return next;}),
      };
      if (defaults.templateAssetRevision === undefined) delete next.templateAssetRevision;
      if (defaults.calendarYear === undefined) delete next.calendarYear;
      return next;
    });
    notify(`Đã đặt lại toàn bộ thông số vùng in theo nhóm ${PRODUCT_LABELS[kind]} và bỏ kích thước ghi đè cũ. Nhấn Lưu để áp dụng cho mẫu.`);
  }
  function setStatus(status: ProductType['status']) {
    if (status === 'ready' && draft.sizeLabel.trim().toLowerCase() === 'color') {notify('Nhãn option phải khác Color, vì Color đã dành cho màu sản phẩm.', {error: true}); return;}
    update((type) => ({...type, status}));
    if (status === 'ready' && issues.length) notify(`Còn ${issues.length} mục cần hoàn thiện`, {error: true});
  }
  return <section className="pt-section">
    <SectionHeading eyebrow="Danh tính mẫu" title="Thông tin cơ bản" note="Mỗi loại sản phẩm đại diện một mẫu cụ thể, không phải cả nhóm sản phẩm." />
    <div className="pt-form-grid">
      <label className="field pt-span-2">Tên mẫu<input value={draft.title} onChange={(event) => update((type) => ({...type, title: event.target.value}))} placeholder="Ví dụ: Áo thun cotton regular 220gsm" /></label>
      <label className="field">Nhóm<select value={draft.kind} onChange={(event) => setKind(event.target.value as ProductKind)}>{KINDS.map((kind) => <option key={kind} value={kind}>{PRODUCT_LABELS[kind]}</option>)}</select></label>
      <label className="field">Trạng thái<select value={draft.status} onChange={(event) => setStatus(event.target.value as ProductType['status'])}><option value="draft">Nháp</option><option value="ready">Sẵn sàng</option><option value="archived">Đã lưu trữ</option></select></label>
      <label className="field">Chất liệu<input value={metadataText(draft.material)} onChange={(event) => update((type) => ({...type, material: event.target.value}))} placeholder="Nhập theo nguồn mẫu thực tế" /></label>
      <label className="field">Nhãn option<input value={draft.sizeLabel} onChange={(event) => update((type) => ({...type, sizeLabel: event.target.value}))} placeholder="Kích cỡ, Dung tích..." /></label>
      <ColorField label="Nền preview" value={draft.defaultBackground} onChange={(defaultBackground) => update((type) => ({...type, defaultBackground}))} />
      <label className="field">Template revision<input value={draft.templateRevision} readOnly title="Revision được khóa theo asset registry hiện có" /><small className="pt-field-note">Được quản lý bởi asset registry.</small></label>
      {draft.templateKind === 'pet-bowl' && <div className="field pt-span-2"><span>Mẫu ảnh: {draft.templateAssetRevision ?? 'Bản gốc'}</span>{!draft.templateAssetRevision && <button type="button" className="button secondary" onClick={() => {update(type => ({...type, templateAssetRevision: 'pet-bowl-r2', status: 'draft'})); notify('Đã chọn mẫu ảnh pet-bowl-r2. Lưu mẫu rồi cập nhật vùng in của sản phẩm để áp dụng; ảnh đã duyệt được giữ nguyên.');}}>Chọn mẫu ảnh r2</button>}</div>}
      <label className="field pt-span-2">Mô tả<textarea rows={4} value={metadataText(draft.description)} onChange={(event) => update((type) => ({...type, description: event.target.value}))} placeholder="Form, độ dày, cảm giác bề mặt và lưu ý sản xuất..." /></label>
    </div>
  </section>;
}

function OptionsTab({draft, update, paletteId, setPaletteId, palette, applyPalette, previewColorId, setPreviewColorId}: {
  draft: ProductType;
  update: UpdateType;
  paletteId: string;
  setPaletteId: (id: string) => void;
  palette: typeof PALETTES[number];
  applyPalette: () => void;
  previewColorId: string;
  setPreviewColorId: (id: string) => void;
}) {
  function setColors(colors: CatalogColor[]) { update((type) => ({...type, colors, combinations: buildCombinations(colors, type.sizes, type.combinations)})); }
  function setSizes(sizes: CatalogSize[]) { update((type) => ({...type, sizes, combinations: buildCombinations(type.colors, sizes, type.combinations)})); }
  const patchColor = (id: string, patch: Partial<CatalogColor>) => update((type) => {
    if (!type.colors.some((item) => item.id === id)) return type;
    const colors = type.colors.map((item) => item.id === id ? {...item, ...patch} : item);
    return {...type, colors, combinations: buildCombinations(colors, type.sizes, type.combinations)};
  });
  return <section className="pt-section">
    <SectionHeading eyebrow="Bảng màu" title="Màu sản phẩm" note="Đổi tên hoặc mã không làm đổi ID và tổ hợp hiện có." />
    <div className="pt-palette-preset"><div><label className="field">Preset<select value={paletteId} onChange={(event) => setPaletteId(event.target.value)}>{PALETTES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><p>{palette.note}</p></div><div className="pt-preset-swatches">{palette.colors.map((color) => <i key={color.code} style={{background: color.hex}} title={color.name} />)}</div><button type="button" className="button" onClick={applyPalette}>Thay bảng màu</button></div>
    <div className="pt-edit-list">
      {draft.colors.map((color) => <div className={`pt-color-row ${color.id === previewColorId ? 'previewing' : ''}`} key={color.id}>
        <ColorField className="pt-color-picker" value={color.hex} ariaLabel={`Màu ${color.name}`} onChange={(hex) => patchColor(color.id, {hex})} />
        <label className="field">Tên màu<input value={color.name} onChange={(event) => patchColor(color.id, {name: event.target.value})} /></label>
        <label className="field">Mã<input value={color.code} onChange={(event) => patchColor(color.id, {code: event.target.value.toUpperCase()})} /></label>
        <label className="field">HEX<input value={color.hex} onChange={(event) => patchColor(color.id, {hex: event.target.value})} /></label>
        <button type="button" className="icon-button" title="Xem màu này" aria-label={`Xem màu ${color.name}`} aria-pressed={color.id === previewColorId} onClick={() => setPreviewColorId(color.id)}><Eye size={15} /></button>
        <button type="button" className="icon-button danger" disabled={draft.colors.length === 1} aria-label={`Xóa ${color.name}`} onClick={() => setColors(draft.colors.filter((item) => item.id !== color.id))}><Trash2 size={15} /></button>
      </div>)}
      <button type="button" className="pt-add-row" onClick={() => setColors([...draft.colors, {id: uid(), name: `Màu ${draft.colors.length + 1}`, code: `C${draft.colors.length + 1}`, hex: '#8a8c86'}])}><Plus size={15} />Thêm màu</button>
    </div>
    <SectionHeading eyebrow="Option" title={draft.sizeLabel || 'Kích cỡ'} note="ID được giữ ổn định khi đổi tên hoặc sắp xếp." />
    <div className="pt-size-chips">{draft.sizes.map((size, index) => <div key={size.id}><input aria-label={`Tên ${draft.sizeLabel}`} value={size.name} onChange={(event) => setSizes(draft.sizes.map((item, at) => at === index ? {...item, name: event.target.value} : item))} /><button type="button" disabled={draft.sizes.length === 1} aria-label={`Xóa ${size.name}`} onClick={() => setSizes(draft.sizes.filter((item) => item.id !== size.id))}><Trash2 size={13} /></button></div>)}<button type="button" className="pt-add-size" onClick={() => setSizes([...draft.sizes, {id: uid(), name: `${draft.sizes.length + 1}`, cost: null, price: 0}])}><Plus size={14} />Thêm</button></div>
    <SectionHeading eyebrow="Khả dụng" title="Ma trận tổ hợp" note="Bấm tên màu hoặc tên kích cỡ để bật tắt cả dòng hoặc cả cột." />
    <CombinationMatrix draft={draft} update={update} />
  </section>;
}

function CombinationMatrix({draft, update}: {draft: ProductType; update: UpdateType}) {
  const enabledOf = (colorId: string, sizeId: string) => draft.combinations.find((item) => item.colorId === colorId && item.sizeId === sizeId)?.enabled ?? false;
  function toggle(colorId: string, sizeId: string) {
    update((type) => ({...type, combinations: type.combinations.map((item) => item.colorId === colorId && item.sizeId === sizeId ? {...item, enabled: !item.enabled} : item)}));
  }
  function toggleGroup(key: 'colorId' | 'sizeId', id: string) {
    const allOn = draft.combinations.filter((item) => item[key] === id).every((item) => item.enabled);
    update((type) => ({...type, combinations: type.combinations.map((item) => item[key] === id ? {...item, enabled: !allOn} : item)}));
  }
  return <div className="pt-matrix-wrap"><table className="pt-matrix">
    <thead><tr><th>{draft.sizeLabel}</th>{draft.colors.map((color) => <th key={color.id}><button type="button" onClick={() => toggleGroup('colorId', color.id)} title={`Bật tắt cột ${color.name}`}><i style={{background: color.hex}} />{color.name}</button></th>)}</tr></thead>
    <tbody>{draft.sizes.map((size) => <tr key={size.id}>
      <th><button type="button" onClick={() => toggleGroup('sizeId', size.id)} title={`Bật tắt dòng ${size.name}`}>{size.name}</button></th>
      {draft.colors.map((color) => <td key={color.id}><button type="button" className={enabledOf(color.id, size.id) ? 'enabled' : ''} aria-pressed={enabledOf(color.id, size.id)} aria-label={`${size.name}, ${color.name}`} onClick={() => toggle(color.id, size.id)}>{enabledOf(color.id, size.id) && <Check size={14} />}</button></td>)}
    </tr>)}</tbody>
  </table></div>;
}

function PricingTab({draft, update}: {draft: ProductType; update: UpdateType}) {
  const setSize = (index: number, patch: Partial<CatalogSize>) => update((type) => ({...type, sizes: type.sizes.map((item, at) => at === index ? {...item, ...patch} : item)}));
  const setCombination = (colorId: string, sizeId: string, patch: Partial<CatalogCombination>) => update((type) => ({...type, combinations: type.combinations.map((item) => item.colorId === colorId && item.sizeId === sizeId ? {...item, ...patch} : item)}));
  return <section className="pt-section">
    <SectionHeading eyebrow="Tiền tệ" title="Giá mặc định theo kích cỡ" note="Cost để trống nghĩa là chưa biết, khác với cost bằng 0." />
    <label className="field pt-currency">Tiền tệ<select value={draft.currency} onChange={(event) => update((type) => ({...type, currency: event.target.value}))}><option value="USD">USD</option><option value="VND">VND</option><option value="EUR">EUR</option><option value="GBP">GBP</option></select></label>
    <div className="pt-price-table"><div className="pt-price-head"><span>{draft.sizeLabel}</span><span>Cost</span><span>Giá bán</span><span>Lãi gộp ước tính</span></div>{draft.sizes.map((size, index) => {
      const margin = size.cost == null ? null : size.price - size.cost;
      return <div className="pt-price-row" key={size.id}><strong>{size.name}</strong><label><span>{draft.currency}</span><input type="number" min="0" step="0.01" value={size.cost ?? ''} placeholder="Chưa biết" onChange={(event) => setSize(index, {cost: event.target.value === '' ? null : Number(event.target.value)})} /></label><label><span>{draft.currency}</span><input type="number" min="0" step="0.01" value={size.price} onChange={(event) => setSize(index, {price: Number(event.target.value)})} /></label><output className={margin == null ? 'unknown' : margin < 0 ? 'negative' : ''}>{size.cost == null ? 'Chưa có cost' : money(margin, draft.currency)}</output></div>;
    })}</div>
    {draft.sizes.some((size) => size.cost == null) && <div className="pt-cost-warning"><AlertTriangle size={17} /><div><strong>Cost chưa đầy đủ</strong><p>Bạn vẫn có thể lưu bản nháp, nhưng cần nhập cost trước khi chuyển mẫu sang Sẵn sàng.</p></div></div>}
    <SectionHeading eyebrow="Ngoại lệ" title="Ghi đè theo tổ hợp" note="Chỉ nhập khi một màu hoặc kích cỡ có giá khác mặc định." />
    <div className="pt-overrides">{draft.combinations.filter((item) => item.enabled).map((item) => {
      const color = draft.colors.find((entry) => entry.id === item.colorId);
      const size = draft.sizes.find((entry) => entry.id === item.sizeId);
      if (!color || !size) return null;
      return <div key={`${item.colorId}:${item.sizeId}`}><span className="pt-override-label"><i style={{background: color.hex}} />{color.name} · {size.name}</span><label>Cost<input type="number" min="0" step="0.01" value={item.cost ?? ''} placeholder={size.cost == null ? 'Chưa biết' : String(size.cost)} onChange={(event) => setCombination(item.colorId, item.sizeId, {cost: event.target.value === '' ? undefined : Number(event.target.value)})} /></label><label>Giá<input type="number" min="0" step="0.01" value={item.price ?? ''} placeholder={String(size.price)} onChange={(event) => setCombination(item.colorId, item.sizeId, {price: event.target.value === '' ? undefined : Number(event.target.value)})} /></label></div>;
    })}</div>
  </section>;
}

function SurfacesTab({draft, update, previewColor, selectedId, setSelectedId, notify}: {
  draft: ProductType;
  update: UpdateType;
  previewColor: string;
  selectedId: string;
  setSelectedId: (id: string) => void;
  notify: Notify;
}) {
  const [advanced, setAdvanced] = useState(false);
  const surface = draft.surfaces.find((item) => item.id === selectedId) ?? draft.surfaces[0];
  const view = surfaceView(surface);
  const zone = surfaceZone(draft, surface);
  const backSupported = ![draft.kind, draft.templateKind].some((kind) => ['slide-sandals', 'sleep-mask', 'saddle-cover'].includes(kind) || PRODUCT_SURFACES[kind]?.back?.preserveSourceColor);
  const addingBack = draft.surfaces.length > 0 && draft.surfaces.every((item) => item.views.includes('front'));
  const backNotice = 'Template hiện tại không hỗ trợ in mặt sau. Mặt sau chỉ dùng để xem chất liệu và kết cấu sản phẩm.';
  const patch = useCallback((changes: Partial<PrintSurface>) => {
    if (!surface) return;
    update((type) => {
      const existing = type.surfaces.find(item => item.id === surface.id);
      if (!existing) return type;
      const next = {...existing, ...changes};
      // Only an explicit rectangle edit replaces an authored quad. Other edits retain its calibration.
      if (changes.zone !== undefined) delete next.quad;
      const geometryChanged = (['kind', 'widthMm', 'heightMm', 'dpi', 'safeInsetMm', 'handleGapMm', 'views', 'zone', 'quad'] as const).some(key => JSON.stringify(existing[key]) !== JSON.stringify(next[key]));
      return {...type, status: type.status === 'ready' && geometryChanged ? 'draft' : type.status, surfaces: type.surfaces.map(item => item.id === surface.id ? next : item)};
    });
  }, [surface, update]);

  const stats = useMemo(() => {
    if (!surface) return null;
    const zoneWidth = zone[2] - zone[0], zoneHeight = zone[3] - zone[1];
    const zoneRatio = zoneHeight > 0 ? zoneWidth / zoneHeight : 1;
    const mmRatio = surface.heightMm > 0 ? surface.widthMm / surface.heightMm : 1;
    return {
      pixels: `${Math.round(surface.widthMm / 25.4 * surface.dpi)} × ${Math.round(surface.heightMm / 25.4 * surface.dpi)} px`,
      coverage: Math.round(zoneWidth * zoneHeight * 100),
      zoneRatio, mmRatio,
      drift: mmRatio > 0 ? Math.abs(zoneRatio - mmRatio) / mmRatio : 0,
    };
  }, [surface, zone]);

  function addSurface() {
    if (draft.kind === 'calendar') {notify('Bộ lịch giữ một bìa và đủ 12 tháng, không thêm trang tùy ý.', {error: true}); return;}
    const isBack = draft.surfaces.length > 0 && draft.surfaces.every((item) => item.views.includes('front'));
    if (isBack && !backSupported) {notify(backNotice, {error: true}); return;}
    const created: PrintSurface = {
      id: uid(), name: isBack ? 'Mặt sau' : `Vùng in ${draft.surfaces.length + 1}`, kind: 'flat',
      widthMm: 300, heightMm: 400, dpi: 300, safeInsetMm: 5, handleGapMm: 0,
      views: [isBack ? 'back' : 'front'], zone: [...defaultPrintZone(draft.templateKind, isBack ? 'back' : 'front')] as PrintZone,
    };
    update((type) => ({
      ...type, status: type.status === 'ready' ? 'draft' : type.status, surfaces: [...type.surfaces, created],
    }));
    setSelectedId(created.id);
  }

  function removeSurface() {
    if (!surface || draft.surfaces.length === 1 || draft.kind === 'calendar') return;
    const surfaceId = surface.id;
    update((type) => {
      if (type.surfaces.length <= 1 || !type.surfaces.some((item) => item.id === surfaceId)) return type;
      return {
        ...type,
        status: type.status === 'ready' ? 'draft' : type.status,
        surfaces: type.surfaces.filter((item) => item.id !== surfaceId),
        sizes: type.sizes.map((size) => {
          if (!size.surfaceOverrides || !Object.hasOwn(size.surfaceOverrides, surfaceId)) return size;
          const surfaceOverrides = {...size.surfaceOverrides};
          delete surfaceOverrides[surfaceId];
          return {...size, surfaceOverrides};
        }),
      };
    });
    setSelectedId('');
  }

  function toggleView(target: 'front' | 'back') {
    if (!surface || draft.kind === 'calendar') return;
    if (target === 'back' && !backSupported && !surface.views.includes('back')) {notify(backNotice, {error: true}); return;}
    const next = surface.views.includes(target) ? surface.views.filter((item) => item !== target) : [...surface.views, target];
    if (!next.length) { notify('Cần ít nhất một góc xem', {error: true}); return; }
    patch({views: next});
  }

  function resetCalibration() {
    if (!surface) return;
    const defaults = createProductType(draft.templateKind, draft.id);
    const defaultSurface = defaults.surfaces.find((item) => item.id === surface.id);
    if (defaultSurface) {
      patch({zone: defaultSurface.zone ? [...defaultSurface.zone] as PrintZone : undefined, quad: defaultSurface.quad?.map((point) => ({...point}))});
      return;
    }
    const quad = (draft.templateKind === 'calendar' ? undefined : PRODUCT_SURFACES[draft.templateKind]?.[view]?.quad);
    if (quad) patch({zone: undefined, quad: quad.map((point) => ({...point}))});
    else patch({zone: [...defaultPrintZone(draft.templateKind, view)] as PrintZone, quad: undefined});
  }

  function center() {
    const width = zone[2] - zone[0], height = zone[3] - zone[1];
    patch({zone: [(1 - width) / 2, zone[1], (1 + width) / 2, zone[3]] as PrintZone});
    notify('Đã căn giữa vùng in theo chiều ngang');
  }

  function matchRatio() {
    if (!surface) return;
    const ratio = surface.heightMm > 0 ? surface.widthMm / surface.heightMm : 1;
    const cx = (zone[0] + zone[2]) / 2, cy = (zone[1] + zone[3]) / 2;
    const area = (zone[2] - zone[0]) * (zone[3] - zone[1]);
    let height = Math.sqrt(area / ratio), width = height * ratio;
    const fit = Math.min(1, 1 / Math.max(width, 1e-6), 1 / Math.max(height, 1e-6));
    width *= fit; height *= fit;
    const x0 = Math.min(1 - width, Math.max(0, cx - width / 2));
    const y0 = Math.min(1 - height, Math.max(0, cy - height / 2));
    patch({zone: [x0, y0, x0 + width, y0 + height] as PrintZone});
    notify('Đã khớp tỉ lệ khung với kích thước mm');
  }

  if (!surface) return <Empty icon={<Ruler size={26} />} title="Chưa có vùng in" description="Thêm vùng in để cấu hình kích thước vật lý và khu vực đặt thiết kế." action="Thêm vùng in" onAction={addSurface} />;

  return <section className="pt-section">
    <SectionHeading eyebrow="Vùng in" title="Kích thước vật lý và khu vực đặt thiết kế" note="Kéo khung vàng trên ảnh mẫu để đặt vùng in. Giữ Alt để tắt bám tâm." />
    <div className="pt-surface-chips">
      {draft.surfaces.map((item) => <button type="button" key={item.id} className={item.id === surface.id ? 'active' : ''} onClick={() => setSelectedId(item.id)}>
        <strong>{item.name}</strong><small>{item.widthMm} × {item.heightMm} mm · {item.dpi} DPI</small>
      </button>)}
      {draft.kind !== 'calendar' && <button type="button" className="pt-add-surface" disabled={addingBack && !backSupported} title={addingBack && !backSupported ? backNotice : undefined} onClick={addSurface}><Plus size={15} />Thêm vùng in</button>}
    </div>
    <div className="pt-surface-layout">
      <div className="pt-zone-column">
        {surface.quad && <p className="subtle" role="note">Vùng in đang dùng bốn góc phối cảnh. Chỉnh khung, tọa độ, căn giữa, khớp tỉ lệ hoặc đặt lại sẽ chuyển vùng in sang hình chữ nhật.</p>}
        <ZoneStage catalog={typePreviewCatalog(draft, surface, previewColor)} surfaceId={surface.id} kind={draft.templateKind} view={view} color={previewColor} background={draft.defaultBackground} name={surface.name}
          widthMm={surface.widthMm} heightMm={surface.heightMm} zone={zone} onChange={(next) => patch({zone: next})} notify={notify} />
        <div className="pt-zone-tools">
          <button type="button" className="button small" onClick={center}><Move size={14} />Căn giữa</button>
          <button type="button" className="button small" onClick={matchRatio}><Maximize2 size={14} />Khớp tỉ lệ mm</button>
          <button type="button" className="button small" onClick={resetCalibration}><RotateCcw size={14} />Đặt lại</button>
        </div>
        {stats && <p className="pt-zone-stats">Xuất {stats.pixels} · khung chiếm {stats.coverage}% ảnh mẫu · tỉ lệ khung {stats.zoneRatio.toFixed(2)}:1 so với mm {stats.mmRatio.toFixed(2)}:1
          {stats.drift > .06 && <span className="pt-drift"><AlertTriangle size={13} />Lệch tỉ lệ {Math.round(stats.drift * 100)}%, bấm Khớp tỉ lệ mm</span>}</p>}
      </div>
      <div className="pt-surface-form">
        <label className="field">Tên vùng in<input value={surface.name} onChange={(event) => patch({name: event.target.value})} /></label>
        <label className="field">Kiểu bề mặt<select disabled={draft.kind==='calendar'} value={surface.kind} onChange={(event) => patch({kind: event.target.value as PrintSurface['kind']})}><option value="flat">Phẳng</option><option value="wrap">Quấn quanh</option></select></label>
        <div className="pt-field-pair">
          <NumberField label="Rộng" value={surface.widthMm} min={10} max={2000} suffix="mm" onChange={(widthMm) => patch({widthMm})} />
          <NumberField label="Cao" value={surface.heightMm} min={10} max={2000} suffix="mm" onChange={(heightMm) => patch({heightMm})} />
        </div>
        <div className="pt-field-pair">
          <NumberField label="DPI" value={surface.dpi} min={72} max={1200} step={6} onChange={(dpi) => patch({dpi})} />
          <NumberField label="Lề an toàn" value={surface.safeInsetMm} min={0} max={60} suffix="mm" onChange={(safeInsetMm) => patch({safeInsetMm})} />
        </div>
        {surface.kind === 'wrap' && <NumberField label="Khoảng chừa quai" value={surface.handleGapMm} min={0} max={120} suffix="mm" onChange={(handleGapMm) => patch({handleGapMm})} />}
        {draft.kind !== 'calendar' && <div className="field"><span>Góc xem</span><div className="pt-view-chips">{(['front', 'back'] as const).map((target) => <button type="button" key={target} disabled={target === 'back' && !backSupported && !surface.views.includes('back')} title={target === 'back' && !backSupported ? backNotice : undefined} className={surface.views.includes(target) ? 'active' : ''} aria-pressed={surface.views.includes(target)} onClick={() => toggleView(target)}>{target === 'front' ? 'Mặt trước' : 'Mặt sau'}</button>)}</div>{!backSupported && <p className="subtle">{backNotice}</p>}</div>}
        {draft.kind === 'calendar' ? <p>Bộ lịch giữ một bìa và đủ 12 tháng.</p> : <button type="button" className="button danger-outline small" disabled={draft.surfaces.length === 1} onClick={removeSurface}><Trash2 size={14} />Xóa vùng in</button>}
        <button type="button" className={`pt-advanced-toggle ${advanced ? 'open' : ''}`} onClick={() => setAdvanced(!advanced)}><ChevronRight size={15} />Tọa độ nâng cao</button>
        {advanced && <QuadFields zone={zone} onChange={(next) => patch({zone: next})} />}
      </div>
    </div>
  </section>;
}

function applyZoneDrag(start: PrintZone, handle: ZoneHandle | 'move', dx: number, dy: number): PrintZone {
  let [x0, y0, x1, y1] = start;
  if (handle === 'move') {
    const width = x1 - x0, height = y1 - y0;
    x0 = Math.min(1 - width, Math.max(0, x0 + dx));
    y0 = Math.min(1 - height, Math.max(0, y0 + dy));
    return [x0, y0, x0 + width, y0 + height];
  }
  if (handle.includes('w')) x0 = Math.min(x1 - MIN_ZONE, Math.max(0, x0 + dx));
  if (handle.includes('e')) x1 = Math.max(x0 + MIN_ZONE, Math.min(1, x1 + dx));
  if (handle.includes('n')) y0 = Math.min(y1 - MIN_ZONE, Math.max(0, y0 + dy));
  if (handle.includes('s')) y1 = Math.max(y0 + MIN_ZONE, Math.min(1, y1 + dy));
  return [x0, y0, x1, y1];
}

function snapZone(zone: PrintZone, handle: ZoneHandle | 'move', tolerance: number) {
  let [x0, y0, x1, y1] = zone;
  let guideX = false, guideY = false;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (Math.abs(cx - .5) < tolerance) {
    guideX = true;
    if (handle === 'move') { const width = x1 - x0; x0 = .5 - width / 2; x1 = .5 + width / 2; }
    else if (handle.includes('w')) x0 = Math.min(x1 - MIN_ZONE, 1 - x1);
    else if (handle.includes('e')) x1 = Math.max(x0 + MIN_ZONE, 1 - x0);
    else guideX = false;
  }
  if (Math.abs(cy - .5) < tolerance) {
    guideY = true;
    if (handle === 'move') { const height = y1 - y0; y0 = .5 - height / 2; y1 = .5 + height / 2; }
    else if (handle.includes('n')) y0 = Math.min(y1 - MIN_ZONE, 1 - y1);
    else if (handle.includes('s')) y1 = Math.max(y0 + MIN_ZONE, 1 - y0);
    else guideY = false;
  }
  return {zone: [x0, y0, x1, y1] as PrintZone, guideX, guideY};
}

function ZoneStage({catalog, surfaceId, kind, view, color, background, name, widthMm, heightMm, zone, onChange, notify}: {
  catalog?: ProductCatalog;
  surfaceId?: string;
  kind: ProductKind;
  view: 'front' | 'back';
  color: string;
  background: string;
  name: string;
  widthMm: number;
  heightMm: number;
  zone: PrintZone;
  onChange: (zone: PrintZone) => void;
  notify: Notify;
}) {
  const {snapPx} = useDisplaySettings();
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const guideXRef = useRef<HTMLSpanElement>(null);
  const guideYRef = useRef<HTMLSpanElement>(null);
  const frameRaf = useRef(0);
  const dragRef = useRef<{handle: ZoneHandle | 'move'; x: number; y: number; start: PrintZone; next: PrintZone; guideX: boolean; guideY: boolean; size: number} | null>(null);

  const paint = useCallback(() => {
    frameRaf.current = 0;
    const drag = dragRef.current;
    if (!drag || !frameRef.current) return;
    const [x0, y0, x1, y1] = drag.next;
    frameRef.current.style.left = `${x0 * 100}%`;
    frameRef.current.style.top = `${y0 * 100}%`;
    frameRef.current.style.width = `${(x1 - x0) * 100}%`;
    frameRef.current.style.height = `${(y1 - y0) * 100}%`;
    if (guideXRef.current) guideXRef.current.style.opacity = drag.guideX ? '1' : '0';
    if (guideYRef.current) guideYRef.current.style.opacity = drag.guideY ? '1' : '0';
  }, []);

  function begin(event: ReactPointerEvent<HTMLElement>, handle: ZoneHandle | 'move') {
    const stage = stageRef.current;
    if (!stage) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = {handle, x: event.clientX, y: event.clientY, start: [...zone] as PrintZone, next: [...zone] as PrintZone, guideX: false, guideY: false, size: stage.getBoundingClientRect().width || 1};
  }

  function move(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    const dragged = applyZoneDrag(drag.start, drag.handle, (event.clientX - drag.x) / (rect.width || 1), (event.clientY - drag.y) / (rect.height || 1));
    const snapped = event.altKey ? {zone: dragged, guideX: false, guideY: false} : snapZone(dragged, drag.handle, snapPx / (rect.width || 1));
    drag.next = snapped.zone;
    drag.guideX = snapped.guideX;
    drag.guideY = snapped.guideY;
    if (!frameRaf.current) frameRaf.current = requestAnimationFrame(paint);
  }

  function end(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (frameRaf.current) { cancelAnimationFrame(frameRaf.current); frameRaf.current = 0; }
    if (guideXRef.current) guideXRef.current.style.opacity = '0';
    if (guideYRef.current) guideYRef.current.style.opacity = '0';
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
    if (drag.next.some((value, index) => value !== drag.start[index])) {
      const next = drag.next.map((value) => Math.round(value * 1e4) / 1e4) as PrintZone;
      // Check the committed rectangle, not the authored quad's raw bounds or the drag minimum.
      if (next.some(value => !Number.isFinite(value) || value < 0 || value > 1)
        || next[2] - next[0] < .02 - 1e-12 || next[3] - next[1] < .02 - 1e-12) {
        if (frameRef.current) {
          const [x0, y0, x1, y1] = zone;
          frameRef.current.style.left = `${x0 * 100}%`;
          frameRef.current.style.top = `${y0 * 100}%`;
          frameRef.current.style.width = `${(x1 - x0) * 100}%`;
          frameRef.current.style.height = `${(y1 - y0) * 100}%`;
        }
        notify('Vùng in hình chữ nhật cần nằm trong ảnh mẫu và mỗi chiều ít nhất 2%. Hãy nới chiều hẹp hoặc kéo vào trong ảnh.', {error: true});
        return;
      }
      onChange(next);
    }
  }

  useEffect(() => () => { if (frameRaf.current) cancelAnimationFrame(frameRaf.current); }, []);

  const [x0, y0, x1, y1] = zone;
  return <div className="pt-zone-stage" ref={stageRef}>
    <ProductPreview catalog={catalog} surfaceId={surfaceId} kind={kind} view={view} color={color} mockupBackgroundColor={background} artworkUrl="" placement={SAMPLE_PLACEMENT} />
    <span className="pt-zone-guide vertical" ref={guideXRef} />
    <span className="pt-zone-guide horizontal" ref={guideYRef} />
    <div className="pt-zone-frame" ref={frameRef} style={{left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%`}}
      onPointerDown={(event) => begin(event, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <span className="pt-zone-badge">{name} · {widthMm} × {heightMm} mm</span>
      {HANDLES.map((handle) => <span key={handle} className={`pt-zone-handle ${handle}`} style={{cursor: HANDLE_CURSOR[handle]}} role="slider" aria-label={`Chỉnh cạnh ${handle}`} aria-valuenow={0}
        onPointerDown={(event) => begin(event, handle)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />)}
    </div>
  </div>;
}

// The numeric controls edit a single edge. Keep existing catalog-valid narrow
// spans rather than inflating an unrelated axis to the drag editor's minimum.
function numericZoneBounds(zone: PrintZone, index: number) {
  const axis = index % 2;
  const span = zone[axis + 2] - zone[axis];
  const other = 1 - axis;
  const minimum = .02; // catalog rectangle minimum; authored quads can be narrower
  const needsExpansion = span < minimum - 1e-12;
  const lowerEdge = index < 2;
  const bound = !needsExpansion && span <= MIN_ZONE ? zone[index]
    : lowerEdge ? zone[axis + 2] - (needsExpansion ? minimum : MIN_ZONE)
      : zone[axis] + (needsExpansion ? minimum : MIN_ZONE);
  const min = lowerEdge ? 0 : bound;
  const max = lowerEdge ? bound : 1;
  const disabled = zone[other + 2] - zone[other] < minimum - 1e-12 || min > max;
  return {min, max, disabled, needsExpansion};
}

function commitZoneEdge(zone: PrintZone, index: number, percent: number): PrintZone | null {
  const {min, max, disabled, needsExpansion} = numericZoneBounds(zone, index);
  if (disabled || !Number.isFinite(percent) || percent === Math.round(zone[index] * 1000) / 10) return null;
  const requested = percent / 100;
  // If an authored quad is narrower than a legal rectangle, don't convert
  // it unless this deliberate edit itself supplies enough width or height.
  if (needsExpansion && (requested < min - 1e-12 || requested > max + 1e-12)) return null;
  const value = Math.min(max, Math.max(min, requested));
  if (value === zone[index]) return null;
  const updated = [...zone] as PrintZone;
  updated[index] = value;
  if (updated.some(edge => !Number.isFinite(edge) || edge < 0 || edge > 1)
    || updated[2] - updated[0] < .02 - 1e-12 || updated[3] - updated[1] < .02 - 1e-12) return null;
  return updated;
}

function QuadFields({zone, onChange}: {zone: PrintZone; onChange: (zone: PrintZone) => void}) {
  const labels = ['Trái', 'Trên', 'Phải', 'Dưới'];
  const [resets, setResets] = useState([0, 0, 0, 0]);
  const bounds = zone.map((_, index) => numericZoneBounds(zone, index));
  return <div className="pt-quad-fields">{zone.map((value, index) => {
    const display = Math.round(value * 1000) / 10;
    const {min, max, disabled} = bounds[index];
    return <NumberField key={`${labels[index]}:${resets[index]}`} label={labels[index]} value={display}
      min={Math.min(display, min * 100)} max={Math.max(display, max * 100)} step={.1} suffix="%" disabled={disabled}
      onChange={(next) => {
        const updated = commitZoneEdge(zone, index, next);
        // NumberField keeps the entered text if its displayed value doesn't
        // change. Refresh only this blurred field to restore canonical text.
        if (!updated || Math.round(updated[index] * 1000) / 10 === display)
          setResets(previous => previous.map((count, i) => i === index ? count + 1 : count));
        if (updated) onChange(updated);
      }} />;
  })}
    {bounds.some(bound => bound.needsExpansion) && <p className="subtle" style={{gridColumn: '1 / -1', margin: 0}}>Vùng tứ giác quá hẹp: hãy nới chính chiều hẹp trước khi đổi cạnh kia.</p>}
  </div>;
}

function MockupsTab({draft}: {draft: ProductType}) {
  const [surfaceId, setSurfaceId] = useState(draft.surfaces[0]?.id ?? '');
  const surface = draft.surfaces.find((item) => item.id === surfaceId) ?? draft.surfaces[0];
  const view = surfaceView(surface);
  return <section className="pt-section">
    <SectionHeading eyebrow="Mockup" title="Xem trước theo từng màu" note="Ảnh dùng artwork mẫu và vùng in hiện tại, không ảnh hưởng thiết kế thật." />
    {draft.surfaces.length > 1 && <div className="pt-surface-chips compact">{draft.surfaces.map((item) => <button type="button" key={item.id} className={item.id === surface?.id ? 'active' : ''} onClick={() => setSurfaceId(item.id)}><strong>{item.name}</strong></button>)}</div>}
    <div className="pt-mockup-grid">{draft.colors.map((color) => <figure key={color.id}>
      <ProductPreview catalog={typePreviewCatalog(draft, surface, color.hex, SAMPLE_ARTWORK)} surfaceId={surface?.id} kind={draft.templateKind} color={color.hex} mockupBackgroundColor={draft.defaultBackground} artworkUrl={SAMPLE_ARTWORK} placement={SAMPLE_PLACEMENT} {...resolveSurfaceProjection(surface, draft.templateKind, view)} view={view} />
      <figcaption><i style={{background: color.hex}} />{color.name}<small>{color.code} · {color.hex.toUpperCase()}</small></figcaption>
    </figure>)}</div>
  </section>;
}

function SectionHeading({eyebrow, title, note}: {eyebrow: string; title: string; note?: string}) {
  return <header className="pt-section-heading"><span>{eyebrow}</span><h3>{title}</h3>{note && <p>{note}</p>}</header>;
}
