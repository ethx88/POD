import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calculator, Check, Minus, Percent } from 'lucide-react';
import type { CatalogVariant, ProductCatalog } from '../../shared/types';

interface CatalogVariantsProps {
  catalog: ProductCatalog;
  onChange: (catalog: ProductCatalog) => void;
}

type BulkMode = 'set' | 'add' | 'percent';

export function CatalogVariants({ catalog, onChange }: CatalogVariantsProps) {
  const [mode, setMode] = useState<BulkMode>('set');
  const [amount, setAmount] = useState('');
  const colors = catalog.typeSnapshot.colors;
  const sizes = catalog.typeSnapshot.sizes;
  const currency = catalog.typeSnapshot.currency || 'Chưa đặt tiền tệ';
  const enabledCount = catalog.variants.filter((variant) => variant.enabled).length;
  const bulkPlan = useMemo(() => planBulkPricing(catalog.variants, mode, amount), [catalog.variants, mode, amount]);
  const affectedCount = bulkPlan?.updates.size ?? 0;
  const previewRange = bulkPlan?.range ?? null;

  const updateVariant = useCallback((id: string, update: (variant: CatalogVariant) => CatalogVariant) => {
    onChange({ ...catalog, variants: catalog.variants.map((variant) => variant.id === id ? update(variant) : variant) });
  }, [catalog, onChange]);

  function applyBulk() {
    if (!bulkPlan || !bulkPlan.updates.size) return;
    onChange({
      ...catalog,
      variants: catalog.variants.map((variant, index) => variant.enabled && bulkPlan.updates.has(index)
        ? { ...variant, price: bulkPlan.updates.get(index)!, priceOverride: true }
        : variant),
    });
    setAmount('');
  }

  return (
    <div className="pod-variants-tab">
      <section className="pod-editor-card pod-variant-summary">
        <div>
          <span className="pod-kicker">Snapshot mẫu sản phẩm</span>
          <h2>{catalog.typeSnapshot.title}</h2>
          <p>Revision {catalog.typeRevision} đã được đóng băng cho sản phẩm này. Giá và tổ hợp tại đây không đổi khi catalog mẫu được cập nhật.</p>
        </div>
        <div className="pod-summary-metrics">
          <span><strong>{enabledCount}</strong> biến thể bật bán</span>
          <span><strong>{colors.length}</strong> màu</span>
          <span><strong>{sizes.length}</strong> {catalog.typeSnapshot.sizeLabel.toLowerCase()}</span>
        </div>
      </section>

      <section className="pod-editor-card pod-bulk-card">
        <div className="pod-section-heading">
          <div><span className="pod-kicker">Chỉnh hàng loạt</span><h3>Giá bán các biến thể đang bật</h3></div>
          <span className="pod-currency-badge">{currency}</span>
        </div>
        <div className="pod-bulk-controls">
          <div className="pod-bulk-modes" role="radiogroup" aria-label="Cách chỉnh giá">
            <button type="button" className={mode === 'set' ? 'active' : ''} onClick={() => setMode('set')}><Calculator size={14} />Đặt giá</button>
            <button type="button" className={mode === 'add' ? 'active' : ''} onClick={() => setMode('add')}><Minus size={14} />Cộng tiền</button>
            <button type="button" className={mode === 'percent' ? 'active' : ''} onClick={() => setMode('percent')}><Percent size={14} />Tăng %</button>
          </div>
          <label className="pod-inline-number">
            <span>{mode === 'percent' ? 'Phần trăm' : `Số tiền (${currency})`}</span>
            <input type="number" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" />
          </label>
          <button type="button" className="button primary" disabled={!affectedCount} onClick={applyBulk}>Áp dụng {bulkPlan ? affectedCount : enabledCount} biến thể</button>
        </div>
        <p className="pod-bulk-preview">
          {bulkPlan && !affectedCount ? 'Không có thay đổi giá sau khi tính.' : previewRange ? <>Xem trước: <strong>{formatMoney(previewRange[0], currency)} - {formatMoney(previewRange[1], currency)}</strong></> : 'Nhập giá trị để xem khoảng giá sau khi áp dụng.'}
        </p>
      </section>

      <section className="pod-editor-card pod-matrix-card">
        <div className="pod-section-heading">
          <div><span className="pod-kicker">Ma trận bán hàng</span><h3>Màu, kích cỡ và giá</h3></div>
          <p>Bỏ chọn tổ hợp không bán. SKU và ID được giữ nguyên.</p>
        </div>
        <div className="pod-variant-matrix-wrap">
          <table className="pod-variant-matrix">
            <thead>
              <tr>
                <th>{catalog.typeSnapshot.sizeLabel}</th>
                {colors.map((color) => <th key={color.id}><span className="pod-matrix-color"><i style={{ background: color.hex }} />{color.name}</span></th>)}
              </tr>
            </thead>
            <tbody>
              {sizes.map((size) => (
                <tr key={size.id}>
                  <th><strong>{size.name}</strong><small>Gốc {formatMoney(size.price, currency)}</small></th>
                  {colors.map((color) => {
                    const variant = catalog.variants.find((item) => item.colorId === color.id && item.sizeId === size.id);
                    if (!variant) return <td key={color.id}><span className="pod-invalid-combo">Không có</span></td>;
                    return <VariantCell key={color.id} variant={variant} currency={currency} onUpdate={updateVariant} />;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// Memoised so editing one price never rerenders the whole matrix; the input keeps its raw string while typing.
const VariantCell = memo(function VariantCell({ variant, currency, onUpdate }: {
  variant: CatalogVariant;
  currency: string;
  onUpdate: (id: string, update: (variant: CatalogVariant) => CatalogVariant) => void;
}) {
  const [raw, setRaw] = useState(() => String(variant.price));
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setRaw(String(variant.price)); }, [variant.price]);
  const belowCost = variant.cost !== null && variant.price < variant.cost;
  function commit(next: string) {
    editing.current = false;
    const price = Number(next);
    if (next.trim() === '' || !Number.isFinite(price)) { setRaw(String(variant.price)); return; }
    const bounded = roundMoney(Math.max(0, price));
    if (!Number.isFinite(bounded)) { setRaw(String(variant.price)); return; }
    setRaw(String(bounded));
    if (bounded !== variant.price) onUpdate(variant.id, (current) => ({ ...current, price: bounded, priceOverride: true }));
  }
  return (
    <td className={!variant.enabled ? 'is-disabled' : ''}>
      <label className="pod-combo-toggle">
        <input type="checkbox" checked={variant.enabled} onChange={(event) => onUpdate(variant.id, (current) => ({ ...current, enabled: event.target.checked }))} />
        <span><Check size={12} /></span>
        <em>{variant.enabled ? 'Đang bán' : 'Đã tắt'}</em>
      </label>
      <label className="pod-cell-price">
        <span>Giá</span>
        <input type="number" min="0" step="0.01" disabled={!variant.enabled} value={raw}
          onFocus={() => { editing.current = true; }}
          onChange={(event) => { editing.current = true; setRaw(event.target.value); }}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }} />
      </label>
      <small className={belowCost ? 'pod-cost-warning' : ''}>
        {variant.cost === null ? 'Cost chưa biết' : `Cost ${formatMoney(variant.cost, currency)}${belowCost ? ' · Giá thấp hơn cost' : ''}`}
      </small>
    </td>
  );
});

// Preview and Apply share row indices from the same immutable variants array.
// A relative change that
// doesn't change a price must not turn an inherited price into an override.
// Explicitly setting a price still records that choice for every enabled row.
function planBulkPricing(variants: CatalogVariant[], mode: BulkMode, rawAmount: string) {
  const amount = Number(rawAmount);
  if (!rawAmount.trim() || !Number.isFinite(amount)) return null;
  const updates = new Map<number, number>();
  let min = Infinity, max = -Infinity, count = 0;
  for (let index = 0; index < variants.length; index++) {
    const variant = variants[index];
    if (!variant.enabled) continue;
    const price = bulkPrice(variant.price, mode, amount);
    if (!Number.isFinite(price)) return null;
    count++;
    min = Math.min(min, price);
    max = Math.max(max, price);
    if (mode === 'set' || price !== variant.price) updates.set(index, price);
  }
  return count ? {range: [min, max] as const, updates} : null;
}

function bulkPrice(price: number, mode: BulkMode, amount: number) {
  if (mode === 'set') return roundMoney(Math.max(0, amount));
  // Zero delta is identity, including existing valid prices with sub-cent precision.
  if (amount === 0) return price;
  if (mode === 'add') return roundMoney(Math.max(0, price + amount));
  return roundMoney(Math.max(0, price * (1 + amount / 100)));
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function formatMoney(value: number, currency: string) {
  if (!currency || currency === 'Chưa đặt tiền tệ') return `${value.toFixed(2)} (chưa có tiền tệ)`;
  try {
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}
