import {memo, useMemo} from 'react';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';

// Raw HTML stays off, so model output can only reach the DOM as the markup markdown-it itself writes.
const parser = new MarkdownIt({html: false, linkify: true, breaks: true});

// Links leave the app: Electron hands target=_blank to the system browser and blocks in-window navigation.
const renderLinkOpen = parser.renderer.rules.link_open
  ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
parser.renderer.rules.link_open = (tokens, index, options, env, self) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return renderLinkOpen(tokens, index, options, env, self);
};
parser.renderer.rules.table_open = () => '<div class="markdown-table"><table>';
parser.renderer.rules.table_close = () => '</table></div>';

const PURIFY_CONFIG = {ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'form', 'input', 'img'], FORBID_ATTR: ['style']};

// Re-parses the whole text on every change. CommonMark already treats an unclosed fence as code up to the end,
// so a half-streamed answer renders without patching, and memo keeps settled blocks from parsing again.
export const Markdown = memo(function Markdown({text, className}: {text: string; className?: string}) {
  const html = useMemo(() => DOMPurify.sanitize(parser.render(text), PURIFY_CONFIG), [text]);
  return <div className={className ? `markdown ${className}` : 'markdown'} dangerouslySetInnerHTML={{__html: html}} />;
});
