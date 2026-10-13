export interface TextFont {id:string; label:string; stack:string; cursive?:boolean; weights:(400|600|700)[]}
export const TEXT_FONTS:readonly TextFont[];
export const DEFAULT_TEXT_FONT:string;
export function isAllowedFont(id:string):boolean;
export function fontStack(id:string):string;
export function normalizeFont(id:string|undefined):string;
export function normalizeWeight(id:string|undefined,weight:number|undefined):400|600|700;
