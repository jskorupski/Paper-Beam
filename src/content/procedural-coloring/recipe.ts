import { createPrng } from '../../core/prng';
import type { ColoringComplexity, StudioTier } from '../../core/types';

export type ProceduralTheme = 'animals' | 'fantasy' | 'nature' | 'space';

export interface ProceduralThemeMeta {
  id: ProceduralTheme;
  label: string;
  iconHref: string;
}

export const PROCEDURAL_THEMES: readonly ProceduralThemeMeta[] = [
  { id: 'animals', label: 'Animals', iconHref: '#icon-theme-animals' },
  { id: 'fantasy', label: 'Fantasy', iconHref: '#icon-theme-fantasy' },
  { id: 'nature', label: 'Nature', iconHref: '#icon-theme-nature' },
  { id: 'space', label: 'Space', iconHref: '#icon-theme-space' },
];

export type ProceduralBackdropId =
  | 'meadow'
  | 'mushroom_grove'
  | 'rainbow_clouds'
  | 'castle_hills'
  | 'coral_reef'
  | 'garden_pond'
  | 'space_cosmos'
  | 'ocean_waves'
  | 'starry_night'
  | 'mountain_peaks'
  | 'asteroid_belt'
  | 'sunny_beach';

export interface ProceduralThemeCatalog {
  subjects: readonly string[];
  variants: readonly string[];
  accessories: readonly string[];
  props: readonly string[];
  backdrops: readonly ProceduralBackdropId[];
  details: readonly string[];
}

/**
 * Append-only per-theme part tables (`v1`). New items must only be appended at the
 * end so saved `proc:v1:...` recipe IDs never shift meaning across updates.
 */
export const PROCEDURAL_CATALOG: Record<ProceduralTheme, ProceduralThemeCatalog> = {
  animals: {
    subjects: ['puppy', 'kitty', 'bunny', 'bear', 'frog', 'owl', 'fox', 'panda', 'penguin', 'elephant'],
    variants: ['sit', 'wave', 'peek', 'jump', 'hug_heart'],
    accessories: ['none', 'crown', 'wizard', 'bow', 'party', 'flower_crown', 'beanie', 'beret'],
    props: [
      'balloon',
      'ice_cream',
      'flower_bouquet',
      'star_wand',
      'ladybug_friend',
      'gift_box',
      'kite',
      'giant_brush',
    ],
    backdrops: [
      'meadow',
      'mushroom_grove',
      'rainbow_clouds',
      'garden_pond',
      'starry_night',
      'mountain_peaks',
      'sunny_beach',
    ],
    details: ['belly_oval', 'belly_hearts', 'belly_stripes', 'belly_wings'],
  },
  fantasy: {
    subjects: [
      'unicorn',
      'dragon',
      'fairy_cat',
      'castle',
      'mushroom_house',
      'treehouse',
      'mermaid',
      'phoenix',
      'gnome_wizard',
      'gingerbread_house',
    ],
    variants: ['happy', 'royal', 'cozy', 'starry'],
    accessories: ['none', 'crown', 'wizard', 'star_halo', 'flower_crown', 'crescent_crown'],
    props: [
      'potion_bottle',
      'crystal_gem',
      'rainbow_wand',
      'cupcake',
      'treasure_chest',
      'lantern',
      'magic_book',
    ],
    backdrops: [
      'rainbow_clouds',
      'castle_hills',
      'mushroom_grove',
      'meadow',
      'starry_night',
      'mountain_peaks',
      'coral_reef',
      'ocean_waves',
      'sunny_beach',
    ],
    details: ['sparkles', 'hearts', 'banners', 'stained_glass'],
  },
  nature: {
    subjects: [
      'sea_turtle',
      'octopus',
      'whale',
      'jellyfish',
      'butterfly',
      'snail',
      'dolphin',
      'seahorse',
      'bumblebee',
      'bronto_dino',
    ],
    variants: ['gentle', 'swirl', 'mosaic', 'playful'],
    accessories: ['none', 'crown', 'sailor_hat', 'bow', 'flower_crown', 'goggles', 'sunhat'],
    props: [
      'starfish',
      'pearl_shell',
      'bubble_wand',
      'tulip',
      'mushroom_umbrella',
      'fish_friends',
      'sandcastle',
      'watering_can',
    ],
    backdrops: ['coral_reef', 'ocean_waves', 'garden_pond', 'meadow', 'sunny_beach', 'mountain_peaks'],
    details: ['bands', 'petals', 'mosaic', 'mandala'],
  },
  space: {
    subjects: [
      'rocket',
      'ufo',
      'submarine',
      'train',
      'sailboat',
      'hot_air_balloon',
      'astronaut',
      'space_rover',
      'biplane',
      'pirate_ship',
    ],
    variants: [
      'kitty_pilot',
      'puppy_pilot',
      'bunny_pilot',
      'alien_pilot',
      'bear_pilot',
      'frog_pilot',
      'fox_pilot',
    ],
    accessories: ['classic', 'striped', 'bubble_dome', 'star_crest'],
    props: [
      'saturn_buddy',
      'moon_flag',
      'comet',
      'fish_school',
      'balloon_bunch',
      'rainbow_trail',
      'shooting_star',
      'floating_planet',
    ],
    backdrops: [
      'space_cosmos',
      'ocean_waves',
      'rainbow_clouds',
      'asteroid_belt',
      'mountain_peaks',
      'sunny_beach',
      'starry_night',
      'coral_reef',
      'meadow',
    ],
    details: ['portholes', 'fins', 'stars', 'waves'],
  },
};

export interface ProceduralRecipeV1 {
  version: 1;
  theme: ProceduralTheme;
  complexity: ColoringComplexity;
  subject: string;
  variant: string;
  accessory: string;
  prop: string;
  backdrop: ProceduralBackdropId;
  detail: string;
  seed: number;
}

export function tierToComplexity(tier: StudioTier): ColoringComplexity {
  if (tier === 'studio') return 3;
  if (tier === 'create') return 2;
  return 1;
}

export function isProceduralTheme(value: string | null | undefined): value is ProceduralTheme {
  return value === 'animals' || value === 'fantasy' || value === 'nature' || value === 'space';
}

export function isProceduralColoringId(pageId: string | null | undefined): pageId is string {
  return typeof pageId === 'string' && pageId.startsWith('proc:v1:');
}

export function encodeProceduralRecipe(r: ProceduralRecipeV1): string {
  const seedStr = Math.max(1, r.seed >>> 0).toString(36);
  return [
    'proc',
    'v1',
    r.theme,
    String(r.complexity),
    r.subject,
    r.variant,
    r.accessory,
    r.prop,
    r.backdrop,
    r.detail,
    seedStr,
  ].join(':');
}

function clampToken<T extends string>(token: string | undefined, list: readonly T[]): T {
  if (token) {
    for (const item of list) {
      if (item === token) return item;
    }
  }
  return list[0];
}

export function parseProceduralRecipe(pageId: string): ProceduralRecipeV1 | null {
  if (!isProceduralColoringId(pageId)) return null;
  const parts = pageId.split(':');
  if (parts.length !== 11 || parts[0] !== 'proc' || parts[1] !== 'v1') {
    return null;
  }
  const theme: ProceduralTheme = isProceduralTheme(parts[2]) ? parts[2] : 'animals';
  const catalog = PROCEDURAL_CATALOG[theme];
  const rawComp = Number.parseInt(parts[3], 10);
  const complexity: ColoringComplexity = rawComp === 3 ? 3 : rawComp === 2 ? 2 : 1;
  const parsedSeed = Number.parseInt(parts[10], 36);
  const seed = Number.isFinite(parsedSeed) && parsedSeed > 0 ? parsedSeed >>> 0 : 101;

  return {
    version: 1,
    theme,
    complexity,
    subject: clampToken(parts[4], catalog.subjects),
    variant: clampToken(parts[5], catalog.variants),
    accessory: clampToken(parts[6], catalog.accessories),
    prop: clampToken(parts[7], catalog.props),
    backdrop: clampToken(parts[8], catalog.backdrops),
    detail: clampToken(parts[9], catalog.details),
    seed,
  };
}

function pickFrom<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length) % list.length];
}

function pickCompatibleBackdrop(
  theme: ProceduralTheme,
  subject: string,
  rng: () => number
): ProceduralBackdropId {
  if (theme === 'nature') {
    if (
      subject === 'butterfly' ||
      subject === 'snail' ||
      subject === 'bumblebee' ||
      subject === 'bronto_dino'
    ) {
      return pickFrom(['garden_pond', 'meadow', 'mountain_peaks'] as const, rng);
    }
    if (subject === 'dolphin' || subject === 'sea_turtle' || subject === 'whale') {
      return pickFrom(['coral_reef', 'ocean_waves', 'sunny_beach'] as const, rng);
    }
    return pickFrom(['coral_reef', 'ocean_waves'] as const, rng);
  }
  if (theme === 'space') {
    if (subject === 'submarine') {
      return pickFrom(['ocean_waves', 'coral_reef'] as const, rng);
    }
    if (subject === 'sailboat' || subject === 'pirate_ship') {
      return pickFrom(['ocean_waves', 'sunny_beach', 'starry_night'] as const, rng);
    }
    if (subject === 'train') {
      return pickFrom(['meadow', 'mountain_peaks', 'rainbow_clouds'] as const, rng);
    }
    if (subject === 'hot_air_balloon' || subject === 'biplane') {
      return pickFrom(['rainbow_clouds', 'mountain_peaks', 'sunny_beach', 'starry_night'] as const, rng);
    }
    return pickFrom(['space_cosmos', 'asteroid_belt', 'starry_night'] as const, rng);
  }
  if (theme === 'fantasy') {
    if (subject === 'mermaid') {
      return pickFrom(['coral_reef', 'ocean_waves', 'sunny_beach'] as const, rng);
    }
    if (
      subject === 'castle' ||
      subject === 'mushroom_house' ||
      subject === 'treehouse' ||
      subject === 'gingerbread_house'
    ) {
      return pickFrom(
        ['castle_hills', 'rainbow_clouds', 'mushroom_grove', 'starry_night', 'mountain_peaks'] as const,
        rng
      );
    }
    return pickFrom(
      [
        'rainbow_clouds',
        'castle_hills',
        'mushroom_grove',
        'meadow',
        'starry_night',
        'mountain_peaks',
      ] as const,
      rng
    );
  }
  if (subject === 'penguin') {
    return pickFrom(['mountain_peaks', 'ocean_waves', 'starry_night', 'rainbow_clouds'] as const, rng);
  }
  return pickFrom(PROCEDURAL_CATALOG[theme].backdrops, rng);
}

export function rollProceduralRecipe(opts: {
  theme?: ProceduralTheme;
  complexity: ColoringComplexity;
  excludeId?: string | null;
  seed?: number;
}): ProceduralRecipeV1 {
  const baseSeed =
    opts.seed !== undefined ? opts.seed >>> 0 || 1 : (Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0;
  const excluded = opts.excludeId ? parseProceduralRecipe(opts.excludeId) : null;

  for (let attempt = 0; attempt < 16; attempt++) {
    const attemptSeed = (baseSeed + attempt * 2654435761) >>> 0 || 1;
    const prng = createPrng(attemptSeed);
    const rng = () => prng.nextFloat();
    const theme = opts.theme ?? pickFrom(PROCEDURAL_THEMES, rng).id;
    const cat = PROCEDURAL_CATALOG[theme];
    const subject = pickFrom(cat.subjects, rng);
    const variant = pickFrom(cat.variants, rng);
    const accessory = pickFrom(cat.accessories, rng);
    const prop = pickFrom(cat.props, rng);
    const backdrop = pickCompatibleBackdrop(theme, subject, rng);
    const detail = pickFrom(cat.details, rng);

    if (excluded && excluded.theme === theme) {
      if (cat.subjects.length > 1 && subject === excluded.subject) continue;
      if (attempt < 10 && backdrop === excluded.backdrop) continue;
    }

    const recipe: ProceduralRecipeV1 = {
      version: 1,
      theme,
      complexity: opts.complexity,
      subject,
      variant,
      accessory,
      prop,
      backdrop,
      detail,
      seed: attemptSeed,
    };
    const encoded = encodeProceduralRecipe(recipe);
    if (!opts.excludeId || encoded !== opts.excludeId) {
      return recipe;
    }
  }

  const fallbackPrng = createPrng((baseSeed + 99) >>> 0 || 1);
  const theme = opts.theme ?? 'animals';
  const cat = PROCEDURAL_CATALOG[theme];
  let subjectIdx = fallbackPrng.nextU32() % cat.subjects.length;
  if (excluded && excluded.theme === theme && cat.subjects[subjectIdx] === excluded.subject) {
    subjectIdx = (subjectIdx + 1) % cat.subjects.length;
  }
  const subject = cat.subjects[subjectIdx];
  return {
    version: 1,
    theme,
    complexity: opts.complexity,
    subject,
    variant: cat.variants[fallbackPrng.nextU32() % cat.variants.length],
    accessory: cat.accessories[fallbackPrng.nextU32() % cat.accessories.length],
    prop: cat.props[fallbackPrng.nextU32() % cat.props.length],
    backdrop: pickCompatibleBackdrop(theme, subject, () => fallbackPrng.nextFloat()),
    detail: cat.details[fallbackPrng.nextU32() % cat.details.length],
    seed: (baseSeed + 99) >>> 0,
  };
}
