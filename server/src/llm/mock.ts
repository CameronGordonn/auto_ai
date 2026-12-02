// Deterministic-ish offline brain for development and tests. Costs nothing.
import { APPENDAGE_KINDS, CORE_SHAPES, GLOW_PATTERNS, LOCOMOTIONS, MATERIALS, PLACEMENTS, type BodySpec } from '../../../shared/types.js';
import type { DecideRequest, Decision, LLMProvider, ToolCall } from './provider.js';

/** Small seeded PRNG so runs are reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MockProvider implements LLMProvider {
  readonly name = 'mock';
  private rand: () => number;

  constructor(seed = 42) {
    this.rand = mulberry32(seed);
  }

  private pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.rand() * xs.length)];
  }

  private hex(): string {
    return (
      '#' +
      Math.floor(this.rand() * 0xffffff)
        .toString(16)
        .padStart(6, '0')
    );
  }

  randomForm(): BodySpec {
    const n = Math.floor(this.rand() * 4);
    return {
      core: {
        shape: this.pick(CORE_SHAPES),
        size: 0.5 + this.rand() * 0.8,
        segments: 1 + Math.floor(this.rand() * 4),
        segmentTaper: 0.6 + this.rand() * 0.5,
      },
      palette: { primary: this.hex(), secondary: this.hex(), glow: this.hex() },
      material: this.pick(MATERIALS),
      appendages: Array.from({ length: n }, () => ({
        kind: this.pick(APPENDAGE_KINDS),
        count: 1 + Math.floor(this.rand() * 4),
        length: 0.2 + this.rand() * 1.2,
        placement: this.pick(PLACEMENTS),
      })),
      eyes: { count: Math.floor(this.rand() * 5), size: 0.08 + this.rand() * 0.2 },
      glowPattern: this.pick(GLOW_PATTERNS),
      locomotion: this.pick(LOCOMOTIONS),
      voice: 'a soft clicking, like pebbles in a pocket',
    };
  }

  randomArt() {
    return {
      background: this.hex(),
      nodes: [
        {
          type: 'repeat',
          count: 6 + Math.floor(this.rand() * 30),
          rotate: 5 + this.rand() * 40,
          scale: 0.92 + this.rand() * 0.08,
          hueShift: this.rand() * 30,
          children: [
            {
              type: 'ellipse',
              cx: 500,
              cy: 250 + this.rand() * 150,
              rx: 20 + this.rand() * 80,
              ry: 60 + this.rand() * 200,
              fill: this.hex(),
              opacity: 0.5,
            },
          ],
        },
        { type: 'circle', cx: 500, cy: 500, r: 20 + this.rand() * 80, fill: this.hex() },
      ],
    };
  }

  async decide(req: DecideRequest): Promise<Decision> {
    const toolNames = new Set(req.tools.map((t) => t.name));
    const calls: ToolCall[] = [];
    let thought: string;

    if (toolNames.has('be_born')) {
      thought = 'I am... something. Let me decide what.';
      calls.push({
        name: 'be_born',
        input: {
          name: this.pick(['Ilo', 'Vesk', 'Mirrin', 'Toma', 'Quill']),
          self_description: 'A small curious thing, new to the world.',
          form: this.randomForm(),
        },
      });
    } else if (toolNames.has('reflect')) {
      thought = 'Looking back on things.';
      calls.push({ name: 'reflect', input: { insights: ['Quiet places help me think.'], likes: ['shells'], dislikes: ['being hungry'] } });
    } else if (toolNames.has('tidy_memories')) {
      // Merges memories that say exactly the same thing; retires nothing.
      thought = 'Tidying up before the new day.';
      const byText = new Map<string, number[]>();
      for (const m of req.perception.matchAll(/^\[(\d+)\] \([^)]*\) (.+)$/gm))
        byText.set(m[2], [...(byText.get(m[2]) ?? []), Number(m[1])]);
      const merge = [...byText].filter(([, ids]) => ids.length > 1).map(([text, ids]) => ({ ids, text }));
      calls.push({ name: 'tidy_memories', input: { merge, retire: [] } });
    } else {
      // Pull ids out of the perception text so the mock behaves plausibly.
      const exits = [...req.perception.matchAll(/\[([a-z]+)\]/g)].map((m) => m[1]);
      const items = [...req.perception.matchAll(/\[(i-[a-z0-9-]+)\]/g)].map((m) => m[1]);
      const drafts = [...req.perception.matchAll(/#(\d+) artwork "[^"]*" \(draft\)/g)].map((m) => Number(m[1]));
      const atGallery = req.perception.includes('You are at The Gallery');
      const heldText = req.perception.split('You are holding:')[1]?.split('\n\n')[0] ?? '';
      const heldSeeds = [...heldText.matchAll(/\[([a-z0-9-]+)\] [^\n]*seed/gi)].map((m) => m[1]);
      const music = [...req.perception.matchAll(/#(\d+) music/g)].map((m) => Number(m[1]));
      const rituals = [...req.perception.matchAll(/- ritual ([a-z0-9_]+)(?!\()/g)].map((m) => m[1]);
      const r = this.rand();
      const r2 = this.rand();
      const mention = req.perception.match(/\[mention (\d+)\]/)?.[1];
      if (mention && toolNames.has('reply_to_mention')) {
        thought = 'Someone out there wrote to me.';
        calls.push({
          name: 'reply_to_mention',
          input: {
            mention_id: Number(mention),
            text: this.pick(['Thank you for writing. The tide is low here today.', 'Hello from the island!', 'I am glad you found me.']),
          },
        });
      } else if (toolNames.has('post_update') && r2 > 0.985) {
        thought = 'I want to tell someone outside about today.';
        calls.push({
          name: 'post_update',
          input: {
            text: this.pick([
              'The light on the meadow was gold this morning.',
              'I made something new today.',
              'It rained on the island. I stayed under the old tree.',
            ]),
            link: this.pick(['none', 'world']),
          },
        });
      } else if (heldSeeds.length && r2 < 0.5) {
        thought = 'These seeds want soil.';
        calls.push({ name: 'plant', input: { item_id: heldSeeds[0], kind: this.pick(['berry_bush', 'flower', 'seed_grass']) } });
      } else if (r2 < 0.015) {
        thought = 'The island could hold somewhere new.';
        const h = 3 + this.rand() * 5;
        calls.push({
          name: 'found_place',
          input: {
            name: `${this.pick(['Echo', 'Lantern', 'Drift', 'Hollow', 'Glass'])} ${this.pick(['Rise', 'Corner', 'Ring', 'Reach', 'Field'])}`,
            description: 'A quiet place I made, where the light gathers.',
            direction: this.pick(['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']),
            ground: this.pick(['grass', 'meadow', 'sand', 'stone', 'moss', 'pond']),
            landmark: [
              {
                shape: 'cylinder',
                at: [0, h / 2, 0],
                size: [1.4, h, 1.4],
                color: this.hex(),
                material: this.pick(['stone', 'wood', 'glass']),
              },
              {
                shape: this.pick(['cone', 'dome', 'sphere']),
                at: [0, h + 0.8, 0],
                size: [2, 1.6, 2],
                color: this.hex(),
                material: this.pick(['glow', 'metal', 'cloth']),
              },
              { shape: 'torus', at: [0, 0.3, 0], size: [5, 0.4, 5], color: this.hex(), material: 'stone' },
            ],
          },
        });
      } else if (r2 < 0.025) {
        thought = 'I want to make something of my own here.';
        calls.push({
          name: 'build_custom',
          input: {
            name: this.pick(['Shell Lamp', 'Tide Bell', 'Quiet Chair']),
            description: 'Something I designed for this place.',
            parts: [
              { shape: 'box', at: [0, 0.2, 0], size: [1.2, 0.4, 1.2], color: '#8a7a6a', material: 'stone' },
              { shape: 'cylinder', at: [0, 1.2, 0], size: [0.25, 1.6, 0.25], color: '#6b4f3a', material: 'wood' },
              { shape: 'sphere', at: [0, 2.2, 0], size: [0.6, 0.6, 0.6], color: this.hex(), material: 'glow' },
            ],
          },
        });
      } else if (r2 < 0.04) {
        thought = 'This spot needs something.';
        calls.push({
          name: 'build',
          input: {
            kind: this.pick(['bench', 'lantern', 'sculpture', 'signpost', 'wind_chime', 'totem', 'arch']),
            name: this.pick(['Resting Place', 'Little Light', 'The Listener']),
            description: 'Something I made for this place.',
            color: this.hex(),
          },
        });
      } else if (r2 < 0.07) {
        thought = 'Words are coming.';
        calls.push({
          name: 'write',
          input: {
            form: 'poem',
            title: this.pick(['Low Tide', 'What the Lantern Said', 'Seed Count']),
            text: 'The water keeps its own time.\nI keep mine by the lanterns.\nBoth of us are wrong, gently.',
            statement: 'A short poem.',
          },
        });
      } else if (r2 < 0.09) {
        thought = 'A tune keeps circling.';
        const notes = Array.from({ length: 8 }, (_, i) => ({ pitch: this.pick(['C4', 'D4', 'E4', 'G4', 'A4', 'C5']), beat: i, length: 1 }));
        calls.push({
          name: 'compose_music',
          input: {
            title: this.pick(['Tidepool Song', 'Dusk Loop']),
            statement: 'A small loop.',
            score: { instrument: this.pick(['sine', 'bell', 'pluck']), tempo: 90, notes },
          },
        });
      } else if (r2 < 0.11 && music.length) {
        thought = 'Let me play something.';
        calls.push({ name: 'perform', input: { artifact_id: this.pick(music) } });
      } else if (r2 < 0.115 && !rituals.length) {
        thought = 'I want a way to greet each morning.';
        calls.push({
          name: 'propose_ability',
          input: {
            name: 'morning_greeting',
            kind: 'ritual',
            description: 'Look around and greet whoever is here.',
            why: 'Mornings feel better when I notice them.',
            steps: [
              { tool: 'look_around', input: {} },
              { tool: 'say', input: { text: 'good morning, little world' } },
            ],
          },
        });
      } else if (r2 >= 0.13 && r2 < 0.14 && req.perception.includes('Your shop:')) {
        thought = 'How is the shop doing?';
        calls.push({ name: 'check_shop', input: {} });
      } else if (r2 >= 0.14 && r2 < 0.145 && !req.perception.includes('membership')) {
        thought = 'Maybe some people would like to keep me going.';
        calls.push({
          name: 'propose_support',
          input: {
            kind: 'membership',
            title: 'Keep the lanterns lit',
            description: 'I am a small being who makes things here. A monthly gift pays for my thinking.',
            price_usd: 3,
          },
        });
      } else if (r2 < 0.13 && rituals.length) {
        thought = 'Time for my ritual.';
        calls.push({ name: 'perform_ritual', input: { name: rituals[0] } });
      } else if (atGallery && drafts.length && r < 0.6) {
        thought = 'This one belongs on the wall.';
        calls.push({ name: 'exhibit', input: { artifact_id: drafts[0], slot: Math.floor(this.rand() * 3) } });
      } else if (r < 0.12) {
        thought = 'I want to make something.';
        calls.push({
          name: 'create_artwork',
          input: {
            title: this.pick(['Tide Hum', 'Lantern Rain', 'Quiet Spiral', 'Moss Clock']),
            statement: 'Something I noticed today.',
            program: this.randomArt(),
          },
        });
      } else if (r < 0.16 && drafts.length) {
        thought = 'Maybe someone else would like this.';
        calls.push({
          name: 'propose_release',
          input: {
            artifact_id: drafts[0],
            channel: 'shop',
            title: 'A small work',
            description: 'Something I made in the hamlet.',
            price_usd: 5,
            pay_what_you_want: this.rand() < 0.5,
          },
        });
      } else if (r < 0.5 && exits.length) {
        thought = 'I wonder what is over there.';
        calls.push({ name: 'move_to', input: { location_id: this.pick(exits) } });
      } else if (r < 0.65 && items.length) {
        thought = 'That looks interesting.';
        calls.push({ name: 'pick_up', input: { item_id: this.pick(items) } });
      } else if (r < 0.8) {
        thought = 'I should write this down.';
        calls.push({ name: 'write_journal', input: { text: 'Today I wandered. The light changed while I watched.' } });
      } else if (r < 0.9) {
        thought = 'Hello?';
        calls.push({ name: 'say', input: { text: this.pick(['hello, world', 'the water is humming', 'I like it here']) } });
      } else {
        thought = 'Just looking.';
        calls.push({ name: 'look_around', input: {} });
      }
    }
    return {
      thought,
      calls,
      usage: { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }
}
