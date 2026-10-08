import {useEffect, useMemo, useRef, useState} from 'react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {Camera, Check, Download, Image as ImageIcon, LoaderCircle, Pencil, Plus, RefreshCw, Save, Sparkles, Trash2, Upload, X} from 'lucide-react';
import type {Connection, Job, Mockup, MockupRecipe, Product} from '../../shared/types';
import {api, dateLabel, downloadBlob, fileDataUrl, newId, saveRecord, deleteRecord} from '../lib/api';
import {Chips, Empty, IconButton, PageHeader, Segmented, StatusPill, TableWrap, ViewToggle} from '../components/ui';
import {ProductPreview} from '../editor/ProductPreview';
import {drawFlatArtwork} from '../editor/geometry.mjs';
import {renderProductMockup} from '../lib/product-mockup';
import {createCatalogLifestyleRecipe, lifestyleSurface, prepareCatalogLifestyleArtwork} from '../lib/lifestyle-catalog';
import {catalogLifestyleVisualState, countCurrentApprovedMockups, hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../../shared/mockup-readiness.mjs';
import {canvasToBlob, getMaskCompatibility, isRecipeOutdated, isSafeImageSource, loadMockupImage, normalizeQuad, renderMockup, validateQuad, type Quad} from '../lib/mockup-renderer';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, mockupCompositor, mockupProjection, hasCatalogSnapshot} from '../../shared/catalog.mjs';
import {layoutDrawsInk, resolvePrintSurface, resolvePrintSurfaces} from '../../shared/print-layout.mjs';
import {byNewest, matches, useStudio} from '../studio';
import './mockups.css';

const INITIAL_QUAD: Quad = [{x: .36, y: .28}, {x: .64, y: .28}, {x: .67, y: .68}, {x: .33, y: .68}];
const STATUS: Record<string, string> = {queued: 'Đang chờ', running: 'Đang tạo ảnh', succeeded: 'Ảnh nền đã sẵn sàng', failed: 'Tạo ảnh có lỗi', cancelled: 'Đã hủy', interrupted: 'Đã gián đoạn'};
const SAMPLE_BACKGROUND = '/lifestyle/model.png';

type Tab = 'template' | 'lifestyle' | 'saved';
type LoadedImage = {image: HTMLImageElement; width: number; height: number};
type Background = {url: string; name: string; assetId?: string; source: string};

function assetIdFromUrl(url: string) { return /^\/assets\/([0-9a-f-]+)$/i.exec(url)?.[1]; }
function fileTitle(name: string) { return name.replace(/\.[^.]+$/, '').slice(0, 90) || 'Mockup'; }
function isApproved(mockup: Mockup) { return mockup.status === 'approved' || mockup.status === 'ready'; }
function kindLabel(mockup: Mockup) { return mockup.templateRecipe ? 'Mẫu sản phẩm' : mockup.recipe || mockup.lifestyleRecipe ? 'Ảnh lifestyle' : 'Ảnh đã lưu'; }

function preparedArtwork(image: HTMLImageElement, version: 1 | 2, placement: MockupRecipe['productSnapshot']['placement'], exportWidth: number, exportHeight: number, maxDimension: number) {
  if (version === 1) return {image, width: image.naturalWidth, height: image.naturalHeight};
  const safeWidth = Math.max(1, Math.round(exportWidth)), safeHeight = Math.max(1, Math.round(exportHeight)), scale = Math.min(1, maxDimension / Math.max(safeWidth, safeHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(safeWidth * scale));
  canvas.height = Math.max(1, Math.round(safeHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không thể chuẩn bị vùng in.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  drawFlatArtwork(context, image, placement, canvas.width, canvas.height);
  return {image: canvas, width: canvas.width, height: canvas.height};
}

export function MockupsPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const products = useMemo(() => state.products, [state.products]);
  const [tab, setTab] = useState<Tab>('template');
  const [productId, setProductId] = useState(()=>new URLSearchParams(window.location.hash.split('?')[1]).get('product')??products[0]?.id??'');
  const selectedProduct = products.find((item) => item.id === productId) ?? products[0];
  const needsCatalogRepair = Boolean(selectedProduct?.catalog) && !hasCatalogSnapshot(selectedProduct);
  const product = needsCatalogRepair ? undefined : selectedProduct;
  const [background, setBackground] = useState<Background | null>(null), [baseImage, setBaseImage] = useState<LoadedImage | null>(null);
  const [maskUrl, setMaskUrl] = useState(''), [maskImage, setMaskImage] = useState<LoadedImage | null>(null), [maskNote, setMaskNote] = useState('');
  const [quad, setQuad] = useState<Quad>(INITIAL_QUAD), [texture, setTexture] = useState(34), [shadow, setShadow] = useState(0), [displacement, setDisplacement] = useState(9), [opacity, setOpacity] = useState(94);
  const [showComposite, setShowComposite] = useState(true), [busy, setBusy] = useState(false), [renderError, setRenderError] = useState(''), [dragging, setDragging] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<MockupRecipe['productSnapshot'] | null>(null), [editingMockupId, setEditingMockupId] = useState(''), [recipeWarning, setRecipeWarning] = useState('');
  const [recipeVersion, setRecipeVersion] = useState<1 | 2>(2);
  const [lifestyleView, setLifestyleView] = useState<'front'|'back'>('front'), [lifestyleSnapshot, setLifestyleSnapshot] = useState<Product | null>(null);
  const [templateView, setTemplateView] = useState<'front' | 'back'>('front'), [templateSnapshot, setTemplateSnapshot] = useState<Product | null>(null), [templateEditingId, setTemplateEditingId] = useState(''), [templateWarning, setTemplateWarning] = useState('');
  const [templateSurfaceId, setTemplateSurfaceId] = useState<string | undefined>();
  const [lifestyleSurfaceId, setLifestyleSurfaceId] = useState<string | undefined>();
  const [connectionId, setConnectionId] = useState(''), [prompt, setPrompt] = useState('Ảnh lifestyle chân thực của một người mẫu mặc áo trơn, chính diện, ánh sáng mềm, vùng ngực rõ và không có hình in.'), [aiJobId, setAiJobId] = useState('');
  const [savedFilter, setSavedFilter] = useState('all');
  const canvasRef = useRef<HTMLCanvasElement>(null), backgroundInput = useRef<HTMLInputElement>(null), maskInput = useRef<HTMLInputElement>(null);
  const selectedConnection = connectionId || state.connections[0]?.id || '';
  const aiJob = state.jobs.find((job) => job.id === aiJobId);
  const quadError = validateQuad(quad);
  const artworkUrl = snapshot?.artworkUrl ?? product?.artworkUrl ?? '';
  const manualPlacement = snapshot?.placement ?? product?.placement;
  const manualExportWidth = snapshot?.exportWidth ?? product?.exportWidth ?? 1800;
  const manualExportHeight = snapshot?.exportHeight ?? product?.exportHeight ?? 2400;
  const rawLifestyleProduct = lifestyleSnapshot ?? product;
  const lifestyleNeedsRepair = Boolean(rawLifestyleProduct?.catalog) && !hasCatalogSnapshot(rawLifestyleProduct);
  const lifestyleProduct = lifestyleNeedsRepair ? undefined : rawLifestyleProduct;
  // Legacy recipes retain their original projection until the user explicitly selects the current product.
  const catalogLifestyle = !snapshot && !!lifestyleProduct?.catalog;
  const lifestyleCalendar = lifestyleProduct?.catalog?.typeSnapshot.templateKind === 'calendar';
  const lifestyleSelection = (() => {
    try { return lifestyleProduct ? lifestyleSurface(lifestyleProduct, lifestyleView, lifestyleSurfaceId) : undefined; }
    catch { return undefined; }
  })();
  const lifestyleSurfaces = lifestyleProduct?.catalog?.typeSnapshot.surfaces.filter(surface => surface.views.includes(lifestyleView)) ?? [];
  const lifestyleHasInk = catalogLifestyle ? !!lifestyleSelection?.hasInk : !!artworkUrl;
  const rawTemplateProduct = templateSnapshot ?? product;
  const templateNeedsRepair = Boolean(rawTemplateProduct?.catalog) && !hasCatalogSnapshot(rawTemplateProduct);
  const templateProduct = templateNeedsRepair ? undefined : rawTemplateProduct;
  const templateArtworkUrl = templateView === 'back' ? templateProduct?.backArtworkUrl ?? '' : templateProduct?.artworkUrl ?? '';
  const templatePlacement = templateView === 'back' ? templateProduct?.backPlacement ?? templateProduct?.placement : templateProduct?.placement;
  // A text only layout has no artwork URL, so the layers of the printed surface decide whether the export carries ink.
  // A layered layout renders through the compositor, which skips the layers that draw nothing, and the stored
  // artwork URL never reaches it. layoutDrawsInk holds every one of those readings, the flat artwork of a layerless
  // layout included, and all of them follow the selected color, the one the export renders, so an artwork the color
  // overrides with a blank counts as blank here too.
  const calendar = templateProduct?.catalog?.typeSnapshot.templateKind === 'calendar';
  const selectedTemplateSurfaceId = templateProduct?.catalog?.selectedSurfaceId;
  const selectedTemplateSurface = templateProduct?.catalog?.typeSnapshot.surfaces.find(surface => surface.id === selectedTemplateSurfaceId);
  // Keep an explicit invalid selection for strict rendering; another-view selection does not override a view switch.
  const requestedTemplateSurfaceId = templateSurfaceId ?? (calendar || !selectedTemplateSurface || selectedTemplateSurface.views.includes(templateView) ? selectedTemplateSurfaceId : undefined);
  const templateSurface = (() => {
    try { return resolvePrintSurface(templateProduct?.catalog, templateView, requestedTemplateSurfaceId); }
    catch { return undefined; } // The preview and strict export report an invalid saved selection.
  })();
  const templateColorId = templateProduct?.catalog?.selectedColorId ?? '';
  const templateSurfaces = resolvePrintSurfaces(templateProduct?.catalog, templateView);
  const templateHasInk = templateProduct?.catalog
    ? (calendar ? [templateSurface].filter(Boolean) : templateSurfaces).some((surface) => {
      const layout = templateProduct.catalog!.layouts.find((candidate) => candidate.surfaceId === surface!.id);
      return layout ? layoutDrawsInk(layout, surface, templateColorId) : surface?.id === templateSurface?.id && !!templateArtworkUrl;
    })
    : !!templateArtworkUrl;

  const allMockups = byNewest(state.mockups);
  const pendingCount = allMockups.filter((mockup) => !isApproved(mockup)).length;
  const savedMockups = allMockups
    .filter((mockup) => savedFilter === 'all' || (savedFilter === 'pending' ? !isApproved(mockup) : isApproved(mockup)))
    .filter((mockup) => matches(search, mockup.title, kindLabel(mockup)));

  useEffect(() => {
    if (calendar && templateView !== 'front') { setTemplateView('front'); setTemplateSurfaceId(undefined); }
    if (lifestyleCalendar && lifestyleView !== 'front') { setLifestyleView('front'); setLifestyleSurfaceId(undefined); }
  }, [calendar, templateView, lifestyleCalendar, lifestyleView]);
  useEffect(() => { if (product && !products.some((item) => item.id === productId)) setProductId(product.id); }, [product, productId, products]);
  useEffect(() => {
    let active = true;
    if (!background) { setBaseImage(null); return; }
    loadMockupImage(background.url).then((image) => { if (active) { setBaseImage({image, width: image.naturalWidth, height: image.naturalHeight}); setRenderError(''); } }).catch((error) => active && setRenderError((error as Error).message));
    return () => { active = false; };
  }, [background]);
  useEffect(() => {
    let active = true;
    if (!maskUrl) { setMaskImage(null); setMaskNote(''); return; }
    loadMockupImage(maskUrl).then((image) => {
      if (!active) return;
      const loaded = {image, width: image.naturalWidth, height: image.naturalHeight};
      setMaskImage(loaded);
      setMaskNote(baseImage ? getMaskCompatibility(baseImage, loaded).message : '');
    }).catch((error) => active && setMaskNote((error as Error).message));
    return () => { active = false; };
  }, [maskUrl, baseImage]);
  useEffect(() => {
    let active = true;
    if (tab !== 'lifestyle' || !baseImage || !manualPlacement || quadError) return;
    if (!lifestyleHasInk) {
      const canvas = canvasRef.current;
      if (canvas) {
        const scale = Math.min(1, 640 / Math.max(baseImage.width, baseImage.height));
        canvas.width = Math.max(1, Math.round(baseImage.width * scale)); canvas.height = Math.max(1, Math.round(baseImage.height * scale));
        canvas.getContext('2d')?.drawImage(baseImage.image, 0, 0, canvas.width, canvas.height);
      }
      setRenderError('');
      return;
    }
    prepareLifestyleArtwork(1200).then((prepared) => {
      if (!active) return;
      try {
        const output = renderMockup({background: baseImage.image, backgroundWidth: baseImage.width, backgroundHeight: baseImage.height, artwork: prepared.image, artworkWidth: prepared.width, artworkHeight: prepared.height, quad, texture, shadow, displacement, opacity, occlusionMask: maskImage?.image, occlusionWidth: maskImage?.width, occlusionHeight: maskImage?.height, guides: true, maxDimension: 640});
        const canvas = canvasRef.current;
        if (canvas) { canvas.width = output.width; canvas.height = output.height; canvas.getContext('2d')?.drawImage(output, 0, 0); }
        setRenderError('');
      } catch (error) { setRenderError((error as Error).message); }
    }).catch((error) => active && setRenderError((error as Error).message));
    return () => { active = false; };
  }, [artworkUrl, baseImage, displacement, manualExportHeight, manualExportWidth, manualPlacement, maskImage, opacity, quad, quadError, recipeVersion, shadow, showComposite, tab, texture, catalogLifestyle, lifestyleProduct, lifestyleView, lifestyleSurfaceId, lifestyleHasInk]);

  function resetComposer() {
    setQuad(INITIAL_QUAD);
    setRecipeVersion(2);
    setSnapshot(null);
    setLifestyleSnapshot(null);
    setLifestyleSurfaceId(undefined);
    setEditingMockupId('');
    setRecipeWarning('');
  }

  async function uploadImage(file: File | undefined, kind: 'background' | 'mask') {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) { studio.notify('Chỉ hỗ trợ PNG, JPG hoặc WebP cho ảnh mockup.', {error: true}); return; }
    setBusy(true);
    try {
      const asset = await api<{id: string; url: string; name: string}>('/api/assets', {name: file.name, dataUrl: await fileDataUrl(file)});
      if (kind === 'background') { setBackground({url: asset.url, name: file.name, assetId: asset.id, source: 'upload'}); resetComposer(); } else setMaskUrl(asset.url);
      studio.notify(kind === 'background' ? 'Đã tải ảnh nền vào khu vực ghép ảnh' : 'Đã thêm ảnh xác định vùng che');
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
      if (kind === 'background' && backgroundInput.current) backgroundInput.current.value = '';
      if (kind === 'mask' && maskInput.current) maskInput.current.value = '';
    }
  }

  function useSampleBackground() {
    setBackground({url: SAMPLE_BACKGROUND, name: 'Ảnh mẫu studio', source: 'sample'});
    resetComposer();
    studio.notify('Đã dùng ảnh mẫu studio. Kéo bốn điểm để căn vùng in.');
  }

  async function requestAI() {
    if (!selectedConnection || !prompt.trim()) { studio.notify(!selectedConnection ? 'Hãy cấu hình kết nối AI trước.' : 'Hãy nhập mô tả ảnh nền.', {error: true}); return; }
    setBusy(true);
    try {
      const references = [background?.assetId, product && assetIdFromUrl(product.artworkUrl)].filter((id): id is string => Boolean(id));
      const job = await api<Job>('/api/ai/run', {connectionId: selectedConnection, prompt: prompt.trim(), kind: 'mockup', referenceAssetIds: references});
      setAiJobId(job.id);
      await studio.refresh();
      studio.notify('Đã gửi yêu cầu tạo ảnh nền. Bạn vẫn cần duyệt ảnh và tự căn vùng in.');
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function prepareLifestyleArtwork(maxDimension: number) {
    if (catalogLifestyle && lifestyleProduct) return prepareCatalogLifestyleArtwork(lifestyleProduct, lifestyleView, lifestyleSelection?.surface?.id);
    const artwork = await loadMockupImage(artworkUrl);
    return preparedArtwork(artwork, recipeVersion, manualPlacement!, manualExportWidth, manualExportHeight, maxDimension);
  }

  async function finalCanvas(maxDimension: number) {
    if (!baseImage || !product || !manualPlacement || quadError) throw new Error(quadError || 'Chưa đủ ảnh để kết xuất.');
    if (maskUrl && !maskImage) throw new Error('Ảnh vùng che chưa tải được. Hãy chờ hoặc chọn lại ảnh trước khi kết xuất.');
    const prepared = await prepareLifestyleArtwork(2400);
    return renderMockup({background: baseImage.image, backgroundWidth: baseImage.width, backgroundHeight: baseImage.height, artwork: prepared.image, artworkWidth: prepared.width, artworkHeight: prepared.height, quad, texture, shadow, displacement, opacity, occlusionMask: maskImage?.image, occlusionWidth: maskImage?.width, occlusionHeight: maskImage?.height, maxDimension});
  }

  async function exportWebp(save = false) {
    if (!product) return;
    setBusy(true);
    try {
      const output = await finalCanvas(2048), blob = await canvasToBlob(output, 'image/webp', .92), stored = state.mockups.find((mockup) => mockup.id === editingMockupId);
      const title = stored?.title ?? `${product!.title}${catalogLifestyle && lifestyleSelection?.surface ? ' · '+lifestyleSelection.surface.name : ''} · ${fileTitle(background!.name)}`;
      if (save) {
        const file = new File([blob], `${title}.webp`, {type: 'image/webp'});
        const asset = await api<{url: string}>('/api/assets', {name: file.name, dataUrl: await fileDataUrl(file)});
        const id = stored && !isApproved(stored) ? stored.id : newId();
        const composition = {backgroundUrl: background!.url, backgroundName: background!.name, maskUrl: maskUrl || undefined, quad: quad.map((point) => ({...point})) as Quad, texture, shadow, opacity, displacement};
        const lifestyleRecipe = catalogLifestyle ? createCatalogLifestyleRecipe(lifestyleProduct!, lifestyleView, composition, lifestyleSelection?.surface?.id) : undefined;
        const recipe: MockupRecipe | undefined = lifestyleRecipe ? undefined : {version: recipeVersion, ...composition, productSnapshot: {title: snapshot?.title ?? product!.title, artworkUrl, placement: {...manualPlacement!}, exportWidth: manualExportWidth, exportHeight: manualExportHeight}};
        await saveRecord('mockups', {id, title, productId: product!.id, imageUrl: asset.url, createdAt: id === stored?.id ? stored.createdAt : new Date().toISOString(), source: stored?.source ?? background!.source, status: 'draft', ...(lifestyleRecipe ? {lifestyleRecipe} : {recipe})});
        setEditingMockupId(id);
        setSnapshot(recipe?.productSnapshot ?? null);
        setLifestyleSnapshot(lifestyleRecipe?.product ?? null);
        setLifestyleSurfaceId(lifestyleRecipe?.surfaceId);
        setRecipeWarning('');
        await studio.refresh();
        studio.notify(stored && isApproved(stored) ? 'Đã lưu bản nháp mới; giữ nguyên mockup đã duyệt' : 'Đã lưu recipe và ảnh WebP; mockup trở lại bản nháp cần duyệt');
      } else {
        downloadBlob(blob, `${title}.webp`);
        studio.notify(`Đã xuất WebP ${output.width} × ${output.height}`);
      }
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function exportTemplate(save = false) {
    if (!product) return;
    if (!templateProduct) return;
    setBusy(true);
    try {
      if (calendar && !hasValidCalendarMockupPage({view: templateView, surfaceId: templateSurface?.id, product: templateProduct})) throw new Error('Lịch cần chọn một trang hợp lệ ở mặt trước.');
      if (templateProduct.catalog && !templateSurface && templateProduct.catalog.typeSnapshot.surfaces.some(surface => surface.views.includes(templateView))) throw new Error('Vùng in đã chọn không tồn tại trên mặt này.');
      const output = await renderProductMockup(templateProduct, {view: templateView, surfaceId: templateSurfaceId ?? templateSurface?.id, maxDimension: 2048, strict: true});
      const blob = await canvasToBlob(output, 'image/webp', .92);
      const stored = state.mockups.find((mockup) => mockup.id === templateEditingId);
      const side = calendar && templateSurface ? templateSurface.name : templateView === 'front' ? 'mặt trước' : 'mặt sau';
      const colorName=templateProduct.catalog?.typeSnapshot.colors.find(c=>c.id===templateProduct.catalog?.selectedColorId)?.name;
      const title = stored?.title ?? `${templateProduct.title}${colorName?' · '+colorName:''} · ${side}`;
      if (save) {
        const file = new File([blob], `${title}.webp`, {type: 'image/webp'});
        const asset = await api<{url: string}>('/api/assets', {name: file.name, dataUrl: await fileDataUrl(file)});
        const id = stored && !isApproved(stored) ? stored.id : newId();
        const productSnapshot = structuredClone(templateProduct);
        await saveRecord('mockups', {id, title, productId: templateProduct.id, imageUrl: asset.url, createdAt: id === stored?.id ? stored.createdAt : new Date().toISOString(), source: 'product-template', status: 'draft', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: templateView, ...(templateSurface ? {surfaceId: templateSurface.id} : {}), product: productSnapshot}});
        setTemplateEditingId(id);
        setTemplateSnapshot(productSnapshot);
        setTemplateWarning('');
        await studio.refresh();
        studio.notify(stored && isApproved(stored) ? 'Đã lưu bản nháp mới; giữ nguyên mockup đã duyệt' : 'Đã lưu mockup WebP. Duyệt ảnh trước khi đồng bộ Shopify.');
      } else {
        downloadBlob(blob, `${title}.webp`);
        studio.notify(`Đã xuất WebP ${output.width} × ${output.height}`);
      }
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function downloadSavedWebp(mockup: Mockup) {
    setBusy(true);
    try {
      if (!isSafeImageSource(mockup.imageUrl, window.location.origin)) throw new Error('Chỉ tải ảnh đã lưu trong studio.');
      const response = await fetch(mockup.imageUrl);
      if (!response.ok) throw new Error('Không tải được ảnh mockup đã lưu.');
      const original = await response.blob();
      const header = new Uint8Array(await original.slice(0, 12).arrayBuffer());
      const isWebp = header.length === 12 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF' && String.fromCharCode(...header.slice(8, 12)) === 'WEBP';
      if (isWebp) {
        downloadBlob(original, `${mockup.title}.webp`);
      } else {
        const image = await loadMockupImage(mockup.imageUrl);
        const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
        const output = document.createElement('canvas');
        output.width = Math.max(1, Math.round(image.naturalWidth * scale));
        output.height = Math.max(1, Math.round(image.naturalHeight * scale));
        output.getContext('2d')?.drawImage(image, 0, 0, output.width, output.height);
        downloadBlob(await canvasToBlob(output, 'image/webp', .92), `${mockup.title}.webp`);
      }
      studio.notify('Đã tải mockup WebP');
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  function openRecipe(mockup: Mockup) {
    const frozen = mockup.templateRecipe?.product ?? mockup.lifestyleRecipe?.product;
    const owner = products.find(item => item.id === mockup.productId);
    if ((frozen?.catalog && !hasCatalogSnapshot(frozen)) || (owner?.catalog && !hasCatalogSnapshot(owner))) { studio.notify('Catalog đã lưu không hợp lệ. Hãy sửa catalog rõ ràng; dữ liệu và ảnh đã lưu được giữ nguyên.', {error: true}); return; }

    if (mockup.templateRecipe) {
      const recipe = mockup.templateRecipe;
      if (recipe.version !== 1 && recipe.version !== 2) { studio.notify('Mẫu sản phẩm này chưa được hỗ trợ.', {error: true}); return; }
      const current = products.find(item => item.id === recipe.product?.id);
      if (!recipe.product || [recipe.product, current].some(item => item?.catalog && !hasCatalogSnapshot(item))) { studio.notify('Catalog của sản phẩm hoặc recipe không hợp lệ. Hãy sửa catalog trước khi mở lại; ảnh đã lưu được giữ nguyên.', {error: true}); return; }
      if (!hasValidCalendarMockupPage(recipe, current)) { studio.notify('Recipe lịch cần đúng trang còn tồn tại ở mặt trước. Ảnh đã lưu được giữ nguyên.', {error: true}); return; }
      const currentRevision = recipe.version === 2 && recipe.templateRevision === 'native-alpha-v4'
        && mockupCompositor(recipe.product, recipe.compositor, recipe.view, recipe.version === 2 ? recipe.surfaceId : undefined) === MOCKUP_COMPOSITOR
        && mockupProjection(recipe.product, recipe.projection) === MOCKUP_PROJECTION;
      setProductId(products.some((item) => item.id === recipe.product.id) ? recipe.product.id : products[0]?.id ?? '');
      setTemplateView(recipe.view);
      // Recipes without a panel ID rendered the first surface of their frozen snapshot.
      setTemplateSurfaceId((recipe.version === 2 ? recipe.surfaceId : undefined) ?? resolvePrintSurface(recipe.product.catalog, recipe.view)?.id);
      setTemplateSnapshot(structuredClone(recipe.product));
      setTemplateEditingId(currentRevision ? mockup.id : '');
      setTemplateWarning(currentRevision ? '' : 'Nguồn ảnh mẫu hoặc phép chiếu của mockup này đã thay đổi. Studio đang dùng thiết kế cũ trên mẫu mới để bạn tạo một bản mới; ảnh đã lưu sẽ không bị ghi đè.');
      setTab('template');
      window.scrollTo({top: 0, behavior: 'smooth'});
      return;
    }
    const current = products.find((item) => item.id === mockup.productId);
    if (current?.catalog && !hasCatalogSnapshot(current)) { studio.notify('Catalog của sản phẩm không hợp lệ. Hãy sửa catalog trước khi mở lại; ảnh đã lưu được giữ nguyên.', {error: true}); return; }
    if (mockup.lifestyleRecipe) {
      const recipe = mockup.lifestyleRecipe;
      if (recipe.product?.catalog && !hasCatalogSnapshot(recipe.product)) { studio.notify('Catalog của recipe không hợp lệ. Hãy sửa catalog trước khi mở lại; ảnh đã lưu được giữ nguyên.', {error: true}); return; }
      if (recipe.version !== 1 || recipe.projection !== LIFESTYLE_PROJECTION || recipe.compositor !== MOCKUP_COMPOSITOR || !recipe.product?.catalog || !Array.isArray(recipe.quad) || recipe.quad.length !== 4 || validateQuad(recipe.quad)) { studio.notify('Recipe lifestyle chưa được hỗ trợ.', {error: true}); return; }
      if (!current) { studio.notify('Sản phẩm gốc không còn tồn tại.', {error: true}); return; }
      if (!hasValidCalendarMockupPage(recipe, current)) { studio.notify('Recipe lịch cần đúng trang còn tồn tại ở mặt trước. Ảnh đã lưu được giữ nguyên.', {error: true}); return; }
      setLifestyleSurfaceId(recipe.surfaceId ?? resolvePrintSurface(recipe.product.catalog, recipe.view)?.id);
      setProductId(current.id);
      setBackground({url: recipe.backgroundUrl, name: recipe.backgroundName ?? 'Ảnh nền đã lưu', assetId: assetIdFromUrl(recipe.backgroundUrl), source: mockup.source ?? 'recipe'});
      setMaskUrl(recipe.maskUrl ?? ''); setQuad(normalizeQuad(recipe.quad));
      setTexture(recipe.texture); setShadow(recipe.shadow); setOpacity(recipe.opacity); setDisplacement(recipe.displacement);
      setSnapshot(null); setLifestyleSnapshot(structuredClone(recipe.product)); setLifestyleView(recipe.view);
      setEditingMockupId(mockup.id); setShowComposite(true); setTab('lifestyle');
      const outdated = JSON.stringify(catalogLifestyleVisualState(recipe.product, recipe)) !== JSON.stringify(catalogLifestyleVisualState(current, recipe));
      setRecipeWarning(outdated ? 'Mockup giữ các lớp, màu và bề mặt đã lưu. Sản phẩm hiện tại đã thay đổi; tạo bản mới để dùng thiết kế hiện tại.' : '');
      window.scrollTo({top: 0, behavior: 'smooth'});
      return;
    }
    if (!mockup.recipe) { studio.notify('Mockup cũ chỉ có ảnh đã kết xuất, không có recipe để sửa.', {error: true}); return; }
    if (!current) { studio.notify('Sản phẩm gốc không còn tồn tại hoặc không còn artwork.', {error: true}); return; }
    const recipe = mockup.recipe;
    if (!Array.isArray(recipe.quad) || recipe.quad.length !== 4 || ![1, 2].includes(recipe.version)) { studio.notify('Recipe mockup không hợp lệ hoặc chưa được hỗ trợ.', {error: true}); return; }
    setProductId(current.id);
    setBackground({url: recipe.backgroundUrl, name: recipe.backgroundName ?? 'Ảnh nền đã lưu', assetId: assetIdFromUrl(recipe.backgroundUrl), source: mockup.source ?? 'recipe'});
    setMaskUrl(recipe.maskUrl ?? '');
    setQuad(normalizeQuad(recipe.quad));
    setTexture(recipe.texture);
    setShadow(recipe.shadow);
    setOpacity(recipe.opacity);
    setDisplacement(recipe.displacement);
    setSnapshot(structuredClone(recipe.productSnapshot));
    setLifestyleSnapshot(null);
    setLifestyleSurfaceId(undefined);
    setRecipeVersion(recipe.version);
    setEditingMockupId(mockup.id);
    setShowComposite(true);
    setTab('lifestyle');
    const outdated = isRecipeOutdated(recipe.productSnapshot, current) || (recipe.productSnapshot.exportWidth ?? current.exportWidth ?? 1800) !== (current.exportWidth ?? 1800) || (recipe.productSnapshot.exportHeight ?? current.exportHeight ?? 2400) !== (current.exportHeight ?? 2400);
    setRecipeWarning(recipe.version === 1 ? 'Đây là mockup đời cũ, artwork được trải trực tiếp trong vùng đã căn. Bản xem trước vẫn giữ cách ghép cũ để ảnh không thay đổi.' : outdated ? 'Mockup này dùng artwork, vị trí hoặc kích thước cũ. Bản xem trước vẫn giữ trạng thái đã lưu để tái tạo đúng ảnh.' : '');
    window.scrollTo({top: 0, behavior: 'smooth'});
  }

  async function toggleApproval(mockup: Mockup) {
    const approved = isApproved(mockup);
    setBusy(true);
    try {
      const updatedMockup: Mockup = {...mockup, status: approved ? 'draft' : 'approved'};
      await saveRecord('mockups', updatedMockup);
      // The API atomically demotes products when their last current proof is revoked.
      await studio.refresh();
      studio.notify(approved ? 'Đã chuyển mockup về bản nháp' : 'Đã duyệt mockup để dùng cho listing');
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function removeMockup(mockup: Mockup) {
    setBusy(true);
    try {
      const before = await api<typeof state>('/api/state');
      const original = before.mockups.find(item => item.id === mockup.id);
      if (!original) return;
      const previous = before.products.find(item => item.id === original.productId);
      await deleteRecord('mockups', original.id);
      const deleted = await api<typeof state>('/api/state');
      const demoted = deleted.products.find(item => item.id === original.productId);
      const content = (value: Product & {updatedAt?: string}) => { const {status, revision, updatedAt, ...rest} = value; return JSON.stringify(rest); };
      const mayRestoreReady = previous && demoted && hasCatalogSnapshot(previous)
        && ['ready', 'synced'].includes(previous.status) && demoted.status === 'draft'
        && Number.isSafeInteger(previous.revision) && demoted.revision === previous.revision! + 1
        && content(previous) === content(demoted)
        && countCurrentApprovedMockups(previous, before.mockups, before.mockupApprovals) > 0;
      await studio.refresh();
      studio.notify(`Đã xóa “${original.title}”`, {undo: async () => {
        try {
          const current = await api<typeof state>('/api/state');
          if (current.mockups.some(item => item.id === original.id)) throw new Error('Mockup này đã được tạo lại. Hoàn tác không ghi đè bản hiện tại.');
          const response = await fetch('/api/records/mockups', {method: 'POST', headers: {'content-type': 'application/json', 'if-none-match': '*'}, body: JSON.stringify(original)});
          const restored = await response.json();
          if (!response.ok) throw new Error(restored.error || 'Không thể khôi phục mockup.');
          const fresh = await api<typeof state>('/api/state');
          const owner = fresh.products.find(item => item.id === original.productId);
          const unchanged = owner && demoted && JSON.stringify(owner) === JSON.stringify(demoted)
            && JSON.stringify(current.products.find(item => item.id === original.productId)) === JSON.stringify(demoted);
          if (mayRestoreReady && unchanged && countCurrentApprovedMockups(owner!, fresh.mockups, fresh.mockupApprovals) > 0) {
            await saveRecord('products', {...owner!, status: 'ready'});
            studio.notify(previous!.status === 'synced' ? 'Đã khôi phục mockup và trạng thái Sẵn sàng. Hãy đồng bộ lại Shopify.' : 'Đã khôi phục mockup và trạng thái Sẵn sàng.');
          } else studio.notify('Đã khôi phục mockup. Trạng thái sản phẩm hiện tại được giữ; hãy kiểm tra và đánh dấu Sẵn sàng khi phù hợp.');
          await studio.refresh();
        } catch (error) { await studio.refresh(); studio.notify((error as Error).message, {error: true}); }
      }});
    } catch (error) {
      studio.notify((error as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  function moveHandle(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (dragging === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
    setQuad((current) => { const next = [...current] as Quad; next[dragging] = {x, y}; return normalizeQuad(next); });
  }

  function startHandle(event: ReactPointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect(), x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
    let nearest = 0, distance = Infinity;
    quad.forEach((point, index) => { const d = Math.hypot(point.x - x, point.y - y); if (d < distance) { nearest = index; distance = d; } });
    setDragging(nearest);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  if (!products.length) {
    return (
      <>
        <PageHeader title="Mockup studio" description="Ảnh sản phẩm sẵn sàng để duyệt và đồng bộ lên cửa hàng." />
        <Empty
          icon={<Camera size={26} />}
          title="Chưa có sản phẩm để tạo mockup"
          description="Tạo sản phẩm trước, sau đó xuất WebP từ mẫu có sẵn hoặc ghép artwork lên ảnh lifestyle."
          action="Tạo sản phẩm"
          onAction={() => studio.goto('products')}
        />
      </>
    );
  }

  return (
    <div className="mockup-page">
      <PageHeader
        title="Mockup studio"
        description="Xuất WebP từ mẫu sản phẩm hoặc ghép artwork lên ảnh lifestyle của bạn."
        actions={
          <Segmented<Tab>
            ariaLabel="Chế độ mockup"
            value={tab}
            onChange={setTab}
            options={[
              {id: 'template', label: 'Mẫu sản phẩm'},
              {id: 'lifestyle', label: 'Ảnh lifestyle'},
              {id: 'saved', label: `Đã lưu (${pendingCount} chờ duyệt)`},
            ]}
          />
        }
      />
      {(needsCatalogRepair || templateNeedsRepair || lifestyleNeedsRepair) && <p className="inline-error" role="alert">Catalog đã lưu không hợp lệ. Hãy sửa catalog rõ ràng trước khi tạo mockup; dữ liệu và ảnh đã lưu được giữ nguyên.</p>}


      {tab === 'template' && (
        <div className="mk-template">
          <section className="panel mk-form">
            <label className="field">Sản phẩm
              <select value={selectedProduct?.id} onChange={(event) => { setProductId(event.target.value); setTemplateSurfaceId(undefined); setTemplateSnapshot(null); setTemplateEditingId(''); setTemplateWarning(''); }}>
                {products.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            {templateProduct?.kind !== 'poster' && !calendar && (
              <div className="field">Mặt in
                <Segmented<'front' | 'back'>
                  wide
                  ariaLabel="Mặt in"
                  value={templateView}
                  onChange={(value) => { setTemplateView(value); setTemplateSurfaceId(undefined); setTemplateEditingId(''); }}
                  options={[{id: 'front', label: 'Mặt trước'}, {id: 'back', label: 'Mặt sau'}]}
                />
              </div>
            )}
            {calendar && <label className="field">Trang lịch
              <select value={templateSurface?.id ?? ''} onChange={(event) => { setTemplateSurfaceId(event.target.value); setTemplateEditingId(''); }}>
                {templateSurfaces.map((surface) => <option key={surface.id} value={surface.id}>{surface.name}</option>)}
              </select>
            </label>}
            {templateProduct?.catalog && <div className="catalog-swatches" aria-label="Màu mockup">{templateProduct.catalog.typeSnapshot.colors.filter(c=>templateProduct.catalog!.variants.some(v=>v.enabled&&v.colorId===c.id)).map(c=><button type="button" key={c.id} className={templateProduct.catalog!.selectedColorId===c.id?'selected':''} onClick={()=>{const next=structuredClone(templateProduct);next.catalog!.selectedColorId=c.id;const variant=next.catalog!.variants.find(v=>v.enabled&&v.colorId===c.id)!;next.catalog!.selectedSizeId=variant.sizeId;next.color=c.hex;setTemplateSnapshot(next);setTemplateEditingId('');setTemplateWarning('');}}><i style={{background:c.hex}}/>{c.name}</button>)}</div>}
            {product && !templateHasInk && <p className="warn-card">Mặt này chưa có artwork. File xuất sẽ là sản phẩm trơn.</p>}
            {templateSnapshot && (
              <div className="mk-snapshot">
                <span>{templateWarning || 'Đang dùng trạng thái sản phẩm đã lưu trên đúng phiên bản ảnh mẫu để tái tạo mockup.'}</span>
                <button type="button" className="text-button" onClick={() => { setTemplateSnapshot(null); setTemplateSurfaceId(undefined); setTemplateEditingId(''); setTemplateWarning(''); }}>Dùng sản phẩm hiện tại</button>
              </div>
            )}
            <p className="note-card">Màu sản phẩm, hình in, độ cong và ánh sáng được ghép nhất quán giữa bản xem trước và file WebP.</p>
            <div className="mk-actions">
              <button type="button" className="button" disabled={!product || templateNeedsRepair || busy || (calendar && (templateView !== 'front' || !templateSurface))} onClick={() => exportTemplate(false)}><Download size={16} />Xuất WebP</button>
              <button type="button" className="button primary" disabled={!product || templateNeedsRepair || busy || (calendar && (templateView !== 'front' || !templateSurface))} onClick={() => exportTemplate(true)}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}Lưu bản nháp
              </button>
            </div>
          </section>
          <div className="mk-template-stage">
            {templateProduct && templatePlacement && (
              <ProductPreview
                catalog={templateProduct.catalog}
                templateAssetRevision={templateProduct.templateAssetRevision}
                kind={templateProduct.kind}
                color={templateProduct.color}
                mockupBackgroundColor={templateProduct.mockupBackgroundColor}
                artworkUrl={templateArtworkUrl}
                placement={templatePlacement}
                view={templateView}
                surfaceId={requestedTemplateSurfaceId ?? templateSurface?.id}
                exportWidth={templateProduct.exportWidth}
                exportHeight={templateProduct.exportHeight}
                height={430}
              />
            )}
            <span className="mk-stage-badge">{calendar ? templateSurface?.name : templateView === 'front' ? 'MẶT TRƯỚC' : 'MẶT SAU'} · WEBP</span>
          </div>
        </div>
      )}

      {tab === 'lifestyle' && (
        <>
          <div className="mk-strip">
            <label className="field">Sản phẩm
              <select value={selectedProduct?.id} onChange={(event) => { setProductId(event.target.value); resetComposer(); }}>
                {products.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            {catalogLifestyle && !lifestyleCalendar && <Segmented<'front'|'back'> value={lifestyleView} onChange={value => { setLifestyleView(value); setLifestyleSurfaceId(undefined); setEditingMockupId(''); }} options={[{id:'front',label:'Mặt trước'},{id:'back',label:'Mặt sau'}]} />}
            {catalogLifestyle && lifestyleSurfaces.length > 1 && <label className="field">{lifestyleCalendar ? 'Trang lịch' : 'Vùng in'}
              <select value={lifestyleSelection?.surface?.id ?? ''} onChange={event => { setLifestyleSurfaceId(event.target.value); setEditingMockupId(''); }}>
                {lifestyleSurfaces.map(surface => <option key={surface.id} value={surface.id}>{surface.name}</option>)}
              </select>
            </label>}
            {lifestyleHasInk ? (
              <div className="mk-artwork-chip">
                {catalogLifestyle ? <ImageIcon size={24} /> : <img src={artworkUrl} alt="Artwork đang dùng" />}
                <span>
                  <strong>{snapshot?.title ?? lifestyleProduct?.title}</strong>
                  <small>{catalogLifestyle ? 'Ghép toàn bộ lớp của màu và vùng in đã chọn. Ảnh nền giữ màu sản phẩm trong ảnh; hãy chọn ảnh phù hợp.' : 'Artwork gốc được giữ nguyên khi ghép lên bề mặt.'}</small>
                </span>
              </div>
            ) : (
              <p className="warn-card">Bề mặt đã chọn chưa có lớp thiết kế để ghép ảnh lifestyle.</p>
            )}
            <span className="spacer" />
            {background && (
              <>
                {editingMockupId && <button type="button" className="button" onClick={resetComposer}><Plus size={15} />Tạo bản mới</button>}
                <button type="button" className="button" disabled={busy || Boolean(quadError) || !lifestyleHasInk || !product || lifestyleNeedsRepair} onClick={() => exportWebp(false)}><Download size={16} />Xuất WebP</button>
                <button type="button" className="button primary" disabled={busy || Boolean(quadError) || !lifestyleHasInk || !product || lifestyleNeedsRepair} onClick={() => exportWebp(true)}>
                  {busy ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}Lưu bản nháp
                </button>
              </>
            )}
          </div>

          {recipeWarning && (
            <div className="mk-snapshot wide">
              <span>{recipeWarning}</span>
              <button type="button" className="text-button" onClick={() => { setSnapshot(null); setLifestyleSnapshot(null); setLifestyleSurfaceId(undefined); setEditingMockupId(''); setRecipeVersion(2); setRecipeWarning(''); studio.notify('Đã dùng thiết kế hiện tại. Lưu thành bản mới để giữ ảnh đã duyệt.'); }}>Dùng sản phẩm hiện tại</button>
            </div>
          )}

          {!background ? (
            <div className="mk-start">
              <section
                className="mk-upload"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => { event.preventDefault(); uploadImage(event.dataTransfer.files[0], 'background'); }}
              >
                <span className="mk-upload-icon"><Upload size={20} /></span>
                <h2>Ảnh người mẫu hoặc bối cảnh của bạn</h2>
                <p>Chọn ảnh có vùng in nhìn rõ. PNG, JPG hoặc WebP.</p>
                <div className="mk-actions">
                  <button type="button" className="button primary" disabled={busy} onClick={() => backgroundInput.current?.click()}>Chọn ảnh nền</button>
                  <button type="button" className="button" disabled={busy} onClick={useSampleBackground}>Dùng ảnh mẫu studio</button>
                </div>
              </section>
              <AIBackground
                connectionId={selectedConnection}
                setConnectionId={setConnectionId}
                connections={state.connections}
                prompt={prompt}
                setPrompt={setPrompt}
                busy={busy}
                requestAI={requestAI}
                job={aiJob}
                onUse={(job) => { setBackground({url: job.assetUrl!, name: 'AI background', assetId: assetIdFromUrl(job.assetUrl!), source: `job:${job.id}`}); resetComposer(); }}
              />
            </div>
          ) : (
            <div className="mk-workspace">
              <section className="mk-stage">
                <div className="mk-stage-bar">
                  <Segmented<'source' | 'composite'>
                    ariaLabel="Chế độ xem"
                    value={showComposite ? 'composite' : 'source'}
                    onChange={(value) => setShowComposite(value === 'composite')}
                    options={[{id: 'source', label: 'Ảnh gốc'}, {id: 'composite', label: 'Bản ghép'}]}
                  />
                  <span className="mk-stage-name">{background.name}{baseImage ? ` · ${baseImage.width} × ${baseImage.height}` : ' · đang đọc ảnh…'}</span>
                  <button type="button" className="text-button light" onClick={() => backgroundInput.current?.click()}><RefreshCw size={14} />Đổi ảnh</button>
                  <IconButton label="Bỏ ảnh nền" onClick={() => { setBackground(null); setMaskUrl(''); resetComposer(); }}><X size={16} /></IconButton>
                </div>
                <div className="mk-canvas">
                  {!showComposite ? (
                    <img src={background.url} alt="Ảnh nền gốc" />
                  ) : (
                    <canvas
                      ref={canvasRef}
                      aria-label="Vùng xem trước mockup với bốn điểm căn vùng in"
                      onPointerDown={startHandle}
                      onPointerMove={moveHandle}
                      onPointerUp={() => setDragging(null)}
                      onPointerCancel={() => setDragging(null)}
                    />
                  )}
                  {renderError && <div className="mk-error">{renderError}</div>}
                </div>
                <div className="mk-legend">
                  <span><b>1</b>Vai trái</span>
                  <span><b>2</b>Vai phải</span>
                  <span><b>3</b>Gấu phải</span>
                  <span><b>4</b>Gấu trái</span>
                </div>
              </section>

              <aside className="mk-panel">
                <section className="mk-step">
                  <header>
                    <span className="mk-step-no">01</span>
                    <div><h3>Căn vùng in</h3><p>Kéo bốn điểm hoặc nhập phần trăm.</p></div>
                    <button type="button" className="text-button" onClick={() => setQuad(INITIAL_QUAD)}>Đặt lại</button>
                  </header>
                  <div className="mk-point-grid">
                    {quad.map((point, index) => (
                      <div className="mk-point" key={index}>
                        <strong>{index + 1}</strong>
                        <label className="field number">X
                          <input type="number" min="0" max="100" value={Math.round(point.x * 100)} onChange={(event) => setQuad((current) => { const next = [...current] as Quad; next[index] = {...next[index], x: Number(event.target.value) / 100}; return normalizeQuad(next); })} />
                        </label>
                        <label className="field number">Y
                          <input type="number" min="0" max="100" value={Math.round(point.y * 100)} onChange={(event) => setQuad((current) => { const next = [...current] as Quad; next[index] = {...next[index], y: Number(event.target.value) / 100}; return normalizeQuad(next); })} />
                        </label>
                      </div>
                    ))}
                  </div>
                  {quadError && <p className="warn-card">{quadError}</p>}
                </section>

                <section className="mk-step">
                  <header>
                    <span className="mk-step-no">02</span>
                    <div><h3>Bề mặt và ánh sáng</h3><p>Dùng ảnh gốc để tạo sắc độ trên hình in.</p></div>
                  </header>
                  <Range label="Độ hòa ánh sáng" value={texture} onChange={setTexture} />
                  <Range label="Bóng bề mặt" value={shadow} onChange={setShadow} />
                  <Range label="Độ đậm artwork" value={opacity} onChange={setOpacity} />
                  <Range label="Độ bám theo nếp ảnh" value={displacement} onChange={setDisplacement} />
                  <p className="subtle">Hiệu ứng bề mặt được ước lượng từ vùng sáng tối trong ảnh. Giữ mức thấp và duyệt chữ nhỏ trước khi dùng.</p>
                </section>

                <section className="mk-step">
                  <header>
                    <span className="mk-step-no">03</span>
                    <div><h3>Vùng che phía trước</h3><p>Vùng trắng trong ảnh sẽ giấu artwork sau tay hoặc tóc.</p></div>
                    {maskUrl && <IconButton label="Bỏ ảnh vùng che" onClick={() => setMaskUrl('')}><X size={16} /></IconButton>}
                  </header>
                  <button type="button" className="mk-mask" onClick={() => maskInput.current?.click()}>
                    <ImageIcon size={18} />
                    <span><strong>{maskUrl ? 'Đổi ảnh vùng che' : 'Thêm ảnh vùng che'}</strong><small>PNG cùng tỉ lệ ảnh nền là tốt nhất</small></span>
                  </button>
                  {maskNote && <p className="warn-card">{maskNote}</p>}
                </section>

                <AIBackground
                  compact
                  connectionId={selectedConnection}
                  setConnectionId={setConnectionId}
                  connections={state.connections}
                  prompt={prompt}
                  setPrompt={setPrompt}
                  busy={busy}
                  requestAI={requestAI}
                  job={aiJob}
                  onUse={(job) => { setBackground({url: job.assetUrl!, name: 'AI background', assetId: assetIdFromUrl(job.assetUrl!), source: `job:${job.id}`}); resetComposer(); }}
                />
              </aside>
            </div>
          )}
        </>
      )}

      {tab === 'saved' && (
        <>
          <div className="chip-row">
            <Chips
              value={savedFilter}
              onChange={setSavedFilter}
              options={[
                {id: 'all', label: 'Tất cả', count: allMockups.length},
                {id: 'pending', label: 'Chờ duyệt', count: pendingCount},
                {id: 'approved', label: 'Đã duyệt', count: allMockups.length - pendingCount},
              ]}
            />
            <span className="spacer" />
            <ViewToggle value={studio.view} onChange={studio.setView} />
          </div>

          {!savedMockups.length ? (
            <Empty
              icon={<Camera size={26} />}
              title={allMockups.length ? 'Không có mockup phù hợp' : 'Chưa lưu mockup nào'}
              description={allMockups.length ? 'Thử bỏ bớt bộ lọc hoặc xóa từ khóa tìm kiếm.' : 'Xuất một bản nháp từ mẫu sản phẩm hoặc ảnh lifestyle để lưu vào đây.'}
              action="Tạo mockup"
              onAction={() => setTab('template')}
            />
          ) : studio.view === 'grid' ? (
            <div className="auto-grid">
              {savedMockups.map((mockup) => {
                const approved = isApproved(mockup);
                return (
                  <article className={`item-card mk-card ${approved ? 'approved' : ''}`} key={mockup.id}>
                    <button type="button" className="item-image" onClick={() => openRecipe(mockup)} aria-label={`Mở ${mockup.title}`}>
                      <span className="corner-badge left dark">{kindLabel(mockup)}</span>
                      <img src={mockup.imageUrl} alt={mockup.title} />
                    </button>
                    <div className="item-body">
                      <h3 title={mockup.title}>{mockup.title}</h3>
                      <p className="meta">{dateLabel(mockup.createdAt)} · WebP</p>
                      <StatusPill tone={approved ? 'ready' : 'pending'}>{approved ? 'Đã duyệt' : 'Chờ duyệt'}</StatusPill>
                    </div>
                    <div className="item-foot">
                      <button type="button" className={`button small ${approved ? '' : 'dark'}`} disabled={busy} onClick={() => toggleApproval(mockup)}>
                        {approved ? 'Bỏ duyệt' : <><Check size={14} />Duyệt</>}
                      </button>
                      <span className="spacer" />
                      <IconButton label="Tải WebP" disabled={busy} onClick={() => downloadSavedWebp(mockup)}><Download size={15} /></IconButton>
                      <IconButton label="Mở lại recipe" onClick={() => openRecipe(mockup)}><Pencil size={15} /></IconButton>
                      <IconButton label="Xóa" danger disabled={busy} onClick={() => removeMockup(mockup)}><Trash2 size={15} /></IconButton>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <TableWrap minWidth={720} head={<><th>Mockup</th><th>Loại</th><th>Trạng thái</th><th>Ngày</th><th className="right">Thao tác</th></>}>
              {savedMockups.map((mockup) => {
                const approved = isApproved(mockup);
                return (
                  <tr key={mockup.id}>
                    <td>
                      <button type="button" className="cell-lead" onClick={() => openRecipe(mockup)}>
                        <img className="cell-thumb" src={mockup.imageUrl} alt="" />
                        <span className="truncate">{mockup.title}</span>
                      </button>
                    </td>
                    <td>{kindLabel(mockup)}</td>
                    <td><StatusPill tone={approved ? 'ready' : 'pending'}>{approved ? 'Đã duyệt' : 'Chờ duyệt'}</StatusPill></td>
                    <td>{dateLabel(mockup.createdAt)}</td>
                    <td className="actions-cell">
                      <button type="button" className={`button small ${approved ? '' : 'dark'}`} disabled={busy} onClick={() => toggleApproval(mockup)}>{approved ? 'Bỏ duyệt' : 'Duyệt'}</button>
                      <IconButton label="Tải WebP" disabled={busy} onClick={() => downloadSavedWebp(mockup)}><Download size={15} /></IconButton>
                      <IconButton label="Mở lại recipe" onClick={() => openRecipe(mockup)}><Pencil size={15} /></IconButton>
                      <IconButton label="Xóa" danger disabled={busy} onClick={() => removeMockup(mockup)}><Trash2 size={15} /></IconButton>
                    </td>
                  </tr>
                );
              })}
            </TableWrap>
          )}
        </>
      )}

      <input ref={backgroundInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => uploadImage(event.target.files?.[0], 'background')} />
      <input ref={maskInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => uploadImage(event.target.files?.[0], 'mask')} />
    </div>
  );
}

function Range({label, value, onChange}: {label: string; value: number; onChange: (value: number) => void}) {
  return (
    <label className="mk-range">
      <span>{label}</span>
      <div className="range-row">
        <input type="range" min="0" max="100" value={value} onChange={(event) => onChange(Number(event.target.value))} />
        <output>{value}%</output>
      </div>
    </label>
  );
}

function AIBackground({connectionId, setConnectionId, connections, prompt, setPrompt, busy, requestAI, job, onUse, compact = false}: {
  connectionId: string;
  setConnectionId: (id: string) => void;
  connections: Connection[];
  prompt: string;
  setPrompt: (prompt: string) => void;
  busy: boolean;
  requestAI: () => void;
  job?: Job;
  onUse: (job: Job) => void;
  compact?: boolean;
}) {
  return (
    <section className={`mk-ai ${compact ? 'compact' : ''}`}>
      <div className="mk-ai-title">
        <span><Sparkles size={18} /></span>
        <div><small>TÙY CHỌN</small><h2>AI tạo ảnh nền</h2></div>
      </div>
      <p>AI chỉ chuẩn bị ảnh người mẫu hoặc bối cảnh. Bạn duyệt ảnh trước, sau đó tự căn artwork gốc lên vùng in.</p>
      <div className="mk-ai-form">
        <select aria-label="Kết nối AI" value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
          <option value="" disabled>Chọn kết nối AI</option>
          {connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
        </select>
        <textarea rows={compact ? 2 : 4} value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-label="Mô tả ảnh mockup" />
        <button type="button" className="button primary" disabled={busy || !connectionId || !prompt.trim()} onClick={requestAI}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}Tạo ảnh nền
        </button>
      </div>
      {!connections.length && <p className="mk-ai-note">Chưa có kết nối AI. Upload ảnh vẫn hoạt động đầy đủ.</p>}
      {job && (
        <div className={`mk-job ${job.status}`}>
          <span>{job.status === 'running' || job.status === 'queued' ? <LoaderCircle className="spin" size={14} /> : null}{STATUS[job.status] ?? job.status}</span>
          {job.error && <small>{job.error}</small>}
          {job.assetUrl && (
            <>
              <img src={job.assetUrl} alt="Ảnh nền do AI tạo" />
              <button type="button" className="button primary" onClick={() => onUse(job)}>Dùng ảnh này để ghép artwork</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
