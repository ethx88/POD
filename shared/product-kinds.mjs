// Generic visualization templates. Dimensions describe editable design canvases,
// not certified supplier print specifications. Prices are editable example defaults.
export const NEW_PRODUCT_PROFILES = Object.freeze({
  pillow: {title:'Gối vuông',material:'Vải cotton',profile:'cloth',price:24,sizes:['45 × 45 cm'],surface:[360,360],views:['front','back']},
  blanket: {dpi:150,title:'Blanket',material:'Vải fleece',profile:'cloth',price:49,sizes:['100 × 150 cm'],surface:[900,1400],views:['front','back']},
  tumbler: {title:'Tumbler',material:'Thép không gỉ phủ màu',profile:'coated-metal',price:29,sizes:['20 oz'],sizeLabel:'Dung tích',surface:[240,160],wrap:true,views:['front','back']},
  'water-bottle': {title:'Bình nước',material:'Thép không gỉ phủ màu',profile:'coated-metal',price:25,sizes:['500 ml'],sizeLabel:'Dung tích',surface:[210,140],wrap:true,views:['front','back']},
  mousepad: {title:'Lót chuột',material:'Vải polyester trên đế cao su',profile:'cloth',price:14,sizes:['24 × 20 cm'],surface:[220,180],views:['front']},
  notebook: {title:'Sổ tay',material:'Bìa cứng bọc giấy',profile:'paper',price:18,sizes:['A5'],surface:[125,185],views:['front','back']},
  'phone-case': {title:'Ốp điện thoại',material:'Nhựa polymer mờ',profile:'polymer',price:19,sizes:['Mẫu generic'],sizeLabel:'Kiểu',surface:[55,95],views:['front']},
  cap: {title:'Mũ lưỡi trai',material:'Vải cotton twill',profile:'cloth',price:22,sizes:['One size'],surface:[100,55],views:['front']},
  apron: {title:'Tạp dề',material:'Vải cotton canvas',profile:'cloth',price:24,sizes:['One size'],surface:[240,280],views:['front']},
  towel: {dpi:150,title:'Khăn tắm',material:'Vải microfiber',profile:'cloth',price:29,sizes:['70 × 140 cm'],surface:[600,1200],views:['front']},
  doormat: {title:'Thảm chùi chân',material:'Vải polyester trên đế cao su',profile:'cloth',price:29,sizes:['60 × 40 cm'],surface:[540,340],views:['front']},
  coaster: {title:'Đế lót ly',material:'Gốm men mờ',profile:'ceramic',price:9,sizes:['Tròn 10 cm'],surface:[70,70],views:['front']},
  canvas: {title:'Tranh canvas căng khung',material:'Vải canvas',profile:'canvas',price:39,sizes:['30 × 40 cm'],surface:[260,360],views:['front']},
  ornament: {title:'Ornament treo',material:'Gốm men mờ',profile:'ceramic',price:12,sizes:['Tròn 8 cm'],surface:[48,48],views:['front','back']},
  'cosmetic-pouch': {title:'Túi đựng mỹ phẩm',material:'Vải cotton canvas',profile:'cloth',price:16,sizes:['22 × 15 cm'],surface:[170,95],views:['front','back']},
  backpack: {title:'Balo',material:'Vải canvas',profile:'cloth',price:49,sizes:['One size'],surface:[200,220],views:['front']},
  socks: {title:'Tất cổ cao',material:'Vải dệt kim',profile:'cloth',price:19,sizes:['M','L'],surface:[90,200],views:['front','back']},
  calendar: {title:'Lịch ảnh 13 trang',material:'Giấy matte',profile:'paper',price:29,sizes:['A4'],surface:[210,297],views:['front']},
  'bucket-hat': {title:'Mũ bucket',material:'Vải cotton twill',profile:'cloth',price:25,sizes:['S/M','L/XL'],surface:[120,65],views:['front','back']},
  'pet-bowl': {title:'Bát ăn thú cưng',material:'Gốm men mờ',profile:'ceramic',price:29,sizes:['18 oz'],sizeLabel:'Dung tích',surface:[400,70],wrap:true,views:['front','back']},
});
export const EXISTING_PRODUCT_KINDS = Object.freeze(['tshirt','sweatshirt','hoodie','mug','tote','poster']);
export const NEW_PRODUCT_KINDS = Object.freeze(Object.keys(NEW_PRODUCT_PROFILES));
export const PRODUCT_KINDS = Object.freeze([...EXISTING_PRODUCT_KINDS,...NEW_PRODUCT_KINDS]);
export const PHOTO_PRODUCT_KINDS = Object.freeze(PRODUCT_KINDS.filter(kind=>kind!=='poster'));
export const WRAP_PRODUCT_KINDS = Object.freeze(['mug',...NEW_PRODUCT_KINDS.filter(kind=>NEW_PRODUCT_PROFILES[kind].wrap)]);
