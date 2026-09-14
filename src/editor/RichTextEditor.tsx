import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import DOMPurify from 'dompurify';
import {EditorContent, useEditor} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import {Bold, Code2, Eraser, Italic, Link2, Link2Off, List, ListOrdered, Pilcrow, Underline as UnderlineIcon} from 'lucide-react';
import {ALLOWED_TAGS, htmlToPlainText, sanitizeRichHtml} from '../../shared/html.mjs';

const PURIFY_CONFIG = {ALLOWED_TAGS: [...ALLOWED_TAGS], ALLOWED_ATTR: ['href', 'title', 'rel', 'target'], ALLOW_DATA_ATTR: false};

// Runs the shared whitelist first, then DOMPurify, so the editor never holds markup Shopify would reject.
function clean(html: string) { return DOMPurify.sanitize(sanitizeRichHtml(html), PURIFY_CONFIG); }

export function RichTextEditor({value, onChange}: {value: string; onChange: (html: string, plainText: string) => void}) {
  const [showSource, setShowSource] = useState(false);
  const lastEmitted = useRef(value);
  const extensions = useMemo(() => [
    StarterKit.configure({heading: {levels: [2, 3]}, codeBlock: false, blockquote: false, horizontalRule: false, code: false, strike: false}),
    Underline,
    Link.configure({openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto', 'tel'], HTMLAttributes: {rel: 'noopener', target: '_blank'}}),
  ], []);
  const editor = useEditor({
    extensions,
    content: value,
    editorProps: {attributes: {class: 'pod-rte-surface', spellCheck: 'true'}},
    onUpdate: ({editor: instance}) => { const html = clean(instance.getHTML()); lastEmitted.current = html; onChange(html, htmlToPlainText(html)); },
  }, [extensions]);
  useEffect(() => { if (editor && value !== lastEmitted.current && value !== editor.getHTML()) { lastEmitted.current = value; editor.commands.setContent(value || '', false); } }, [editor, value]);
  const setLink = useCallback(() => {
    if (!editor) return;
    const current = editor.getAttributes('link').href as string | undefined;
    const next = window.prompt('Địa chỉ liên kết', current ?? 'https://');
    if (next === null) return;
    if (!next.trim()) { editor.chain().focus().extendMarkRange('link').unsetLink().run(); return; }
    editor.chain().focus().extendMarkRange('link').setLink({href: next.trim()}).run();
  }, [editor]);
  if (!editor) return <div className="pod-rte is-loading">Đang tải trình soạn thảo…</div>;
  const buttons: {id: string; label: string; icon: React.ReactNode; active: boolean; run: () => void}[] = [
    {id: 'bold', label: 'In đậm', icon: <Bold size={15} />, active: editor.isActive('bold'), run: () => editor.chain().focus().toggleBold().run()},
    {id: 'italic', label: 'In nghiêng', icon: <Italic size={15} />, active: editor.isActive('italic'), run: () => editor.chain().focus().toggleItalic().run()},
    {id: 'underline', label: 'Gạch chân', icon: <UnderlineIcon size={15} />, active: editor.isActive('underline'), run: () => editor.chain().focus().toggleUnderline().run()},
    {id: 'h2', label: 'Tiêu đề lớn', icon: <b>H2</b>, active: editor.isActive('heading', {level: 2}), run: () => editor.chain().focus().toggleHeading({level: 2}).run()},
    {id: 'h3', label: 'Tiêu đề nhỏ', icon: <b>H3</b>, active: editor.isActive('heading', {level: 3}), run: () => editor.chain().focus().toggleHeading({level: 3}).run()},
    {id: 'p', label: 'Đoạn văn', icon: <Pilcrow size={15} />, active: editor.isActive('paragraph'), run: () => editor.chain().focus().setParagraph().run()},
    {id: 'ul', label: 'Danh sách gạch đầu dòng', icon: <List size={15} />, active: editor.isActive('bulletList'), run: () => editor.chain().focus().toggleBulletList().run()},
    {id: 'ol', label: 'Danh sách đánh số', icon: <ListOrdered size={15} />, active: editor.isActive('orderedList'), run: () => editor.chain().focus().toggleOrderedList().run()},
    {id: 'link', label: 'Chèn liên kết', icon: <Link2 size={15} />, active: editor.isActive('link'), run: setLink},
    {id: 'unlink', label: 'Bỏ liên kết', icon: <Link2Off size={15} />, active: false, run: () => editor.chain().focus().extendMarkRange('link').unsetLink().run()},
    {id: 'clear', label: 'Xóa định dạng', icon: <Eraser size={15} />, active: false, run: () => editor.chain().focus().unsetAllMarks().setParagraph().run()},
  ];
  const html = clean(editor.getHTML());
  return <div className="pod-rte">
    <div className="pod-rte-toolbar" role="toolbar" aria-label="Định dạng mô tả">
      {buttons.map((button) => <button type="button" key={button.id} className={button.active ? 'active' : ''} aria-label={button.label} aria-pressed={button.active} title={button.label} onMouseDown={(event) => event.preventDefault()} onClick={button.run}>{button.icon}</button>)}
    </div>
    <EditorContent editor={editor} />
    <div className="pod-rte-foot">
      <span>{htmlToPlainText(html).length} ký tự</span>
      <button type="button" className="pod-rte-source-toggle" aria-expanded={showSource} onClick={() => setShowSource((open) => !open)}><Code2 size={14} />{showSource ? 'Ẩn HTML gửi Shopify' : 'Xem HTML gửi Shopify'}</button>
    </div>
    {showSource && <pre className="pod-rte-source">{html || '<p></p>'}</pre>}
  </div>;
}
