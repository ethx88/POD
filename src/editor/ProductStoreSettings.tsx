import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, Store as StoreIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Product } from '../../shared/types';
import { useStudio } from '../studio';
import { RichTextEditor } from './RichTextEditor';
import { escapeToHtml, htmlToPlainText } from '../../shared/html.mjs';

type StoreOverride = NonNullable<Product['storeOverrides']>[string];

export function ProductStoreSettings({ product, onChange }: { product: Product; onChange: (next: Product) => void }) {
  const { state } = useStudio();
  const stores = state.stores;
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const store = stores.find(item => item.id === storeId) ?? stores[0];
  const selectedStoreId = store?.id ?? '';
  const rawOverride = selectedStoreId ? product.storeOverrides?.[selectedStoreId] : undefined;
  const isRecord = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const overrideNeedsRepair = rawOverride !== undefined && (!isRecord(rawOverride)
    || typeof rawOverride?.currency !== 'string'
    || !isRecord(rawOverride.prices)
    || [rawOverride.title, rawOverride.description, rawOverride.descriptionHtml].some(value => value != null && typeof value !== 'string'));
  const override = overrideNeedsRepair ? undefined : rawOverride;
  const baseCurrency = product.catalog?.typeSnapshot.currency || 'USD';
  const enabledVariants = product.catalog?.variants.filter(variant => variant.enabled) ?? [];
  const summary = state.listingSummaries?.find(item => item.productId === product.id && item.storeId === selectedStoreId);
  const missingForeignPrices = override && override.currency !== baseCurrency
    ? enabledVariants.filter(variant => !Object.hasOwn(override.prices, variant.id)).length
    : 0;

  useEffect(() => {
    if (!storeId && stores[0]) setStoreId(stores[0].id);
    else if (storeId && !stores.some(item => item.id === storeId)) setStoreId(stores[0]?.id ?? '');
  }, [storeId, stores]);

  const statusLabel = useMemo(() => {
    if (!summary) return 'Chưa đồng bộ';
    if (summary.status === 'syncing') return 'Đang đồng bộ';
    if (summary.status === 'error') return 'Cần kiểm tra';
    if (summary.status === 'synced') return 'Đã đồng bộ';
    return summary.status;
  }, [summary]);

  function replaceOverride(next?: StoreOverride) {
    if (!selectedStoreId) return;
    const storeOverrides = { ...(product.storeOverrides || {}) };
    if (next) storeOverrides[selectedStoreId] = next;
    else delete storeOverrides[selectedStoreId];
    onChange({ ...product, storeOverrides });
  }

  function updateOverride(update: Partial<StoreOverride>) {
    if (!override) return;
    replaceOverride({ ...override, ...update });
  }

  function updatePrice(variantId: string, rawValue: string) {
    if (!override) return;
    const prices = { ...override.prices };
    if (rawValue === '') delete prices[variantId];
    else {
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0) return;
      const price = Number(value.toFixed(2));
      if (['ready', 'synced'].includes(product.status) && price <= 0) return;
      prices[variantId] = price;
    }
    updateOverride({ prices });
  }

  const orphanStoreIds = isRecord(product.storeOverrides) ? Object.keys(product.storeOverrides!).filter(id => !stores.some(item => item.id === id)) : [];
  const orphanControls = orphanStoreIds.length > 0 && <div style={styles.warning} role="alert">
    <div><strong>Cấu hình của cửa hàng không còn tồn tại</strong><p>Chọn xóa từng cấu hình để sửa trước khi lưu. Các cửa hàng khác, ảnh và lịch sử được giữ nguyên.</p>
      {orphanStoreIds.map(id => <div key={id}><span>{id}</span> <button type="button" aria-label={`Xóa cấu hình cửa hàng không còn tồn tại ${id}`} onClick={() => {
        const storeOverrides = {...product.storeOverrides};
        delete storeOverrides[id];
        onChange({...product, storeOverrides});
      }}>Xóa cấu hình này</button></div>)}
    </div>
  </div>;

  if (!stores.length) {
    return (
      <section className="pod-editor-card" style={styles.card}>
        <div style={styles.emptyIcon}><StoreIcon size={24} /></div>
        {orphanControls}
        <h3>Chưa có cửa hàng</h3>
        <p style={styles.muted}>Kết nối một cửa hàng để cấu hình nội dung và giá riêng.</p>
      </section>
    );
  }

  return (
    <section className="pod-editor-card" style={styles.card}>
      <div className="pod-section-heading">
        <div><span className="pod-kicker">Cửa hàng và listing</span><h3>Cấu hình theo cửa hàng</h3></div>
        <span style={styles.status}>{statusLabel}</span>
      </div>

      {orphanControls}

      <label className="pod-field">
        Cửa hàng
        <select value={selectedStoreId} onChange={event => setStoreId(event.target.value)}>
          {stores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>

      <label style={styles.toggle}>
        <input
          type="checkbox"
          checked={rawOverride !== undefined}
          onChange={event => replaceOverride(event.target.checked ? { currency: baseCurrency, prices: {} } : undefined)}
        />
        <span><strong>Dùng nội dung và giá riêng</strong><small>Tắt để cửa hàng kế thừa dữ liệu gốc của Product.</small></span>
      </label>

      {overrideNeedsRepair && <p style={styles.warning} role="alert">Cấu hình cửa hàng đã lưu cần sửa. Tắt nội dung và giá riêng của cửa hàng này, rồi bật lại để cấu hình rõ ràng. Dữ liệu chỉ thay đổi khi bạn chọn sửa và lưu; ảnh và lịch sử được giữ nguyên.</p>}

      {override && <>
        <label className="pod-field">
          Tên sản phẩm riêng
          <input
            value={override.title ?? ''}
            placeholder={product.title}
            onChange={event => {
              const title = event.target.value;
              const next = { ...override };
              if (title) next.title = title;
              else delete next.title;
              replaceOverride(next);
            }}
          />
        </label>
        <div className="pod-field">
          <span>Mô tả riêng</span>
          <RichTextEditor
            value={override.descriptionHtml ?? escapeToHtml(override.description ?? '')}
            onChange={(html, plainText) => updateOverride({ descriptionHtml: html, description: plainText })}
          />
          <button type="button" onClick={() => {const next = {...override}; delete next.description; delete next.descriptionHtml; replaceOverride(next);}}>Kế thừa mô tả gốc</button>
          <small style={styles.hint}>{override.descriptionHtml != null || override.description != null ? `${htmlToPlainText(override.descriptionHtml ?? escapeToHtml(override.description ?? '')).length} ký tự; để trống sẽ lưu mô tả trống. Chọn Kế thừa mô tả gốc để dùng mô tả Product.` : 'Đang kế thừa mô tả gốc.'}</small>
        </div>
        <label className="pod-field">
          Tiền tệ
          <input
            value={override.currency}
            maxLength={3}
            aria-label="Mã tiền tệ cửa hàng"
            onChange={event => {
              const currency = event.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
              updateOverride({ currency, ...(currency !== override.currency ? { prices: {} } : {}) });
            }}
          />
        </label>

        {override.currency !== baseCurrency && <div style={styles.warning} role="status">
          <CircleAlert size={16} />
          <span>Không có quy đổi tỷ giá tự động. Hãy nhập giá {override.currency || 'mới'} cho mọi biến thể đang bật.{missingForeignPrices ? ` Còn thiếu ${missingForeignPrices} giá.` : ''}</span>
        </div>}

        {product.catalog ? <div style={styles.prices}>
          <div style={styles.priceHeading}><strong>Giá theo biến thể</strong><small>{override.currency === baseCurrency ? `Để trống để kế thừa giá ${baseCurrency}.` : 'Bắt buộc đủ giá khi dùng tiền tệ khác.'}</small></div>
          {enabledVariants.map(variant => (
            <label className="pod-field" key={variant.id} style={styles.priceRow}>
              <span>{variant.colorName} · {variant.sizeName}</span>
              <input
                type="number"
                min={['ready', 'synced'].includes(product.status) ? '0.01' : '0'}
                step="0.01"
                value={override.prices[variant.id] ?? ''}
                placeholder={`${variant.price.toFixed(2)} ${baseCurrency}`}
                onChange={event => updatePrice(variant.id, event.target.value)}
              />
            </label>
          ))}
        </div> : <p style={styles.muted}>Sản phẩm legacy chưa có variant ID để đặt giá riêng theo biến thể.</p>}
      </>}
    </section>
  );
}

const styles: Record<string, CSSProperties> = {
  card: { display: 'flex', flexDirection: 'column', gap: 14, padding: 17 },
  emptyIcon: { display: 'grid', placeItems: 'center', width: 46, height: 46, borderRadius: '50%', background: 'var(--accent-soft)', color: 'var(--accent-deep)' },
  muted: { margin: 0, color: 'var(--muted)', fontSize: 11, lineHeight: 1.6 },
  status: { padding: '5px 8px', borderRadius: 999, background: 'var(--accent-soft)', color: 'var(--accent-deep)', fontSize: 10, fontWeight: 700 },
  toggle: { display: 'flex', alignItems: 'flex-start', gap: 9, padding: 11, border: '1px solid var(--line)', borderRadius: 8, fontSize: 11 },
  warning: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: 11, borderRadius: 8, background: '#f7eecb', color: '#6d5520', fontSize: 11, lineHeight: 1.5 },
  prices: { display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 4 },
  priceHeading: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--muted)' },
  priceRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 140px', alignItems: 'center' },
  hint: { fontSize: 10, fontWeight: 400, color: 'var(--muted-3)' },
};
