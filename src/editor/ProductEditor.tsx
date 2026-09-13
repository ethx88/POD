import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Copy, Crosshair, Download, Redo2, RotateCw, Save, Trash2, Undo2, Upload } from 'lucide-react';
import type { Design, Placement, Product, ProductKind } from '../../shared/types';
import { PRODUCT_LABELS } from '../../shared/types';
import { Segmented } from '../components/ui';
import { centerPlacement, constrainPlacement, drawFlatArtwork, fitArtworkPlacement, getExportPlan } from './geometry.mjs';
import { ProductPreview } from './ProductPreview';
import './editor.css';

export interface ProductEditorProps {
  product: Product;
  designs: Design[];
  onBack: () => void;
  onSave: (product: Product) => void | Promise<void>;
  onExport: (blob: Blob, name: string) => void | Promise<void>;
  onNotify: (message: string, options?: { error?: boolean }) => void;
  onDuplicate: (product: Product) => void | Promise<void>;
  onDelete: (product: Product) => void;
}

type PrintSide = 'front' | 'back';
type Interaction = {
  mode: 'drag' | 'resize' | 'rotate';
  startX: number;
  startY: number;
  placement: Placement;
};

const PRODUCT_KINDS = Object.keys(PRODUCT_LABELS) as ProductKind[];

export function ProductEditor({ product, designs, onBack, onSave, onExport, onNotify, onDuplicate, onDelete }: ProductEditorProps) {
  const [draft, setDraft] = useState(() => sanitizeProduct(product));
  const [past, setPast] = useState<Product[]>([]);
  const [future, setFuture] = useState<Product[]>([]);
  const [side, setSide] = useState<PrintSide>('front');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const interactionRef = useRef<Interaction | null>(null);

  useEffect(() => {
    setDraft(sanitizeProduct(product));
    setPast([]);
    setFuture([]);
  }, [product.id]);

  const placement = side === 'front' ? draft.placement : (draft.backPlacement ?? draft.placement);
  const artworkUrl = side === 'front' ? draft.artworkUrl : (draft.backArtworkUrl ?? '');
  const selectedDesignId = side === 'front' ? draft.designId : undefined;

  const artworkStyle = useMemo(() => ({
    left: `${(placement.x + placement.width / 2) * 100}%`,
    top: `${(placement.y + placement.height / 2) * 100}%`,
    width: `${placement.width * 100}%`,
    height: `${placement.height * 100}%`,
    transform: `translate(-50%, -50%) rotate(${placement.rotation}deg)`,
  }), [placement]);

  function pushHistory() {
    setPast((items) => [...items.slice(-39), draft]);
    setFuture([]);
  }

  function commit(next: Product) {
    pushHistory();
    setDraft(sanitizeProduct(next));
  }

  function updatePlacement(next: Placement, withHistory = true) {
    const constrained = constrainPlacement(next, (draft.exportWidth ?? 1800) / (draft.exportHeight ?? 2400));
    const update = side === 'front'
      ? { ...draft, placement: constrained }
      : { ...draft, backPlacement: constrained };
    if (withHistory) commit(update);
    else setDraft(update);
  }

  async function updateArtwork(url: string, designId?: string) {
    try {
      const image = await loadImage(url);
      const fitted = fitArtworkPlacement(image.naturalWidth, image.naturalHeight, draft.exportWidth ?? 1800, draft.exportHeight ?? 2400, placement.rotation);
      if (side === 'front') commit({ ...draft, artworkUrl: url, designId, placement: fitted });
      else commit({ ...draft, backArtworkUrl: url, backPlacement: fitted });
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể đọc artwork.', { error: true });
    }
  }

  async function uploadArtwork(file: File) {
    setStatus('Đang tải artwork vào thư viện…');
    try {
      const dataUrl = await readFileDataUrl(file);
      const asset = await postJson<{ id: string; url: string; name: string }>('/api/assets', { name: file.name, dataUrl });
      const design: Design = {
        id: crypto.randomUUID(),
        title: file.name.replace(/\.[^.]+$/, ''),
        imageUrl: asset.url,
        createdAt: new Date().toISOString(),
        tags: [],
        source: 'upload',
        version: 1,
      };
      await postJson('/api/records/designs', design);
      await updateArtwork(asset.url, design.id);
      setStatus('Đã thêm artwork vào thư viện.');
    } catch (error) {
      setStatus('');
      onNotify(error instanceof Error ? error.message : 'Không thể tải artwork.', { error: true });
    }
  }

  function undo() {
    const previous = past.at(-1);
    if (!previous) return;
    setPast((items) => items.slice(0, -1));
    setFuture((items) => [draft, ...items].slice(0, 40));
    setDraft(previous);
  }

  function redo() {
    const next = future[0];
    if (!next) return;
    setPast((items) => [...items, draft].slice(-40));
    setFuture((items) => items.slice(1));
    setDraft(next);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function beginInteraction(event: React.PointerEvent, mode: Interaction['mode']) {
    if (!stageRef.current || !artworkUrl) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = stageRef.current.getBoundingClientRect();
    pushHistory();
    interactionRef.current = {
      mode,
      startX: (event.clientX - bounds.left) / bounds.width,
      startY: (event.clientY - bounds.top) / bounds.height,
      placement,
    };
  }

  function moveInteraction(event: React.PointerEvent) {
    const interaction = interactionRef.current;
    const stage = stageRef.current;
    if (!interaction || !stage) return;
    const bounds = stage.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const dx = x - interaction.startX;
    const dy = y - interaction.startY;
    if (interaction.mode === 'drag') {
      updatePlacement({ ...interaction.placement, x: interaction.placement.x + dx, y: interaction.placement.y + dy }, false);
    } else if (interaction.mode === 'resize') {
      updatePlacement({
        ...interaction.placement,
        width: interaction.placement.width + dx * 2,
        height: interaction.placement.height + dy * 2,
        x: interaction.placement.x - dx,
        y: interaction.placement.y - dy,
      }, false);
    } else {
      const centerX = bounds.left + (interaction.placement.x + interaction.placement.width / 2) * bounds.width;
      const centerY = bounds.top + (interaction.placement.y + interaction.placement.height / 2) * bounds.height;
      const startAngle = Math.atan2(
        bounds.top + interaction.startY * bounds.height - centerY,
        bounds.left + interaction.startX * bounds.width - centerX,
      );
      const angle = Math.atan2(event.clientY - centerY, event.clientX - centerX);
      updatePlacement({ ...interaction.placement, rotation: interaction.placement.rotation + ((angle - startAngle) * 180) / Math.PI }, false);
    }
  }

  async function handleExport() {
    if (!artworkUrl) {
      onNotify('Hãy chọn artwork trước khi xuất.', { error: true });
      return;
    }
    setBusy(true);
    setStatus('Đang tạo PNG…');
    try {
      const blob = await exportArtwork(
        artworkUrl,
        placement,
        draft.exportWidth ?? 1800,
        draft.exportHeight ?? 2400,
      );
      await onExport(blob, `${safeFileName(draft.title)}-${side}.png`);
      setStatus(`Đã xuất PNG ${draft.exportWidth ?? 1800} × ${draft.exportHeight ?? 2400}px.`);
    } catch (error) {
      setStatus('');
      onNotify(error instanceof Error ? error.message : 'Không thể xuất artwork.', { error: true });
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    setBusy(true);
    try {
      await onSave(draft);
      setStatus('');
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể lưu sản phẩm.', { error: true });
    } finally {
      setBusy(false);
    }
  }

  async function handleDuplicate() {
    setBusy(true);
    try {
      await onDuplicate({
        ...draft,
        id: crypto.randomUUID(),
        title: `${draft.title} (bản sao)`,
        status: 'draft',
        createdAt: new Date().toISOString(),
        slots: draft.slots?.map((slot) => ({ ...slot, id: crypto.randomUUID() })) ?? [],
      });
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể nhân bản sản phẩm.', { error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pod-editor-shell">
      <header className="pod-editor-toolbar">
        <button type="button" className="icon-button" aria-label="Quay lại danh sách sản phẩm" title="Quay lại" onClick={onBack}><ArrowLeft size={16} /></button>
        <input
          className="pod-title-input"
          aria-label="Tên sản phẩm"
          value={draft.title}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
        />
        <span className="spacer" />
        <div className="pod-history">
          <button type="button" onClick={undo} disabled={!past.length} title="Hoàn tác (⌘Z)" aria-label="Hoàn tác"><Undo2 size={15} /></button>
          <button type="button" onClick={redo} disabled={!future.length} title="Làm lại (⇧⌘Z)" aria-label="Làm lại"><Redo2 size={15} /></button>
        </div>
        <button type="button" className="button" disabled={busy} onClick={handleExport}><Download size={15} />Xuất PNG</button>
        <button type="button" className="button primary" disabled={busy} onClick={handleSave}><Save size={15} />Lưu sản phẩm</button>
      </header>

      <div className="pod-editor-grid">
        <aside className="pod-editor-panel pod-editor-assets">
          <div className="pod-panel-heading">
            <span>Design</span><small>{designs.length} mục</small>
          </div>
          <label className="pod-upload-button">
            <Upload size={15} />Tải artwork lên
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void uploadArtwork(file);
              event.currentTarget.value = '';
            }} />
          </label>
          <div className="pod-design-list">
            {designs.map((design) => (
              <button
                type="button"
                key={design.id}
                className={`pod-design-card ${selectedDesignId === design.id ? 'is-selected' : ''}`}
                onClick={() => { void updateArtwork(design.imageUrl, design.id); }}
              >
                <span className="pod-design-thumb"><img src={design.imageUrl} alt="" /></span>
                <span>{design.title}</span>
              </button>
            ))}
            {!designs.length && <p className="pod-empty-copy">Tải PNG nền trong suốt để bắt đầu.</p>}
          </div>
        </aside>

        <main className="pod-editor-workspace">
          {draft.kind !== 'poster' && (
            <div className="pod-view-switch">
              <Segmented<PrintSide>
                ariaLabel="Mặt sản phẩm"
                value={side}
                onChange={setSide}
                options={[{ id: 'front', label: 'Mặt trước' }, { id: 'back', label: 'Mặt sau' }]}
              />
            </div>
          )}
          <div className="pod-workspace-scenes">
            <div className="pod-flat-scene">
              <div className="pod-scene-label"><span>Mặt in phẳng</span><small>Kéo, đổi cỡ hoặc xoay</small></div>
              <div
                ref={stageRef}
                className={`pod-print-stage pod-print-stage-${draft.kind}`}
                style={{ aspectRatio: `${draft.exportWidth ?? 1800} / ${draft.exportHeight ?? 2400}` }}
                onPointerMove={moveInteraction}
                onPointerUp={() => { interactionRef.current = null; }}
                onPointerCancel={() => { interactionRef.current = null; }}
              >
                <div className="pod-safe-area" />
                {artworkUrl ? (
                  <div className="pod-artwork-box" style={artworkStyle} onPointerDown={(event) => beginInteraction(event, 'drag')}>
                    <img src={artworkUrl} alt="Artwork đang chỉnh" draggable={false} />
                    <button type="button" className="pod-transform-handle pod-resize-handle" aria-label="Đổi cỡ artwork" onPointerDown={(event) => { event.stopPropagation(); beginInteraction(event, 'resize'); }} />
                    <button type="button" className="pod-transform-handle pod-rotate-handle" aria-label="Xoay artwork" onPointerDown={(event) => { event.stopPropagation(); beginInteraction(event, 'rotate'); }}><RotateCw size={12} /></button>
                  </div>
                ) : <div className="pod-stage-empty"><Upload size={22} /><span>Chọn hoặc tải artwork</span></div>}
              </div>
            </div>
            <div className="pod-preview-scene">
              <div className="pod-scene-label"><span>Preview 2D</span><small>{draft.kind === 'poster' ? 'Cùng placement' : 'Bám nếp và ánh sáng bề mặt'}</small></div>
              <ProductPreview
                kind={draft.kind}
                color={draft.color}
                mockupBackgroundColor={draft.mockupBackgroundColor}
                artworkUrl={artworkUrl}
                placement={placement}
                view={side}
                exportWidth={draft.exportWidth}
                exportHeight={draft.exportHeight}
                width={430}
                height={470}
              />
            </div>
          </div>
        </main>

        <aside className="pod-editor-panel pod-editor-controls-panel">
          <div className="pod-panel-heading"><span>Thuộc tính</span></div>
          <div className="pod-editor-controls">
            <label className="pod-field">Sản phẩm
              <select value={draft.kind} onChange={(event) => {
                const kind = event.target.value as ProductKind;
                commit({ ...draft, kind, backArtworkUrl: kind === 'poster' ? undefined : draft.backArtworkUrl });
                if (kind === 'poster') setSide('front');
              }}>
                {PRODUCT_KINDS.map((kind) => <option key={kind} value={kind}>{PRODUCT_LABELS[kind]}</option>)}
              </select>
            </label>
            <label className="pod-field">Màu sản phẩm
              <span className="pod-color-field"><input type="color" aria-label="Màu sản phẩm" value={normalizeHex(draft.color)} onChange={(event) => commit({ ...draft, color: event.target.value })} /><span>{draft.color}</span></span>
            </label>
            <label className="pod-field">Màu nền mockup
              <span className="pod-color-field"><input type="color" aria-label="Màu nền mockup" value={normalizeHex(draft.mockupBackgroundColor ?? '#e8e6e2')} onChange={(event) => commit({ ...draft, mockupBackgroundColor: event.target.value })} /><span>{draft.mockupBackgroundColor ?? '#e8e6e2'}</span></span>
            </label>

            <div className="pod-control-section">
              <div className="pod-control-title">
                <span>Vị trí artwork</span>
                <button type="button" onClick={() => updatePlacement(centerPlacement(placement, (draft.exportWidth ?? 1800) / (draft.exportHeight ?? 2400)))}><Crosshair size={14} />Căn giữa</button>
              </div>
              <div className="pod-number-grid">
                <NumberField label="X (%)" value={placement.x * 100} onChange={(value) => updatePlacement({ ...placement, x: value / 100 })} />
                <NumberField label="Y (%)" value={placement.y * 100} onChange={(value) => updatePlacement({ ...placement, y: value / 100 })} />
                <NumberField label="Rộng (%)" value={placement.width * 100} min={2} onChange={(value) => updatePlacement({ ...placement, width: value / 100 })} />
                <NumberField label="Cao (%)" value={placement.height * 100} min={2} onChange={(value) => updatePlacement({ ...placement, height: value / 100 })} />
              </div>
              <label className="pod-field">Góc xoay
                <div className="pod-range-row">
                  <input type="range" min="-180" max="180" value={placement.rotation} onChange={(event) => updatePlacement({ ...placement, rotation: Number(event.target.value) })} />
                  <output>{Math.round(placement.rotation)}°</output>
                </div>
              </label>
            </div>

            <details className="pod-product-details">
              <summary>Thông tin bán hàng</summary>
              <label className="pod-field">Giá
                <input type="number" min="0" step="0.01" value={draft.price} onChange={(event) => setDraft({ ...draft, price: Math.max(0, Number(event.target.value)) })} />
              </label>
              <label className="pod-field">Trạng thái
                <select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as Product['status'] })}>
                  <option value="draft">Nháp</option>
                  <option value="ready">Sẵn sàng</option>
                  <option value="synced">Đã đồng bộ</option>
                </select>
              </label>
              <label className="pod-field">Mô tả
                <textarea rows={3} value={draft.description ?? ''} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
              </label>
              <label className="pod-field">Tags
                <input type="text" value={(draft.tags ?? []).join(', ')} onChange={(event) => setDraft({ ...draft, tags: splitList(event.target.value) })} placeholder="summer, minimal" />
              </label>
              <label className="pod-field">Kích cỡ
                <input type="text" value={(draft.sizes ?? []).join(', ')} onChange={(event) => setDraft({ ...draft, sizes: splitList(event.target.value) })} placeholder="S, M, L, XL" />
              </label>
            </details>

            <div className="pod-control-section">
              <div className="pod-control-title"><span>File artwork</span></div>
              <div className="pod-number-grid">
                <NumberField label="Rộng (px)" value={draft.exportWidth ?? 1800} min={1} step={100} onChange={(value) => commit({ ...draft, exportWidth: Math.max(1, Math.round(value)) })} />
                <NumberField label="Cao (px)" value={draft.exportHeight ?? 2400} min={1} step={100} onChange={(value) => commit({ ...draft, exportHeight: Math.max(1, Math.round(value)) })} />
              </div>
              <p className="pod-helper-copy">PNG phẳng giữ nền trong suốt, không chứa ánh sáng hay thớ vải của preview.</p>
            </div>

            {status && <p className="pod-editor-status" role="status">{status}</p>}

            <div className="pod-danger-row">
              <button type="button" className="button" disabled={busy} onClick={handleDuplicate}><Copy size={15} />Nhân bản</button>
              <button type="button" className="button danger-outline" onClick={() => onDelete(product)}><Trash2 size={15} />Xóa sản phẩm</button>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

function NumberField({ label, value, min, step = 1, onChange }: { label: string; value: number; min?: number; step?: number; onChange: (value: number) => void }) {
  return <label className="pod-number-field">{label}<input type="number" value={Math.round(value * 100) / 100} min={min} step={step} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function sanitizeProduct(product: Product): Product {
  const aspect = (product.exportWidth ?? 1800) / (product.exportHeight ?? 2400);
  return {
    ...product,
    mockupBackgroundColor: normalizeHex(product.mockupBackgroundColor ?? '#e8e6e2'),
    placement: constrainPlacement(product.placement, aspect),
    backPlacement: product.backPlacement ? constrainPlacement(product.backPlacement, aspect) : undefined,
  };
}

async function exportArtwork(url: string, placement: Placement, width: number, height: number) {
  const plan = getExportPlan(placement, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = plan.outputWidth;
  canvas.height = plan.outputHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Trình duyệt không hỗ trợ xuất canvas.');
  const image = await loadImage(url);
  drawFlatArtwork(context, image, placement, width, height);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Không thể tạo PNG.')), 'image/png'));
}

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Không thể đọc artwork để xuất.'));
    image.src = url;
  });
}

function safeFileName(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artwork';
}

function normalizeHex(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : '#d7c8ad';
}

function splitList(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function readFileDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Không thể đọc file đã chọn.'));
    reader.readAsDataURL(file);
  });
}

async function postJson<T = unknown>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || `Yêu cầu thất bại (${response.status}).`);
  return result;
}
