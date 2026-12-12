// Types shared by the server (world + brain) and the client (renderer + UI).

export type Vec3 = [number, number, number];

// ---------- Body / form ----------

export const CORE_SHAPES = ['sphere', 'capsule', 'crystal', 'torus', 'blob', 'cube', 'cone'] as const;
export const MATERIALS = ['matte', 'glossy', 'metallic', 'glass', 'fuzzy'] as const;
export const APPENDAGE_KINDS = ['wing', 'fin', 'tentacle', 'leg', 'antenna', 'horn', 'tail', 'petal'] as const;
export const PLACEMENTS = ['top', 'sides', 'bottom', 'back', 'front', 'around'] as const;
export const GLOW_PATTERNS = ['none', 'pulse', 'spots', 'stripes', 'veins'] as const;
export const LOCOMOTIONS = ['fly', 'swim', 'crawl', 'hop', 'float', 'roll'] as const;

export type CoreShape = (typeof CORE_SHAPES)[number];
export type MaterialKind = (typeof MATERIALS)[number];
export type AppendageKind = (typeof APPENDAGE_KINDS)[number];
export type Placement = (typeof PLACEMENTS)[number];
export type GlowPattern = (typeof GLOW_PATTERNS)[number];
export type Locomotion = (typeof LOCOMOTIONS)[number];

export interface Appendage {
  kind: AppendageKind;
  count: number; // 1..8
  length: number; // 0.1..2 (relative to core size)
  placement: Placement;
}

export interface BodySpec {
  core: {
    shape: CoreShape;
    size: number; // 0.3..2 world units
    segments: number; // 1..6 chained body segments
    segmentTaper: number; // 0.5..1.2 scale factor per segment
  };
  palette: { primary: string; secondary: string; glow: string }; // #rrggbb
  material: MaterialKind;
  appendages: Appendage[]; // 0..6 groups
  eyes: { count: number; size: number }; // 0..8, 0.05..0.4
  glowPattern: GlowPattern;
  locomotion: Locomotion;
  voice: string; // short free-text description of how it sounds
}

export interface Identity {
  name: string;
  selfDescription: string;
  form: BodySpec;
  bornAt: number; // epoch ms, 0 = not yet born
  formHistory: Array<{ at: number; form: BodySpec; reason: string }>;
}

// ---------- World ----------

export interface Location {
  id: string;
  name: string;
  description: string;
  position: Vec3;
  neighbors: string[];
  kind: 'burrow' | 'water' | 'tower' | 'garden' | 'market' | 'library' | 'gallery' | 'steps' | 'observatory' | 'clearing';
  /** Places the being founded: when, what the ground is like, and the centerpiece it designed. */
  foundedAt?: number;
  /** The being that founded it (#266), when not Murmel: only its founder may rebuild its centerpiece. */
  foundedBy?: string;
  redesignedAt?: number;
  ground?: GroundKind;
  landmark?: Design;
}

export const GROUND_KINDS = ['grass', 'meadow', 'sand', 'stone', 'moss', 'pond'] as const;
export type GroundKind = (typeof GROUND_KINDS)[number];

/** A shape-built 3D design, the way the being makes its own buildings and landmarks. */
export const DESIGN_SHAPES = ['box', 'cylinder', 'cone', 'sphere', 'dome', 'torus', 'pyramid', 'capsule', 'arch'] as const;
export type DesignShape = (typeof DESIGN_SHAPES)[number];
export const DESIGN_MATERIALS = ['matte', 'wood', 'stone', 'glass', 'metal', 'glow', 'moss', 'water', 'cloth'] as const;
export type DesignMaterial = (typeof DESIGN_MATERIALS)[number];
export interface DesignPart {
  shape: DesignShape;
  at: Vec3; // center, in meters; y is height above the ground
  size: Vec3; // width, height, depth
  rot: Vec3; // degrees around x, y, z
  color: string; // #rrggbb
  material: DesignMaterial;
}
export interface Design {
  parts: DesignPart[];
}

export type ItemOrigin = 'world' | 'visitor' | 'agent' | 'plant';

export const STRUCTURE_KINDS = [
  'bench',
  'lantern',
  'sculpture',
  'shelter',
  'signpost',
  'garden_bed',
  'totem',
  'arch',
  'wind_chime',
] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];

/** Something the being built. Persists in the world. */
export interface Structure {
  id: string;
  kind: StructureKind | 'custom';
  /** Set for 'custom': the being's own design. */
  design?: Design;
  name: string;
  description: string; // for signposts this is the sign's text
  color: string; // #rrggbb
  locationId: string;
  slot: number; // position index around the location
  builtAt: number;
  /** The being that built it (#187), when not Murmel. */
  by?: string;
}

export const PLANT_KINDS = ['berry_bush', 'flower', 'seed_grass'] as const;
export type PlantKind = (typeof PLANT_KINDS)[number];

/** A plant the being planted. Grows in real time and yields food. */
export interface Plant {
  id: string;
  kind: PlantKind;
  locationId: string;
  slot: number;
  plantedAt: number;
  growth: number; // 0..1; mature at 1
  lastYieldAt: number;
  /** The being that planted it (#187), when not Murmel. */
  by?: string;
}

/** What the world remembers about a visitor (by display name). */
export interface VisitorRecord {
  name: string;
  firstSeen: number;
  lastSeen: number;
  visits: number;
  messages: number;
  giftsGiven: number; // offerings they left
  giftsReceived: number; // things the being gave them
}

export interface Item {
  id: string;
  kind: string; // e.g. 'seed', 'shell', 'note', 'flower', 'artwork'
  name: string;
  description: string;
  locationId: string | null; // null while held by the agent
  heldByAgent: boolean;
  /** Which being holds it (#187), while held; left out for Murmel. */
  heldBy?: string;
  /** The being that made or last put it down (#187), when that is not Murmel: the others don't perceive it yet (#188). */
  by?: string;
  origin: ItemOrigin;
  fromVisitor?: string; // visitor display name
  forVisitor?: string; // a note or gift the being left for a specific visitor
  createdAt: number;
}

export interface Needs {
  energy: number; // 0..1, drains while awake/moving, restored by rest/sleep
  satiety: number; // 0..1, drains over time, restored by eating
  mood: number; // -1..1
}

export type AgentMode = 'unborn' | 'awake' | 'sleeping' | 'hibernating';
export type ThinkingMode = 'quick' | 'normal' | 'deep';

export interface Travel {
  path: string[]; // location ids, path[0] = origin
  leg: number; // index of current leg start in path
  legProgress: number; // 0..1
  /** Where it stood when it set off, [x, z] (shared/spots.ts). Missing in saves from before standing spots. */
  start?: [number, number];
}

export interface AgentState {
  identity: Identity;
  mode: AgentMode;
  locationId: string; // last location reached
  position: Vec3;
  heading: number; // radians around Y
  travel: Travel | null;
  needs: Needs;
  goal: string;
  goalSetAt?: number; // epoch ms; missing in saves from before it was recorded
  sleepUntil: number; // epoch ms
  thinkingMode: ThinkingMode;
  lastSaid: { text: string; at: number } | null;
  /** Where it was born and rests best (#187); left out for Murmel, whose home is the Burrow. */
  home?: string;
}

export type WorldEventType =
  | 'born'
  | 'thought'
  | 'action'
  | 'arrived'
  | 'said'
  | 'journal'
  | 'picked_up'
  | 'dropped'
  | 'ate'
  | 'slept'
  | 'woke'
  | 'form_changed'
  | 'built'
  | 'planted'
  | 'grew'
  | 'gift'
  | 'performed'
  | 'ritual'
  | 'offering'
  | 'chat'
  | 'heard' // another being near it said something aloud (#188); its words, cleaned like a visitor's
  | 'received' // another being near it handed it something (#235); the item's words, cleaned like a visitor's
  | 'social' // someone outside the world mentioned or replied to the being on a social platform
  | 'system';

export interface WorldEvent {
  id: number;
  at: number;
  type: WorldEventType;
  /** 'being': another being, as the one who heard it perceives it (#188). */
  actor: 'agent' | 'visitor' | 'world' | 'being';
  text: string;
  data?: Record<string, unknown>;
  /** The being it is about or that acted (#187); left out for Murmel's, so its events read as they always have. */
  being?: string;
}

// ---------- Weather ----------

export const WEATHER_STATES = ['clear', 'cloudy', 'fog', 'light_rain', 'rain', 'wind', 'storm', 'snow'] as const;
export type WeatherState = (typeof WEATHER_STATES)[number];
export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];

/** The island's weather (server/src/world/weather.ts). The amounts are 0..1 and move smoothly between spells. */
export interface Weather {
  state: WeatherState;
  season: Season;
  temp: 'cold' | 'cool' | 'mild' | 'warm';
  cloud: number;
  rain: number;
  snow: number;
  fog: number;
  wind: number;
}

/** One being's body and state, with its id (#218). */
export type BeingBody = AgentState & { id: string };

/** Just how a being moved, sent between full updates (server/src/net/updates.ts). */
export interface BeingMove {
  id: string;
  position: Vec3;
  heading: number;
  needs: Needs;
  /** How far along its current leg, while it travels (the rest of its journey only changes in a full update). */
  legProgress?: number;
}

export interface WorldSnapshot {
  locations: Location[];
  items: Item[];
  structures: Structure[];
  plants: Plant[];
  /** Every being on the island (#218). */
  beings: BeingBody[];
  /** Murmel's state, as in `beings`: kept so a page loaded before there could be more beings still works. */
  agent: AgentState;
  dayPhase: number; // 0..1, 0 = midnight, 0.5 = noon
  weather: Weather;
  recentEvents: WorldEvent[];
}

// ---------- Wire protocol ----------

export type ServerMessage =
  | { type: 'snapshot'; snapshot: WorldSnapshot }
  | { type: 'agent'; beings: BeingBody[]; agent: AgentState; dayPhase: number; weather: Weather }
  /** Between full 'agent' updates: only how the beings moved. Pages from before it ignore it. */
  | { type: 'moves'; beings: BeingMove[]; dayPhase: number }
  | { type: 'items'; items: Item[] }
  | { type: 'world'; locations: Location[]; structures: Structure[]; plants: Plant[] }
  | { type: 'event'; event: WorldEvent }
  /** The keeper took a visitor's chat line off the stream: remove it from the page. */
  | { type: 'hidden'; id: number };

export type ClientMessage =
  | { type: 'hello'; visitorName?: string }
  /** `to`: the being the visitor is following or nearest (#187); Murmel when unset. */
  | { type: 'chat'; text: string; to?: string }
  | { type: 'offering'; locationId: string; kind: string; name: string; description: string };
