import {useRef, useState} from 'react';
import {ArrowUpRight, Copy, Images, Plus, Trash2, Upload} from 'lucide-react';
import type {Design} from '../../shared/types';
import {api, copyName, dateLabel, fileDataUrl, newId, saveRecord} from '../lib/api';
import {Chips, Empty, IconButton, Modal, PageHeader, TableWrap, ViewToggle} from '../components/ui';
import {byNewest, matches, now, useStudio} from '../studio';

const SAMPLES: Record<string, string> = {
  'slow-morning': 'Slow Morning Club',
  bloom: 'Bloom in your own time',
  weekend: 'Weekend Explorer',
};

const sourceLabel = (design: Design) =>
  design.source?.startsWith('sample') ? 'Mẫu studio' : design.source === 'upload' ? 'Đã upload' : 'AI design';

// The meta line already names the source, so a tag repeating it only adds noise to the card.
const designTags = (design: Design) => Array.isArray(design.tags) ? design.tags.filter((tag): tag is string => typeof tag === 'string') : [];
const extraTags = (design: Design) => designTags(design).filter((tag) => tag !== sourceLabel(design));

export function LibraryPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<Design | null>(null);

  const all = byNewest(state.designs);
  const counts = {
    all: all.length,
    sample: all.filter((design) => design.source?.startsWith('sample')).length,
    upload: all.filter((design) => design.source === 'upload').length,
    ai: all.filter((design) => !design.source?.startsWith('sample') && design.source !== 'upload').length,
  };
  const designs = all
    .filter((design) => filter === 'all'
      || (filter === 'sample' ? design.source?.startsWith('sample')
        : filter === 'upload' ? design.source === 'upload'
          : !design.source?.startsWith('sample') && design.source !== 'upload'))
    .filter((design) => matches(search, design.title, designTags(design)));

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        const asset = await api<{url: string}>('/api/assets', {name: file.name, dataUrl: await fileDataUrl(file)});
        await saveRecord('designs', {
          id: newId(),
          title: file.name.replace(/\.[^.]+$/, ''),
          imageUrl: asset.url,
          createdAt: now(),
          tags: [],
          source: 'upload',
          version: 1,
        });
      }
      await studio.refresh();
      studio.notify(`Đã thêm ${files.length} design`);
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function sample() {
    setBusy(true);
    try {
      for (const slug of Object.keys(SAMPLES)) {
        if (state.designs.some((design) => design.source === `sample:${slug}`)) continue;
        const response = await fetch(`/samples/${slug}.svg`);
        const blob = await response.blob();
        const asset = await api<{url: string}>('/api/assets', {
          name: `${slug}.svg`,
          dataUrl: await fileDataUrl(new File([blob], `${slug}.svg`, {type: 'image/svg+xml'})),
        });
        await saveRecord('designs', {
          id: newId(),
          title: SAMPLES[slug],
          imageUrl: asset.url,
          createdAt: now(),
          tags: ['Mẫu studio'],
          source: `sample:${slug}`,
          version: 1,
        });
      }
      await studio.refresh();
      studio.notify('Đã thêm bộ design mẫu do studio dựng');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(design: Design) {
    try {
      await saveRecord('designs', {...design, tags: designTags(design), id: newId(), title: copyName(design.title), createdAt: now(), source: 'upload'});
      await studio.refresh();
      studio.notify('Đã nhân bản design');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  const useDesign = (design: Design) => studio.applyDesign(design.id);

  const remove = (design: Design) => studio.removeWithUndo('designs', design, `Đã xóa “${design.title}”`);

  return (
    <>
      <PageHeader
        title="Thư viện design"
        description="Artwork gốc, phiên bản mới và những ý tưởng sắp thành hình."
        actions={<>
          <button type="button" className="button" disabled={busy} onClick={sample}><Plus size={16} />Thêm bộ mẫu</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => input.current?.click()}>
            <Upload size={16} />{busy ? 'Đang nhập…' : 'Upload design'}
          </button>
        </>}
      />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        onChange={(event) => upload(event.target.files)}
      />

      <div
        className="dropzone"
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') input.current?.click(); }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); upload(event.dataTransfer.files); }}
      >
        <Upload size={22} />
        <div>
          <strong>Thả design vào đây</strong>
          <p>PNG, JPG, WebP hoặc SVG · giữ nền trong suốt; SVG được chuyển thành PNG khi xuất</p>
        </div>
        <span className="text-button">Chọn tệp<ArrowUpRight size={15} /></span>
      </div>

      <div className="chip-row">
        <Chips
          value={filter}
          onChange={setFilter}
          options={[
            {id: 'all', label: 'Tất cả', count: counts.all},
            {id: 'sample', label: 'Mẫu studio', count: counts.sample},
            {id: 'upload', label: 'Đã tải lên', count: counts.upload},
            {id: 'ai', label: 'AI', count: counts.ai},
          ]}
        />
        <span className="spacer" />
        <ViewToggle value={studio.view} onChange={studio.setView} />
      </div>

      {!designs.length ? (
        <Empty
          icon={<Images size={26} />}
          title={all.length ? 'Không có design phù hợp' : 'Nơi lưu những ý tưởng hay'}
          description={all.length ? 'Thử bỏ bớt bộ lọc hoặc xóa từ khóa tìm kiếm.' : 'Upload artwork của bạn hoặc thử bộ design mẫu để khám phá editor.'}
          action="Thêm bộ mẫu"
          onAction={sample}
        />
      ) : studio.view === 'grid' ? (
        <div className="auto-grid">
          {designs.map((design) => (
            <article className="item-card" key={design.id}>
              <button type="button" className="item-image checker" onClick={() => setSelected(design)} aria-label={`Mở ${design.title}`}>
                <span className="corner-badge">V{design.version ?? 1}</span>
                <img src={design.imageUrl} alt={design.title} />
              </button>
              <div className="item-body">
                <h3 title={design.title}>{design.title}</h3>
                <p className="meta">{dateLabel(design.createdAt)} · {sourceLabel(design)}</p>
                {extraTags(design).length > 0 && (
                  <div className="tags">{extraTags(design).map((tag) => <span className="tag-chip" key={tag}>{tag}</span>)}</div>
                )}
              </div>
              <div className="item-foot">
                <button type="button" className="text-button" title="Áp dụng lên sản phẩm" onClick={() => useDesign(design)}>Áp dụng<ArrowUpRight size={14} /></button>
                <span className="spacer" />
                <IconButton label="Nhân bản" onClick={() => duplicate(design)}><Copy size={15} /></IconButton>
                <IconButton label="Xóa" danger onClick={() => remove(design)}><Trash2 size={15} /></IconButton>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <TableWrap minWidth={700} head={<><th>Design</th><th>Nguồn</th><th>Tags</th><th>Phiên bản</th><th>Thêm lúc</th><th className="right">Thao tác</th></>}>
          {designs.map((design) => (
            <tr key={design.id}>
              <td>
                <button type="button" className="cell-lead" onClick={() => setSelected(design)}>
                  <img className="cell-thumb" src={design.imageUrl} alt="" />
                  <span>{design.title}</span>
                </button>
              </td>
              <td>{sourceLabel(design)}</td>
              <td>{designTags(design).join(', ') || '-'}</td>
              <td>V{design.version ?? 1}</td>
              <td>{dateLabel(design.createdAt)}</td>
              <td className="actions-cell">
                <IconButton label="Tạo sản phẩm" onClick={() => useDesign(design)}><ArrowUpRight size={15} /></IconButton>
                <IconButton label="Nhân bản" onClick={() => duplicate(design)}><Copy size={15} /></IconButton>
                <IconButton label="Xóa" danger onClick={() => remove(design)}><Trash2 size={15} /></IconButton>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      {selected && (
        <DesignModal
          design={selected}
          onClose={() => setSelected(null)}
          onUse={() => { const design = selected; setSelected(null); useDesign(design); }}
          onDelete={() => { const design = selected; setSelected(null); remove(design); }}
        />
      )}
    </>
  );
}

function DesignModal({design, onClose, onUse, onDelete}: {design: Design; onClose: () => void; onUse: () => void; onDelete: () => void}) {
  const studio = useStudio();
  const [title, setTitle] = useState(design.title);
  const [tags, setTags] = useState(designTags(design).join(', '));
  const [busy, setBusy] = useState(false);

  return (
    <Modal title="Chi tiết design" width={760} onClose={onClose}>
      <div style={{display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,260px)', gap: 18, alignItems: 'start'}}>
        <div className="checker" style={{display: 'grid', placeItems: 'center', minHeight: 240, borderRadius: 10, overflow: 'hidden'}}>
          <img src={design.imageUrl} alt={design.title} style={{maxWidth: '100%', maxHeight: 360, objectFit: 'contain'}} />
        </div>
        <form onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            await saveRecord('designs', {...design, title, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean)});
            await studio.refresh();
            studio.notify('Đã lưu design');
            onClose();
          } catch (cause) {
            studio.notify((cause as Error).message, {error: true});
          } finally {
            setBusy(false);
          }
        }}>
          <label className="field">Tên design
            <input required value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="field">Tags, phân cách bằng dấu phẩy
            <input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="typography, vintage" />
          </label>
          <p className="subtle">{sourceLabel(design)} · {dateLabel(design.createdAt)} · phiên bản {design.version ?? 1}. Artwork gốc được giữ riêng với mockup.</p>
          <div style={{display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14}}>
            <button className="button primary" type="submit" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu thay đổi'}</button>
            <button type="button" className="button" onClick={onUse}>Áp dụng lên sản phẩm<ArrowUpRight size={15} /></button>
            <button type="button" className="button danger-outline" onClick={onDelete}><Trash2 size={15} />Xóa design</button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
