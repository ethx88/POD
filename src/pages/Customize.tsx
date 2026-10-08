import {useEffect, useMemo, useRef, useState} from 'react';
import {Copy, ExternalLink, Image, Lock, Save, SlidersHorizontal, Trash2, Type} from 'lucide-react';
import type {CustomSlot, Layer, Product} from '../../shared/types';
import {api, newId, saveRecord} from '../lib/api';
import {Empty, PageHeader} from '../components/ui';
import {hasCatalogSnapshot} from '../../shared/catalog.mjs';
import {useStudio} from '../studio';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../../shared/print-layout.mjs';
import {composeObjectUrl, ensureFontsReady} from '../editor/layer-composite';
import type {CompositeOptions} from '../editor/layer-composite';

export function CustomizePage() {
  const studio = useStudio();
  const {state} = studio;
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Product | null>(null);
  const [slotId, setSlotId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [published, setPublished] = useState<{url: string; mode: 'local-preview' | 'remote'; notice?: string} | null>(null);

  useEffect(() => {
    if (!selected && state.products.length) setSelected(state.products[0].id);
  }, [state.products, selected]);

  useEffect(() => {
    if (!state.stores.some((store) => store.id === storeId)) setStoreId(state.stores[0]?.id ?? '');
  }, [state.stores, storeId]);

  useEffect(() => {
    setDraft(state.products.find((product) => product.id === selected) ?? null);
    setPublished(null);
    setSlotId('');
    // the draft is intentionally re-seeded only when the selected product changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const selectedProduct = draft ?? state.products.find((item) => item.id === selected) ?? null;
  const needsCatalogRepair = Boolean(selectedProduct?.catalog) && !hasCatalogSnapshot(selectedProduct ?? undefined);
  const product = needsCatalogRepair ? null : selectedProduct;
  const previewState = useMemo(() => {
    try {return {preview: product ? customizationArtwork(product) : null, error: ''};}
    catch (cause) {return {preview: null, error: (cause as Error).message};}
  }, [product?.catalog, product?.color, product?.artworkUrl, product?.placement, product?.exportWidth, product?.exportHeight]);
  const preview = previewState.preview;
  const previewError = previewState.error;
  const [artwork, setArtwork] = useState<{source: typeof preview; url: string} | null>(null);
  useEffect(() => {
    if (!preview) return;
    let live = true;
    let url = '';
    void ensureFontsReady(preview.layers).then(() => composeObjectUrl(preview.layers, {
      width: Math.round(720 * preview.width / preview.height), height: 720, zoneHeightMm: preview.zoneHeightMm, strict: true, imageFit: preview.imageFit,
    })).then((next) => {
      if (!live) { URL.revokeObjectURL(next); return; }
      url = next;
      setArtwork({source: preview, url: next});
    }).catch((cause) => { if (live) studio.notify((cause as Error).message, {error: true}); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [preview]);
  const slots = product?.slots ?? [];
  const slot = slots.find((item) => item.id === slotId);

  function updateSlot(change: Partial<CustomSlot>) {
    if (busyRef.current || !product || !slot) return;
    const next = {...slot, ...change};
    next.width = Math.min(1, Math.max(.05, next.width));
    next.height = Math.min(1, Math.max(.03, next.height));
    next.x = Math.max(0, Math.min(1 - next.width, next.x));
    next.y = Math.max(0, Math.min(1 - next.height, next.y));
    setDraft({...product, slots: slots.map((item) => (item.id === slot.id ? next : item))});
    setPublished(null);
  }

  function addSlot(type: CustomSlot['type']) {
    if (busyRef.current || !product) return;
    const created: CustomSlot = {
      id: newId(),
      type,
      label: type === 'text' ? 'Tên của bạn' : 'Ảnh của bạn',
      required: true,
      x: .2,
      y: type === 'text' ? .7 : .15,
      width: .6,
      height: type === 'text' ? .12 : .48,
      fontSize: 64,
      color: '#252820',
      maxLength: 24,
      fit: 'contain',
    };
    setDraft({...product, slots: [...slots, created]});
    setSlotId(created.id);
    setPublished(null);
  }

  function removeSlot(target: CustomSlot) {
    if (busyRef.current || !product) return;
    const rest = slots.filter((item) => item.id !== target.id);
    setDraft({...product, slots: rest});
    setSlotId('');
    setPublished(null);
    studio.notify(`Đã xóa ô “${target.label}”`, {
      undo: () => {
        if (busyRef.current) return;
        setDraft((current) => current?.id === product.id ? {...current, slots: [...(current.slots ?? []), target]} : current);
        setSlotId(target.id);
      },
    });
  }

  async function save(openPreview = false) {
    if (busyRef.current || !product || (openPreview && !preview)) return;
    busyRef.current = true;
    setBusy(true);
    try {
      // Saving explicitly adopts the defaults shown for omitted historical fields.
      const savedSlots = slots.map((item) => item.type === 'text' ? {...item,
        fontSize: item.fontSize === undefined ? 64 : item.fontSize,
        maxLength: item.maxLength === undefined ? 24 : item.maxLength,
      } : item);
      if (savedSlots.some((item) => item.type === 'text' && (!Number.isFinite(item.fontSize) || item.fontSize! < 6 || item.fontSize! > 240 || !Number.isInteger(item.maxLength) || item.maxLength! < 1 || item.maxLength! > 500))) {
        throw new Error('Ô chữ cũ cần sửa cỡ chữ từ 6 đến 240 và số ký tự từ 1 đến 500 trước khi lưu hoặc phát hành. Giá trị cũ được giữ nguyên.');
      }
      const saved = await saveRecord('products', {...product, slots: savedSlots});
      setDraft((current) => {
        if (current && current.id !== saved.id) return current;
        return current && current !== product ? {...saved, slots: current.slots} : saved;
      });
      await studio.refresh();
      if (openPreview) {
        const result = await api<{url: string; mode: 'local-preview' | 'remote'; notice?: string}>('/api/customize/publish', {productId: product.id});
        setPublished(result);
        studio.notify(result.mode === 'remote' ? 'Đã phát hành template lên storefront' : 'Đã tạo liên kết preview trên máy');
      } else {
        studio.notify('Đã lưu template cá nhân hóa');
      }
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function attachToShopify() {
    if (busyRef.current || !product || !preview || !storeId || !slots.length || product.status !== 'synced') return;
    busyRef.current = true;
    setBusy(true);
    try {
      // Saving explicitly adopts the defaults shown for omitted historical fields.
      const savedSlots = slots.map((item) => item.type === 'text' ? {...item,
        fontSize: item.fontSize === undefined ? 64 : item.fontSize,
        maxLength: item.maxLength === undefined ? 24 : item.maxLength,
      } : item);
      if (savedSlots.some((item) => item.type === 'text' && (!Number.isFinite(item.fontSize) || item.fontSize! < 6 || item.fontSize! > 240 || !Number.isInteger(item.maxLength) || item.maxLength! < 1 || item.maxLength! > 500))) {
        throw new Error('Ô chữ cũ cần sửa cỡ chữ từ 6 đến 240 và số ký tự từ 1 đến 500 trước khi lưu hoặc phát hành. Giá trị cũ được giữ nguyên.');
      }
      const saved = await saveRecord('products', {...product, slots: savedSlots});
      setDraft((current) => {
        if (current && current.id !== saved.id) return current;
        return current && current !== product ? {...saved, slots: current.slots} : saved;
      });
      const result = await api<{ok: true; url: string; mode: 'remote'}>(`/api/stores/${encodeURIComponent(storeId)}/customize`, {productId: product.id});
      setPublished(result);
      await studio.refresh();
      studio.notify('Đã gắn trang cá nhân hóa lên sản phẩm Shopify');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  if (needsCatalogRepair) return <><PageHeader title="Cá nhân hóa" description="Sửa dữ liệu sản phẩm trước khi thêm template." /><label className="field">Sản phẩm<select value={selected} onChange={event => setSelected(event.target.value)}>{state.products.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><p className="inline-error" role="alert">Catalog đã lưu không hợp lệ. Hãy sửa catalog rõ ràng trước khi cá nhân hóa; dữ liệu và ảnh đã lưu được giữ nguyên.</p></>;

  return (
    <>
      <PageHeader
        title="Cá nhân hóa"
        description="Bạn đặt bố cục. Khách thêm tên, kỷ niệm và những điều ý nghĩa."
        actions={product && (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => save()}><Save size={16} />Lưu template</button>
            <button type="button" className="button primary" disabled={busy || !slots.length || !preview} onClick={() => save(true)}>
              <ExternalLink size={16} />Preview khách hàng
            </button>
          </>
        )}
      />

      {!state.products.length ? (
        <Empty
          icon={<SlidersHorizontal size={26} />}
          title="Bắt đầu từ một sản phẩm"
          description="Tạo sản phẩm trong studio, sau đó thêm các ô text và ảnh ở vị trí cố định tại đây."
          action="Tạo sản phẩm"
          onAction={() => studio.goto('products')}
        />
      ) : (
        <>
          <div className="customize-bar">
            <label className="field" style={{marginBottom: 0}}>Sản phẩm
              <select value={selected} disabled={busy} onChange={(event) => setSelected(event.target.value)}>
                {state.products.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            <label className="field" style={{marginBottom: 0}}>Cửa hàng
              <select value={storeId} disabled={busy || !state.stores.length} onChange={(event) => {if (busyRef.current) return; setStoreId(event.target.value);}}>
                {!state.stores.length && <option value="">Chưa có cửa hàng</option>}
                {state.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="button primary"
              disabled={busy || !preview || !slots.length || !storeId || product?.status !== 'synced'}
              onClick={attachToShopify}
            ><ExternalLink size={15} />Gắn lên Shopify</button>
            <span className="lock"><Lock size={13} />Khách chỉ thay nội dung, bố cục được khóa</span>
          </div>

          {product && product.status !== 'synced' && (
            <p className="subtle" style={{marginTop: 8}}>Cần sync sản phẩm lên Shopify trước khi gắn trang cá nhân hóa.</p>
          )}

          {product && (
            <div className="customize-frame">
              <aside className="slot-panel">
                <span className="eyebrow">Các ô nội dung</span>
                <div className="add-row">
                  <button disabled={busy} type="button" className="button" onClick={() => addSlot('text')}><Type size={14} />Thêm chữ</button>
                  <button disabled={busy} type="button" className="button" onClick={() => addSlot('image')}><Image size={14} />Thêm ảnh</button>
                </div>
                {slots.map((item, index) => (
                  <button disabled={busy}
                    type="button"
                    key={item.id}
                    className={`slot-item ${slotId === item.id ? 'active' : ''}`}
                    onClick={() => setSlotId(item.id)}
                  >
                    <span className="index">{index + 1}</span>
                    <span className="grow"><strong>{item.label}</strong><small>{item.type === 'text' ? 'Chữ' : 'Ảnh'} · {item.required ? 'Bắt buộc' : 'Tùy chọn'}</small></span>
                    <Lock size={13} />
                  </button>
                ))}
                {!slots.length && <p className="subtle">Thêm một ô để khách nhập tên hoặc upload ảnh.</p>}
                <div className="note-card">Vị trí ô nằm trong vùng artwork chuẩn. Dùng preview khách hàng để kiểm tra nội dung thật trước khi gắn lên Shopify.</div>
              </aside>

              <div className="canvas-stage">
                <div className="canvas-caption">
                  <span>{preview ? (preview.view === 'back' ? 'Mặt sau' : 'Mặt trước') : 'Chưa có vùng in hợp lệ'}</span>
                  {preview && <span>{preview.width} × {preview.height} px</span>}
                </div>
                {previewError && <p className="message error" role="alert">{previewError} Chỉnh trang lịch trong editor sản phẩm rồi mở lại Cá nhân hóa.</p>}
                {preview && <div className="customize-canvas checker" style={{aspectRatio: `${preview?.width ?? 1800} / ${preview?.height ?? 2400}`}}>
                  {artwork?.source === preview && <img className="base-artwork" src={artwork.url} alt="Toàn bộ lớp thiết kế" style={{left: 0, top: 0, width: '100%', height: '100%'}} />}
                  {slots.map((item, index) => (
                    <button disabled={busy}
                      type="button"
                      key={item.id}
                      className={`custom-slot ${item.type} ${item.id === slotId ? 'selected' : ''}`}
                      onClick={() => setSlotId(item.id)}
                      style={{
                        left: `${item.x * 100}%`,
                        top: `${item.y * 100}%`,
                        width: `${item.width * 100}%`,
                        height: `${item.height * 100}%`,
                        color: item.color,
                      }}
                    >
                      {item.type === 'image' ? <><Image size={24} /><small>{item.label}</small></> : <span>{item.label}</span>}
                      <i>{index + 1}</i>
                    </button>
                  ))}
                </div>}
                <p className="canvas-hint">Các khung đánh dấu chỉ hiển thị trong editor.</p>
              </div>

              <aside className="slot-props">
                <span className="eyebrow">Thuộc tính ô</span>
                {slot ? (
                  <>
                    <label className="field">Nhãn khách nhìn thấy
                      <input disabled={busy} value={slot.label} onChange={(event) => updateSlot({label: event.target.value})} />
                    </label>
                    <label className="checkbox-field">
                      <input disabled={busy} type="checkbox" checked={slot.required} onChange={(event) => updateSlot({required: event.target.checked})} />
                      Bắt buộc nhập
                    </label>
                    <div className="field-row">
                      {(['x', 'y', 'width', 'height'] as const).map((key, index) => (
                        <label className="field" key={key}>{['Vị trí X (%)', 'Vị trí Y (%)', 'Rộng (%)', 'Cao (%)'][index]}
                          <input disabled={busy}
                            type="number"
                            min={key === 'x' || key === 'y' ? 0 : 3}
                            max={100}
                            step={1}
                            value={Math.round(slot[key] * 100)}
                            onChange={(event) => updateSlot({[key]: Number(event.target.value) / 100})}
                          />
                        </label>
                      ))}
                    </div>
                    {slot.type === 'text' ? (
                      <>
                        <label className="field">Tối đa ký tự
                          <input disabled={busy} type="number" min={1} max={500} value={slot.maxLength ?? 24} onChange={(event) => updateSlot({maxLength: Number(event.target.value)})} />
                        </label>
                        <label className="field">Cỡ chữ (px trên artwork)
                          <input disabled={busy} type="number" min={6} max={240} value={slot.fontSize ?? 64} onChange={(event) => updateSlot({fontSize: Number(event.target.value)})} />
                        </label>
                        <label className="color-field">Màu chữ
                          <input disabled={busy} type="color" value={slot.color ?? '#252820'} onChange={(event) => updateSlot({color: event.target.value})} />
                        </label>
                      </>
                    ) : (
                      <label className="field">Cách ảnh vừa khung
                        <select disabled={busy} value={slot.fit ?? 'contain'} onChange={(event) => updateSlot({fit: event.target.value as CustomSlot['fit']})}>
                          <option value="contain">Giữ toàn ảnh</option>
                          <option value="cover">Lấp đầy, cắt giữa</option>
                        </select>
                      </label>
                    )}
                    <button disabled={busy} type="button" className="button danger-outline" onClick={() => removeSlot(slot)}><Trash2 size={15} />Xóa ô khỏi template</button>
                  </>
                ) : (
                  <p className="subtle">Chọn một ô trên canvas hoặc trong danh sách để chỉnh sửa.</p>
                )}
              </aside>
            </div>
          )}

          {published && (
            <div className="preview-link">
              <div className="grow">
                <strong>{published.mode === 'remote' ? 'Storefront đã phát hành' : 'Preview template đã lưu'}</strong>
                <p>{published.url}</p>
                <small>{published.notice ?? (published.mode === 'remote'
                  ? 'Liên kết HTTPS này dành cho khách hàng trên Shopify.'
                  : 'Liên kết preview chỉ hoạt động khi dịch vụ trên máy đang chạy.')}</small>
              </div>
              <button type="button" className="button" onClick={async () => {
                await navigator.clipboard.writeText(new URL(published.url, location.origin).href);
                studio.notify('Đã sao chép liên kết');
              }}><Copy size={15} />Sao chép</button>
              <a className="button primary" href={published.url} target="_blank" rel="noreferrer">{published.mode === 'remote' ? 'Mở storefront' : 'Mở preview'}<ExternalLink size={15} /></a>
            </div>
          )}
        </>
      )}
    </>
  );
}

// Slots share the customer's front print surface, or the sole back surface when no front exists.
function customizationArtwork(product: Product) {
  const catalog = product.catalog;
  const frontSurfaces = catalog?.typeSnapshot.surfaces.filter((item) => item.views.includes('front'));
  const selectedFront = frontSurfaces?.find((item) => item.id === catalog?.selectedSurfaceId);
  const calendar = catalog?.typeSnapshot.kind === 'calendar' || catalog?.typeSnapshot.templateKind === 'calendar';
  // An omitted page uses the same first-front fallback as the print renderer.
  // Explicit stale or back-only selections must still fail closed.
  if (calendar && (!frontSurfaces?.length || (catalog?.selectedSurfaceId !== undefined && !selectedFront))) throw new Error('Chọn trang lịch hợp lệ trước khi cá nhân hóa.');
  const slotSurface = selectedFront ?? frontSurfaces?.[0];
  const frontSurface = slotSurface ? resolvePrintSurface(catalog, 'front', slotSurface.id) : undefined;
  const surface = frontSurface ?? resolvePrintSurface(catalog, 'back');
  const view = frontSurface || !surface ? 'front' : 'back';
  const layout = surface ? catalog?.layouts.find((item) => item.surfaceId === surface.id) : undefined;
  const width = surface ? Math.max(1, Math.round(surface.widthMm * surface.dpi / 25.4)) : product.exportWidth ?? 1800;
  const height = surface ? Math.max(1, Math.round(surface.heightMm * surface.dpi / 25.4)) : product.exportHeight ?? 2400;
  const fallbackArtwork = view === 'back' ? product.backArtworkUrl : product.artworkUrl;
  const fallbackPlacement = view === 'back' ? product.backPlacement ?? product.placement : product.placement;
  const ownsFallback = !catalog || catalog.selectedSurfaceId === undefined || catalog.selectedSurfaceId === surface?.id;
  const fallback: Layer[] = ownsFallback && fallbackArtwork ? [{id: 'legacy-front', type: 'image', name: 'Thiết kế', visible: true, locked: false, src: fallbackArtwork, ...fallbackPlacement}] : [];
  const primary = layout ? (layout.layers?.length ? layersForColor(layout, catalog!.selectedColorId, catalog!.variants.find((variant) => variant.colorId === catalog!.selectedColorId && variant.sizeId === catalog!.selectedSizeId)?.colorHex || product.color) : layersFromLayout({...layout, artworkUrl: resolveLayoutArtwork(layout, catalog!.selectedColorId)})) : fallback;
  let layers = primary;
  const flat = !layout?.layers?.length;
  let imageFit: CompositeOptions['imageFit'] = flat ? 'contain' : 'fill';
  if (surface?.kind === 'wrap' && layout?.mode === 'opposed') {
    if (layout.secondaryArtworkUrl || flat) {
      const placement = constrainSurfacePlacement(layout.secondaryPlacement ?? {...layout.placement, x: layout.placement.x + .5}, surface);
      let secondaryId = 'customization-secondary';
      while (primary.some((layer) => layer.id === secondaryId)) secondaryId += '-copy';
      const src = layout.secondaryArtworkUrl || resolveLayoutArtwork(layout, catalog!.selectedColorId);
      if (src) layers = [...primary, {id: secondaryId, type: 'image', name: 'Thiết kế thứ hai', visible: true, locked: false, src, ...placement}];
      if (!flat) imageFit = {[secondaryId]: 'contain'};
    } else {
      layers = [...primary, ...[.5, -.5].flatMap((shift) => primary.map((layer) => ({...layer, id: `${layer.id}-${shift}`, x: layer.x + shift})))];
    }
  }
  return {layers, imageFit, width, height, view, zoneHeightMm: surface?.heightMm ?? height / 300 * 25.4};
}
