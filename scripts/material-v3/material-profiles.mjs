// These profiles tune a fixed-photo approximation. The coefficients preserve
// broad lighting and surface detail from the neutral source photograph; they
// are intentionally not presented as measured BRDF or physical material data.
const defineProfile = ({ shadowType = 'flat', ...optical }) => Object.freeze({
  shadowType,
  optical: Object.freeze(optical),
});

export const MATERIAL_PROFILES = Object.freeze({
  // Legacy values are frozen verbatim so existing compiled assets stay stable.
  cloth: defineProfile({
    blurScale: 0.009,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.32,
    detailStrength: 0.7,
    maximumHighlight: 0.09,
    responseBase: 0.95,
    highlightThreshold: 0.91,
    responseHighlightStrength: 0.32,
    detailHighlightStrength: 0.22,
  }),
  ceramic: defineProfile({
    shadowType: 'foot',
    blurScale: 0.022,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.72,
    detailStrength: 0.28,
    maximumHighlight: 0.075,
    responseBase: 0.92,
    highlightThreshold: 0.94,
    responseHighlightStrength: 0.22,
    detailHighlightStrength: 0.08,
  }),
  // Powder-coated drinkware keeps broad cylindrical shading and a standing
  // contact footprint, with restrained fine detail from the source photo.
  'coated-metal': defineProfile({
    shadowType: 'foot',
    blurScale: 0.02,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.8,
    detailStrength: 0.2,
    maximumHighlight: 0.12,
    responseBase: 0.93,
    highlightThreshold: 0.945,
    responseHighlightStrength: 0.38,
    detailHighlightStrength: 0.1,
  }),
  // Matte molded phone cases retain medium-scale form with subdued highlights.
  polymer: defineProfile({
    blurScale: 0.014,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.5,
    detailStrength: 0.36,
    maximumHighlight: 0.055,
    responseBase: 0.945,
    highlightThreshold: 0.94,
    responseHighlightStrength: 0.18,
    detailHighlightStrength: 0.1,
  }),
  // Raised two-tone hands and indices need bright edges even on dark dials.
  'polymer-dial': defineProfile({
    blurScale: 0.016,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.61,
    detailStrength: 0.82,
    maximumHighlight: 0.64,
    responseBase: 0.945,
    highlightThreshold: 0.94,
    responseHighlightStrength: 0.18,
    detailHighlightStrength: 0.92,
  }),
  // Hardcover paper favors fine printed/pressed detail over broad gloss.
  paper: defineProfile({
    blurScale: 0.007,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.2,
    detailStrength: 0.82,
    maximumHighlight: 0.045,
    responseBase: 0.965,
    highlightThreshold: 0.945,
    responseHighlightStrength: 0.14,
    detailHighlightStrength: 0.16,
  }),
  // Stretched canvas retains the strongest local weave response.
  canvas: defineProfile({
    blurScale: 0.006,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.22,
    detailStrength: 0.92,
    maximumHighlight: 0.065,
    responseBase: 0.95,
    highlightThreshold: 0.92,
    responseHighlightStrength: 0.22,
    detailHighlightStrength: 0.28,
  }),
  // Matte rubber keeps shallow form and the lowest highlight ceiling.
  rubber: defineProfile({
    blurScale: 0.012,
    minimumBlurSigma: 3,
    broadStructureStrength: 0.44,
    detailStrength: 0.48,
    maximumHighlight: 0.035,
    responseBase: 0.93,
    highlightThreshold: 0.94,
    responseHighlightStrength: 0.12,
    detailHighlightStrength: 0.08,
  }),
});

export const MATERIAL_PROFILE_NAMES = Object.freeze(Object.keys(MATERIAL_PROFILES));
export const SHADOW_TYPES = Object.freeze(['flat', 'foot', 'none']);

export function getMaterialProfile(name) {
  const profile = MATERIAL_PROFILES[name];
  if (!profile) {
    throw new Error(`materialType must be one of: ${MATERIAL_PROFILE_NAMES.join(', ')}`);
  }
  return profile;
}

export function validateShadowType(value) {
  if (!SHADOW_TYPES.includes(value)) {
    throw new Error(`shadowType must be one of: ${SHADOW_TYPES.join(', ')}`);
  }
  return value;
}
