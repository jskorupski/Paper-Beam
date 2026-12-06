import type { SceneStampDef, ThemeId } from '../core/types';

/**
 * 24 curated vector Scene Stamps (4 per theme) in normalized `0..100` SVG space.
 */
export const SCENE_STAMPS: readonly SceneStampDef[] = [
  {
    id: 'stamp-paw',
    theme: 'animals',
    label: 'Paw Print',
    pathData:
      'M50 52 C34 52 24 68 30 82 C36 92 64 92 70 82 C76 68 66 52 50 52 Z M26 38 A10 12 0 1 0 26 37 Z M43 24 A10 12 0 1 0 43 23 Z M61 24 A10 12 0 1 0 61 23 Z M76 38 A10 12 0 1 0 76 37 Z',
  },
  {
    id: 'stamp-fish',
    theme: 'animals',
    label: 'Little Fish',
    pathData: 'M24 50 C36 28 64 28 78 50 C64 72 36 72 24 50 Z M74 50 L92 34 V66 Z',
  },
  {
    id: 'stamp-bone',
    theme: 'animals',
    label: 'Puppy Bone',
    pathData: 'M30 40 A10 10 0 1 1 26 58 A10 10 0 1 1 30 60 H70 A10 10 0 1 1 74 42 A10 10 0 1 1 70 40 Z',
  },
  {
    id: 'stamp-butterfly',
    theme: 'animals',
    label: 'Butterfly',
    pathData:
      'M50 32 V72 M50 48 C30 20 10 34 22 54 C14 70 34 80 50 62 M50 48 C70 20 90 34 78 54 C86 70 66 80 50 62',
  },

  {
    id: 'stamp-crown',
    theme: 'fantasy',
    label: 'Royal Crown',
    pathData: 'M16 74 L22 32 L40 52 L50 24 L60 52 L78 32 L84 74 Z',
  },
  {
    id: 'stamp-wand',
    theme: 'fantasy',
    label: 'Magic Wand',
    pathData: 'M22 80 L58 44 M64 16 L70 30 L85 32 L73 42 L77 56 L64 48 L51 56 L55 42 L43 32 L58 30 Z',
  },
  { id: 'stamp-gem', theme: 'fantasy', label: 'Crystal Gem', pathData: 'M30 24 H70 L88 44 L50 86 L12 44 Z' },
  {
    id: 'stamp-castle',
    theme: 'fantasy',
    label: 'Castle Tower',
    pathData: 'M26 84 V40 H36 V26 L50 14 L64 26 V40 H74 V84 Z',
  },

  {
    id: 'stamp-sun',
    theme: 'nature',
    label: 'Happy Sun',
    pathData: 'M50 28 A22 22 0 1 0 50 72 A22 22 0 1 0 50 28 Z M50 10 V20 M50 80 V90 M10 50 H20 M80 50 H90',
  },
  {
    id: 'stamp-pine',
    theme: 'nature',
    label: 'Pine Tree',
    pathData: 'M50 12 L78 46 H62 L84 74 H56 V90 H44 V74 H16 L38 46 H22 Z',
  },
  {
    id: 'stamp-leaf',
    theme: 'nature',
    label: 'Garden Leaf',
    pathData: 'M22 78 C22 40 48 18 82 18 C82 52 60 78 22 78 Z M22 78 L58 42',
  },
  {
    id: 'stamp-tulip',
    theme: 'nature',
    label: 'Spring Tulip',
    pathData: 'M50 56 V88 M28 24 C28 50 40 60 50 60 C60 60 72 50 72 24 L60 36 L50 20 L40 36 Z',
  },

  {
    id: 'stamp-rocket',
    theme: 'space',
    label: 'Rocket',
    pathData: 'M50 12 C66 30 66 56 60 74 H40 C34 56 34 30 50 12 Z M40 60 L24 78 H40 Z M60 60 L76 78 H60 Z',
  },
  {
    id: 'stamp-planet',
    theme: 'space',
    label: 'Ring Planet',
    pathData: 'M50 30 A20 20 0 1 0 50 70 A20 20 0 1 0 50 30 Z M14 58 C34 44 66 44 86 42',
  },
  {
    id: 'stamp-bolt',
    theme: 'space',
    label: 'Lightning Bolt',
    pathData: 'M56 12 L26 54 H48 L42 88 L74 44 H52 Z',
  },
  {
    id: 'stamp-gear',
    theme: 'space',
    label: 'Robot Gear',
    pathData:
      'M50 34 A16 16 0 1 0 50 66 A16 16 0 1 0 50 34 Z M44 14 H56 V24 H44 Z M44 76 H56 V86 H44 Z M14 44 H24 V56 H14 Z M76 44 H86 V56 H76 Z',
  },

  {
    id: 'stamp-dino-foot',
    theme: 'dinos_ocean',
    label: 'Dino Print',
    pathData:
      'M32 68 C32 48 68 48 68 68 C68 84 32 84 32 68 Z M26 42 L34 24 L42 42 Z M44 38 L50 18 L56 38 Z M58 42 L66 24 L74 42 Z',
  },
  {
    id: 'stamp-wave',
    theme: 'dinos_ocean',
    label: 'Ocean Wave',
    pathData: 'M12 68 C26 36 52 34 62 50 C68 60 54 68 48 58 C66 54 78 66 88 68 V82 H12 Z',
  },
  {
    id: 'stamp-shell',
    theme: 'dinos_ocean',
    label: 'Seashell',
    pathData: 'M50 82 L20 50 C20 26 80 26 80 50 Z',
  },
  {
    id: 'stamp-boat',
    theme: 'dinos_ocean',
    label: 'Sailboat',
    pathData: 'M50 18 V62 M50 20 L78 58 H50 Z M20 66 H80 L70 84 H30 Z',
  },

  {
    id: 'stamp-cupcake',
    theme: 'everyday',
    label: 'Cupcake',
    pathData: 'M24 52 C24 30 76 30 76 52 Z M28 54 H72 L66 84 H34 Z',
  },
  {
    id: 'stamp-balloon',
    theme: 'everyday',
    label: 'Party Balloon',
    pathData:
      'M50 14 C32 14 24 30 24 44 C24 62 42 70 50 70 C58 70 76 62 76 44 C76 30 68 14 50 14 Z M50 70 V92',
  },
  { id: 'stamp-house', theme: 'everyday', label: 'Little House', pathData: 'M18 48 L50 18 L82 48 V84 H18 Z' },
  {
    id: 'stamp-note',
    theme: 'everyday',
    label: 'Music Note',
    pathData: 'M42 74 A10 10 0 1 1 42 54 V22 L76 16 V64 A10 10 0 1 1 76 44',
  },
];

export function getStampsForTheme(theme: ThemeId): readonly SceneStampDef[] {
  return SCENE_STAMPS.filter((s) => s.theme === theme);
}
