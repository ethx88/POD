// Text layer fonts shared by the editor and the server so PNG export and Shopify payloads agree.
export const TEXT_FONTS=Object.freeze([
 {id:'Be Vietnam Pro',label:'Be Vietnam Pro',stack:"'Be Vietnam Pro',system-ui,sans-serif",weights:[400,600,700]},
 {id:'Playfair Display',label:'Playfair Display',stack:"'Playfair Display',Georgia,serif",weights:[400,600,700]},
 {id:'Manrope',label:'Manrope',stack:"'Manrope',system-ui,sans-serif",weights:[400,600,700]},
 {id:'Lora',label:'Lora',stack:"'Lora',Georgia,serif",weights:[400,600,700]},
 {id:'Oswald',label:'Oswald',stack:"'Oswald',Impact,sans-serif",weights:[400,600,700]},
 {id:'Montserrat',label:'Montserrat',stack:"'Montserrat',system-ui,sans-serif",weights:[400,600,700]},
 {id:'Pacifico',label:'Pacifico',cursive:true,stack:"'Pacifico',cursive",weights:[400]},
 {id:'Dancing Script',label:'Dancing Script',cursive:true,stack:"'Dancing Script',cursive",weights:[400,600,700]},
]);
export const DEFAULT_TEXT_FONT=TEXT_FONTS[0].id;
export function isAllowedFont(id) {return TEXT_FONTS.some(font=>font.id===id);}
export function fontStack(id) {return (TEXT_FONTS.find(font=>font.id===id)??TEXT_FONTS[0]).stack;}
export function normalizeFont(id) {return isAllowedFont(id)?id:DEFAULT_TEXT_FONT;}
export function normalizeWeight(id,weight) {const font=TEXT_FONTS.find(item=>item.id===id)??TEXT_FONTS[0];return font.weights.includes(weight)?weight:font.weights[0];}
