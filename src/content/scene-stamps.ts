import type { SceneStampDef, ThemeId } from '../core/types';

/**
 * 24 curated vector Scene Stamps (4 per theme) in normalized `0..100` SVG space.
 * Paths use clean, non-overlapping silhouettes so both filled and outlined stamp modes render without wireframe seams.
 */
export const SCENE_STAMPS: readonly SceneStampDef[] = [
  {
    id: 'stamp-paw',
    theme: 'animals',
    label: 'Paw Print',
    pathData:
      'M50 52 C34 52 24 68 30 82 C36 90 64 90 70 82 C76 68 66 52 50 52 Z M23 32 A7 10 0 1 0 23 52 A7 10 0 1 0 23 32 Z M40 18 A7 10 0 1 0 40 38 A7 10 0 1 0 40 18 Z M60 18 A7 10 0 1 0 60 38 A7 10 0 1 0 60 18 Z M77 32 A7 10 0 1 0 77 52 A7 10 0 1 0 77 32 Z',
  },
  {
    id: 'stamp-fish',
    theme: 'animals',
    label: 'Little Fish',
    pathData:
      'M14 50 C24 30 48 28 66 44 L86 28 C82 42 82 58 86 72 L66 56 C48 72 24 70 14 50 Z M30 42 A4 4 0 1 0 30 50 A4 4 0 1 0 30 42 Z',
  },
  {
    id: 'stamp-bone',
    theme: 'animals',
    label: 'Puppy Bone',
    pathData:
      'M32 42 C32 30 16 28 14 39 C12 45 16 49 20 50 C16 51 12 55 14 61 C16 72 32 70 32 58 H68 C68 70 84 72 86 61 C88 55 84 51 80 50 C84 49 88 45 86 39 C84 28 68 30 68 42 Z',
  },
  {
    id: 'stamp-butterfly',
    theme: 'animals',
    label: 'Butterfly',
    pathData:
      'M45 42 C32 18 10 24 14 44 C16 52 24 54 28 54 C18 58 18 78 34 78 C42 78 45 68 45 60 Z M55 42 C68 18 90 24 86 44 C84 52 76 54 72 54 C82 58 82 78 66 78 C58 78 55 68 55 60 Z M50 32 C54 32 54 38 54 52 C54 66 53 74 50 74 C47 74 46 66 46 52 C46 38 46 32 50 32 Z M48 33 Q42 22 36 20 M52 33 Q58 22 64 20',
  },

  {
    id: 'stamp-crown',
    theme: 'fantasy',
    label: 'Royal Crown',
    pathData: 'M18 74 L14 34 L34 50 L50 22 L66 50 L86 34 L82 74 Q50 78 18 74 Z',
  },
  {
    id: 'stamp-wand',
    theme: 'fantasy',
    label: 'Magic Wand',
    pathData: 'M20 82 L53 47 M64 16 L70 30 L85 32 L73 42 L77 56 L64 48 L51 56 L55 42 L43 32 L58 30 Z',
  },
  {
    id: 'stamp-gem',
    theme: 'fantasy',
    label: 'Crystal Gem',
    pathData: 'M30 24 H70 L88 44 L50 86 L12 44 Z M14 44 H86 M30 24 L38 44 L50 84 L62 44 L70 24',
  },
  {
    id: 'stamp-castle',
    theme: 'fantasy',
    label: 'Castle Tower',
    pathData:
      'M20 86 V42 H26 V34 H32 V42 H36 V28 L50 14 L64 28 V42 H68 V34 H74 V42 H80 V86 H58 V66 A8 8 0 0 0 42 66 V86 Z',
  },

  {
    id: 'stamp-sun',
    theme: 'nature',
    label: 'Happy Sun',
    pathData:
      'M50 30 A20 20 0 1 0 50 70 A20 20 0 1 0 50 30 Z M50 10 V22 M50 78 V90 M10 50 H22 M78 50 H90 M22 22 L30 30 M70 70 L78 78 M78 22 L70 30 M30 70 L22 78',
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
    pathData: 'M22 78 C22 40 48 18 82 18 C82 52 60 78 22 78 Z M16 84 Q42 58 64 36',
  },
  {
    id: 'stamp-tulip',
    theme: 'nature',
    label: 'Spring Tulip',
    pathData:
      'M26 24 C24 50 38 60 50 60 C62 60 76 50 74 24 L61 36 L50 18 L39 36 Z M50 60 V88 M50 84 C34 84 26 72 26 60 C38 62 46 70 50 84 Z M50 84 C66 84 74 72 74 60 C62 62 54 70 50 84 Z',
  },

  {
    id: 'stamp-rocket',
    theme: 'space',
    label: 'Rocket',
    pathData:
      'M50 12 C64 28 66 50 62 66 L76 78 L60 76 L58 70 H42 L40 76 L24 78 L38 66 C34 50 36 28 50 12 Z M50 34 A7 7 0 1 0 50 48 A7 7 0 1 0 50 34 Z M45 78 L50 90 L55 78 Z',
  },
  {
    id: 'stamp-planet',
    theme: 'space',
    label: 'Ring Planet',
    pathData:
      'M30 50 A20 20 0 1 1 69 44 M68 58 A20 20 0 0 1 33 61 M30 48 C10 55 10 66 36 62 C58 58 88 46 86 36 C84 31 74 34 69 39 C76 38 78 41 64 47 C48 54 24 58 24 52 C24 50 27 49 30 48 Z',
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
      'M44 26 L44 14 H56 V26 L63 29 L71 20 L80 29 L71 37 L74 44 H86 V56 H74 L71 63 L80 71 L71 80 L63 71 L56 74 V86 H44 V74 L37 71 L29 80 L20 71 L29 63 L26 56 H14 V44 H26 L29 37 L20 29 L29 20 L37 29 Z M50 39 A11 11 0 1 0 50 61 A11 11 0 1 0 50 39 Z',
  },

  {
    id: 'stamp-dino-foot',
    theme: 'dinos_ocean',
    label: 'Dino Print',
    pathData:
      'M30 68 C30 50 70 50 70 68 C70 84 30 84 30 68 Z M22 44 C18 32 24 22 31 24 C36 26 36 38 32 45 Z M44 40 C43 26 47 16 50 16 C53 16 57 26 56 40 Z M68 45 C64 38 64 26 69 24 C76 22 82 32 78 44 Z',
  },
  {
    id: 'stamp-wave',
    theme: 'dinos_ocean',
    label: 'Ocean Wave',
    pathData:
      'M12 78 C14 52 26 28 54 24 C72 22 82 34 76 48 C72 56 62 56 58 48 C56 42 62 37 66 39 C56 32 42 38 40 52 C38 66 58 70 88 62 V78 Z',
  },
  {
    id: 'stamp-shell',
    theme: 'dinos_ocean',
    label: 'Seashell',
    pathData:
      'M42 82 L38 74 L16 52 C14 36 24 28 32 30 C35 22 44 20 50 24 C56 20 65 22 68 30 C76 28 86 36 84 52 L62 74 L58 82 Z M44 70 L31 35 M50 70 V27 M56 70 L69 35',
  },
  {
    id: 'stamp-boat',
    theme: 'dinos_ocean',
    label: 'Sailboat',
    pathData: 'M50 18 V66 M50 20 L78 58 H50 Z M44 30 L24 58 H44 Z M18 66 H82 L72 84 H28 Z',
  },

  {
    id: 'stamp-cupcake',
    theme: 'everyday',
    label: 'Cupcake',
    pathData:
      'M22 52 C14 44 20 34 30 34 C32 22 44 16 54 14 C52 22 60 26 70 30 C78 34 82 44 76 52 C70 56 62 56 56 52 C50 56 42 56 36 52 C30 56 26 56 22 52 Z M28 57 H72 L66 86 H34 Z',
  },
  {
    id: 'stamp-balloon',
    theme: 'everyday',
    label: 'Party Balloon',
    pathData:
      'M50 12 C32 12 24 28 24 44 C24 60 40 68 50 68 C60 68 76 60 76 44 C76 28 68 12 50 12 Z M46 73 L54 73 L50 68 Z M50 73 Q42 82 52 90',
  },
  {
    id: 'stamp-house',
    theme: 'everyday',
    label: 'Little House',
    pathData: 'M14 50 L50 18 L64 30 V20 H74 V39 L86 50 H78 V84 H58 V66 A8 8 0 0 0 42 66 V84 H22 V50 Z',
  },
  {
    id: 'stamp-note',
    theme: 'everyday',
    label: 'Music Note',
    pathData:
      'M34 24 L80 14 V62 C80 70 72 76 62 74 C54 72 52 64 58 58 C62 54 68 54 72 56 V28 L42 35 V70 C42 78 34 84 24 82 C16 80 14 72 20 66 C24 62 30 62 34 64 Z',
  },
];

export function getStampsForTheme(theme: ThemeId): readonly SceneStampDef[] {
  return SCENE_STAMPS.filter((s) => s.theme === theme);
}
