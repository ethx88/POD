const PT_TO_MM = 25.4 / 72;

export const DEFAULT_TEXT_LAYER_HEIGHT = .16;
export const DEFAULT_TEXT_SIZE_PT = 42;
export const DEFAULT_TEXT_LINE_HEIGHT = 1.18;
export const DEFAULT_TEXT_VERTICAL_ALLOWANCE = .9;

export function textLineHeightMm(sizePt) {
  return sizePt * PT_TO_MM * DEFAULT_TEXT_LINE_HEIGHT;
}

export function defaultTextLayerSizePt(zoneHeightMm) {
  if (!Number.isFinite(zoneHeightMm) || zoneHeightMm <= 0) return DEFAULT_TEXT_SIZE_PT;
  const availableHeightMm = zoneHeightMm * DEFAULT_TEXT_LAYER_HEIGHT * DEFAULT_TEXT_VERTICAL_ALLOWANCE;
  const fittingSizePt = Math.floor(availableHeightMm / (PT_TO_MM * DEFAULT_TEXT_LINE_HEIGHT));
  return Math.max(1, Math.min(DEFAULT_TEXT_SIZE_PT, fittingSizePt));
}
