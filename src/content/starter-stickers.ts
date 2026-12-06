import type { CuratedStickerDef, ThemeId } from '../core/types';

/**
 * 72 curated child-friendly stickers (12 per theme) in normalized `0..100` SVG coordinates.
 * All coordinates and curve control points stay within `6..94` so cartoon strokes and 14px die-cut
 * vinyl halos never clip.
 */
export const CURATED_STICKERS: readonly CuratedStickerDef[] = [
  // ==========================================
  // ANIMALS (12)
  // ==========================================
  {
    id: 'stk-cat',
    theme: 'animals',
    label: 'Happy Cat',
    fillHex: '#FF9E44',
    accentHex: '#FFE0B5',
    pathData:
      'M24 44 L22 18 L40 30 Q50 28 60 30 L78 18 L76 44 C84 54 82 78 50 82 C18 78 16 54 24 44 Z M38 50 A3 3 0 1 0 38 56 A3 3 0 1 0 38 50 Z M62 50 A3 3 0 1 0 62 56 A3 3 0 1 0 62 50 Z M47 60 H53 L50 64 Z M42 66 Q50 72 58 66 M18 56 H30 M18 64 H30 M70 56 H82 M70 64 H82',
  },
  {
    id: 'stk-puppy',
    theme: 'animals',
    label: 'Playful Puppy',
    fillHex: '#C68642',
    accentHex: '#F4C29F',
    pathData:
      'M28 36 C16 36 14 58 22 66 C26 68 30 62 30 56 C32 72 38 82 50 82 C62 82 68 72 70 56 C70 62 74 68 78 66 C86 58 84 36 72 36 C68 24 32 24 28 36 Z M38 46 A3 3 0 1 0 38 52 A3 3 0 1 0 38 46 Z M62 46 A3 3 0 1 0 62 52 A3 3 0 1 0 62 46 Z M46 58 H54 L50 64 Z M43 68 Q50 74 57 68',
  },
  {
    id: 'stk-bunny',
    theme: 'animals',
    label: 'Floppy Bunny',
    fillHex: '#FF9EC7',
    accentHex: '#FFF0F6',
    pathData:
      'M34 44 C26 16 36 10 44 20 C48 26 48 36 46 42 H54 C52 36 52 26 56 20 C64 10 74 16 66 44 C78 52 78 78 50 82 C22 78 22 52 34 44 Z M39 54 A3 3 0 1 0 39 60 A3 3 0 1 0 39 54 Z M61 54 A3 3 0 1 0 61 60 A3 3 0 1 0 61 54 Z M47 64 H53 L50 68 Z M44 71 Q50 76 56 71',
  },
  {
    id: 'stk-bear',
    theme: 'animals',
    label: 'Teddy Bear',
    fillHex: '#A66A3E',
    accentHex: '#E8C39E',
    pathData:
      'M24 34 A10 10 0 1 1 38 24 C44 21 56 21 62 24 A10 10 0 1 1 76 34 C82 44 82 78 50 82 C18 78 18 44 24 34 Z M38 46 A3 3 0 1 0 38 52 A3 3 0 1 0 38 46 Z M62 46 A3 3 0 1 0 62 52 A3 3 0 1 0 62 46 Z M42 62 C42 54 58 54 58 62 C58 72 42 72 42 62 Z M47 59 H53 L50 63 Z',
  },
  {
    id: 'stk-fox',
    theme: 'animals',
    label: 'Clever Fox',
    fillHex: '#FF7A1A',
    accentHex: '#FFF5E6',
    pathData:
      'M22 44 L18 18 L40 30 Q50 28 60 30 L82 18 L78 44 L86 58 L50 82 L14 58 Z M37 48 A3 3 0 1 0 37 54 A3 3 0 1 0 37 48 Z M63 48 A3 3 0 1 0 63 54 A3 3 0 1 0 63 48 Z M46 72 H54 L50 77 Z M26 56 Q38 64 50 72 Q62 64 74 56',
  },
  {
    id: 'stk-owl',
    theme: 'animals',
    label: 'Wise Owl',
    fillHex: '#7B4BB7',
    accentHex: '#FCD116',
    pathData:
      'M26 24 L36 30 Q50 26 64 30 L74 24 L76 46 C82 64 72 84 50 84 C28 84 18 64 24 46 Z M38 42 A8 8 0 1 0 38 58 A8 8 0 1 0 38 42 Z M62 42 A8 8 0 1 0 62 58 A8 8 0 1 0 62 42 Z M46 56 H54 L50 64 Z M36 72 Q50 78 64 72',
  },
  {
    id: 'stk-frog',
    theme: 'animals',
    label: 'Smiling Frog',
    fillHex: '#00A86B',
    accentHex: '#9BE8C8',
    pathData:
      'M26 38 A10 10 0 1 1 42 32 Q50 30 58 32 A10 10 0 1 1 74 38 C86 46 84 78 50 80 C16 78 14 46 26 38 Z M34 32 A3 3 0 1 0 34 38 A3 3 0 1 0 34 32 Z M66 32 A3 3 0 1 0 66 38 A3 3 0 1 0 66 32 Z M30 58 Q50 72 70 58',
  },
  {
    id: 'stk-chick',
    theme: 'animals',
    label: 'Little Chick',
    fillHex: '#FCD116',
    accentHex: '#FF7A1A',
    pathData:
      'M44 22 Q50 12 54 20 Q60 14 58 24 C74 28 80 44 76 62 C74 78 62 84 50 84 C38 84 26 78 24 62 C20 44 26 28 44 22 Z M38 44 A3 3 0 1 0 38 50 A3 3 0 1 0 38 44 Z M62 44 A3 3 0 1 0 62 50 A3 3 0 1 0 62 44 Z M44 54 H56 L50 62 Z',
  },
  {
    id: 'stk-panda',
    theme: 'animals',
    label: 'Cute Panda',
    fillHex: '#FCF9F2',
    accentHex: '#23272F',
    pathData:
      'M24 32 A9 9 0 1 1 38 22 Q50 20 62 22 A9 9 0 1 1 76 32 C84 44 82 78 50 82 C18 78 16 44 24 32 Z M34 44 A6 7 0 1 0 34 58 A6 7 0 1 0 34 44 Z M66 44 A6 7 0 1 0 66 58 A6 7 0 1 0 66 44 Z M47 62 H53 L50 66 Z M43 70 Q50 75 57 70',
  },
  {
    id: 'stk-butterfly',
    theme: 'animals',
    label: 'Flutter Butterfly',
    fillHex: '#FF69B4',
    accentHex: '#FCD116',
    pathData:
      'M46 42 C32 16 12 22 14 44 C16 52 24 56 30 56 C18 60 20 80 36 80 C44 80 46 68 46 60 Z M54 42 C68 16 88 22 86 44 C84 52 76 56 70 56 C82 60 80 80 64 80 C56 80 54 68 54 60 Z M50 30 C54 30 54 38 54 52 C54 68 53 76 50 76 C47 76 46 68 46 52 C46 38 46 30 50 30 Z M48 30 Q40 18 34 16 M52 30 Q60 18 66 16',
  },
  {
    id: 'stk-ladybug',
    theme: 'animals',
    label: 'Lucky Ladybug',
    fillHex: '#EE3233',
    accentHex: '#23272F',
    pathData:
      'M36 28 C36 18 64 18 64 28 C78 34 84 52 80 70 C74 82 62 86 50 86 C38 86 26 82 20 70 C16 52 22 34 36 28 Z M50 32 V85 M36 28 H64 M34 46 A4 4 0 1 0 34 54 A4 4 0 1 0 34 46 Z M66 46 A4 4 0 1 0 66 54 A4 4 0 1 0 66 46 Z M36 66 A4 4 0 1 0 36 74 A4 4 0 1 0 36 66 Z M64 66 A4 4 0 1 0 64 74 A4 4 0 1 0 64 66 Z M42 18 L34 12 M58 18 L66 12',
  },
  {
    id: 'stk-bee',
    theme: 'animals',
    label: 'Buzzy Bee',
    fillHex: '#FCD116',
    accentHex: '#23272F',
    pathData:
      'M34 36 C24 18 44 12 50 28 C56 12 76 18 66 36 C82 40 88 54 84 66 C80 78 64 82 50 82 C36 82 20 78 16 66 C12 54 18 40 34 36 Z M32 46 V74 M48 42 V80 M64 44 V76 M74 52 A3 3 0 1 0 74 58 A3 3 0 1 0 74 52 Z',
  },

  // ==========================================
  // FANTASY (12)
  // ==========================================
  {
    id: 'stk-unicorn',
    theme: 'fantasy',
    label: 'Magic Unicorn',
    fillHex: '#FFB7E0',
    accentHex: '#FCD116',
    pathData:
      'M44 30 L50 10 L56 30 C68 32 76 42 78 58 L64 76 L34 76 C22 68 22 44 34 34 L28 22 Z M44 46 A3 3 0 1 0 44 52 A3 3 0 1 0 44 46 Z M62 54 A3 3 0 1 0 62 60 A3 3 0 1 0 62 54 Z M47 20 H53',
  },
  {
    id: 'stk-crown',
    theme: 'fantasy',
    label: 'Royal Crown',
    fillHex: '#FCD116',
    accentHex: '#EE3233',
    pathData:
      'M16 74 L12 32 L34 50 L50 20 L66 50 L88 32 L84 74 Q50 80 16 74 Z M50 52 A5 5 0 1 0 50 62 A5 5 0 1 0 50 52 Z M28 58 A3 3 0 1 0 28 64 A3 3 0 1 0 28 58 Z M72 58 A3 3 0 1 0 72 64 A3 3 0 1 0 72 58 Z',
  },
  {
    id: 'stk-wand',
    theme: 'fantasy',
    label: 'Magic Wand',
    fillHex: '#C7A9FF',
    accentHex: '#FCD116',
    pathData:
      'M16 84 L52 48 L56 52 L20 88 Z M62 14 L68 28 L84 30 L72 40 L76 56 L62 48 L48 56 L52 40 L40 30 L56 28 Z',
  },
  {
    id: 'stk-castle',
    theme: 'fantasy',
    label: 'Fairy Castle',
    fillHex: '#7B4BB7',
    accentHex: '#FF9EC7',
    pathData:
      'M18 86 V42 H26 V32 H32 V42 H38 V28 L50 12 L62 28 V42 H68 V32 H74 V42 H82 V86 H58 V66 A8 8 0 0 0 42 66 V86 Z M50 30 A4 4 0 1 0 50 38 A4 4 0 1 0 50 30 Z',
  },
  {
    id: 'stk-dragon',
    theme: 'fantasy',
    label: 'Baby Dragon',
    fillHex: '#00A86B',
    accentHex: '#FCD116',
    pathData:
      'M26 42 L16 26 L36 30 C46 22 64 24 70 36 L86 28 L76 48 C82 64 72 82 50 84 C28 84 18 68 26 42 Z M44 42 A3 3 0 1 0 44 48 A3 3 0 1 0 44 42 Z M38 66 Q50 74 64 66 M36 54 H44 M56 54 H64',
  },
  {
    id: 'stk-mermaid',
    theme: 'fantasy',
    label: 'Mermaid Tail',
    fillHex: '#00AEEF',
    accentHex: '#9BE8C8',
    pathData:
      'M38 18 H62 C62 42 56 58 52 68 L74 78 C66 88 54 88 50 78 C46 88 34 88 26 78 L48 68 C44 58 38 42 38 18 Z M42 36 Q50 42 58 36 M44 50 Q50 56 56 50',
  },
  {
    id: 'stk-wizard-hat',
    theme: 'fantasy',
    label: 'Wizard Hat',
    fillHex: '#275DAD',
    accentHex: '#FCD116',
    pathData:
      'M14 76 Q50 66 86 76 Q86 84 50 84 Q14 84 14 76 Z M28 72 L50 14 L72 72 Z M50 38 L53 45 L60 46 L55 51 L56 58 L50 54 L44 58 L45 51 L40 46 L47 45 Z',
  },
  {
    id: 'stk-gem',
    theme: 'fantasy',
    label: 'Crystal Gem',
    fillHex: '#00D2FF',
    accentHex: '#E0F7FF',
    pathData: 'M30 22 H70 L88 44 L50 86 L12 44 Z M14 44 H86 M30 22 L38 44 L50 84 L62 44 L70 22',
  },
  {
    id: 'stk-potion',
    theme: 'fantasy',
    label: 'Magic Potion',
    fillHex: '#FF69B4',
    accentHex: '#C7A9FF',
    pathData:
      'M40 16 H60 V26 H56 V36 C74 44 78 66 68 80 C62 86 38 86 32 80 C22 66 26 44 44 36 V26 H40 Z M28 58 Q50 66 72 58 M44 68 A3 3 0 1 0 44 74 A3 3 0 1 0 44 68 Z',
  },
  {
    id: 'stk-fairy-wing',
    theme: 'fantasy',
    label: 'Fairy Wings',
    fillHex: '#C7A9FF',
    accentHex: '#FFF099',
    pathData:
      'M48 48 C34 18 12 22 14 46 C16 58 28 60 36 58 C24 66 26 84 40 82 C46 80 48 68 48 56 Z M52 48 C66 18 88 22 86 46 C84 58 72 60 64 58 C76 66 74 84 60 82 C54 80 52 68 52 56 Z',
  },
  {
    id: 'stk-toadstool',
    theme: 'fantasy',
    label: 'Fairy Toadstool',
    fillHex: '#EE3233',
    accentHex: '#FCF9F2',
    pathData:
      'M16 52 C18 22 82 22 84 52 Z M38 52 V82 C38 86 62 86 62 82 V52 Z M34 34 A4 4 0 1 0 34 42 A4 4 0 1 0 34 34 Z M54 28 A5 5 0 1 0 54 38 A5 5 0 1 0 54 28 Z M68 38 A3 3 0 1 0 68 44 A3 3 0 1 0 68 38 Z',
  },
  {
    id: 'stk-pegasus-wing',
    theme: 'fantasy',
    label: 'Winged Heart',
    fillHex: '#FF69B4',
    accentHex: '#FFE0F0',
    pathData:
      'M50 74 C50 74 30 60 28 46 C26 34 42 30 50 40 C58 30 74 34 72 46 C70 60 50 74 50 74 Z M28 48 L12 36 L16 52 L10 58 L26 60 Z M72 48 L88 36 L84 52 L90 58 L74 60 Z',
  },

  // ==========================================
  // NATURE (12)
  // ==========================================
  {
    id: 'stk-sun',
    theme: 'nature',
    label: 'Smiling Sun',
    fillHex: '#FCD116',
    accentHex: '#FF7A1A',
    pathData:
      'M50 30 A20 20 0 1 0 50 70 A20 20 0 1 0 50 30 Z M50 10 V22 M50 78 V90 M10 50 H22 M78 50 H90 M22 22 L30 30 M70 70 L78 78 M78 22 L70 30 M30 70 L22 78 M42 46 A2 2 0 1 0 42 50 A2 2 0 1 0 42 46 Z M58 46 A2 2 0 1 0 58 50 A2 2 0 1 0 58 46 Z M42 56 Q50 62 58 56',
  },
  {
    id: 'stk-rainbow',
    theme: 'nature',
    label: 'Happy Rainbow',
    fillHex: '#FF7A1A',
    accentHex: '#00AEEF',
    pathData:
      'M14 68 A36 36 0 0 1 86 68 H74 A24 24 0 0 0 26 68 Z M26 68 A24 24 0 0 1 74 68 H62 A12 12 0 0 0 38 68 Z M12 72 A10 10 0 1 1 32 72 A8 8 0 1 1 36 82 H16 A8 8 0 1 1 12 72 Z M64 72 A8 8 0 1 1 68 72 A10 10 0 1 1 88 72 A8 8 0 1 1 84 82 H64 Z',
  },
  {
    id: 'stk-cloud',
    theme: 'nature',
    label: 'Fluffy Cloud',
    fillHex: '#E0F4FF',
    accentHex: '#FFFFFF',
    pathData:
      'M24 72 H76 A14 14 0 0 0 78 44 A18 18 0 0 0 44 34 A16 16 0 0 0 20 48 A13 13 0 0 0 24 72 Z M40 52 A2 2 0 1 0 40 56 A2 2 0 1 0 40 52 Z M60 52 A2 2 0 1 0 60 56 A2 2 0 1 0 60 52 Z M44 60 Q50 65 56 60',
  },
  {
    id: 'stk-daisy',
    theme: 'nature',
    label: 'Spring Daisy',
    fillHex: '#FF9EC7',
    accentHex: '#FCD116',
    pathData:
      'M50 38 A10 14 0 1 1 62 50 A14 10 0 1 1 50 62 A10 14 0 1 1 38 50 A14 10 0 1 1 50 38 Z M50 12 A10 12 0 1 1 50 36 A10 12 0 1 1 50 12 Z M50 64 A10 12 0 1 1 50 88 A10 12 0 1 1 50 64 Z M12 50 A12 10 0 1 1 36 50 A12 10 0 1 1 12 50 Z M64 50 A12 10 0 1 1 88 50 A12 10 0 1 1 64 50 Z',
  },
  {
    id: 'stk-tulip',
    theme: 'nature',
    label: 'Bright Tulip',
    fillHex: '#EE3233',
    accentHex: '#00A86B',
    pathData:
      'M26 22 C24 48 38 58 50 58 C62 58 76 48 74 22 L62 34 L50 16 L38 34 Z M50 58 V88 M50 84 C34 84 26 72 26 60 C38 62 46 70 50 84 Z M50 84 C66 84 74 72 74 60 C62 62 54 70 50 84 Z',
  },
  {
    id: 'stk-oak-leaf',
    theme: 'nature',
    label: 'Autumn Leaf',
    fillHex: '#FF7A1A',
    accentHex: '#FCD116',
    pathData:
      'M50 14 L64 32 L78 28 L72 46 L86 56 L66 68 L70 80 H30 L34 68 L14 56 L28 46 L22 28 L36 32 Z M50 28 V88 M50 52 L34 44 M50 52 L66 44',
  },
  {
    id: 'stk-pine-tree',
    theme: 'nature',
    label: 'Pine Tree',
    fillHex: '#00A86B',
    accentHex: '#7C4728',
    pathData: 'M50 12 L78 44 H62 L84 72 H56 V88 H44 V72 H16 L38 44 H22 Z',
  },
  {
    id: 'stk-acorn',
    theme: 'nature',
    label: 'Little Acorn',
    fillHex: '#C68642',
    accentHex: '#7C4728',
    pathData:
      'M46 14 H54 V24 C70 24 78 34 78 44 H22 C22 34 30 24 46 24 Z M26 44 H74 C74 68 62 84 50 86 C38 84 26 68 26 44 Z M34 34 L44 26 M48 34 L58 26 M62 34 L70 28',
  },
  {
    id: 'stk-raindrop',
    theme: 'nature',
    label: 'Raindrop',
    fillHex: '#00AEEF',
    accentHex: '#E0F7FF',
    pathData: 'M50 14 C68 38 78 54 78 66 A28 28 0 0 1 22 66 C22 54 32 38 50 14 Z M38 56 Q34 66 42 74',
  },
  {
    id: 'stk-moon-crescent',
    theme: 'nature',
    label: 'Crescent Moon',
    fillHex: '#FFF099',
    accentHex: '#FCD116',
    pathData:
      'M62 18 A32 32 0 1 0 80 72 A26 26 0 0 1 62 18 Z M68 34 L71 40 L78 41 L73 46 L74 52 L68 49 L62 52 L63 46 L58 41 L65 40 Z',
  },
  {
    id: 'stk-cherry-blossom',
    theme: 'nature',
    label: 'Blossom Flower',
    fillHex: '#FF9EC7',
    accentHex: '#FFF099',
    pathData:
      'M50 14 C62 14 66 32 54 44 C70 36 86 44 82 58 C78 70 62 66 54 56 C64 70 58 88 46 86 C36 84 36 68 46 56 C32 68 16 62 18 48 C20 36 36 38 46 44 C36 30 38 14 50 14 Z M50 44 A6 6 0 1 0 50 56 A6 6 0 1 0 50 44 Z',
  },
  {
    id: 'stk-cactus',
    theme: 'nature',
    label: 'Cute Cactus',
    fillHex: '#00A86B',
    accentHex: '#FF69B4',
    pathData:
      'M40 86 V54 H26 A8 8 0 0 1 18 46 V36 A6 6 0 0 1 30 36 V44 H40 V24 A10 10 0 0 1 60 24 V48 H70 V34 A6 6 0 0 1 82 34 V50 A8 8 0 0 1 74 58 H60 V86 Z M46 34 V40 M54 46 V52 M46 62 V68',
  },

  // ==========================================
  // SPACE (12)
  // ==========================================
  {
    id: 'stk-rocket',
    theme: 'space',
    label: 'Space Rocket',
    fillHex: '#EE3233',
    accentHex: '#00AEEF',
    pathData:
      'M50 12 C64 28 66 50 62 66 L76 78 L60 76 L58 70 H42 L40 76 L24 78 L38 66 C34 50 36 28 50 12 Z M50 34 A7 7 0 1 0 50 48 A7 7 0 1 0 50 34 Z M44 78 L50 90 L56 78 Z',
  },
  {
    id: 'stk-saturn',
    theme: 'space',
    label: 'Ringed Planet',
    fillHex: '#FF7A1A',
    accentHex: '#FCD116',
    pathData:
      'M30 50 A20 20 0 1 1 70 50 A20 20 0 1 1 30 50 Z M12 58 C10 48 26 42 50 44 C74 46 90 54 88 64 C86 72 68 70 46 66 C24 62 14 64 12 58 Z',
  },
  {
    id: 'stk-ufo',
    theme: 'space',
    label: 'Friendly UFO',
    fillHex: '#00AEEF',
    accentHex: '#9BE8C8',
    pathData:
      'M32 46 C32 28 68 28 68 46 C82 50 88 58 84 64 C76 72 24 72 16 64 C12 58 18 50 32 46 Z M30 58 A3 3 0 1 0 30 64 A3 3 0 1 0 30 58 Z M50 58 A3 3 0 1 0 50 64 A3 3 0 1 0 50 58 Z M70 58 A3 3 0 1 0 70 64 A3 3 0 1 0 70 58 Z M38 72 L30 86 M50 72 V88 M62 72 L70 86',
  },
  {
    id: 'stk-astronaut',
    theme: 'space',
    label: 'Space Helmet',
    fillHex: '#FCF9F2',
    accentHex: '#00AEEF',
    pathData:
      'M24 48 A26 26 0 1 1 76 48 V74 C76 80 24 80 24 74 Z M32 42 C32 30 68 30 68 42 C68 58 32 58 32 42 Z M42 44 A2 2 0 1 0 42 48 A2 2 0 1 0 42 44 Z M58 44 A2 2 0 1 0 58 48 A2 2 0 1 0 58 44 Z',
  },
  {
    id: 'stk-shooting-star',
    theme: 'space',
    label: 'Shooting Star',
    fillHex: '#FCD116',
    accentHex: '#FF9EC7',
    pathData:
      'M62 16 L68 30 L84 32 L72 42 L76 58 L62 50 L48 58 L52 42 L40 32 L56 30 Z M44 52 L14 82 M52 60 L28 84 M36 44 L14 66',
  },
  {
    id: 'stk-robot',
    theme: 'space',
    label: 'Toy Robot',
    fillHex: '#275DAD',
    accentHex: '#00D2FF',
    pathData:
      'M50 14 V26 M46 14 A4 4 0 1 0 54 14 A4 4 0 1 0 46 14 Z M26 26 H74 V66 H26 Z M38 40 A4 4 0 1 0 38 48 A4 4 0 1 0 38 40 Z M62 40 A4 4 0 1 0 62 48 A4 4 0 1 0 62 40 Z M38 56 H62 M18 38 H26 V54 H18 Z M74 38 H82 V54 H74 Z M34 66 V84 H46 V66 M54 66 V84 H66 V66',
  },
  {
    id: 'stk-meteor',
    theme: 'space',
    label: 'Space Comet',
    fillHex: '#C7A9FF',
    accentHex: '#FCD116',
    pathData:
      'M34 50 A18 18 0 1 0 66 66 L86 24 L44 42 Z M28 60 A4 4 0 1 0 28 68 A4 4 0 1 0 28 60 Z M42 68 A3 3 0 1 0 42 74 A3 3 0 1 0 42 68 Z',
  },
  {
    id: 'stk-crescent-planet',
    theme: 'space',
    label: 'Crater Moon',
    fillHex: '#FFE082',
    accentHex: '#E8C568',
    pathData:
      'M50 16 A34 34 0 1 0 50 84 A34 34 0 1 0 50 16 Z M36 34 A6 6 0 1 0 36 46 A6 6 0 1 0 36 34 Z M62 44 A8 8 0 1 0 62 60 A8 8 0 1 0 62 44 Z M42 62 A5 5 0 1 0 42 72 A5 5 0 1 0 42 62 Z',
  },
  {
    id: 'stk-satellite',
    theme: 'space',
    label: 'Space Satellite',
    fillHex: '#00AEEF',
    accentHex: '#FCD116',
    pathData:
      'M38 36 H62 V64 H38 Z M14 40 H36 V60 H14 Z M64 40 H86 V60 H64 Z M25 40 V60 M75 40 V60 M50 64 V78 M42 78 A8 8 0 0 1 58 78',
  },
  {
    id: 'stk-alien',
    theme: 'space',
    label: 'Silly Alien',
    fillHex: '#00D285',
    accentHex: '#C7A9FF',
    pathData:
      'M50 14 V24 M46 14 A4 4 0 1 0 54 14 A4 4 0 1 0 46 14 Z M24 52 C24 30 76 30 76 52 C76 74 62 84 50 84 C38 84 24 74 24 52 Z M36 46 A4 5 0 1 0 36 56 A4 5 0 1 0 36 46 Z M50 40 A4 5 0 1 0 50 50 A4 5 0 1 0 50 40 Z M64 46 A4 5 0 1 0 64 56 A4 5 0 1 0 64 46 Z M40 66 Q50 74 60 66',
  },
  {
    id: 'stk-lightning',
    theme: 'space',
    label: 'Bolt Spark',
    fillHex: '#FCD116',
    accentHex: '#FF7A1A',
    pathData: 'M56 12 L26 54 H48 L42 88 L74 44 H52 Z',
  },
  {
    id: 'stk-galaxy-swirl',
    theme: 'space',
    label: 'Starburst',
    fillHex: '#FF69B4',
    accentHex: '#FCD116',
    pathData:
      'M50 12 L58 38 L86 38 L64 54 L72 82 L50 66 L28 82 L36 54 L14 38 L42 38 Z M50 44 A6 6 0 1 0 50 56 A6 6 0 1 0 50 44 Z',
  },

  // ==========================================
  // DINOS & OCEAN (12)
  // ==========================================
  {
    id: 'stk-bronto',
    theme: 'dinos_ocean',
    label: 'Long-Neck Dino',
    fillHex: '#00A86B',
    accentHex: '#9BE8C8',
    pathData:
      'M20 74 C18 54 34 44 54 46 L60 22 C62 14 78 14 80 24 C82 30 72 34 68 32 L64 58 C70 66 68 78 66 84 H56 V72 H36 V84 H26 V74 Z M70 20 A2 2 0 1 0 70 24 A2 2 0 1 0 70 20 Z',
  },
  {
    id: 'stk-trex',
    theme: 'dinos_ocean',
    label: 'Happy T-Rex',
    fillHex: '#FF7A1A',
    accentHex: '#FCD116',
    pathData:
      'M44 20 H74 C82 20 84 36 74 38 H60 L64 54 C68 66 62 78 58 86 H46 V70 L20 76 L32 54 C30 36 36 20 44 20 Z M54 26 A2 2 0 1 0 54 30 A2 2 0 1 0 54 26 Z M66 48 H76',
  },
  {
    id: 'stk-dino-egg',
    theme: 'dinos_ocean',
    label: 'Cracked Dino Egg',
    fillHex: '#9BE8C8',
    accentHex: '#FCD116',
    pathData:
      'M50 14 C68 14 78 44 78 64 C78 80 66 86 50 86 C34 86 22 80 22 64 C22 44 32 14 50 14 Z M24 52 L36 44 L48 56 L62 42 L76 52 M36 66 A4 4 0 1 0 36 74 A4 4 0 1 0 36 66 Z M60 62 A5 5 0 1 0 60 72 A5 5 0 1 0 60 62 Z',
  },
  {
    id: 'stk-dino-paw',
    theme: 'dinos_ocean',
    label: 'Dino Footprint',
    fillHex: '#7B4BB7',
    accentHex: '#C7A9FF',
    pathData:
      'M30 68 C30 50 70 50 70 68 C70 84 30 84 30 68 Z M22 44 C18 32 24 22 31 24 C36 26 36 38 32 45 Z M44 40 C43 26 47 16 50 16 C53 16 57 26 56 40 Z M68 45 C64 38 64 26 69 24 C76 22 82 32 78 44 Z',
  },
  {
    id: 'stk-whale',
    theme: 'dinos_ocean',
    label: 'Spouting Whale',
    fillHex: '#00AEEF',
    accentHex: '#E0F7FF',
    pathData:
      'M16 58 C16 38 36 34 56 38 C68 40 72 52 72 60 L86 48 L82 64 L88 72 L68 68 C58 80 16 78 16 58 Z M46 36 V20 M46 24 Q38 14 32 22 M46 24 Q54 14 60 22 M30 52 A3 3 0 1 0 30 58 A3 3 0 1 0 30 52 Z',
  },
  {
    id: 'stk-octopus',
    theme: 'dinos_ocean',
    label: 'Baby Octopus',
    fillHex: '#FF69B4',
    accentHex: '#FFB7E0',
    pathData:
      'M30 46 C30 22 70 22 70 46 C78 58 86 68 80 76 C74 82 68 70 64 64 C64 76 62 86 56 86 C52 86 50 74 50 66 C50 74 48 86 44 86 C38 86 36 76 36 64 C32 70 26 82 20 76 C14 68 22 58 30 46 Z M42 40 A3 3 0 1 0 42 46 A3 3 0 1 0 42 40 Z M58 40 A3 3 0 1 0 58 46 A3 3 0 1 0 58 40 Z',
  },
  {
    id: 'stk-dolphin',
    theme: 'dinos_ocean',
    label: 'Jumping Dolphin',
    fillHex: '#275DAD',
    accentHex: '#00D2FF',
    pathData:
      'M16 64 C24 32 54 22 76 42 L88 46 L78 54 C64 50 48 54 38 68 L44 82 L30 76 L18 84 L24 70 Z M62 40 A2 2 0 1 0 62 44 A2 2 0 1 0 62 40 Z',
  },
  {
    id: 'stk-crab',
    theme: 'dinos_ocean',
    label: 'Beach Crab',
    fillHex: '#EE3233',
    accentHex: '#FF7A1A',
    pathData:
      'M26 58 C26 42 74 42 74 58 C74 74 26 74 26 58 Z M28 46 L16 32 A8 8 0 1 1 28 24 L34 44 M72 46 L84 32 A8 8 0 1 0 72 24 L66 44 M26 62 L14 70 M28 68 L18 80 M74 62 L86 70 M72 68 L82 80 M42 52 A2 2 0 1 0 42 56 A2 2 0 1 0 42 52 Z M58 52 A2 2 0 1 0 58 56 A2 2 0 1 0 58 52 Z',
  },
  {
    id: 'stk-starfish',
    theme: 'dinos_ocean',
    label: 'Sea Starfish',
    fillHex: '#FF7A1A',
    accentHex: '#FFE0B5',
    pathData:
      'M50 14 L60 36 L84 38 L66 54 L72 80 L50 66 L28 80 L34 54 L16 38 L40 36 Z M44 46 A2 2 0 1 0 44 50 A2 2 0 1 0 44 46 Z M56 46 A2 2 0 1 0 56 50 A2 2 0 1 0 56 46 Z M46 54 Q50 58 54 54',
  },
  {
    id: 'stk-seashell',
    theme: 'dinos_ocean',
    label: 'Scallop Shell',
    fillHex: '#FFB79E',
    accentHex: '#FFF0E6',
    pathData:
      'M42 82 L38 74 L16 52 C14 36 24 28 32 30 C35 22 44 20 50 24 C56 20 65 22 68 30 C76 28 86 36 84 52 L62 74 L58 82 Z M44 70 L32 36 M50 70 V26 M56 70 L68 36',
  },
  {
    id: 'stk-sailboat',
    theme: 'dinos_ocean',
    label: 'Paper Sailboat',
    fillHex: '#FCD116',
    accentHex: '#EE3233',
    pathData: 'M50 16 V66 M50 18 L78 58 H50 Z M44 28 L24 58 H44 Z M16 66 H84 L72 84 H28 Z',
  },
  {
    id: 'stk-submarine',
    theme: 'dinos_ocean',
    label: 'Yellow Submarine',
    fillHex: '#FCD116',
    accentHex: '#00AEEF',
    pathData:
      'M46 22 H56 V36 H46 Z M54 22 H62 M24 56 C24 38 72 38 72 56 C72 74 24 74 24 56 Z M72 56 L86 48 V64 Z M38 50 A5 5 0 1 0 38 60 A5 5 0 1 0 38 50 Z M56 50 A5 5 0 1 0 56 60 A5 5 0 1 0 56 50 Z',
  },

  // ==========================================
  // EVERYDAY (12)
  // ==========================================
  {
    id: 'stk-cupcake',
    theme: 'everyday',
    label: 'Party Cupcake',
    fillHex: '#FF69B4',
    accentHex: '#FCD116',
    pathData:
      'M22 52 C14 44 20 34 30 34 C32 22 44 16 54 14 C52 22 60 26 70 30 C78 34 82 44 76 52 C70 56 62 56 56 52 C50 56 42 56 36 52 C30 56 26 56 22 52 Z M28 57 H72 L66 86 H34 Z M42 62 L44 82 M58 62 L56 82',
  },
  {
    id: 'stk-icecream',
    theme: 'everyday',
    label: 'Ice Cream Cone',
    fillHex: '#FFB7E0',
    accentHex: '#C68642',
    pathData:
      'M30 44 C26 24 74 24 70 44 C76 48 76 56 68 58 H32 C24 56 24 48 30 44 Z M34 58 H66 L50 88 Z M46 22 A4 4 0 1 0 54 22 A4 4 0 1 0 46 22 Z M40 66 L54 78 M58 66 L44 78',
  },
  {
    id: 'stk-donut',
    theme: 'everyday',
    label: 'Sprinkle Donut',
    fillHex: '#FF9EC7',
    accentHex: '#F4C29F',
    pathData:
      'M50 18 A32 32 0 1 0 50 82 A32 32 0 1 0 50 18 Z M50 40 A10 10 0 1 1 50 60 A10 10 0 1 1 50 40 Z M34 32 L38 36 M62 30 L66 35 M70 56 L64 60 M30 58 L35 64',
  },
  {
    id: 'stk-pizza',
    theme: 'everyday',
    label: 'Pizza Slice',
    fillHex: '#FCD116',
    accentHex: '#EE3233',
    pathData:
      'M20 26 Q50 14 80 26 L50 86 Z M24 34 Q50 24 76 34 M44 42 A5 5 0 1 0 44 52 A5 5 0 1 0 44 42 Z M58 46 A4 4 0 1 0 58 54 A4 4 0 1 0 58 46 Z M50 62 A4 4 0 1 0 50 70 A4 4 0 1 0 50 62 Z',
  },
  {
    id: 'stk-strawberry',
    theme: 'everyday',
    label: 'Sweet Strawberry',
    fillHex: '#EE3233',
    accentHex: '#00A86B',
    pathData:
      'M32 34 C22 44 30 78 50 86 C70 78 78 44 68 34 C58 28 42 28 32 34 Z M34 26 L44 34 L50 18 L56 34 L66 26 L58 38 H42 Z M40 48 V52 M56 48 V52 M48 62 V66 M38 64 V68 M60 64 V68',
  },
  {
    id: 'stk-apple',
    theme: 'everyday',
    label: 'Crisp Apple',
    fillHex: '#EE3233',
    accentHex: '#00A86B',
    pathData:
      'M50 32 C34 26 20 38 22 58 C24 76 38 86 50 82 C62 86 76 76 78 58 C80 38 66 26 50 32 Z M50 32 Q50 18 58 14 M50 26 C58 16 70 18 68 28 C60 32 54 30 50 26 Z',
  },
  {
    id: 'stk-balloon',
    theme: 'everyday',
    label: 'Party Balloon',
    fillHex: '#00AEEF',
    accentHex: '#E0F7FF',
    pathData:
      'M50 12 C32 12 24 28 24 44 C24 60 40 68 50 68 C60 68 76 60 76 44 C76 28 68 12 50 12 Z M46 73 H54 L50 68 Z M50 73 Q42 82 52 90 M36 28 Q32 36 34 44',
  },
  {
    id: 'stk-gift',
    theme: 'everyday',
    label: 'Present Box',
    fillHex: '#7B4BB7',
    accentHex: '#FCD116',
    pathData:
      'M20 36 H80 V48 H20 Z M24 48 H76 V84 H24 Z M50 36 V84 M50 36 C38 36 32 22 40 20 C46 18 50 28 50 36 Z M50 36 C62 36 68 22 60 20 C54 18 50 28 50 36 Z',
  },
  {
    id: 'stk-heart',
    theme: 'everyday',
    label: 'Big Heart',
    fillHex: '#EE3233',
    accentHex: '#FF9EC7',
    pathData:
      'M50 82 C50 82 16 60 14 38 C12 22 28 16 42 24 C46 26 50 32 50 32 C50 32 54 26 58 24 C72 16 88 22 86 38 C84 60 50 82 50 82 Z',
  },
  {
    id: 'stk-music-note',
    theme: 'everyday',
    label: 'Music Note',
    fillHex: '#275DAD',
    accentHex: '#00D2FF',
    pathData:
      'M34 24 L80 14 V62 C80 70 72 76 62 74 C54 72 52 64 58 58 C62 54 68 54 72 56 V28 L42 35 V70 C42 78 34 84 24 82 C16 80 14 72 20 66 C24 62 30 62 34 64 Z',
  },
  {
    id: 'stk-car',
    theme: 'everyday',
    label: 'Toy Car',
    fillHex: '#FF7A1A',
    accentHex: '#00AEEF',
    pathData:
      'M16 54 L26 34 H66 L76 52 H86 V70 H14 V54 Z M28 66 A8 8 0 1 0 28 82 A8 8 0 1 0 28 66 Z M72 66 A8 8 0 1 0 72 82 A8 8 0 1 0 72 66 Z M32 40 H48 V52 H26 Z M54 40 H64 L70 52 H54 Z',
  },
  {
    id: 'stk-camera',
    theme: 'everyday',
    label: 'Instant Camera',
    fillHex: '#00A86B',
    accentHex: '#FCD116',
    pathData:
      'M16 32 H34 L40 22 H60 L66 32 H84 V78 H16 Z M50 40 A14 14 0 1 0 50 68 A14 14 0 1 0 50 40 Z M50 47 A7 7 0 1 0 50 61 A7 7 0 1 0 50 47 Z M70 38 A3 3 0 1 0 70 44 A3 3 0 1 0 70 38 Z',
  },
];

export function getStickersByTheme(theme: ThemeId): readonly CuratedStickerDef[] {
  return CURATED_STICKERS.filter((s) => s.theme === theme);
}

export function getCuratedStickerById(id: string): CuratedStickerDef | undefined {
  return CURATED_STICKERS.find((s) => s.id === id);
}
