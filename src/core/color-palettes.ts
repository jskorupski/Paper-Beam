import type { PaperId, StudioTier, SwatchDef } from './types';

/**
 * Curated CVD-Safe Tactile Crayon Palette (`CHILD-ERGONOMICS-01`).
 * Paper White is permanently visible in ALL palettes on ALL paper types (`P2-1`).
 */
export const SWATCH_PALETTE: readonly SwatchDef[] = [
  // Play Core (10 CVD-safe colors + Paper White)
  { id: 'vermilion', hex: '#EE3233', label: 'Fire Vermilion', shapeHint: 'circle', tab: 'play' },
  { id: 'tangerine', hex: '#FF7A1A', label: 'Tangerine', shapeHint: 'triangle', tab: 'play' },
  { id: 'sunshine', hex: '#FCD116', label: 'Sunshine Yellow', shapeHint: 'star', tab: 'play' },
  { id: 'mint', hex: '#00A86B', label: 'Mint Leaf Green', shapeHint: 'square', tab: 'play' },
  { id: 'cyan', hex: '#00AEEF', label: 'Sky Cyan', shapeHint: 'diamond', tab: 'play' },
  { id: 'cobalt', hex: '#275DAD', label: 'Ocean Cobalt', shapeHint: 'hex', tab: 'play' },
  { id: 'violet', hex: '#7B4BB7', label: 'Grape Violet', shapeHint: 'triangle', tab: 'play' },
  { id: 'pink', hex: '#FF69B4', label: 'Bubblegum Pink', shapeHint: 'star', tab: 'play' },
  { id: 'cocoa', hex: '#7C4728', label: 'Warm Cocoa', shapeHint: 'square', tab: 'play' },
  { id: 'ink', hex: '#23272F', label: 'Charcoal Ink', shapeHint: 'circle', tab: 'play' },
  { id: 'white', hex: '#FFFFFF', label: 'Paper White', shapeHint: 'diamond', tab: 'play' },

  // Create/Studio Expansion: Pastel Dream & Nature/Skin Tones
  { id: 'peach', hex: '#FFB79E', label: 'Peach Sorbet', shapeHint: 'circle', tab: 'pastel' },
  { id: 'butter', hex: '#FFF099', label: 'Buttercream', shapeHint: 'star', tab: 'pastel' },
  { id: 'lavender', hex: '#C7A9FF', label: 'Dream Lavender', shapeHint: 'diamond', tab: 'pastel' },
  { id: 'mint_ice', hex: '#9BE8C8', label: 'Seafoam Mint', shapeHint: 'square', tab: 'pastel' },
  { id: 'rose', hex: '#FF9EC7', label: 'Cotton Candy', shapeHint: 'triangle', tab: 'pastel' },
  { id: 'peach_skin', hex: '#F4C29F', label: 'Warm Apricot', shapeHint: 'circle', tab: 'nature' },
  { id: 'amber_tan', hex: '#C68642', label: 'Golden Honey', shapeHint: 'hex', tab: 'nature' },
  { id: 'espresso', hex: '#4A2B18', label: 'Deep Espresso', shapeHint: 'square', tab: 'nature' },
];

export interface PaperStockSpec {
  id: PaperId;
  label: string;
  baseHex: string;
  grainAlpha: number;
  isDark: boolean;
}

export const PAPER_STOCKS: Record<PaperId, PaperStockSpec> = {
  warm_ivory: {
    id: 'warm_ivory',
    label: 'Warm Ivory Paper',
    baseHex: '#FCF9F2',
    grainAlpha: 0.08,
    isDark: false,
  },
  cold_press: {
    id: 'cold_press',
    label: 'Cotton Watercolor Paper',
    baseHex: '#F7F5EE',
    grainAlpha: 0.14,
    isDark: false,
  },
  kraft_tan: {
    id: 'kraft_tan',
    label: 'Kraft Craft Paper',
    baseHex: '#E8D4B7',
    grainAlpha: 0.12,
    isDark: false,
  },
  starry_midnight: {
    id: 'starry_midnight',
    label: 'Midnight Paper',
    baseHex: '#1E2542',
    grainAlpha: 0.09,
    isDark: true,
  },
};

export function getSwatchesForTier(tier: StudioTier): readonly SwatchDef[] {
  if (tier === 'play') {
    return SWATCH_PALETTE.filter((s) => s.tab === 'play');
  }
  return SWATCH_PALETTE;
}
