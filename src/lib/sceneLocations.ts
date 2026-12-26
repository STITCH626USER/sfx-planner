import { cleanSceneName, isTrainingScene } from './utils';

export type ParkZone = 'dlp' | 'daw' | 'backstage';

export interface SceneLocation {
  id: string;
  name: string;
  shortName: string;
  address: string;
  park: ParkZone;
  parkLabel: string;
  lat: number;
  lon: number;
}

export const SCENE_LOCATIONS: Record<string, SceneLocation> = {
  'main-street-est': {
    id: 'main-street-est',
    name: 'Main Street Est (Shows & Saisons)',
    shortName: 'Main St. Est',
    address: 'Main Street Est (Backstage), Disneyland Park, 77700 Chessy, France',
    park: 'dlp',
    parkLabel: 'Disneyland Park',
    lat: 48.871581,
    lon: 2.779195,
  },
  'frontierland-theater': {
    id: 'frontierland-theater',
    name: 'Frontierland Theater',
    shortName: 'Frontierland',
    address: 'Frontierland Theater, Disneyland Park, 77700 Chessy, France',
    park: 'dlp',
    parkLabel: 'Disneyland Park',
    lat: 48.870013,
    lon: 2.772788,
  },
  'castle-stage': {
    id: 'castle-stage',
    name: 'Théâtre du Château',
    shortName: 'Castle',
    address: 'Le Théâtre du Château, Disneyland Park, 77700 Chessy, France',
    park: 'dlp',
    parkLabel: 'Disneyland Park',
    lat: 48.873293,
    lon: 2.776541,
  },
  videopolis: {
    id: 'videopolis',
    name: 'Videopolis Theater',
    shortName: 'Videopolis',
    address: 'Videopolis, Discoveryland, Disneyland Park, 77700 Chessy, France',
    park: 'dlp',
    parkLabel: 'Disneyland Park',
    lat: 48.874251,
    lon: 2.778094,
  },
  'studio-theater': {
    id: 'studio-theater',
    name: 'Studio Theater',
    shortName: 'Studio T',
    address: 'Studio Theater, Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.867282,
    lon: 2.780215,
  },
  'studio-d': {
    id: 'studio-d',
    name: 'Studio D (Dream Factory)',
    shortName: 'Studio D',
    address: 'Studio D, Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.866617,
    lon: 2.780203,
  },
  animagique: {
    id: 'animagique',
    name: 'Animagique Theater',
    shortName: 'Animagique',
    address: 'Animagique Theater, Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.868162,
    lon: 2.779161,
  },
  'avengers-campus': {
    id: 'avengers-campus',
    name: 'Avengers Campus',
    shortName: 'Campus',
    address: 'Marvel Avengers Campus, Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.865493,
    lon: 2.779336,
  },
  arendelle: {
    id: 'arendelle',
    name: 'World of Frozen (Arendelle)',
    shortName: 'Arendelle',
    address: 'World of Frozen, Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.864460,
    lon: 2.773527,
  },
  marina: {
    id: 'marina',
    name: 'La Marina (Adventure Bay)',
    shortName: 'La Marina',
    address: 'La Marina (Coulisses Adventure Bay), Disney Adventure World, 77700 Chessy, France',
    park: 'daw',
    parkLabel: 'Adventure World',
    lat: 48.864705,
    lon: 2.770980,
  },
  'minnie-mouse': {
    id: 'minnie-mouse',
    name: 'Bâtiment Minnie Mouse',
    shortName: 'Minnie Mouse',
    address: 'Bâtiment Minnie Mouse (Backstage SFX), 77144 Montévrain, France',
    park: 'backstage',
    parkLabel: 'Backstage Ouest',
    lat: 48.864761,
    lon: 2.766827,
  },
};

export function getSceneLocation(sceneRaw: string): SceneLocation | null {
  if (!sceneRaw) return null;
  if (isTrainingScene(sceneRaw)) return null;

  const clean = cleanSceneName(sceneRaw).trim();
  const lower = clean.toLowerCase();

  // Exclude SR (HR code / bug) and empty/OFF markers
  if (!lower || lower === 'off' || lower === 'sr' || /^sr\b/.test(lower)) {
    return null;
  }

  // Main Street Est (Illuminations, Xmas, Halloween, New Year Eve & seasonal shows)
  if (
    lower.includes('illumination') ||
    lower.includes('xmas') ||
    lower.includes('noel') ||
    lower.includes('noël') ||
    lower.includes('halloween') ||
    lower.includes('new year') ||
    lower.includes('newyear') ||
    lower.includes('saison') ||
    lower.includes('season') ||
    lower.includes('spring') ||
    lower.includes('summer') ||
    lower.includes('music festival') ||
    lower.includes('parade')
  ) {
    return SCENE_LOCATIONS['main-street-est'];
  }

  if (
    lower.includes('lionking') ||
    lower.includes('lion king') ||
    lower.includes('frontierland') ||
    lower.includes('chaparral')
  ) {
    return SCENE_LOCATIONS['frontierland-theater'];
  }

  if (lower.includes('castle') || lower.includes('chateau') || lower.includes('château')) {
    return SCENE_LOCATIONS['castle-stage'];
  }

  if (lower.includes('videopolis') || lower.includes('hyperion')) {
    return SCENE_LOCATIONS.videopolis;
  }

  if (lower.includes('studiot') || lower.includes('studio t') || lower.includes('together')) {
    return SCENE_LOCATIONS['studio-theater'];
  }

  if (
    lower.includes('dfact') ||
    lower.includes('studio d') ||
    lower.includes('dream factory') ||
    lower.includes('fabrique')
  ) {
    return SCENE_LOCATIONS['studio-d'];
  }

  if (lower.includes('matm') || lower.includes('animagique') || lower.includes('magicien')) {
    return SCENE_LOCATIONS.animagique;
  }

  if (
    lower.includes('marvel') ||
    lower.includes('strange') ||
    lower.includes('avengers') ||
    lower.includes('campus') ||
    lower.includes('spider')
  ) {
    return SCENE_LOCATIONS['avengers-campus'];
  }

  if (
    lower.includes('arendelle') ||
    lower.includes('frozen') ||
    lower.includes('reine des neiges')
  ) {
    return SCENE_LOCATIONS.arendelle;
  }

  if (
    lower.includes('cascade') ||
    lower.includes('lakeshow') ||
    lower.includes('lake show') ||
    lower.includes('firefly') ||
    lower.includes('atmo')
  ) {
    return SCENE_LOCATIONS.marina;
  }

  if (
    lower.includes('pooltechn') ||
    lower.includes('pool sfx') ||
    lower.includes('pool') ||
    lower.includes('minnie')
  ) {
    return SCENE_LOCATIONS['minnie-mouse'];
  }

  return null;
}

export function getGoogleMapsUrl(loc: SceneLocation): string {
  return `https://www.google.com/maps/search/?api=1&query=${loc.lat.toFixed(6)},${loc.lon.toFixed(6)}`;
}
