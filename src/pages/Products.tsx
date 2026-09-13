import {useState} from 'react';
import {Copy, ExternalLink, Plus, Shirt, Trash2} from 'lucide-react';
import type {Product} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {copyName, dateLabel, deleteRecord, newId, saveRecord} from '../lib/api';
import {Chips, Empty, IconButton, Modal, PageHeader, StatusPill, TableWrap, ViewToggle} from '../components/ui';
import type {StatusTone} from '../components/ui';
import {ProductPreview} from '../editor/ProductPreview';
import {byNewest, matches, now, useStudio} from '../studio';

const KINDS = Object.keys(PRODUCT_LABELS) as Product['kind'][];
const STATUS_LABEL: Record<Product['status'], string> = {draft: 'Nháp', ready: 'Sẵn sàng', synced: 'Đã đồng bộ'};
const STATUS_TONE: Record<Product['status'], StatusTone> = {draft: 'draft', ready: 'ready', synced: 'synced'};

export const blankColor = (kind: Product['kind']) =>
  kind === 'hoodie' ? '#7f8574' : kind === 'tote' ? '#c9b68e' : kind === 'mug' ? '#f7f5ef' : kind === 'poster' ? '#f4efe4' : '#e3ded0';

export function ProductsPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [filter, setFilter] = useState('all');
  const [creating, setCreating] = useState(false);

  const all = byNewest(state.products);
  const counts = {
    all: all.length,
    draft: all.filter((item) => item.status === 'draft').length,
    ready: all.filter((item) => item.status === 'ready').length,
    synced: all.filter((item) => item.status === 'synced').length,
  };
  const products = all
    .filter((product) => filter === 'all' || product.status === filter)
    .filter((product) => matches(search, product.title, product.tags, PRODUCT_LABELS[product.kind]));

  const approved = (id: string) => state.mockups.filter((mockup) => mockup.productId === id && (mockup.status === 'approved' || mockup.status === 'ready')).length;

  async function changeStatus(product: Product, status: Product['status']) {
    try {
      await saveRecord('products', {...product, status});
      await studio.refresh();
      studio.notify(`Đã chuyển “${product.title}” sang ${STATUS_LABEL[status]}`);
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  async function duplicate(product: Product) {
    try {
      await saveRecord('products', {
        ...product,
        id: newId(),
        title: copyName(product.title),
        status: 'draft',
        createdAt: now(),
        slots: product.slots?.map((slot) => ({...slot, id: newId()})) ?? [],
      });
      await studio.refresh();
      studio.notify('Đã nhân bản sản phẩm');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  function remove(product: Product) {
    studio.ask({
      title: 'Xóa sản phẩm?',
      description: `“${product.title}” và các mockup đã lưu của nó sẽ bị xóa khỏi studio. Sản phẩm đã đồng bộ trên Shopify không bị ảnh hưởng.`,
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
        title="Sản phẩm"
        description="Đổi trạng thái ngay trên card. Chỉ sản phẩm Sẵn sàng và có mockup đã duyệt mới đồng bộ được."
        actions={<button type="button" className="button primary" onClick={() => setCreating(true)}><Plus size={16} />Tạo sản phẩm</button>}
      />
      <div className="chip-row">
        <Chips
          value={filter}
          onChange={setFilter}
          options={[
            {id: 'all', label: 'Tất cả', count: counts.all},
            {id: 'draft', label: 'Nháp', count: counts.draft},
            {id: 'ready', label: 'Sẵn sàng', count: counts.ready},
            {id: 'synced', label: 'Đã đồng bộ', count: counts.synced},
          ]}
        />
        <span className="spacer" />
        <ViewToggle value={studio.view} onChange={studio.setView} />
      </div>

      {!products.length ? (
        <Empty
          icon={<Shirt size={26} />}
          title={all.length ? 'Không có sản phẩm phù hợp' : 'Bộ sưu tập bắt đầu từ đây'}
          description={all.length ? 'Thử bỏ bớt bộ lọc hoặc xóa từ khóa tìm kiếm.' : 'Chọn một loại sản phẩm, thêm design và tạo dấu ấn riêng.'}
          action="Tạo sản phẩm"
          onAction={() => setCreating(true)}
        />
      ) : studio.view === 'grid' ? (
        <div className="auto-grid">
          {products.map((product) => (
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
      ) : (
        <TableWrap
          minWidth={760}
          head={<>
            <th>Sản phẩm</th><th>Loại</th><th>Giá</th><th>Trạng thái</th><th>Mockup duyệt</th><th>Tạo</th><th className="right">Thao tác</th>
          </>}
        >
          {products.map((product) => (
            <tr key={product.id}>
              <td>
                <button type="button" className="cell-lead" onClick={() => studio.openEditor(product)}>
                  {product.artworkUrl
                    ? <img className="cell-thumb" src={product.artworkUrl} alt="" />
                    : <span className="cell-thumb" />}
                  <span>{product.title}</span>
                </button>
              </td>
              <td>{PRODUCT_LABELS[product.kind]}</td>
              <td>${product.price}</td>
              <td>
                <select className="table-select" aria-label="Trạng thái" value={product.status} onChange={(event) => changeStatus(product, event.target.value as Product['status'])}>
                  {Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </td>
              <td>{approved(product.id)}</td>
              <td>{dateLabel(product.createdAt)}</td>
              <td className="actions-cell">
                <IconButton label="Mở editor" onClick={() => studio.openEditor(product)}><ExternalLink size={15} /></IconButton>
                <IconButton label="Nhân bản" onClick={() => duplicate(product)}><Copy size={15} /></IconButton>
                <IconButton label="Xóa" danger onClick={() => remove(product)}><Trash2 size={15} /></IconButton>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      {creating && <CreateProductModal onClose={() => setCreating(false)} />}
    </>
  );
}

export function CreateProductModal({onClose}: {onClose: () => void}) {
  const studio = useStudio();
  return (
    <Modal title="Bắt đầu với sản phẩm nào?" width={820} onClose={onClose}>
      <p className="subtle">Chọn loại nền. Màu, vùng in và nội dung đổi được sau trong editor.</p>
      <div className="auto-grid tight" style={{gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', marginTop: 14}}>
        {KINDS.map((kind) => (
          <button
            type="button"
            key={kind}
            className="tile-card"
            onClick={() => { onClose(); void studio.createProduct(kind); }}
          >
            <span className="tile-image">
              <ProductPreview kind={kind} color={blankColor(kind)} artworkUrl="" placement={{x: .2, y: .2, width: .6, height: .6, rotation: 0}} />
            </span>
            <span className="tile-label">{PRODUCT_LABELS[kind]}<Plus size={15} /></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function ProductCard({product, approved, onOpen, onStatus, onDuplicate, onDelete}: {
  product: Product;
  approved: number;
  onOpen: () => void;
  onStatus: (status: Product['status']) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="item-card">
      <button type="button" className="item-image" onClick={onOpen} aria-label={`Mở ${product.title}`}>
        <span className="corner-badge status">
          <StatusPill tone={STATUS_TONE[product.status]}>{STATUS_LABEL[product.status]}</StatusPill>
        </span>
        <ProductPreview
          kind={product.kind}
          color={product.color}
          mockupBackgroundColor={product.mockupBackgroundColor}
          artworkUrl={product.artworkUrl}
          placement={product.placement}
          exportWidth={product.exportWidth}
          exportHeight={product.exportHeight}
        />
      </button>
      <div className="item-body">
        <h3 title={product.title}>{product.title}</h3>
        <p className="meta">{PRODUCT_LABELS[product.kind]} · ${product.price} · {approved} mockup đã duyệt</p>
        <div className="item-actions">
          <select className="table-select" aria-label="Trạng thái" value={product.status} onChange={(event) => onStatus(event.target.value as Product['status'])}>
            {Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <span className="spacer" />
          <button type="button" className="text-button" onClick={onOpen}>Mở</button>
          <IconButton label="Nhân bản" onClick={onDuplicate}><Copy size={15} /></IconButton>
          <IconButton label="Xóa" danger onClick={onDelete}><Trash2 size={15} /></IconButton>
        </div>
      </div>
    </article>
  );
}
