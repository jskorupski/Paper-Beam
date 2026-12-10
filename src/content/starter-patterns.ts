import type { StarterPatternDef } from '../core/types';

/**
 * 12 curated seamless starter patterns for PaperBeam's Pattern Studio & Pattern Brush (`M4`).
 */
export const STARTER_PATTERNS: readonly StarterPatternDef[] = [
  {
    id: 'pat-polka',
    label: 'Polka Dots',
    tiling: 'brick',
    bgHex: '#FFF6E5',
    accentHex: '#EE3233',
    motif: 'polka',
  },
  {
    id: 'pat-stars',
    label: 'Twinkle Stars',
    tiling: 'brick',
    bgHex: '#1E2542',
    accentHex: '#FCD116',
    motif: 'stars',
  },
  {
    id: 'pat-hearts',
    label: 'Happy Hearts',
    tiling: 'grid',
    bgHex: '#FFEAF2',
    accentHex: '#FF4F9A',
    motif: 'hearts',
  },
  {
    id: 'pat-stripes',
    label: 'Candy Stripes',
    tiling: 'grid',
    bgHex: '#FCF9F2',
    accentHex: '#00AEEF',
    motif: 'stripes',
  },
  {
    id: 'pat-waves',
    label: 'Ocean Waves',
    tiling: 'grid',
    bgHex: '#E6F7FF',
    accentHex: '#275DAD',
    motif: 'waves',
  },
  {
    id: 'pat-checkers',
    label: 'Picnic Checkers',
    tiling: 'grid',
    bgHex: '#FFF9F0',
    accentHex: '#FF7A1A',
    motif: 'checkers',
  },
  {
    id: 'pat-diamonds',
    label: 'Gem Diamonds',
    tiling: 'grid',
    bgHex: '#F3EEFF',
    accentHex: '#7B4BB7',
    motif: 'diamonds',
  },
  {
    id: 'pat-confetti',
    label: 'Party Confetti',
    tiling: 'grid',
    bgHex: '#FFFDF7',
    accentHex: '#00A86B',
    motif: 'confetti',
  },
  {
    id: 'pat-florals',
    label: 'Daisy Blooms',
    tiling: 'half_drop',
    bgHex: '#FFF4E8',
    accentHex: '#FF69B4',
    motif: 'florals',
  },
  {
    id: 'pat-fish',
    label: 'Little Fishies',
    tiling: 'brick',
    bgHex: '#DCF4FF',
    accentHex: '#FF7A1A',
    motif: 'fish',
  },
  {
    id: 'pat-planets',
    label: 'Space Planets',
    tiling: 'half_drop',
    bgHex: '#1C2240',
    accentHex: '#00AEEF',
    motif: 'planets',
  },
  {
    id: 'pat-leaves',
    label: 'Forest Leaves',
    tiling: 'brick',
    bgHex: '#ECF9F0',
    accentHex: '#00A86B',
    motif: 'leaves',
  },
];

export function getStarterPatternById(id: string): StarterPatternDef | undefined {
  return STARTER_PATTERNS.find((p) => p.id === id);
}
