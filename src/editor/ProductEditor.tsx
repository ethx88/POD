import {calendarPageOrder, normalizeCalendarYear, updateCalendarYear} from '../../shared/calendar.mjs';
import {createZip, type ZipEntry} from '../lib/zip-archive';
import {duplicateCatalogProduct, duplicateProductTitle} from '../../shared/catalog.mjs';
import {memo, startTransition, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowLeft, ArrowUp, CircleAlert, Copy, Crosshair,
  Download, Eye, EyeOff, Image as ImageIcon, Layers3, LoaderCircle, Lock, Maximize2, Plus, Redo2,
  RotateCw, Save, ShoppingBag, Store, Trash2, Type, Undo2, Unlock, Upload,
} from 'lucide-react';
import type {Design, ImageLayer, Layer, Placement, PrintSurface, Product, ProductCatalog, ProductKind, SurfaceLayout, TextLayer} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {constrainSurfacePlacement, fitLayer as fitCanvasLayer, fitResizedLayer as fitCanvasResizedLayer, fitLayerToSurfaces, layerDrawsInk, layersForColor, layersFromLayout, layoutWithLayers, resizeLayer, resolvePrintSurface, resolveSurfaceProjection} from '../../shared/print-layout.mjs';
import {DEFAULT_TEXT_FONT, TEXT_FONTS, fontStack, normalizeFont, normalizeWeight} from '../../shared/fonts.mjs';
import {Segmented} from '../components/ui';
import {ColorField, NumberField, RangeField} from '../components/fields';
import {useDisplaySettings} from '../lib/display-settings';
import {usePollPause} from '../lib/poll-pause';
import {composeBlob, composeObjectUrl, ensureFontsReady, layersFingerprint, textBlockEmWidth, textPixelSize} from './layer-composite';
import {constrainPlacement} from './geometry.mjs';
import {DEFAULT_TEXT_LAYER_HEIGHT, defaultTextLayerSizePt} from './text-layer-defaults.mjs';
import {escapeToHtml, htmlToPlainText, sanitizeRichHtml} from '../../shared/html.mjs';
import {CatalogVariants} from './CatalogVariants';
import {ProductPreview} from './ProductPreview';
import {ProductStoreSettings} from './ProductStoreSettings';
import {RichTextEditor} from './RichTextEditor';
import './editor.css';

export interface ProductEditorProps {
  product: Product;
  designs: Design[];
  onBack: () => void;
  onSave: (product: Product) => Product | void | Promise<Product | void>;
  onExport: (blob: Blob, name: string, noticeDetail?: string) => void | Promise<void>;
  onNotify: (message: string, options?: {error?: boolean}) => void;
  onDuplicate: (product: Product) => void | Promise<void>;
  onDelete: (product: Product) => void;
  onMockups?: (product: Product) => void;
  onStores?: (product: Product) => void;
  relatedProducts?: Product[];
  onSwitchProduct?: (currentDraft: Product, target: Product) => void | Promise<void>;
}

type EditorTab = 'design' | 'variants' | 'content';
type PrintSide = 'front' | 'back';
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type DragMode = Handle | 'move' | 'rotate';
type DeletedLayer = {layer: Layer; index: number; owner: string};
type CompletedArtworkUpload = {owner: string | null; sourceEpoch: number; src: string; title: string; designId: string};
type Drag = {id: string; mode: DragMode; pointerId: number; owner: string | null; stage: HTMLDivElement; node: HTMLDivElement | undefined; originX: number; originY: number; base: Layer; next: Layer; width: number; height: number; snapX: number[]; snapY: number[]};

const PRODUCT_KINDS = Object.keys(PRODUCT_LABELS) as ProductKind[];
const TABS: {id: EditorTab; label: string}[] = [
  {id: 'design', label: 'Thiết kế'},
  {id: 'variants', label: 'Biến thể & giá'},
  {id: 'content', label: 'Nội dung & mô tả'},
];
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_CURSOR: Record<Handle, string> = {nw: 'nwse-resize', n: 'ns-resize', ne: 'nesw-resize', e: 'ew-resize', se: 'nwse-resize', s: 'ns-resize', sw: 'nesw-resize', w: 'ew-resize'};
const PT_TO_MM = 25.4 / 72;
const TEXT_PRESETS: {id: string; label: string; patch: Partial<TextLayer>}[] = [
  {id: 'headline', label: 'Tiêu đề', patch: {font: 'Playfair Display', weight: 700, sizePt: 64, tracking: 0, align: 'center'}},
  {id: 'slogan', label: 'Khẩu hiệu', patch: {font: 'Oswald', weight: 600, sizePt: 34, tracking: 12, align: 'center'}},
  {id: 'script', label: 'Chữ viết tay', patch: {font: 'Dancing Script', weight: 400, sizePt: 56, tracking: 0, align: 'center'}},
];

export function ProductEditor(props: ProductEditorProps) {
  const {product, designs, onBack, onSave, onExport, onNotify, onDuplicate, onDelete, onMockups, onStores, relatedProducts, onSwitchProduct} = props;
  const display = useDisplaySettings();
  const [draft, setDraft] = useState(() => sanitizeProduct(product));
  const [past, setPast] = useState<Product[]>([]);
  const [future, setFuture] = useState<Product[]>([]);
  const [tab, setTab] = useState<EditorTab>('design');
  const [side, setSide] = useState<PrintSide>('front');
  const [selectedId, setSelectedId] = useState('');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [previewOn, setPreviewOn] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [confirmBack, setConfirmBack] = useState(false);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const backDialogRef = useRef<HTMLDialogElement>(null);
  const backStayRef = useRef<HTMLButtonElement>(null);
  const backDiscardRef = useRef<HTMLButtonElement>(null);
  const backTitleId = useId();
  const backDescriptionId = useId();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [externalConflict, setExternalConflict] = useState(false);
  const [undoDelete, setUndoDelete] = useState<DeletedLayer | null>(null);
  const [completedUploads, setCompletedUploads] = useState<CompletedArtworkUpload[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLDivElement>());
  const guideXRef = useRef<HTMLDivElement>(null);
  const guideYRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const rafRef = useRef(0);
  const sourceRevisionRef = useRef(product.revision);
  const uploadSourceEpochRef = useRef(0);
  const drainedUploadRef = useRef<CompletedArtworkUpload | null>(null);
  const localEditGenerationRef = useRef(0);
  const textHistorySessionRef = useRef<{owner: string; generation: number} | null>(null);
  const latestProductRef = useRef(product);
  latestProductRef.current = product;
  const undoTimerRef = useRef(0);

  usePollPause(dragging);

  // The native modal keeps the App underneath inert. Stay is the least destructive action.
  useLayoutEffect(() => {
    if (!confirmBack) return;
    const dialog = backDialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    backStayRef.current?.focus({preventScroll: true});
    return () => { if (dialog.open) dialog.close(); };
  }, [confirmBack]);

  useEffect(() => {
    const next = sanitizeProduct(product);
    setDraft(next);
    setPast([]);
    setFuture([]);
    setSide('front');
    setSelectedId('');
    setUndoDelete(null);
    uploadSourceEpochRef.current += 1;
    setDirty(false);
    setExternalConflict(false);
    sourceRevisionRef.current = product.revision;
    setSaveState('idle');
  }, [product.id]);

  useEffect(() => {
    if (product.id !== draft.id || product.revision === sourceRevisionRef.current) return;
    if (dirty) { setExternalConflict(true); return; }
    setDraft(sanitizeProduct(product));
    // Whole-product history belongs to the accepted source; never replay an older source's snapshot.
    setPast([]);
    setFuture([]);
    setUndoDelete(null);
    uploadSourceEpochRef.current += 1;
    sourceRevisionRef.current = product.revision;
    setExternalConflict(false);
  }, [product, draft.id, dirty]);

  useEffect(() => () => window.clearTimeout(undoTimerRef.current), []);

  const catalog = draft.catalog;
  const surfaces = catalog?.typeSnapshot.surfaces ?? [];
  const availableViews = useMemo<PrintSide[]>(() => {
    const views = (['front', 'back'] as PrintSide[]).filter((view) => surfaces.some((item) => item.views.includes(view)));
    return views.length ? views : draft.kind === 'poster' ? ['front'] : ['front', 'back'];
  }, [surfaces, draft.kind]);
  const selectedSurface = surfaces.find((item) => item.id === catalog?.selectedSurfaceId);
  const staleSurfaceSelection = catalog?.selectedSurfaceId != null && !selectedSurface;
  const currentSide = selectedSurface ? (selectedSurface.views.includes(side) ? side : selectedSurface.views[0] ?? 'front') : (availableViews.includes(side) ? side : availableViews[0] ?? 'front');
  const surface = useMemo(() => {
    if (!catalog || staleSurfaceSelection) return undefined;
    const resolved = resolvePrintSurface(catalog, currentSide, catalog.selectedSurfaceId);
    return resolved ?? catalog.typeSnapshot.surfaces[0];
  }, [catalog, currentSide, staleSurfaceSelection]);
  const layout = useMemo(() => catalog && surface ? getSurfaceLayout(catalog, surface.id, draft) : undefined, [catalog, surface, draft]);
  const layers = useMemo(() => catalog && layout ? layersFromLayout(layout) : legacyLayers(draft, currentSide), [catalog, layout, draft, currentSide]);
  // Quick restores belong to one physical layer list, not to the current camera view or a saved revision.
  const deleteOwner = deleteToastOwner(draft, surface, currentSide);
  const uploadOwner = artworkUploadOwner(deleteOwner, catalog);
  const activeUndoDelete = eligibleDeleteToast(undoDelete, deleteOwner, layers);
  useEffect(() => {
    if (undoDelete && !activeUndoDelete) setUndoDelete(current => current === undoDelete ? null : current);
  }, [undoDelete, activeUndoDelete]);
  // The mockup of a color renders the artwork that color overrides, so the stage and the live preview show the same
  // source. Edits keep running on the stored layers, which leaves the artwork of the other colors untouched.
  const shownLayers = useMemo(() => catalog && layout ? layersForColor({...layout, layers}, catalog.selectedColorId, catalog.typeSnapshot.colors.find(color=>color.id===catalog.selectedColorId)?.hex ?? draft.color) : layers, [catalog, layout, layers, draft.color]);
  const currentPngNoInk = layers.length > 0 && !shownLayers.some(layerDrawsInk);
  const selected = layers.find((layer) => layer.id === selectedId);
  const shownSelected = shownLayers.find((layer) => layer.id === selectedId);
  const textHistoryOwner = tab === 'design' && selected?.type === 'text' && !selected.locked && deleteOwner !== null
    ? JSON.stringify([deleteOwner, catalog?.selectedColorId ?? null, catalog?.selectedSizeId ?? null, selected.id, uploadSourceEpochRef.current])
    : null;
  // A text field keeps its native focus/caret; ownership changes only end the history session.
  useLayoutEffect(() => {
    textHistorySessionRef.current = null;
    return () => { textHistorySessionRef.current = null; };
  }, [textHistoryOwner]);
  const exportSize = surface ? surfaceExportSize(surface) : {width: draft.exportWidth ?? 1800, height: draft.exportHeight ?? 2400};
  const zoneWidthMm = surface?.widthMm ?? Math.round(exportSize.width / 300 * 25.4);
  const zoneHeightMm = surface?.heightMm ?? Math.round(exportSize.height / 300 * 25.4);
  const printAspect = zoneWidthMm / Math.max(1, zoneHeightMm);
  // Passive PPI estimate: read only the selected image that the actual stage has already loaded.
  const ppiProbe = selectedArtworkProbe(draft, catalog, surface, shownSelected, tab);
  const ppiOwner = ppiProbe?.owner;
  const ppiLayerId = ppiProbe?.layerId;
  const ppiSource = ppiProbe?.source;
  const [ppiPixels, setPpiPixels] = useState<{owner: string; width: number; height: number} | null>(null);
  const ppiGeneration = useRef(0);
  useLayoutEffect(() => {
    const generation = ++ppiGeneration.current;
    if (!ppiOwner || !ppiLayerId || !ppiSource) { setPpiPixels(null); return; }
    const box = nodeRefs.current.get(ppiLayerId);
    const image = box?.querySelector('img');
    if (!box || !image) { setPpiPixels(null); return; }
    const sample = () => {
      if (generation !== ppiGeneration.current || nodeRefs.current.get(ppiLayerId) !== box || box.querySelector('img') !== image) return;
      const pixels = readArtworkPixels(image, ppiSource, window.location.origin);
      setPpiPixels((previous) => {
        if (generation !== ppiGeneration.current) return previous;
        if (!pixels) return null;
        if (previous?.owner === ppiOwner && previous.width === pixels.width && previous.height === pixels.height) return previous;
        return {owner: ppiOwner, ...pixels};
      });
    };
    image.addEventListener('load', sample);
    image.addEventListener('error', sample);
    sample();
    return () => {
      ppiGeneration.current += 1;
      image.removeEventListener('load', sample);
      image.removeEventListener('error', sample);
    };
  }, [ppiOwner, ppiLayerId, ppiSource]);
  const artworkPpi = ppiOwner && ppiPixels?.owner === ppiOwner ? estimateArtworkPpi(ppiPixels, shownSelected, surface) : null;
  const layerFitSurfaces = useMemo(() => {
    if (!catalog || !surface) return [];
    const base = catalog.typeSnapshot.surfaces.find(item => item.id === surface.id);
    if (!base) return [];
    const sizeIds = [...new Set(catalog.variants.filter(item => item.enabled).map(item => item.sizeId))];
    if (!sizeIds.length) sizeIds.push(catalog.selectedSizeId);
    return sizeIds.map(sizeId => ({...base, ...catalog.typeSnapshot.sizes.find(item => item.id === sizeId)?.surfaceOverrides?.[base.id]}));
  }, [catalog, surface]);
  // The first image also becomes the legacy placement, whose contract includes disabled retained sizes.
  const imageFitSurfaces = useMemo(() => {
    if (!catalog || !surface) return [];
    const base = catalog.typeSnapshot.surfaces.find(item => item.id === surface.id);
    if (!base) return [];
    const sizeIds = [...new Set(catalog.variants.map(item => item.sizeId))];
    if (!sizeIds.length) sizeIds.push(catalog.selectedSizeId);
    return sizeIds.map(sizeId => ({...base, ...catalog.typeSnapshot.sizes.find(item => item.id === sizeId)?.surfaceOverrides?.[base.id]}));
  }, [catalog, surface]);
  const fitLayer = useCallback((layer: Layer, aspect: number) => fitLayerToSurfaces(fitCanvasLayer(layer, aspect), layer.type === 'image' ? imageFitSurfaces : layerFitSurfaces), [layerFitSurfaces, imageFitSurfaces]);
  const fitResizedLayer = useCallback((layer: Layer, base: Placement, mode: string, aspect: number, lockAspect?: boolean) => fitLayerToSurfaces(fitCanvasResizedLayer(layer, base, mode, aspect, lockAspect), layer.type === 'image' ? imageFitSurfaces : layerFitSurfaces), [layerFitSurfaces, imageFitSurfaces]);
  const projection = useMemo(() => resolveSurfaceProjection(surface, draft.kind, currentSide), [surface, draft.kind, currentSide]);
  // Measuring a glyph before its font arrives reports the fallback face, so the stage re-reads its text layers once
  // the fonts they name are ready and lays them out on the widths the compositor will measure.
  const [fontsTick, setFontsTick] = useState(0);
  const selectedColor = catalog?.typeSnapshot.colors.find((color) => color.id === catalog.selectedColorId);
  const selectedSize = catalog?.typeSnapshot.sizes.find((size) => size.id === catalog.selectedSizeId);

  useEffect(() => {
    let live = true;
    void ensureFontsReady(shownLayers).then(() => { if (live) setFontsTick((tick) => tick + 1); });
    return () => { live = false; };
  }, [shownLayers]);

  useEffect(() => {
    if (saveState === 'saving' || saveState === 'error') return;
    setSaveState(dirty ? 'dirty' : saveState === 'saved' ? 'saved' : 'idle');
  }, [dirty, saveState]);

  const pushHistory = useCallback(() => {
    setPast((items) => [...items.slice(-39), draft]);
    setFuture([]);
  }, [draft]);

  const applyDraft = useCallback((next: Product, withHistory: boolean) => {
    if (withHistory) pushHistory();
    localEditGenerationRef.current++;
    setDraft(next);
    setDirty(true);
    setMessage('');
  }, [pushHistory]);

  const updateCatalog = useCallback((nextCatalog: ProductCatalog, withHistory = true) => {
    try {
      const nextProduct = syncCatalogProduct(draft, nextCatalog);
      if (nextProduct.catalog?.typeSnapshot.kind === 'calendar') assertCalendarRasterBudget(nextProduct.catalog);
      applyDraft(nextProduct, withHistory);
    } catch (error) { onNotify(error instanceof Error ? error.message : 'Không thể cập nhật bộ lịch.', {error: true}); }
  }, [applyDraft, draft, onNotify]);

  const updateLayout = useCallback((recipe: (current: SurfaceLayout) => SurfaceLayout, withHistory = true) => {
    if (!catalog || !surface) return;
    const current = getSurfaceLayout(catalog, surface.id, draft);
    const exists = catalog.layouts.some((item) => item.surfaceId === surface.id);
    const updated = recipe(current);
    updateCatalog({...catalog, layouts: exists ? catalog.layouts.map((item) => item.surfaceId === surface.id ? updated : item) : [...catalog.layouts, updated]}, withHistory);
  }, [catalog, surface, draft, updateCatalog]);

  // Single write path for the layer list; legacy products keep using artworkUrl/placement.
  const writeLayers = useCallback((next: Layer[], withHistory = true) => {
    if (catalog && surface) {
      updateLayout((current) => {
        const updated = layoutWithLayers(current, next);
        return {...updated, placement: fitLayerToSurfaces(updated.placement, imageFitSurfaces)};
      }, withHistory); return;
    }
    const base = next.find((layer): layer is ImageLayer => layer.type === 'image');
    const placement: Placement = base ? {x: base.x, y: base.y, width: base.width, height: base.height, rotation: base.rotation} : draft.placement;
    applyDraft(currentSide === 'front'
      ? {...draft, artworkUrl: base?.src ?? '', designId: base?.designId, placement}
      : {...draft, backArtworkUrl: base?.src ?? '', backPlacement: placement}, withHistory);
  }, [catalog, surface, updateLayout, draft, currentSide, applyDraft, imageFitSurfaces]);

  const patchLayer = useCallback((id: string, patch: Partial<Layer>, withHistory = true, onlyIfPlacementChanged = false) => {
    const target = layers.find((layer) => layer.id === id);
    if (!target || (target.locked && !(Object.keys(patch).length === 1 && patch.locked === false))) return;
    const next = layers.map((layer) => layer.id === id ? fitLayer({...layer, ...patch} as Layer, printAspect) : layer);
    if (onlyIfPlacementChanged && next.every((layer, index) => {
      const before = layers[index];
      return layer.x === before.x && layer.y === before.y && layer.width === before.width && layer.height === before.height && layer.rotation === before.rotation;
    })) return;
    writeLayers(next, withHistory);
  }, [writeLayers, layers, printAspect, fitLayer]);

  function patchTextContent(value: string) {
    if (!textHistoryOwner || selected?.type !== 'text' || selected.locked || selected.text === value) return;
    const before = localEditGenerationRef.current;
    const session = textHistorySessionRef.current;
    const withHistory = !session || session.owner !== textHistoryOwner || session.generation !== before;
    patchLayer(selected.id, {text: value, name: value.split('\n')[0].slice(0, 28) || 'Dòng chữ'}, withHistory);
    if (localEditGenerationRef.current !== before) {
      textHistorySessionRef.current = {owner: textHistoryOwner, generation: localEditGenerationRef.current};
    }
  }

  const addLayer = useCallback((layer: Layer) => {
    const fitted = fitLayer(layer, printAspect);
    writeLayers([...layers, fitted]);
    setSelectedId(fitted.id);
  }, [writeLayers, layers, printAspect, fitLayer]);

  const addTextLayer = useCallback(() => {
    addLayer({id: crypto.randomUUID(), type: 'text', name: 'Dòng chữ mới', visible: true, locked: false, x: .15, y: .38, width: .7, height: DEFAULT_TEXT_LAYER_HEIGHT, rotation: 0, text: 'Dòng chữ mới', font: DEFAULT_TEXT_FONT, weight: 700, sizePt: defaultTextLayerSizePt(zoneHeightMm), color: '#292d27', align: 'center', tracking: 0});
  }, [addLayer, zoneHeightMm]);

  const addImageLayer = useCallback((src: string, name: string, designId?: string) => {
    addLayer({id: crypto.randomUUID(), type: 'image', name, visible: true, locked: false, x: .1, y: .1, width: .8, height: .8, rotation: 0, src, designId});
  }, [addLayer]);

  // Upload responses can complete together. Consume one saved design per committed editor render,
  // after source adoption above, so each placement uses the current layer list and history.
  useEffect(() => {
    const upload = completedUploads[0];
    if (!upload || drainedUploadRef.current === upload) return;
    drainedUploadRef.current = upload;
    setCompletedUploads(items => items[0] === upload ? items.slice(1) : items);
    const pendingSource = product.id !== draft.id || (!dirty && product.revision !== sourceRevisionRef.current);
    if (!canPlaceArtworkUpload(upload, uploadOwner, uploadSourceEpochRef.current, pendingSource)) {
      setMessage('Đã thêm artwork vào thư viện, nhưng chưa đặt vào vùng in vì bản đang chỉnh sửa đã thay đổi.');
      return;
    }
    try {
      addImageLayer(upload.src, upload.title, upload.designId);
      setMessage('Đã thêm artwork vào thư viện.');
    } catch (error) {
      setMessage('');
      onNotify(error instanceof Error ? error.message : 'Không thể tải artwork.', {error: true});
    }
  }, [completedUploads, uploadOwner, product.id, product.revision, draft.id, dirty, addImageLayer, onNotify]);

  const removeLayer = useCallback((id: string) => {
    const index = layers.findIndex((layer) => layer.id === id);
    if (index < 0 || layers[index].locked) return;
    writeLayers(layers.filter((layer) => layer.id !== id));
    if (selectedId === id) setSelectedId('');
    setUndoDelete(deleteOwner === null ? null : {layer: layers[index], index, owner: deleteOwner});
    window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setUndoDelete(null), 7000);
  }, [layers, writeLayers, selectedId, deleteOwner]);

  const restoreLayer = useCallback(() => {
    if (!activeUndoDelete) return;
    const next = [...layers];
    next.splice(Math.min(activeUndoDelete.index, next.length), 0, activeUndoDelete.layer);
    writeLayers(next);
    setSelectedId(activeUndoDelete.layer.id);
    setUndoDelete(null);
  }, [activeUndoDelete, layers, writeLayers]);

  const moveLayer = useCallback((id: string, step: 1 | -1) => {
    const index = layers.findIndex((layer) => layer.id === id);
    const target = index + step;
    if (index < 0 || target < 0 || target >= layers.length || layers[index].locked || layers[target].locked) return;
    const next = [...layers];
    [next[index], next[target]] = [next[target], next[index]];
    writeLayers(next);
  }, [layers, writeLayers]);

  const duplicateLayer = useCallback((id: string) => {
    const source = layers.find((layer) => layer.id === id);
    if (!source || source.locked) return;
    const copy = fitLayer({...source, id: crypto.randomUUID(), name: `${source.name} (bản sao)`, x: source.x + .03, y: source.y + .03} as Layer, printAspect);
    writeLayers([...layers, copy]);
    setSelectedId(copy.id);
  }, [layers, writeLayers, printAspect, fitLayer]);

  async function uploadArtwork(file: File) {
    const owner = uploadOwner;
    const sourceEpoch = uploadSourceEpochRef.current;
    setMessage('Đang tải artwork vào thư viện…');
    try {
      const dataUrl = await readFileDataUrl(file);
      const asset = await postJson<{id: string; url: string; name: string}>('/api/assets', {name: file.name, dataUrl});
      const title = file.name.replace(/\.[^.]+$/, '');
      const design: Design = {id: crypto.randomUUID(), title, imageUrl: asset.url, createdAt: new Date().toISOString(), tags: [], source: 'upload', version: 1};
      await postJson('/api/records/designs', design);
      setCompletedUploads(items => [...items, {owner, sourceEpoch, src: asset.url, title, designId: design.id}]);
    } catch (error) {
      setMessage('');
      onNotify(error instanceof Error ? error.message : 'Không thể tải artwork.', {error: true});
    }
  }

  const undo = useCallback(() => {
    if (past.length) setUndoDelete(null);
    setPast((items) => {
      const previous = items.at(-1);
      if (!previous) return items;
      setFuture((next) => [draft, ...next].slice(0, 40));
      localEditGenerationRef.current++;
      setDraft({...previous, revision: sourceRevisionRef.current});
      setDirty(true);
      return items.slice(0, -1);
    });
  }, [draft, past.length]);

  const redo = useCallback(() => {
    if (future.length) setUndoDelete(null);
    setFuture((items) => {
      const next = items[0];
      if (!next) return items;
      setPast((previous) => [...previous, draft].slice(-40));
      localEditGenerationRef.current++;
      setDraft({...next, revision: sourceRevisionRef.current});
      setDirty(true);
      return items.slice(1);
    });
  }, [draft, future.length]);

  // Pointer moves write straight to the dragged node through a ref; state is touched once on pointerup.
  const paint = useCallback(() => {
    rafRef.current = 0;
    const drag = dragRef.current;
    const node = drag ? nodeRefs.current.get(drag.id) : undefined;
    if (!drag || !node) return;
    const layer = drag.next;
    node.style.left = `${(layer.x + layer.width / 2) * 100}%`;
    node.style.top = `${(layer.y + layer.height / 2) * 100}%`;
    node.style.width = `${layer.width * 100}%`;
    node.style.height = `${layer.height * 100}%`;
    node.style.transform = `translate(-50%,-50%) rotate(${layer.rotation}deg)`;
    if (guideXRef.current) guideXRef.current.style.opacity = drag.mode !== 'rotate' && Math.abs(layer.x + layer.width / 2 - .5) < 1e-4 ? '1' : '0';
    if (guideYRef.current) guideYRef.current.style.opacity = drag.mode !== 'rotate' && Math.abs(layer.y + layer.height / 2 - .5) < 1e-4 ? '1' : '0';
  }, []);

  const beginDrag = useCallback((event: React.PointerEvent, layer: Layer, mode: DragMode) => {
    if (layer.locked || !stageRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const bounds = stageRef.current.getBoundingClientRect();
    // Selection and transient pointer geometry do not create an edit.
    setSelectedId(layer.id);
    const others = layers.filter((item) => item.id !== layer.id && item.visible !== false);
    const node = nodeRefs.current.get(layer.id);
    dragRef.current = {
      id: layer.id, mode, pointerId: event.pointerId, owner: deleteOwner, stage: stageRef.current, node,
      originX: (event.clientX - bounds.left) / bounds.width, originY: (event.clientY - bounds.top) / bounds.height,
      base: layer, next: layer, width: bounds.width, height: bounds.height,
      snapX: [.5, ...others.map((item) => item.x + item.width / 2)],
      snapY: [.5, ...others.map((item) => item.y + item.height / 2)],
    };
    stageRef.current.classList.add('is-dragging');
    if (node) node.style.willChange = 'transform';
    setDragging(true);
  }, [layers, deleteOwner]);

  const moveDrag = useCallback((event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !stageRef.current) return;
    const bounds = stageRef.current.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const free = event.altKey || !snapEnabled;
    if (drag.mode === 'rotate') {
      const centerX = (drag.base.x + drag.base.width / 2) * bounds.width;
      const centerY = (drag.base.y + drag.base.height / 2) * bounds.height;
      const angle = Math.atan2(y * bounds.height - centerY, x * bounds.width - centerX) * 180 / Math.PI + 90;
      const step = free ? 0 : display.rotateSnap;
      drag.next = fitLayer({...drag.base, rotation: step > 0 ? Math.round(angle / step) * step : Math.round(angle)}, printAspect);
    } else {
      const moved = resizeLayer(drag.base, drag.mode, x - drag.originX, y - drag.originY, event.shiftKey, printAspect);
      const snapped = free ? moved : snapLayer(moved, drag, display.snapPx);
      drag.next = fitResizedLayer(snapped, drag.base, drag.mode, printAspect, event.shiftKey);
    }
    if (!rafRef.current) rafRef.current = requestAnimationFrame(paint);
  }, [snapEnabled, display.rotateSnap, display.snapPx, printAspect, paint, fitLayer, fitResizedLayer]);

  const endDrag = useCallback((event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag && drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
    stageRef.current?.classList.remove('is-dragging');
    setDragging(false);
    const node = drag ? nodeRefs.current.get(drag.id) : undefined;
    if (node) node.style.willChange = '';
    if (guideXRef.current) guideXRef.current.style.opacity = '0';
    if (guideYRef.current) guideYRef.current.style.opacity = '0';
    if (!drag) return;
    const {x, y, width, height, rotation} = drag.next;
    if (x === drag.base.x && y === drag.base.y && width === drag.base.width && height === drag.base.height && rotation === drag.base.rotation) return;
    patchLayer(drag.id, {x, y, width, height, rotation}, true);
  }, [patchLayer]);

  const cancelDrag = useCallback((event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
    drag.stage.classList.remove('is-dragging');
    setDragging(false);
    const node = drag.node;
    if (node) node.style.willChange = '';
    if (guideXRef.current) guideXRef.current.style.opacity = '0';
    if (guideYRef.current) guideYRef.current.style.opacity = '0';
    // Cancellation drops the transient gesture, not the current authoritative layer geometry.
    if (!node || drag.owner === null || drag.owner !== deleteOwner || stageRef.current !== drag.stage || nodeRefs.current.get(drag.id) !== node) return;
    const layer = shownLayers.find(item => item.id === drag.id && item.visible !== false);
    if (!layer) return;
    node.style.left = `${(layer.x + layer.width / 2) * 100}%`;
    node.style.top = `${(layer.y + layer.height / 2) * 100}%`;
    node.style.width = `${layer.width * 100}%`;
    node.style.height = `${layer.height * 100}%`;
    node.style.transform = `translate(-50%,-50%) rotate(${layer.rotation}deg)`;
  }, [deleteOwner, shownLayers]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (confirmBack) return;
      const target = event.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if (tab !== 'design' || !selected || selected.locked) return;
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeLayer(selected.id); return; }
      const step = event.shiftKey ? .02 : .005;
      const delta: Record<string, [number, number]> = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]};
      const offset = delta[event.key];
      if (!offset) return;
      event.preventDefault();
      patchLayer(selected.id, {x: selected.x + offset[0], y: selected.y + offset[1]}, true, true);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, selected, patchLayer, removeLayer, redo, undo, confirmBack]);

  async function handleExport() {
    if (!layers.length) return onNotify('Hãy thêm ít nhất một lớp trước khi xuất.', {error: true});
    setBusy(true);
    setMessage('Đang tạo PNG…');
    try {
      // The PNG carries the print of the color on screen, so it composes the same resolved stack as the preview.
      if (draft.kind === 'calendar' && catalog) assertCalendarRasterBudget(catalog);
      if (draft.kind === 'calendar' && !catalog && (!Number.isSafeInteger(exportSize.width) || !Number.isSafeInteger(exportSize.height) || exportSize.width > 16000 || exportSize.height > 16000 || exportSize.width * exportSize.height > 32_000_000)) throw new Error('Trang lịch vượt giới hạn lưu và xuất PNG: cạnh tối đa 16000px và 32 triệu pixel mỗi trang. Hãy chọn kích thước hoặc DPI phù hợp.');
      await requireExportFonts(shownLayers);
      const blob = await composeBlob(shownLayers, {width: exportSize.width, height: exportSize.height, zoneHeightMm, strict: true, ...(surface ? {printDpi: surface.dpi} : {})});
      await onExport(blob, `${safeFileName(draft.title)}-${surface?.id ?? currentSide}.png`);
      setMessage(`Đã xuất PNG ${exportSize.width} × ${exportSize.height}px.`);
    } catch (error) {
      setMessage('');
      onNotify(error instanceof Error ? error.message : 'Không thể xuất artwork.', {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function handleCalendarExport() {
    if (!catalog) return;
    setBusy(true);
    setMessage('Đang tạo bộ lịch 13 trang…');
    try {
      const rasterPages = assertCalendarRasterBudget(catalog);
      const maxEncodedBytes = 128 * 1024 * 1024;
      let encodedBytes = 0;
      const entries: ZipEntry[] = [];
      const manifestPages = [];
      const blankPages: string[] = [];
      for (const [index, {page, resolved, size}] of rasterPages.entries()) {
        const pageLayout = getSurfaceLayout(catalog, page.id, draft);
        const pageLayers = layersForColor({...pageLayout, layers: layersFromLayout(pageLayout)}, catalog.selectedColorId, selectedColor?.hex ?? draft.color);
        if (!pageLayers.some(layerDrawsInk)) blankPages.push(page.pageRole === 'cover' ? 'Bìa' : `Tháng ${page.month}`);
        await requireExportFonts(pageLayers);
        const blob = await composeBlob(pageLayers, {...size, zoneHeightMm: resolved.heightMm, strict: true, printDpi: resolved.dpi});
        if (blob.size > maxEncodedBytes - encodedBytes) throw new Error('Bộ lịch vượt giới hạn 128 MiB dữ liệu PNG. Không có file ZIP nào được xuất.');
        encodedBytes += blob.size;
        const name = `${String(index).padStart(2, '0')}-${page.pageRole === 'cover' ? 'cover' : `month-${String(page.month).padStart(2, '0')}`}.png`;
        entries.push({name, data: new Uint8Array(await blob.arrayBuffer())});
        manifestPages.push({order: index, surfaceId: page.id, pageRole: page.pageRole, month: page.month, file: name, ...size, widthMm: resolved.widthMm, heightMm: resolved.heightMm, dpi: resolved.dpi});
      }
      const manifest = new TextEncoder().encode(JSON.stringify({version: 1, year: normalizeCalendarYear(catalog.typeSnapshot.calendarYear), pages: manifestPages}, null, 2));
      if (manifest.byteLength > maxEncodedBytes - encodedBytes) throw new Error('Bộ lịch vượt giới hạn 128 MiB dữ liệu ZIP. Không có file nào được xuất.');
      entries.push({name: 'manifest.json', data: manifest});
      const noticeDetail = blankPages.length ? `Trang không có lớp ảnh/chữ có nội dung đang bật: ${blankPages.join(', ')}.` : undefined;
      const zip = createZip(entries);
      const name = `${safeFileName(draft.title)}-${normalizeCalendarYear(catalog.typeSnapshot.calendarYear)}.zip`;
      if (noticeDetail) await onExport(zip, name, noticeDetail);
      else await onExport(zip, name);
      const success = 'Đã xuất đủ 13 trang PNG và manifest trong ZIP.';
      setMessage(noticeDetail ? `${success} ${noticeDetail}` : success);
    } catch (error) {
      setMessage('');
      onNotify(error instanceof Error ? error.message : 'Không thể xuất bộ lịch.', {error: true});
    } finally { setBusy(false); }
  }

  function changeCalendarYear(year: number) {
    if (!catalog) return;
    try {
      const effectiveProduct = syncCatalogProduct(draft, catalog);
      assertCalendarRasterBudget(effectiveProduct.catalog!);
      updateCatalog(updateCalendarYear(catalog, year, draft.artworkUrl, draft.designId));
    } catch (error) { onNotify(error instanceof Error ? error.message : 'Không thể đổi năm lịch.', {error: true}); }
  }

  function requestBack() {
    if (saveState === 'saving' || confirmBack) return;
    if (!dirty) { onBack(); return; }
    setConfirmBack(true);
  }

  function stayInEditor() {
    backDialogRef.current?.close();
    setConfirmBack(false);
    backButtonRef.current?.focus({preventScroll: true});
  }

  function discardAndBack() {
    if (!confirmBack || saveState === 'saving') return;
    backDialogRef.current?.close();
    setConfirmBack(false);
    onBack();
  }

  async function handleSave() {
    const submittedGeneration = localEditGenerationRef.current;
    const submittedId = draft.id;
    setBusy(true);
    setSaveState('saving');
    setMessage('');
    try {
      if (draft.kind === 'calendar' && draft.catalog) assertCalendarRasterBudget(draft.catalog);
      const saved = await onSave(draft);
      const next = sanitizeProduct(saved && typeof saved === 'object' ? saved : draft);
      if (latestProductRef.current.id !== submittedId) return;
      const editedWhileSaving = localEditGenerationRef.current !== submittedGeneration;
      setDraft(current => editedWhileSaving ? {...current, revision: next.revision} : next);
      sourceRevisionRef.current = next.revision;
      setDirty(editedWhileSaving);
      setExternalConflict((latestProductRef.current.revision ?? 0) > (next.revision ?? 0));
      setSaveState(editedWhileSaving ? 'dirty' : 'saved');
      setMessage(editedWhileSaving ? 'Đã lưu bản trước. Thay đổi mới vẫn chưa được lưu.' : 'Đã lưu mọi thay đổi.');
    } catch (error) {
      setSaveState('error');
      setMessage(error instanceof Error ? error.message : 'Không thể lưu sản phẩm.');
      onNotify(error instanceof Error ? error.message : 'Không thể lưu sản phẩm.', {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function handleDuplicate() {
    setBusy(true);
    try {
      const duplicate = draft.catalog ? duplicateCatalogProduct(draft) : {...draft, id: crypto.randomUUID(), title: duplicateProductTitle(draft.title), status: 'draft' as const, createdAt: new Date().toISOString()};
      await onDuplicate(duplicate);
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể nhân bản sản phẩm.', {error: true});
    } finally {
      setBusy(false);
    }
  }

  function chooseVariant(colorId: string, sizeId: string) {
    if (!catalog) return;
    updateCatalog({...catalog, selectedColorId: colorId, selectedSizeId: sizeId}, false);
  }

  if (staleSurfaceSelection) return <section className="pod-editor-shell"><div className="pod-conflict-banner" role="alert"><CircleAlert size={18} /><div><strong>Vùng in đã chọn không còn tồn tại</strong><span>Sản phẩm cần sửa lựa chọn vùng in rõ ràng trước khi chỉnh sửa. Dữ liệu và ảnh đã lưu vẫn được giữ.</span></div><button type="button" className="button small" onClick={onBack}>Quay lại sản phẩm</button></div></section>;

  return (
    <section className="pod-editor-shell">
      <header className="pod-editor-toolbar">
        <button ref={backButtonRef} type="button" className="icon-button" aria-label="Quay lại danh sách sản phẩm" title="Quay lại" disabled={saveState === 'saving'} onClick={requestBack}><ArrowLeft size={17} /></button>
        <div className="pod-title-block"><span className="pod-editor-breadcrumb">Sản phẩm / {catalog?.typeSnapshot.title ?? PRODUCT_LABELS[draft.kind]}</span><input className="pod-title-input" aria-label="Tên sản phẩm" value={draft.title} onChange={(event) => applyDraft({...draft, title: event.target.value}, false)} /></div>
        <span className="spacer" />
        <SaveIndicator state={saveState} dirty={dirty} />
        <div className="pod-history"><button type="button" onClick={undo} disabled={!past.length} title="Hoàn tác (⌘Z)" aria-label="Hoàn tác"><Undo2 size={15} /></button><button type="button" onClick={redo} disabled={!future.length} title="Làm lại (⇧⌘Z)" aria-label="Làm lại"><Redo2 size={15} /></button></div>
        <button type="button" className="button" disabled={busy} onClick={handleExport}><Download size={15} />Xuất PNG</button>
        {draft.kind === 'calendar' && <button type="button" className="button" disabled={busy} onClick={handleCalendarExport}><Download size={15} />Xuất bộ lịch ZIP</button>}
        <button type="button" className="button primary" disabled={busy || !dirty} onClick={handleSave}>{saveState === 'saving' ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}Lưu sản phẩm</button>
      </header>

      {confirmBack && <dialog ref={backDialogRef} className="modal w440 confirm pod-editor-back-dialog" role="dialog" aria-modal="true" aria-labelledby={backTitleId} aria-describedby={backDescriptionId}
        onCancel={(event) => { event.preventDefault(); stayInEditor(); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== 'Tab') return;
          if (event.shiftKey && document.activeElement === backStayRef.current) {
            event.preventDefault();
            backDiscardRef.current?.focus();
          } else if (!event.shiftKey && document.activeElement === backDiscardRef.current) {
            event.preventDefault();
            backStayRef.current?.focus();
          }
        }}>
        <h2 id={backTitleId}>Bỏ các thay đổi chưa lưu?</h2>
        <p id={backDescriptionId}>Nếu quay lại danh sách, các thay đổi chưa lưu của sản phẩm này sẽ bị bỏ.</p>
        <div className="modal-foot" style={{marginTop: 20}}>
          <button ref={backStayRef} type="button" className="button primary" onClick={stayInEditor}>Tiếp tục chỉnh sửa</button>
          <button ref={backDiscardRef} type="button" className="button danger" onClick={discardAndBack}>Bỏ thay đổi</button>
        </div>
      </dialog>}

      <nav className="pod-editor-tabs" aria-label="Các phần của sản phẩm">{TABS.map((item) => <button type="button" key={item.id} className={tab === item.id ? 'active' : ''} aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>{item.label}</button>)}</nav>

      {externalConflict && <div className="pod-conflict-banner" role="alert"><CircleAlert size={18} /><div><strong>Dữ liệu nguồn đã thay đổi</strong><span>Bản nháp của bạn vẫn được giữ. Tải bản mới chỉ khi muốn bỏ các chỉnh sửa hiện tại.</span></div><button type="button" className="button small" disabled={busy} onClick={() => { setDraft(sanitizeProduct(product)); setPast([]); setFuture([]); setUndoDelete(null); uploadSourceEpochRef.current += 1; sourceRevisionRef.current = product.revision; setDirty(false); setExternalConflict(false); }}>Tải bản mới</button></div>}

      {relatedProducts && relatedProducts.length > 1 && <div className="pod-related-products" aria-label="Các sản phẩm trong cùng đợt tạo"><span>Đang cấu hình</span><div>{relatedProducts.map((item) => <button type="button" key={item.id} className={item.id === draft.id ? 'active' : ''} disabled={busy || item.id === draft.id || !onSwitchProduct} onClick={async () => { if (!onSwitchProduct) return; setBusy(true); try { await onSwitchProduct(draft, item); } catch (error) { onNotify(error instanceof Error ? error.message : 'Không thể chuyển sản phẩm.', {error: true}); } finally { setBusy(false); } }}><i style={{background: item.catalog?.typeSnapshot.colors.find((color) => color.id === item.catalog?.selectedColorId)?.hex ?? item.color}} /><span><strong>{item.catalog?.typeSnapshot.title ?? PRODUCT_LABELS[item.kind]}</strong><small>{item.catalog?.variants.filter((variant) => variant.enabled).length ?? item.sizes?.length ?? 0} biến thể</small></span></button>)}</div></div>}

      {tab === 'design' && <div className="pod-design-workspace">
        <LayersPanel layers={shownLayers} selectedId={selectedId} zoneHeightMm={zoneHeightMm} designs={designs} canAddText={Boolean(catalog)} undoDelete={activeUndoDelete}
          onSelect={setSelectedId} onAddText={addTextLayer} onAddImage={addImageLayer} onToggle={(id, patch) => patchLayer(id, patch)}
          onMove={moveLayer} onRemove={removeLayer} onRestore={restoreLayer} onUpload={uploadArtwork} />

        <main className="pod-editor-canvas-column">
          <div className="pod-canvas-toolbar">
            {availableViews.length > 1 && <Segmented<PrintSide> ariaLabel="Góc xem sản phẩm" value={currentSide} onChange={(next) => { setSide(next); setSelectedId(''); if (catalog) updateCatalog({...catalog, selectedSurfaceId: surfaces.find((item) => item.views.includes(next))?.id}, false); }} options={availableViews.map((view) => ({id: view, label: view === 'front' ? 'Mặt trước' : 'Mặt sau'}))} />}
            {surfaces.length > 1 && <label className="pod-surface-selector">Vùng in<select aria-label="Chọn trang hoặc vùng in" value={surface?.id ?? ''} onChange={(event) => { const next = surfaces.find((item) => item.id === event.target.value); if (next) setSide(next.views.includes(currentSide) ? currentSide : next.views[0] ?? 'front'); if (catalog) updateCatalog({...catalog, selectedSurfaceId: event.target.value}, false); setSelectedId(''); }}>{surfaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
            {draft.kind === 'calendar' && catalog && <div className="pod-calendar-year"><NumberField label="Năm lịch" value={normalizeCalendarYear(catalog.typeSnapshot.calendarYear)} min={1900} max={9999} integerOnly disabled={busy} onChange={changeCalendarYear} /></div>}
            <span className="spacer" />
            <label className="pod-toggle"><input type="checkbox" checked={snapEnabled} onChange={(event) => setSnapEnabled(event.target.checked)} />Bám tâm & cạnh</label>
            <label className="pod-toggle"><input type="checkbox" checked={previewOn} onChange={(event) => setPreviewOn(event.target.checked)} />Preview 2D</label>
          </div>
          <div className={`pod-canvas-body ${previewOn ? 'is-split' : ''}`}>
            <div className="pod-stage-wrap">
              <div ref={stageRef} className="pod-print-stage" style={{aspectRatio: `${zoneWidthMm} / ${zoneHeightMm}`}}
                onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={cancelDrag}
                onPointerDown={(event) => { if (event.target === event.currentTarget) setSelectedId(''); }}>
                <div className="pod-zone-label">Vùng in {zoneWidthMm} × {zoneHeightMm} mm</div>
                {shownLayers.map((layer, index) => layer.visible === false ? null : <LayerBox key={layer.id} layer={layer} index={index} selected={layer.id === selectedId} zoneHeightMm={zoneHeightMm} fontsTick={fontsTick}
                  register={(node) => { if (node) nodeRefs.current.set(layer.id, node); else nodeRefs.current.delete(layer.id); }}
                  onSelect={() => setSelectedId(layer.id)} onBegin={beginDrag} />)}
                <div ref={guideXRef} className="pod-stage-guide vertical" />
                <div ref={guideYRef} className="pod-stage-guide horizontal" />
                {!layers.length && <div className="pod-stage-empty"><Upload size={24} /><span>Thêm lớp ảnh hoặc lớp chữ để bắt đầu</span></div>}
              </div>
            </div>
            {previewOn && <LivePreview layers={shownLayers} zoneHeightMm={zoneHeightMm} exportSize={exportSize} fps={display.previewFps} kind={draft.kind} templateAssetRevision={draft.templateAssetRevision} {...projection} catalog={catalog} surfaceId={surface?.id}
              color={selectedColor?.hex ?? draft.color} background={draft.mockupBackgroundColor} view={currentSide} caption={`${selectedColor?.name ?? draft.color}${selectedSize ? ` · ${selectedSize.name}` : ''}`} />}
          </div>
          <div className={`pod-canvas-foot${currentPngNoInk ? ' has-png-ink-context' : ''}`}><span>{exportSize.width} × {exportSize.height}px · {surface?.dpi ?? 300} DPI</span><span className={currentPngNoInk ? 'pod-canvas-status-context' : undefined}>{message || (selected ? `${selected.name} · ${Math.round(selected.width * zoneWidthMm)} × ${Math.round(selected.height * zoneHeightMm)} mm` : 'Bấm nền để bỏ chọn lớp.')}{currentPngNoInk && <strong>PNG mặt/trang này: Không có lớp ảnh/chữ có nội dung đang bật.</strong>}</span><span className="pod-canvas-hint">Giữ Shift khi kéo góc để khóa tỉ lệ gốc</span></div>
        </main>

        <PropertiesPanel layer={shownSelected} artworkPpi={artworkPpi} draft={draft} catalog={catalog} surface={surface} zoneWidthMm={zoneWidthMm} zoneHeightMm={zoneHeightMm} printAspect={printAspect} exportSize={exportSize}
          busy={busy} message={message} saveState={saveState}
          onPatch={(patch, withHistory) => selected && patchLayer(selected.id, patch, withHistory)}
          onTextContentChange={patchTextContent} onTextBoundary={() => { textHistorySessionRef.current = null; }}
          onRotate={(rotation, withHistory) => {
            if (!selected || selected.locked) return false;
            const before = localEditGenerationRef.current;
            patchLayer(selected.id, {rotation}, withHistory);
            return localEditGenerationRef.current !== before;
          }} onDuplicate={() => selected && duplicateLayer(selected.id)} onRemove={() => selected && removeLayer(selected.id)}
          onDraft={(next) => applyDraft(next, true)} onChooseVariant={chooseVariant} onDuplicateProduct={handleDuplicate} onDelete={() => onDelete(product)} onMockups={onMockups ? () => onMockups(draft) : undefined} />
      </div>}

      {tab === 'variants' && (catalog ? <CatalogVariants catalog={catalog} onChange={(next) => updateCatalog(next)} /> : <LegacyVariants draft={draft} onChange={(next) => applyDraft(next, true)} />)}
      {tab === 'content' && <ContentTab draft={draft} onChange={(next) => applyDraft(next, true)} onStores={onStores ? () => onStores(draft) : undefined} onMockups={onMockups ? () => onMockups(draft) : undefined} />}
    </section>
  );
}

function deleteToastOwner(draft: Product, surface: PrintSurface | undefined, currentSide: PrintSide) {
  if (surface) return JSON.stringify([draft.id, draft.kind, 'surface', surface.id]);
  return draft.catalog ? null : JSON.stringify([draft.id, draft.kind, 'legacy', currentSide]);
}

function eligibleDeleteToast(token: DeletedLayer | null, owner: string | null, layers: Layer[]) {
  return token && owner !== null && token.owner === owner && !layers.some(layer => layer.id === token.layer.id) ? token : null;
}

function artworkUploadOwner(physicalOwner: string | null, catalog: ProductCatalog | undefined) {
  return physicalOwner === null ? null : JSON.stringify([physicalOwner, catalog?.selectedColorId ?? null, catalog?.selectedSizeId ?? null]);
}

function canPlaceArtworkUpload(upload: CompletedArtworkUpload, owner: string | null, sourceEpoch: number, pendingSource: boolean) {
  return !pendingSource && owner !== null && upload.owner === owner && upload.sourceEpoch === sourceEpoch;
}

const FULL_PLACEMENT: Placement = {x: 0, y: 0, width: 1, height: 1, rotation: 0};

function LayersPanel({layers, selectedId, zoneHeightMm, designs, canAddText, undoDelete, onSelect, onAddText, onAddImage, onToggle, onMove, onRemove, onRestore, onUpload}: {
  layers: Layer[]; selectedId: string; zoneHeightMm: number; designs: Design[]; canAddText: boolean; undoDelete: {layer: Layer} | null;
  onSelect: (id: string) => void; onAddText: () => void; onAddImage: (src: string, name: string, designId?: string) => void;
  onToggle: (id: string, patch: Partial<Layer>) => void; onMove: (id: string, step: 1 | -1) => void; onRemove: (id: string) => void; onRestore: () => void; onUpload: (file: File) => void;
}) {
  return <aside className="pod-editor-card pod-editor-assets">
    <div className="pod-panel-heading"><span>Lớp</span><small>{layers.length} lớp</small></div>
    <div className="pod-layer-actions">
      <button type="button" className="button primary small" disabled={!canAddText} title={canAddText ? undefined : 'Sản phẩm cũ chưa có snapshot mẫu nên chưa lưu được lớp chữ.'} onClick={onAddText}><Type size={14} />Thêm chữ</button>
      <button type="button" className="button small" onClick={() => document.querySelector<HTMLElement>('.pod-design-list')?.scrollIntoView({behavior: 'smooth', block: 'nearest'})}><ImageIcon size={14} />Thêm ảnh</button>
    </div>
    <div className="pod-layer-list">
      {[...layers].reverse().map((layer) => <LayerRow key={layer.id} layer={layer} selected={layer.id === selectedId} zoneHeightMm={zoneHeightMm} onSelect={onSelect} onToggle={onToggle} onMove={onMove} onRemove={onRemove} />)}
      {!layers.length && <p className="pod-empty-copy">Chưa có lớp nào. Thêm chữ hoặc chọn một design bên dưới.</p>}
    </div>
    {undoDelete && <div className="pod-undo-toast" role="status"><span>Đã xóa “{undoDelete.layer.name}”</span><button type="button" onClick={onRestore}>Hoàn tác</button></div>}
    <div className="pod-panel-heading pod-library-heading"><span>Thư viện design</span><small>{designs.length} mục</small></div>
    <label className="pod-upload-button"><Upload size={15} />Tải artwork lên<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (file) onUpload(file); event.currentTarget.value = ''; }} /></label>
    <div className="pod-design-list">
      {designs.map((design) => <button type="button" key={design.id} className="pod-design-card" onClick={() => onAddImage(design.imageUrl, design.title, design.id)}><span className="pod-design-thumb"><img src={design.imageUrl} alt="" /></span><span>{design.title}</span></button>)}
      {!designs.length && <p className="pod-empty-copy">Tải PNG nền trong suốt để bắt đầu.</p>}
    </div>
  </aside>;
}

const LayerRow = memo(function LayerRow({layer, selected, zoneHeightMm, onSelect, onToggle, onMove, onRemove}: {
  layer: Layer; selected: boolean; zoneHeightMm: number;
  onSelect: (id: string) => void; onToggle: (id: string, patch: Partial<Layer>) => void; onMove: (id: string, step: 1 | -1) => void; onRemove: (id: string) => void;
}) {
  const meta = layer.type === 'text' ? `Chữ · ${layer.sizePt}pt · ${Math.round(layer.height * zoneHeightMm)}mm cao` : `Ảnh · ${Math.round(layer.width * 100)}%`;
  return <div className={`pod-layer-row ${selected ? 'is-selected' : ''} ${layer.visible === false ? 'is-hidden' : ''}`}>
    <button type="button" className="pod-layer-pick" onClick={() => onSelect(layer.id)}>
      <span className="pod-layer-thumb">{layer.type === 'image' ? <img src={layer.src} alt="" /> : <b style={{fontFamily: fontStack(layer.font), color: layer.color}}>T</b>}</span>
      <span><strong>{layer.name}</strong><small>{meta}</small></span>
    </button>
    <span className="pod-layer-tools">
      <button type="button" disabled={layer.locked} aria-label={layer.visible === false ? 'Hiện lớp' : 'Ẩn lớp'} title={layer.visible === false ? 'Hiện lớp' : 'Ẩn lớp'} onClick={() => onToggle(layer.id, {visible: layer.visible === false})}>{layer.visible === false ? <EyeOff size={13} /> : <Eye size={13} />}</button>
      <button type="button" aria-label={layer.locked ? 'Mở khóa lớp' : 'Khóa lớp'} title={layer.locked ? 'Mở khóa lớp' : 'Khóa lớp'} onClick={() => onToggle(layer.id, {locked: !layer.locked})}>{layer.locked ? <Lock size={13} /> : <Unlock size={13} />}</button>
      <button type="button" disabled={layer.locked} aria-label="Đưa lớp lên" title="Đưa lên" onClick={() => onMove(layer.id, 1)}><ArrowUp size={13} /></button>
      <button type="button" disabled={layer.locked} aria-label="Đưa lớp xuống" title="Đưa xuống" onClick={() => onMove(layer.id, -1)}><ArrowDown size={13} /></button>
      <button type="button" className="is-danger" disabled={layer.locked} aria-label="Xóa lớp" title="Xóa lớp" onClick={() => onRemove(layer.id)}><Trash2 size={13} /></button>
    </span>
  </div>;
});

// fontsTick carries no value of its own: it changes when a font finishes loading so the box measures its text again.
const LayerBox = memo(function LayerBox({layer, index, selected, zoneHeightMm, register, onSelect, onBegin}: {
  layer: Layer; index: number; selected: boolean; zoneHeightMm: number; fontsTick: number;
  register: (node: HTMLDivElement | null) => void; onSelect: () => void; onBegin: (event: React.PointerEvent, layer: Layer, mode: DragMode) => void;
}) {
  return <div ref={register} className={`pod-layer-box ${selected ? 'is-selected' : ''} ${layer.locked ? 'is-locked' : ''}`}
    style={{left: `${(layer.x + layer.width / 2) * 100}%`, top: `${(layer.y + layer.height / 2) * 100}%`, width: `${layer.width * 100}%`, height: `${layer.height * 100}%`, transform: `translate(-50%,-50%) rotate(${layer.rotation}deg)`, zIndex: index + 1}}
    onPointerDown={(event) => { onSelect(); onBegin(event, layer, 'move'); }}>
    {layer.type === 'image' ? <img src={layer.src} alt="" draggable={false} /> : <span className="pod-layer-text" style={textStyle(layer, zoneHeightMm)}>{layer.text}</span>}
    {selected && !layer.locked && <>
      {HANDLES.map((handle) => <span key={handle} className={`pod-layer-handle ${handle}`} style={{cursor: HANDLE_CURSOR[handle]}} aria-hidden="true" onPointerDown={(event) => onBegin(event, layer, handle)} />)}
      <span className="pod-layer-rotate" aria-hidden="true" onPointerDown={(event) => onBegin(event, layer, 'rotate')}><RotateCw size={12} /></span>
    </>}
  </div>;
});

// Recomposites the layer stack at most once per preview frame and hands the result to the mockup renderer.
function LivePreview({layers, zoneHeightMm, exportSize, fps, kind, templateAssetRevision, zone, quad, catalog, surfaceId, color, background, view, caption}: {
  layers: Layer[]; zoneHeightMm: number; exportSize: {width: number; height: number}; fps: number; kind: ProductKind; templateAssetRevision?: Product['templateAssetRevision'];
  zone?: [number, number, number, number]; quad?: PrintSurface['quad']; catalog?: ProductCatalog; surfaceId?: string; color: string; background?: string; view: PrintSide; caption: string;
}) {
  const [url, setUrl] = useState('');
  const generation = useRef(0);
  const lastRun = useRef(0);
  const urlRef = useRef('');
  const fingerprint = layersFingerprint(layers);
  const layersRef = useRef(layers);
  layersRef.current = layers;

  useEffect(() => {
    const interval = 1000 / Math.max(1, fps);
    const timer = window.setTimeout(() => {
      lastRun.current = Date.now();
      const version = ++generation.current;
      void (async () => {
        try {
          const current = layersRef.current;
          await ensureFontsReady(current);
          const height = 1000;
          const next = await composeObjectUrl(current, {width: Math.max(1, Math.round(height * exportSize.width / exportSize.height)), height, zoneHeightMm});
          if (version !== generation.current) { URL.revokeObjectURL(next); return; }
          if (urlRef.current) URL.revokeObjectURL(urlRef.current);
          urlRef.current = next;
          startTransition(() => setUrl(next));
        } catch { /* keep showing the previous frame */ }
      })();
    }, Math.max(0, lastRun.current + interval - Date.now()));
    return () => window.clearTimeout(timer);
  }, [fingerprint, fps, exportSize.width, exportSize.height, zoneHeightMm]);

  useEffect(() => () => { generation.current += 1; if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  return <div className="pod-preview-scene">
    <div className="pod-scene-label"><span>Preview 2D</span><small>{caption}</small></div>
    <ProductPreview kind={kind} templateAssetRevision={templateAssetRevision} color={color} mockupBackgroundColor={background} artworkUrl={url} placement={FULL_PLACEMENT} view={view} zone={zone} quad={quad} exportWidth={exportSize.width} exportHeight={exportSize.height} width={430} height={500} catalog={catalog} surfaceId={surfaceId} compositedArtwork />
  </div>;
}

// Local asset uploads are validated as PNG/JPEG/WebP by the asset store. Other sources are not presumed raster.
function canonicalRasterAsset(source: string) {
  return typeof source === 'string' && source.length === 44 && /^\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(source);
}

function selectedArtworkProbe(draft: Product, catalog: ProductCatalog | undefined, surface: PrintSurface | undefined, layer: Layer | undefined, tab: EditorTab) {
  if (tab !== 'design' || !catalog || !surface || surface.kind !== 'flat' || draft.kind === 'calendar' || catalog.typeSnapshot.kind === 'calendar' || catalog.typeSnapshot.templateKind === 'calendar'
    || layer?.type !== 'image' || layer.visible === false || !canonicalRasterAsset(layer.src)
    || ![surface.widthMm, surface.heightMm, layer.width, layer.height, surface.dpi].every(value => Number.isFinite(value) && value > 0)) return null;
  return {owner: JSON.stringify([draft.id, draft.revision ?? null, surface.id, catalog.selectedColorId, catalog.selectedSizeId, layer.id, layer.src]), layerId: layer.id, source: layer.src};
}

function readArtworkPixels(image: HTMLImageElement, source: string, origin: string) {
  if (!canonicalRasterAsset(source) || image.getAttribute('src') !== source || !image.complete || !image.currentSrc || image.currentSrc !== image.src
    || !Number.isSafeInteger(image.naturalWidth) || image.naturalWidth <= 0 || !Number.isSafeInteger(image.naturalHeight) || image.naturalHeight <= 0) return null;
  try { if (image.currentSrc !== new URL(source, origin).href) return null; } catch { return null; }
  return {width: image.naturalWidth, height: image.naturalHeight};
}

function estimateArtworkPpi(pixels: {width: number; height: number}, layer: Layer | undefined, surface: PrintSurface | undefined) {
  if (!surface || surface.kind !== 'flat' || layer?.type !== 'image' || layer.visible === false || !canonicalRasterAsset(layer.src)
    || ![pixels.width, pixels.height, surface.widthMm, surface.heightMm, layer.width, layer.height].every(value => Number.isFinite(value) && value > 0)) return null;
  const x = pixels.width * 25.4 / (surface.widthMm * layer.width);
  const y = pixels.height * 25.4 / (surface.heightMm * layer.height);
  return [x, y].every(value => Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER) ? {x, y} : null;
}

function formatArtworkPpi(value: number) { return new Intl.NumberFormat('vi-VN', {maximumFractionDigits: 1, useGrouping: false}).format(value); }

// Rotation alone owns a history transaction: each real keyboard change, or the
// first accepted input of a native pointer gesture. The common RangeField stays unchanged.
function effectiveRotation(value: number) { return (value % 360 + 360) % 360; }
function rotationChangePlan(previous: number, next: number, pointerChanged: boolean) {
  if (!Number.isFinite(next) || next < -180 || next > 180) return null;
  const angle = effectiveRotation(next);
  return angle === previous ? null : {angle, withHistory: !pointerChanged};
}
function RotationField({label, rotation, onChange}: {label: string; rotation: number; onChange: (value: number, withHistory: boolean) => boolean}) {
  const display = Math.round(rotation > 180 ? rotation - 360 : rotation);
  const [live, setLive] = useState(display);
  const editing = useRef(false);
  const latest = useRef(effectiveRotation(rotation));
  const pointer = useRef<{id: number; changed: boolean} | null>(null);
  useLayoutEffect(() => {
    latest.current = effectiveRotation(rotation);
    if (!editing.current) setLive(display);
  }, [rotation, display]);
  const reset = useCallback(() => { pointer.current = null; editing.current = false; }, []);
  const finishPointer = useCallback((event: {pointerId: number}) => {
    if (pointer.current?.id === event.pointerId) reset();
  }, [reset]);
  useEffect(() => {
    window.addEventListener('pointerup', finishPointer);
    window.addEventListener('pointercancel', finishPointer);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('pointerup', finishPointer);
      window.removeEventListener('pointercancel', finishPointer);
      window.removeEventListener('blur', reset);
      reset();
    };
  }, [finishPointer, reset]);
  return <label className="field range-field">{label}
    <span className="range-row">
      <input type="range" min={-180} max={180} step={1} value={live}
        onPointerDown={(event) => { if (event.isPrimary && event.button === 0) pointer.current = {id: event.pointerId, changed: false}; }}
        onPointerUp={finishPointer} onPointerCancel={finishPointer} onLostPointerCapture={finishPointer}
        onKeyDown={reset} onBlur={reset}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (!Number.isFinite(next)) return;
          editing.current = true; setLive(next);
          const gesture = pointer.current;
          const plan = rotationChangePlan(latest.current, next, gesture?.changed ?? false);
          if (!plan) return;
          // This edit is synchronous. The parent confirms that its actual draft generation advanced.
          if (!onChange(next, plan.withHistory)) { editing.current = false; setLive(display); return; }
          latest.current = plan.angle;
          if (gesture && pointer.current === gesture) gesture.changed = true;
        }} />
      <output>{live}°</output>
    </span>
  </label>;
}

function PropertiesPanel({layer, artworkPpi, draft, catalog, surface, zoneWidthMm, zoneHeightMm, printAspect, exportSize, busy, message, saveState, onPatch, onTextContentChange, onTextBoundary, onRotate, onDuplicate, onRemove, onDraft, onChooseVariant, onDuplicateProduct, onDelete, onMockups}: {
  layer?: Layer; artworkPpi: {x: number; y: number} | null; draft: Product; catalog?: ProductCatalog; surface?: PrintSurface; zoneWidthMm: number; zoneHeightMm: number; printAspect: number;
  exportSize: {width: number; height: number}; busy: boolean; message: string; saveState: SaveState;
  onPatch: (patch: Partial<Layer>, withHistory?: boolean) => void; onTextContentChange: (value: string) => void; onTextBoundary: () => void; onRotate: (rotation: number, withHistory: boolean) => boolean; onDuplicate: () => void; onRemove: () => void;
  onDraft: (product: Product) => void; onChooseVariant: (colorId: string, sizeId: string) => void; onDuplicateProduct: () => void; onDelete: () => void; onMockups?: () => void;
}) {
  const widthMm = layer ? Math.round(layer.width * zoneWidthMm) : 0;
  const heightMm = layer ? Math.round(layer.height * zoneHeightMm) : 0;
  return <aside className="pod-editor-card pod-editor-controls-panel">
    <div className="pod-panel-heading"><span>Thuộc tính</span><small>{layer ? layer.name : surface?.name ?? 'Sản phẩm'}</small></div>
    <div className="pod-editor-controls">
      {layer ? <>
        {layer.locked && <p className="pod-helper-copy">Lớp đang khóa. Mở khóa trong danh sách lớp để chỉnh sửa.</p>}
        <fieldset disabled={layer.locked} style={{border: 0, padding: 0, margin: 0, minWidth: 0}}>
        {layer.type === 'text' && <TextProperties layer={layer} onPatch={onPatch} onTextContentChange={onTextContentChange} onTextBoundary={onTextBoundary} />}
        <div className="pod-control-section">
          <div className="pod-control-title"><span>Vị trí trong vùng in</span></div>
          {!layer.locked && <p className="pod-helper-copy">Bàn phím: dùng Rộng, Cao và Góc xoay để chỉnh lớp.</p>}
          <div className="pod-place-row">
            <button type="button" className="button small" onClick={() => onPatch({x: .5 - layer.width / 2, y: .5 - layer.height / 2})}><Crosshair size={14} />Giữa</button>
            <button type="button" className="button small" onClick={() => onPatch({x: 0, y: 0, width: 1, height: 1})}><Maximize2 size={14} />Khớp</button>
          </div>
          <div className="pod-number-grid">
            <NumberField label="X (%)" value={round1(layer.x * 100)} step={.5} suffix="%" onChange={(value) => onPatch({x: value / 100})} />
            <NumberField label="Y (%)" value={round1(layer.y * 100)} step={.5} suffix="%" onChange={(value) => onPatch({y: value / 100})} />
            <NumberField label="Rộng (%)" value={round1(layer.width * 100)} min={2} max={100} step={.5} suffix="%" onChange={(value) => onPatch({width: value / 100})} />
            <NumberField label="Cao (%)" value={round1(layer.height * 100)} min={2} max={100} step={.5} suffix="%" onChange={(value) => onPatch({height: value / 100})} />
          </div>
          <RotationField label="Góc xoay" key={JSON.stringify([draft.id, draft.kind, surface?.id ?? null, catalog?.selectedColorId ?? null, catalog?.selectedSizeId ?? null, layer.id, draft.revision ?? null, layer.locked])} rotation={layer.rotation} onChange={onRotate} />
          <p className="pod-helper-copy">Trên bản in: {widthMm} × {heightMm} mm, vẫn nằm trong vùng in.</p>
          {layer.type === 'image' && <p className="pod-helper-copy pod-ppi-estimate">PPI ảnh (ước tính, rộng × cao): {artworkPpi ? `${formatArtworkPpi(artworkPpi.x)} × ${formatArtworkPpi(artworkPpi.y)}` : 'Chưa xác định'}{artworkPpi && <> · DPI xuất: {surface?.dpi}</>}</p>}
        </div>
        <div className="pod-danger-row"><button type="button" className="button" onClick={onDuplicate}><Copy size={15} />Nhân bản lớp</button><button type="button" className="button danger-outline" disabled={layer.locked} onClick={onRemove}><Trash2 size={15} />Xóa lớp</button></div>
        </fieldset>
      </> : <>
        <p className="pod-empty-note">Chọn một lớp trên canvas hoặc trong panel bên trái để chỉnh sửa.</p>
        {catalog ? <>
          <div className="pod-selector-block"><span className="pod-field-label">Màu sản phẩm</span><div className="pod-swatch-grid">{catalog.typeSnapshot.colors.map((color) => { const enabledForColor = catalog.variants.filter((item) => item.colorId === color.id && item.enabled); const nextSizeId = enabledForColor.some((item) => item.sizeId === catalog.selectedSizeId) ? catalog.selectedSizeId : enabledForColor[0]?.sizeId ?? ''; return <button type="button" key={color.id} className={catalog.selectedColorId === color.id ? 'active' : ''} disabled={!enabledForColor.length} aria-label={color.name} title={enabledForColor.length ? `${color.name} · ${color.code}` : `${color.name} · không có biến thể đang bán`} onClick={() => onChooseVariant(color.id, nextSizeId)}><i style={{background: color.hex}} /><span>{color.name}</span></button>; })}</div></div>
          <div className="pod-selector-block"><span className="pod-field-label">{catalog.typeSnapshot.sizeLabel}</span><div className="pod-size-grid">{catalog.typeSnapshot.sizes.map((size) => { const variant = catalog.variants.find((item) => item.colorId === catalog.selectedColorId && item.sizeId === size.id); return <button type="button" key={size.id} className={catalog.selectedSizeId === size.id ? 'active' : ''} disabled={!variant?.enabled} title={!variant?.enabled ? 'Tổ hợp này không bán' : undefined} onClick={() => onChooseVariant(catalog.selectedColorId, size.id)}>{size.name}</button>; })}</div></div>
        </> : <>
          <label className="pod-field">Sản phẩm<select value={draft.kind} onChange={(event) => onDraft({...draft, kind: event.target.value as ProductKind})}>{PRODUCT_KINDS.map((kind) => <option key={kind} value={kind}>{PRODUCT_LABELS[kind]}</option>)}</select></label>
          <ColorField label="Màu sản phẩm" value={normalizeHex(draft.color)} onChange={(value) => onDraft({...draft, color: value})} />
        </>}
        <ColorField label="Màu nền mockup" value={normalizeHex(draft.mockupBackgroundColor ?? '#e8e6e2')} onChange={(value) => onDraft({...draft, mockupBackgroundColor: value})} />
        <label className="pod-field">Trạng thái<select value={draft.status} onChange={(event) => onDraft({...draft, status: event.target.value as Product['status']})}><option value="draft">Nháp</option><option value="ready">Sẵn sàng</option><option value="synced" disabled>Đã đồng bộ</option></select></label>
        {surface && <div className="pod-surface-note"><Layers3 size={16} /><span><strong>Vùng in {zoneWidthMm} × {zoneHeightMm} mm</strong><small>Safe inset {surface.safeInsetMm} mm{surface.handleGapMm ? ` · tránh quai ${surface.handleGapMm} mm` : ''}. Xuất {exportSize.width} × {exportSize.height}px.</small></span></div>}
        {onMockups && <button type="button" className="button" onClick={onMockups}><ImageIcon size={15} />Mở trang Mockup</button>}
        {message && <p className={`pod-editor-status ${saveState === 'error' ? 'is-error' : ''}`} role="status">{message}</p>}
        <div className="pod-danger-row"><button type="button" className="button" disabled={busy} onClick={onDuplicateProduct}><Copy size={15} />Nhân bản</button><button type="button" className="button danger-outline" onClick={onDelete}><Trash2 size={15} />Xóa</button></div>
      </>}
    </div>
  </aside>;
}

function TextProperties({layer, onPatch, onTextContentChange, onTextBoundary}: {layer: TextLayer; onPatch: (patch: Partial<Layer>, withHistory?: boolean) => void; onTextContentChange: (value: string) => void; onTextBoundary: () => void}) {
  const font = TEXT_FONTS.find((item) => item.id === normalizeFont(layer.font)) ?? TEXT_FONTS[0];
  return <div className="pod-control-section is-first">
    <label className="pod-field">Nội dung<textarea rows={2} value={layer.text} onFocus={onTextBoundary} onBlur={onTextBoundary} onChange={(event) => onTextContentChange(event.currentTarget.value)} /></label>
    <label className="pod-field">Font<select value={font.id} onChange={(event) => onPatch({font: event.target.value, weight: normalizeWeight(event.target.value, layer.weight)})}>{TEXT_FONTS.map((item) => <option key={item.id} value={item.id} style={{fontFamily: item.stack}}>{item.label}</option>)}</select></label>
    <div className="pod-number-grid">
      <label className="pod-field">Độ đậm<select value={normalizeWeight(font.id, layer.weight)} onChange={(event) => onPatch({weight: Number(event.target.value) as TextLayer['weight']})}>{font.weights.map((weight) => <option key={weight} value={weight}>{weight === 400 ? 'Thường' : weight === 600 ? 'Đậm vừa' : 'Đậm'}</option>)}</select></label>
      <NumberField label="Cỡ chữ (pt in)" value={layer.sizePt} min={1} max={400} step={1} suffix="pt" onChange={(value) => onPatch({sizePt: value})} />
    </div>
    <ColorField label="Màu chữ" value={normalizeHex(layer.color)} onChange={(value) => onPatch({color: value, autoContrast: false})} />
    <div className="pod-selector-block"><span className="pod-field-label">Căn dòng</span><div className="pod-align-row">
      {([['left', AlignLeft, 'Căn trái'], ['center', AlignCenter, 'Căn giữa'], ['right', AlignRight, 'Căn phải']] as const).map(([value, Icon, label]) => <button type="button" key={value} className={layer.align === value ? 'active' : ''} aria-label={label} title={label} onClick={() => onPatch({align: value})}><Icon size={14} /></button>)}
    </div></div>
    <div className="pod-selector-block"><span className="pod-field-label">Preset</span><div className="pod-preset-row">{TEXT_PRESETS.map((preset) => <button type="button" key={preset.id} onClick={() => onPatch(preset.patch as Partial<Layer>)}>{preset.label}</button>)}</div></div>
    <RangeField label="Giãn chữ" value={layer.tracking} min={-5} max={40} onChange={(value) => onPatch({tracking: value}, false)} />
  </div>;
}

function LegacyVariants({draft, onChange}: {draft: Product; onChange: (product: Product) => void}) {
  const rawSizes: unknown = draft.sizes;
  const sizesNeedRepair = Boolean(rawSizes) && (!Array.isArray(rawSizes) || rawSizes.some(size => typeof size !== 'string' || !size.trim()));
  const sizesValue = Array.isArray(rawSizes) ? rawSizes.filter((size): size is string => typeof size === 'string').join(', ') : typeof rawSizes === 'string' ? rawSizes : '';
  return <section className="pod-editor-card pod-legacy-form"><div className="pod-section-heading"><div><span className="pod-kicker">Sản phẩm cũ</span><h2>Giá và kích cỡ</h2></div><p>Sản phẩm này chưa có snapshot catalog. Các trường cũ vẫn được giữ nguyên.</p></div><div className="pod-form-grid"><NumberField label="Giá" value={draft.price} min={0} step={.01} onChange={(value) => onChange({...draft, price: value})} /><label className="pod-field">Kích cỡ{sizesNeedRepair && <span className="inline-error" role="alert">Kích cỡ đã lưu cần sửa. Nhập lại danh sách kích cỡ trước khi lưu; dữ liệu gốc và lịch sử được giữ nguyên cho tới khi bạn chọn sửa.</span>}<input type="text" value={sizesValue} onChange={(event) => onChange({...draft, sizes: splitList(event.target.value)})} placeholder="S, M, L, XL" /></label><label className="pod-field">Trạng thái<select value={draft.status} onChange={(event) => onChange({...draft, status: event.target.value as Product['status']})}><option value="draft">Nháp</option><option value="ready">Sẵn sàng</option><option value="synced" disabled>Đã đồng bộ</option></select></label></div></section>;
}

function productTagsInput(tags: unknown) {
  const isTag = (tag: unknown): tag is string => typeof tag === 'string' && Boolean(tag.trim()) && tag.length <= 240;
  const valid = tags === undefined || (Array.isArray(tags) && tags.length <= 100 && tags.every(isTag));
  return {value: Array.isArray(tags) ? tags.slice(0, 100).filter(isTag).join(', ') : '', invalid: !valid};
}

function ContentTab({draft, onChange, onStores, onMockups}: {draft: Product; onChange: (product: Product, withHistory?: boolean) => void; onStores?: () => void; onMockups?: () => void}) {
  const validDescription = (value: unknown) => value == null || (typeof value === 'string' && value.length <= 50000);
  const invalidDescription = !validDescription(draft.description) || !validDescription(draft.descriptionHtml);
  const safeHtml = typeof draft.descriptionHtml === 'string' && validDescription(draft.descriptionHtml) ? draft.descriptionHtml : undefined;
  const safePlain = typeof draft.description === 'string' && validDescription(draft.description) ? draft.description : '';
  const html = sanitizeRichHtml(safeHtml ?? escapeToHtml(safePlain));
  const tagsInput = productTagsInput(draft.tags);
  return <div className="pod-content-grid">
    <section className="pod-editor-card pod-content-form">
      <div className="pod-section-heading"><div><span className="pod-kicker">Nội dung bán hàng</span><h2>Mô tả sản phẩm</h2></div><p>Nội dung này được gửi thẳng vào trường descriptionHtml của Shopify.</p></div>
      <label className="pod-field">Tên sản phẩm<input value={draft.title} onChange={(event) => onChange({...draft, title: event.target.value}, false)} /></label>
      <div className="pod-field"><span>Mô tả</span><RichTextEditor value={html} onChange={(nextHtml, plainText) => onChange({...draft, descriptionHtml: nextHtml, description: plainText}, false)} />{invalidDescription && <small role="alert">Mô tả đã lưu không hợp lệ. Hãy nhập mô tả dạng chữ tối đa 50.000 ký tự trước khi lưu hoặc đồng bộ. Dữ liệu cũ chưa được thay đổi.</small>}</div>
      <div className="pod-form-grid">
        <label className="pod-field">Tags<input type="text" value={tagsInput.value} onChange={(event) => onChange({...draft, tags: splitList(event.target.value)})} placeholder="summer, minimal" />{tagsInput.invalid && <small role="alert">Tags đã lưu không hợp lệ. Hãy sửa tags trước khi lưu hoặc đồng bộ.</small>}</label>
        <label className="pod-field">Trạng thái<select value={draft.status} onChange={(event) => onChange({...draft, status: event.target.value as Product['status']})}><option value="draft">Nháp</option><option value="ready">Sẵn sàng</option><option value="synced" disabled>Đã đồng bộ</option></select></label>
      </div>
    </section>
    <div className="pod-content-side">
      <section className="pod-editor-card pod-customer-view"><div className="pod-panel-heading"><span>Xem như khách</span><small>{htmlToPlainText(html).length} ký tự</small></div><div className="pod-customer-html" dangerouslySetInnerHTML={{__html: html}} /></section>
      <ProductStoreSettings product={draft} onChange={onChange} />
      {onMockups && <DestinationPanel icon={<ImageIcon size={25} />} title="Tạo và duyệt mockup" description="Mockup dùng đúng màu, bề mặt và revision hiện tại." action="Mở trang Mockup" onAction={onMockups} compact />}
      {onStores && <DestinationPanel icon={<Store size={25} />} title="Danh sách cửa hàng" description="Quản lý kết nối và trạng thái của các cửa hàng." action="Mở trang Cửa hàng" onAction={onStores} compact />}
    </div>
  </div>;
}

function DestinationPanel({icon, title, description, action, onAction, compact}: {icon: React.ReactNode; title: string; description: string; action: string; onAction?: () => void; compact?: boolean}) {
  return <section className={`pod-editor-card pod-destination-panel ${compact ? 'is-compact' : ''}`}><div className="pod-destination-icon">{icon}</div><h2>{title}</h2><p>{description}</p>{onAction ? <button type="button" className="button primary" onClick={onAction}>{title.includes('Mockup') ? <ImageIcon size={16} /> : <ShoppingBag size={16} />}{action}</button> : <span className="pod-hook-note">Điều hướng chưa được kết nối ở màn hình hiện tại.</span>}</section>;
}

function SaveIndicator({state, dirty}: {state: SaveState; dirty: boolean}) { const label = state === 'saving' ? 'Đang lưu…' : state === 'error' ? 'Lưu lỗi' : dirty ? 'Chưa lưu' : state === 'saved' ? 'Đã lưu' : 'Không có thay đổi'; return <span className={`pod-save-indicator is-${state} ${dirty ? 'is-dirty' : ''}`}>{state === 'saving' ? <LoaderCircle size={13} className="spin" /> : <i />}{label}</span>; }

function snapLayer(layer: Layer, drag: Drag, snapPx: number): Layer {
  const centerX = layer.x + layer.width / 2, centerY = layer.y + layer.height / 2;
  const targetX = drag.snapX.find((value) => Math.abs(value - centerX) < snapPx / Math.max(1, drag.width));
  const targetY = drag.snapY.find((value) => Math.abs(value - centerY) < snapPx / Math.max(1, drag.height));
  return {...layer, x: targetX === undefined ? layer.x : targetX - layer.width / 2, y: targetY === undefined ? layer.y : targetY - layer.height / 2};
}

function textStyle(layer: TextLayer, zoneHeightMm: number): React.CSSProperties {
  const boxMm = Math.max(.01, layer.height * zoneHeightMm);
  // The compositor fits the block across the box on the glyphs it measures, so the stage reads the same measurement
  // rather than an estimate per character: a wide glyph shrank in the exported image while the stage kept it clipped.
  const emWidth = textBlockEmWidth(layer);
  return {
    fontFamily: fontStack(normalizeFont(layer.font)), fontWeight: normalizeWeight(layer.font, layer.weight), color: layer.color, textAlign: layer.align,
    letterSpacing: `${layer.tracking / 100}em`,
    fontSize: `min(${round1(layer.sizePt * PT_TO_MM / boxMm * 100)}cqh, ${round1(100 / emWidth)}cqw)`,
  };
}

function legacyLayers(product: Product, side: PrintSide): Layer[] {
  const src = side === 'front' ? product.artworkUrl : product.backArtworkUrl ?? '';
  if (!src) return [];
  const placement = side === 'front' ? product.placement : product.backPlacement ?? product.placement;
  return [{id: `legacy-${side}`, type: 'image', name: 'Thiết kế', visible: true, locked: false, src, designId: side === 'front' ? product.designId : undefined, ...placement}];
}

function round1(value: number) { return Math.round(value * 10) / 10; }
function sanitizeProduct(product: Product): Product { const aspect = (product.exportWidth ?? 1800) / (product.exportHeight ?? 2400); return {...product, mockupBackgroundColor: normalizeHex(product.mockupBackgroundColor ?? '#e8e6e2'), placement: constrainPlacement(product.placement, aspect), backPlacement: product.backPlacement ? constrainPlacement(product.backPlacement, aspect) : undefined}; }
function getSurfaceLayout(catalog: ProductCatalog, surfaceId: string, product: Product): SurfaceLayout { const existing = catalog.layouts.find((item) => item.surfaceId === surfaceId); const index = catalog.typeSnapshot.surfaces.findIndex((item) => item.id === surfaceId); const page = catalog.typeSnapshot.surfaces[index]; if (existing) return existing; const useBack = Boolean(page?.views.includes('back') && !page.views.includes('front')); return {surfaceId, artworkUrl: useBack ? product.backArtworkUrl ?? '' : product.artworkUrl, designId: useBack ? undefined : product.designId, placement: useBack ? product.backPlacement ?? product.placement : product.placement, mode: catalog.typeSnapshot.surfaces[index]?.kind === 'wrap' ? 'single' : undefined}; }
function syncCatalogProduct(product: Product, incomingCatalog: ProductCatalog): Product {
  const enabledVariants = incomingCatalog.variants.filter((item) => item.enabled);
  const currentVariant = incomingCatalog.variants.find((item) => item.colorId === incomingCatalog.selectedColorId && item.sizeId === incomingCatalog.selectedSizeId);
  const selectedVariant = currentVariant?.enabled ? currentVariant
    : enabledVariants.find((item) => item.colorId === incomingCatalog.selectedColorId)
      ?? enabledVariants.find((item) => item.sizeId === incomingCatalog.selectedSizeId)
      ?? enabledVariants[0]
      ?? currentVariant
      ?? incomingCatalog.variants[0];
  // Keep a concrete pair for all-disabled drafts; enabling a pair selects it again.
  const catalog = selectedVariant ? {...incomingCatalog, selectedColorId: selectedVariant.colorId, selectedSizeId: selectedVariant.sizeId} : incomingCatalog;
  const selectedColor = catalog.typeSnapshot.colors.find((item) => item.id === catalog.selectedColorId) ?? catalog.typeSnapshot.colors[0];
  const enabledSizes = new Set(enabledVariants.map((item) => item.sizeName));
  const selectedSurface = catalog.typeSnapshot.surfaces.find(item => item.id === catalog.selectedSurfaceId);
  const frontSurface = resolvePrintSurface(catalog, 'front', selectedSurface?.views.includes('front') ? selectedSurface.id : undefined) ?? catalog.typeSnapshot.surfaces[0];
  const backSurface = resolvePrintSurface(catalog, 'back', selectedSurface?.views.includes('back') ? selectedSurface.id : undefined);
  const frontLayout = frontSurface ? getSurfaceLayout(catalog, frontSurface.id, product) : undefined;
  const backLayout = backSurface && backSurface.id !== frontSurface?.id ? getSurfaceLayout(catalog, backSurface.id, product) : undefined;
  const exportSize = frontSurface ? surfaceExportSize(frontSurface) : {width: product.exportWidth ?? 1800, height: product.exportHeight ?? 2400};
  return {...product, catalog, kind: catalog.typeSnapshot.kind, color: selectedColor?.hex ?? product.color, price: selectedVariant?.price ?? product.price, sizes: [...enabledSizes], artworkUrl: frontLayout?.artworkUrl ?? product.artworkUrl, designId: frontLayout?.designId ?? product.designId, placement: frontLayout?.placement ?? product.placement, backArtworkUrl: backLayout?.artworkUrl ?? product.backArtworkUrl, backPlacement: backLayout?.placement ?? product.backPlacement, exportWidth: exportSize.width, exportHeight: exportSize.height};
}

function assertCalendarRasterBudget(catalog: ProductCatalog) {
  const pages = calendarPageOrder(catalog.typeSnapshot.surfaces);
  if (pages.length !== 13 || pages[0]?.pageRole !== 'cover' || pages.slice(1).some((page, index) => page.pageRole !== 'month' || page.month !== index + 1)) throw new Error('Bộ lịch phải có bìa và đủ 12 tháng.');
  const rasterPages = pages.map(page => {
    const resolved = resolvePrintSurface(catalog, page.views[0] ?? 'front', page.id) ?? page;
    const size = surfaceExportSize(resolved);
    if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width > 16000 || size.height > 16000 || size.width * size.height > 32_000_000) throw new Error('Trang lịch vượt giới hạn lưu và xuất PNG: cạnh tối đa 16000px và 32 triệu pixel mỗi trang. Hãy chọn kích thước hoặc DPI phù hợp.');
    return {page, resolved, size};
  });
  if (rasterPages.reduce((sum, item) => sum + item.size.width * item.size.height, 0) > 256_000_000) throw new Error('Bộ lịch vượt giới hạn 256 triệu pixel. Hãy chọn kích thước hoặc DPI phù hợp.');
  return rasterPages;
}

function surfaceExportSize(surface: PrintSurface) { return {width: Math.max(1, Math.round(surface.widthMm * surface.dpi / 25.4)), height: Math.max(1, Math.round(surface.heightMm * surface.dpi / 25.4))}; }
function safeFileName(value: string) {
  // Canonical accents and Vietnamese đ fold only in the outer download name, not the product title.
  return value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artwork';
}
function normalizeHex(value: string) { return /^#[0-9a-f]{6}$/i.test(value) ? value : '#d7c8ad'; }
function splitList(value: string) { return value.split(',').map((item) => item.trim()).filter(Boolean); }
function readFileDataUrl(file: File) { return new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('Không thể đọc file đã chọn.')); reader.readAsDataURL(file); }); }
async function postJson<T = unknown>(url: string, body: unknown): Promise<T> { const response = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}); const result = await response.json() as T & {error?: string}; if (!response.ok) throw new Error(result.error || `Yêu cầu thất bại (${response.status}).`); return result; }

async function requireExportFonts(layers: Layer[]) {
  const texts = layers.filter((layer): layer is TextLayer => layer.type === 'text' && layer.visible !== false);
  if (!texts.length) return;
  if (!document.fonts) throw new Error('Không thể xác minh font để xuất.');
  await Promise.all(texts.map(async (layer) => {
    const family = normalizeFont(layer.font);
    const spec = `${normalizeWeight(family, layer.weight)} 64px "${family}"`;
    const loaded = await document.fonts.load(spec, 'A');
    await document.fonts.load(spec, layer.text || 'A');
    if (!loaded.length || !document.fonts.check(spec, layer.text || 'A')) throw new Error(`Không tải được font ${family}.`);
  }));
}
