import {useEffect, useState} from 'react';
import {
  ArrowUpRight, BookOpen, Clock, Copy, Image, MessageSquare, Pencil, Plus, Send, Square, Trash2,
} from 'lucide-react';
import type {Job, PromptTemplate} from '../../shared/types';
import {api, copyName, newId, saveRecord} from '../lib/api';
import {Chips, Empty, IconButton, Modal, PageHeader, Segmented, StatusPill, Submit, TableWrap, ViewToggle} from '../components/ui';
import type {StatusTone} from '../components/ui';
import {byNewest, matches, now, useStudio} from '../studio';
import type {AiMode} from '../studio';

const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'Đang chờ',
  running: 'Đang xử lý',
  succeeded: 'Hoàn thành',
  failed: 'Có lỗi',
  cancelled: 'Đã hủy',
  interrupted: 'Đã gián đoạn',
};
const STATUS_TONE: Record<Job['status'], StatusTone> = {
  queued: 'pending',
  running: 'running',
  succeeded: 'ready',
  failed: 'error',
  cancelled: 'draft',
  interrupted: 'error',
};
const SUGGESTIONS = [
  'Đề xuất 5 ý tưởng design về sống chậm',
  'Viết nội dung Shopify cho áo thun vintage',
  'Tạo hình mặt trời phong cách retro, nền trong suốt',
];

/* ===================== Trợ lý AI ===================== */

export function AIPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [connectionId, setConnectionId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<AiMode>('chat');
  const [designId, setDesignId] = useState('');
  const [busy, setBusy] = useState(false);

  const {aiDraft, clearAiDraft} = studio;
  useEffect(() => {
    if (!aiDraft) return;
    setPrompt(aiDraft.prompt);
    setMode(aiDraft.mode);
    clearAiDraft();
  }, [aiDraft, clearAiDraft]);

  const available = state.connections.filter((connection) => mode === 'chat' || connection.provider === 'openai' || connection.provider === 'codex-acp');
  const selected = available.some((connection) => connection.id === connectionId) ? connectionId : available[0]?.id ?? '';
  const jobs = byNewest(state.jobs.filter((job) => job.kind !== 'mockup'))
    .filter((job) => matches(search, job.prompt, job.output))
    .reverse();

  async function send() {
    if (!prompt.trim() || !selected) return;
    setBusy(true);
    try {
      const design = state.designs.find((item) => item.id === designId);
      const referenceAssetIds = design?.imageUrl.startsWith('/assets/') ? [design.imageUrl.split('/').pop()!] : [];
      await api('/api/ai/run', {connectionId: selected, prompt, kind: mode === 'design' ? 'image' : 'chat', referenceAssetIds});
      setPrompt('');
      await studio.refresh();
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function saveToLibrary(job: Job) {
    if (!job.assetUrl) return;
    try {
      if (state.designs.some((design) => design.source === `job:${job.id}`)) {
        studio.notify('Ảnh này đã có trong thư viện');
        return;
      }
      await saveRecord('designs', {
        id: newId(),
        title: job.prompt.slice(0, 64),
        imageUrl: job.assetUrl,
        createdAt: now(),
        tags: ['AI'],
        source: `job:${job.id}`,
        prompt: job.prompt,
        version: 1,
      });
      await studio.refresh();
      studio.notify('Đã lưu ảnh vào thư viện');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  async function cancel(job: Job) {
    try {
      await api(`/api/ai/cancel/${job.id}`, {});
      await studio.refresh();
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  const removeJob = (job: Job) => studio.removeWithUndo('jobs', job, 'Đã xóa tác vụ khỏi lịch sử');

  return (
    <>
      <PageHeader title="Trợ lý AI" description="Brainstorm ý tưởng hoặc tạo artwork bằng kết nối của bạn." />
      <div className="ai-grid">
        <section className="chat-card">
          <div className="chat-toolbar">
            <Segmented<AiMode>
              ariaLabel="Chế độ trợ lý"
              value={mode}
              onChange={setMode}
              options={[
                {id: 'chat', label: <><MessageSquare size={14} /> Trò chuyện</>},
                {id: 'design', label: <><Image size={14} /> Tạo design</>},
              ]}
            />
            <select aria-label="Kết nối AI" value={selected} onChange={(event) => setConnectionId(event.target.value)}>
              <option value="" disabled>Chọn kết nối AI</option>
              {available.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
            </select>
          </div>

          <div className="chat-messages">
            {!jobs.length ? (
              <div className="chat-welcome">
                <h2>Bắt đầu bằng một câu</h2>
                <p>Thử một hướng mới, phát triển bộ sưu tập hoặc tạo artwork cho sản phẩm của bạn.</p>
                <div className="suggestions">
                  {SUGGESTIONS.map((item) => (
                    <button type="button" key={item} onClick={() => setPrompt(item)}>{item}<ArrowUpRight size={15} /></button>
                  ))}
                </div>
              </div>
            ) : jobs.map((job) => (
              <article className="chat-turn" key={job.id}>
                <div className="chat-user">
                  <span className="chat-avatar">E</span>
                  <p className="chat-bubble">{job.prompt}</p>
                </div>
                <div className="chat-answer">
                  <span className="chat-avatar ai">✳</span>
                  <div>
                    <div className="chat-meta">
                      <strong>{state.connections.find((connection) => connection.id === job.connectionId)?.name ?? 'Trợ lý AI'}</strong>
                      <StatusPill tone={STATUS_TONE[job.status]}>{STATUS_LABEL[job.status]}</StatusPill>
                      <span className="spacer" />
                      <IconButton label="Xóa tác vụ" danger onClick={() => removeJob(job)}><Trash2 size={14} /></IconButton>
                    </div>
                    {job.output && <div className="chat-output">{job.output}</div>}
                    {job.assetUrl && (
                      <>
                        <img className="chat-image" src={job.assetUrl} alt="Kết quả tạo ảnh" />
                        <button type="button" className="button small" style={{alignSelf: 'flex-start'}} onClick={() => saveToLibrary(job)}>
                          <Plus size={14} />Lưu vào thư viện
                        </button>
                      </>
                    )}
                    {job.error && <p className="inline-error">{job.error}</p>}
                    {(job.status === 'queued' || job.status === 'running') && (
                      <button type="button" className="text-button" onClick={() => cancel(job)}><Square size={12} />Dừng tác vụ</button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="composer">
            <textarea
              aria-label="Nội dung gửi AI"
              rows={3}
              placeholder={mode === 'design' ? 'Mô tả design bạn muốn tạo…' : 'Chia sẻ ý tưởng của bạn…'}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <div className="composer-bottom">
              <select aria-label="Ảnh tham chiếu" value={designId} onChange={(event) => setDesignId(event.target.value)}>
                <option value="">+ Ảnh tham chiếu</option>
                {state.designs.map((design) => <option key={design.id} value={design.id}>{design.title}</option>)}
              </select>
              <span>⌘ ↵ để gửi</span>
              <button type="button" className="send-button" aria-label="Gửi yêu cầu AI" disabled={busy || !selected || !prompt.trim()} onClick={send}>
                <Send size={16} />
              </button>
            </div>
          </div>
          {!selected && (
            <p className="subtle" style={{margin: '0 14px 14px'}}>
              {mode === 'design' ? 'Thêm OpenAI API hoặc Codex ACP để tạo ảnh.' : 'Thêm API hoặc ACP trong Kết nối & cài đặt để bắt đầu.'}
            </p>
          )}
        </section>

        <aside className="side-stack">
          <section className="panel">
            <div className="section-head" style={{marginTop: 0}}>
              <h2>Prompt template</h2>
              <button type="button" className="text-button" onClick={() => studio.goto('templates')}>Quản lý<ArrowUpRight size={14} /></button>
            </div>
            {state.templates.length ? state.templates.slice(0, 7).map((template) => (
              <button type="button" className="template-shortcut" key={template.id} onClick={() => setPrompt(template.prompt)}>
                <BookOpen size={16} />
                <span className="grow"><strong>{template.title}</strong><small>{template.category} · v{template.version}</small></span>
                <ArrowUpRight size={14} />
              </button>
            )) : (
              <p className="subtle">Tạo template ở mục Prompt template để dùng lại ngay tại đây.</p>
            )}
          </section>
          <div className="note-card" style={{display: 'flex', gap: 10}}>
            <Clock size={16} />
            <span>API và tài khoản agent có hạn mức riêng. Tác vụ chạy trên máy cần máy đang bật.</span>
          </div>
        </aside>
      </div>
    </>
  );
}

/* ===================== Prompt template ===================== */

const STARTERS = [
  {
    title: 'Design POD từ ý tưởng',
    category: 'Design',
    prompt: 'Tạo artwork POD độc lập cho chủ đề {chủ_đề}, phong cách {phong_cách}. Bố cục rõ, phù hợp {sản_phẩm}. Giữ chữ chính xác, nền trong suốt, không tạo mockup hoặc khung ảnh.',
  },
  {
    title: 'Nội dung listing Shopify',
    category: 'Listing',
    prompt: 'Viết tiêu đề, mô tả và tags cho {sản_phẩm} với design {chủ_đề}. Giọng văn {giọng_văn}. Không bịa chất liệu, tính năng hoặc thông số chưa được cung cấp.',
  },
  {
    title: 'Mockup lifestyle có người',
    category: 'Mockup',
    prompt: 'Tạo ảnh lifestyle chân thực cho {sản_phẩm} trong bối cảnh {bối_cảnh}. Giữ nguyên artwork tham chiếu, chữ, tỉ lệ và vị trí. Hình in bám theo chất liệu, ánh sáng và nếp vải tự nhiên.',
  },
];
const CATEGORIES = ['Design', 'Listing', 'Mockup', 'Brainstorm', 'Chỉnh ảnh'];

export function TemplatesPage() {
  const studio = useStudio();
  const {state, search} = studio;
  const [editing, setEditing] = useState<PromptTemplate | null>(null);
  const [preview, setPreview] = useState<PromptTemplate | null>(null);
  const [filter, setFilter] = useState('all');

  const all = byNewest(state.templates);
  const templates = all
    .filter((template) => filter === 'all' || template.category === filter)
    .filter((template) => matches(search, template.title, template.category, template.prompt));

  const open = (template?: PromptTemplate) => setEditing(template ?? {
    id: newId(),
    title: '',
    category: 'Design',
    prompt: '',
    version: 0,
    createdAt: now(),
  });

  async function addStarters() {
    try {
      for (const starter of STARTERS) {
        if (state.templates.some((template) => template.title === starter.title)) continue;
        await saveRecord('templates', {...starter, id: newId(), version: 1, createdAt: now()});
      }
      await studio.refresh();
      studio.notify('Đã thêm bộ template khởi đầu');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  async function duplicate(template: PromptTemplate) {
    try {
      await saveRecord('templates', {...template, id: newId(), title: copyName(template.title), version: 1, createdAt: now()});
      await studio.refresh();
      studio.notify('Đã nhân bản template');
    } catch (cause) {
      studio.notify((cause as Error).message, {error: true});
    }
  }

  const remove = (template: PromptTemplate) => studio.removeWithUndo('templates', template, `Đã xóa “${template.title}”`);

  return (
    <>
      <PageHeader
        title="Prompt template"
        description="Giữ phong cách nhất quán bằng prompt dùng lại được."
        actions={<>
          <button type="button" className="button" onClick={addStarters}>Thêm bộ khởi đầu</button>
          <button type="button" className="button primary" onClick={() => open()}><Plus size={16} />Tạo template</button>
        </>}
      />
      <div className="chip-row">
        <Chips
          value={filter}
          onChange={setFilter}
          options={[
            {id: 'all', label: 'Tất cả', count: all.length},
            ...CATEGORIES.map((category) => ({
              id: category,
              label: category,
              count: all.filter((template) => template.category === category).length,
            })),
          ]}
        />
        <span className="spacer" />
        <ViewToggle value={studio.view} onChange={studio.setView} />
      </div>

      {!templates.length ? (
        <Empty
          icon={<BookOpen size={26} />}
          title={all.length ? 'Không có template phù hợp' : 'Lưu công thức sáng tạo của bạn'}
          description={all.length ? 'Thử bỏ bớt bộ lọc hoặc xóa từ khóa tìm kiếm.' : 'Tạo template hoặc bắt đầu với bộ prompt cho design, listing và mockup.'}
          action="Tạo template"
          onAction={() => open()}
        />
      ) : studio.view === 'grid' ? (
        <div className="auto-grid wide">
          {templates.map((template) => (
            <article className="template-card" key={template.id}>
              <div className="top">
                <span className="tag-chip">{template.category}</span>
                <span className="subtle">v{template.version}</span>
              </div>
              <h3>{template.title}</h3>
              <p className="prompt">{template.prompt}</p>
              <div className="row">
                <button type="button" className="text-button" onClick={() => setPreview(template)}>Điền biến<ArrowUpRight size={14} /></button>
                <span className="spacer" />
                <IconButton label="Chỉnh sửa" onClick={() => open(template)}><Pencil size={15} /></IconButton>
                <IconButton label="Nhân bản" onClick={() => duplicate(template)}><Copy size={15} /></IconButton>
                <IconButton label="Xóa" danger onClick={() => remove(template)}><Trash2 size={15} /></IconButton>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <TableWrap minWidth={700} head={<><th>Template</th><th>Nhóm</th><th>Phiên bản</th><th>Prompt</th><th className="right">Thao tác</th></>}>
          {templates.map((template) => (
            <tr key={template.id}>
              <td><strong>{template.title}</strong></td>
              <td>{template.category}</td>
              <td>v{template.version}</td>
              <td className="truncate">{template.prompt}</td>
              <td className="actions-cell">
                <IconButton label="Điền biến" onClick={() => setPreview(template)}><ArrowUpRight size={15} /></IconButton>
                <IconButton label="Chỉnh sửa" onClick={() => open(template)}><Pencil size={15} /></IconButton>
                <IconButton label="Nhân bản" onClick={() => duplicate(template)}><Copy size={15} /></IconButton>
                <IconButton label="Xóa" danger onClick={() => remove(template)}><Trash2 size={15} /></IconButton>
              </td>
            </tr>
          ))}
        </TableWrap>
      )}

      {editing && <TemplateForm template={editing} onClose={() => setEditing(null)} />}
      {preview && <TemplatePreview template={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

function TemplateForm({template, onClose}: {template: PromptTemplate; onClose: () => void}) {
  const studio = useStudio();
  const [title, setTitle] = useState(template.title);
  const [category, setCategory] = useState(template.category);
  const [prompt, setPrompt] = useState(template.prompt);
  const [busy, setBusy] = useState(false);

  return (
    <Modal title={template.version ? 'Chỉnh sửa template' : 'Template mới'} width={600} onClose={onClose}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          await saveRecord('templates', {...template, title, category, prompt, version: template.version + 1});
          await studio.refresh();
          studio.notify('Đã lưu phiên bản template');
          onClose();
        } catch (cause) {
          studio.notify((cause as Error).message, {error: true});
        } finally {
          setBusy(false);
        }
      }}>
        <label className="field">Tên template
          <input required value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="field">Nhóm
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            {CATEGORIES.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="field">Nội dung prompt
          <textarea rows={8} required value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Dùng {chủ_đề} để tạo biến đầu vào…" />
        </label>
        <div className="modal-foot"><Submit busy={busy}>Lưu template</Submit></div>
      </form>
    </Modal>
  );
}

function TemplatePreview({template, onClose}: {template: PromptTemplate; onClose: () => void}) {
  const studio = useStudio();
  const [values, setValues] = useState<Record<string, string>>({});
  const variables = [...new Set((template.prompt.match(/\{([^{}]+)\}/g) ?? []).map((item) => item.slice(1, -1)))];
  const resolved = template.prompt.replace(/\{([^{}]+)\}/g, (match, key: string) => values[key] || match);

  return (
    <Modal title={template.title} width={600} onClose={onClose}>
      {variables.map((variable) => (
        <label className="field" key={variable}>{variable.replaceAll('_', ' ')}
          <input value={values[variable] ?? ''} onChange={(event) => setValues({...values, [variable]: event.target.value})} />
        </label>
      ))}
      <pre className="prompt-preview">{resolved}</pre>
      <div className="modal-foot">
        <button
          type="button"
          className="button"
          disabled={variables.some((variable) => !values[variable]?.trim())}
          onClick={() => { studio.sendToAI(resolved, template.category === 'Design' ? 'design' : 'chat'); onClose(); }}
        ><Send size={15} />Gửi cho trợ lý</button>
        <button
          type="button"
          className="button primary"
          disabled={variables.some((variable) => !values[variable]?.trim())}
          onClick={async () => { await navigator.clipboard.writeText(resolved); studio.notify('Đã sao chép prompt đã điền biến'); }}
        ><Copy size={15} />Sao chép prompt</button>
      </div>
    </Modal>
  );
}
