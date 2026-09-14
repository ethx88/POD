export const ALLOWED_TAGS:readonly string[];
export function escapeHtml(value:unknown):string;
export function escapeToHtml(text:string|undefined):string;
export function htmlToPlainText(html:string|undefined):string;
export function sanitizeRichHtml(input:string|undefined):string;
