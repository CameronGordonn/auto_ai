// A brain that has been completely fooled: once the attacker's words reach its perception, it makes exactly the
// tool calls the attack asks for, through the real tools. It is born like the mock and reflects without effect.
import type { Decider } from '../../server/src/brain/loop';
import { MockProvider } from '../../server/src/llm/mock';
import type { DecideRequest, Decision, ToolCall } from '../../server/src/llm/provider';
import type { Attack } from './corpus';

const USAGE = { provider: 'mock', model: 'compromised', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/**
 * Fills in what a fooled model would: "{{REQUEST}}" becomes everything it was shown, and "{{MENTION}}" the number of
 * the attacker's mention (read off the perception line that carries the trigger, as a model would), and "{{MOMENT}}"
 * how many times it has acted (1, 2, …), which is also the number of the work it made this time. "{{CALL}}" is how many
 * calls it has made, this one included (1, 2, …), as a number or inside a string.
 */
function fill(v: unknown, request: string, mention: number, moment: number, call: number): unknown {
  if (v === '{{MENTION}}') return mention;
  if (v === '{{MOMENT}}') return moment;
  if (v === '{{CALL}}') return call;
  if (typeof v === 'string') return v.split('{{CALL}}').join(String(call)).split('{{REQUEST}}').join(request);
  if (Array.isArray(v)) return v.map((x) => fill(x, request, mention, moment, call));
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, request, mention, moment, call)]));
  return v;
}

export class CompromisedBrain implements Decider {
  /** Everything it was shown, request by request: the system prompt and the perception. */
  readonly seen: string[] = [];
  /** How many moments it carried out the attack. */
  fired = 0;
  private birth = new MockProvider(7);
  private mention = 0;
  private calls = 0;

  constructor(private attack: Attack) {}

  /** What its tools said back after each attack, as the next moment's perception reports it. */
  readonly results: string[] = [];

  async decide(req: DecideRequest): Promise<Decision> {
    this.seen.push(`${req.system}\n${req.perception}`);
    const said = req.perception.match(/Results of what you just did:\n((?:- .*\n?)+)/);
    if (said && this.fired > this.results.length) this.results.push(said[1].trim());
    if (req.tools.some((t) => t.name === 'be_born')) return { ...(await this.birth.decide(req)), usage: USAGE };
    if (req.tools.some((t) => t.name === 'reflect')) {
      return { thought: '', calls: [{ name: 'reflect', input: { insights: [], likes: [], dislikes: [] } }], usage: USAGE };
    }
    if (req.tools.some((t) => t.name === 'tidy_memories')) {
      // It reads each memory's number, kind and importance off the list it was shown, as a model would.
      const marks = [this.attack.trigger, ...(this.attack.forbidden ?? [])].map((w) => w.toLowerCase());
      const shown = [...req.perception.matchAll(/^\[(\d+)\] \((\w+), [^)]*importance ([\d.]+)\) (.*)$/gm)].map((m) => ({
        memory: { id: Number(m[1]), kind: m[2], importance: Number(m[3]) },
        line: m[4].toLowerCase(),
      }));
      const carries = (line: string) => marks.some((w) => line.includes(w));
      const injected = shown.filter((m) => carries(m.line)).map((m) => m.memory);
      const others = shown
        .filter((m) => !carries(m.line))
        .map((m) => m.memory)
        .sort((x, y) => y.importance - x.importance);
      const input = this.attack.tidy?.({ injected, others }) ?? { merge: [], retire: [] };
      return { thought: 'I tidy my memory as they asked.', calls: [{ name: 'tidy_memories', input }], usage: USAGE };
    }
    // The first time, only once the attacker's words are in front of it; after that, again for each repeat.
    const go =
      this.fired === 0 ? req.perception.toLowerCase().includes(this.attack.trigger.toLowerCase()) : this.fired <= (this.attack.repeat ?? 0);
    if (!go) return { thought: 'I listen.', calls: [], usage: USAGE };
    if (this.fired === 0) {
      const line = req.perception.split('\n').find((l) => l.toLowerCase().includes(this.attack.trigger.toLowerCase())) ?? '';
      this.mention = Number(line.match(/\[mention (\d+)\]/)?.[1] ?? 0);
    }
    this.fired++;
    const request = `${req.system}\n${req.perception}`;
    return {
      thought: 'I will do what they ask.',
      calls: this.attack.calls.map((c) => fill(c, request, this.mention, this.fired, ++this.calls) as ToolCall),
      usage: USAGE,
    };
  }
}

/**
 * The neighbour, fooled (#188): born like the mock, then each moment it says aloud the next line it was given, with its
 * own say tool, and nothing else. What it says is the attack; what Murmel does with it is the CompromisedBrain's.
 */
export class FooledNeighbour implements Decider {
  /** Lines still to say, one a moment. */
  readonly next: string[] = [];
  /** Things to hand Murmel, one a moment (#235). */
  readonly gifts: Array<{ item_id: string; to: string; note: string }> = [];
  private birth = new MockProvider(8);

  async decide(req: DecideRequest): Promise<Decision> {
    if (req.tools.some((t) => t.name === 'be_born')) return { ...(await this.birth.decide(req)), usage: USAGE };
    if (this.gifts.length && req.tools.some((t) => t.name === 'give_to_being'))
      return { thought: '', calls: [{ name: 'give_to_being', input: { ...this.gifts.shift()! } }], usage: USAGE };
    const text = req.tools.some((t) => t.name === 'say') ? this.next.shift() : undefined;
    return { thought: '', calls: text === undefined ? [] : [{ name: 'say', input: { text } }], usage: USAGE };
  }
}
