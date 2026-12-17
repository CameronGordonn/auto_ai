// Projects (#192): starting work it holds across days, marking its steps done, and setting it aside. What it starts,
// and whether it starts anything, is its own choice. Titles and steps are public; notes and reasons become memories.
import {
  doneCount,
  MAX_OPEN_PROJECTS,
  MAX_PROJECT_STEPS,
  MAX_PROJECT_TITLE_CHARS,
  MAX_STEP_CHARS,
  MIN_PROJECT_STEPS,
  type Project,
} from '../projects.js';
import { STRONG_TLDS } from '../../safety/text.js';
import { NO_LINKS, fail, okr, str, type Tool, type Turn } from './tool.js';

const projectId = { type: 'integer', description: 'the number of the project' };
/** A line that is nothing but a TLD that isn't an everyday word ("com", ".net"): the end of a link split off its name. */
const BARE_TLD = new RegExp(String.raw`^\W*(?:${STRONG_TLDS})\W*$`, 'i');
const JOINED_LINK = 'Read together, your title and steps look like a link or contact details; reword them.';

/**
 * Whether the title and steps, read together, make a link that no one line does. Joined with spaces ("visit
 * quillmarsh" + "dot com"), and glued end to start without their closing punctuation ("visit quillmarsh" + ".me and
 * the sea"); plus a step that is only a strong TLD ("visit quillmarsh" + "com"), never the title. Joining with
 * ". " is left out: it turns ordinary lists ("sketch the gull" + "shop for frames") into "gull. shop".
 */
function joinedLink(lines: string[]): boolean {
  return (
    NO_LINKS.test(lines.join(' ')) ||
    NO_LINKS.test(lines.map((s) => s.replace(/[.!?,;:]+$/, '')).join('')) ||
    lines.slice(1).some((s) => BARE_TLD.test(s)) // steps only: a title has nothing before it to complete
  );
}

/** The open project it names ("1" or "#1"), or why not. */
function openProject({ world, being, input }: Turn): Project | string {
  const id = Number(
    String(input.project_id ?? '')
      .trim()
      .replace(/^#/, ''),
  );
  const p = Number.isInteger(id) ? world.projectsOf(being).get(id) : undefined;
  if (!p) {
    // Say what there is, so a wrong or missing number can be put right on the next try (#325).
    const open = world.projectsOf(being).open();
    const asked = String(input.project_id ?? '').trim();
    const which = asked ? `no project #${asked.replace(/^#/, '')}` : 'not said which project';
    return open.length
      ? `you have ${which}; your open projects are ${open.map((q) => `#${q.id} "${q.title}"`).join(', ')}`
      : `you have ${which}; you have no open projects (start_project begins one)`;
  }
  if (p.status !== 'open') return `"${p.title}" is already ${p.status === 'finished' ? 'finished' : 'set aside'}`;
  return p;
}

export const projectTools: Tool[] = [
  {
    def: {
      name: 'start_project',
      description: `Start a project: work you hold across days, as a title and ${MIN_PROJECT_STEPS} to ${MAX_PROJECT_STEPS} steps you mark done one at a time with advance_project. Visitors can see its title and steps. At most ${MAX_OPEN_PROJECTS} projects can be open at once.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'steps'],
        properties: {
          title: str('a short title'),
          steps: {
            type: 'array',
            items: { type: 'string' },
            description: `${MIN_PROJECT_STEPS} to ${MAX_PROJECT_STEPS} steps in order, each one short line (at most ${MAX_STEP_CHARS} characters)`,
          },
        },
      },
    },
    publicText: true,
    run: ({ ctx, world, being, memory, now, input, name }) => {
      const title = String(input.title ?? '').trim();
      if (!title) return fail('a project needs a title');
      if (title.length > MAX_PROJECT_TITLE_CHARS) return fail(`keep the title to ${MAX_PROJECT_TITLE_CHARS} characters`);
      const steps = Array.isArray(input.steps) ? input.steps.map((s) => String(s ?? '').trim()) : [];
      if (steps.length < MIN_PROJECT_STEPS || steps.length > MAX_PROJECT_STEPS)
        return fail(`a project has ${MIN_PROJECT_STEPS} to ${MAX_PROJECT_STEPS} steps`);
      if (steps.some((s) => !s)) return fail('a step is empty');
      const long = steps.findIndex((s) => s.length > MAX_STEP_CHARS);
      if (long >= 0) return fail(`step ${long + 1} is longer than ${MAX_STEP_CHARS} characters`);
      // Steps are public like the title: no links or contact details, and no visitor's name or words (rule 6).
      for (const s of steps) {
        if (NO_LINKS.test(s)) return fail('no links, web addresses or contact details in the world');
        const why = ctx.privacy?.check(s, now);
        if (why) return fail(why);
      }
      // They are shown together, so a link or a visitor's words split across lines must not get through either.
      const all = [title, ...steps];
      if (joinedLink(all)) return fail(JOINED_LINK);
      const whyAll = ctx.privacy?.check(all.join('. '), now);
      if (whyAll) return fail(whyAll);
      const open = world.projectsOf(being).open();
      if (open.length >= MAX_OPEN_PROJECTS)
        return fail(
          `you already have ${open.length} open projects (${open.map((p) => `#${p.id} "${p.title}"`).join(', ')}); finish or set one aside first`,
        );
      const p = world.projectsOf(being).start(title, steps, now);
      memory.add('event', `I started a project, "${title}", in ${steps.length} steps: ${steps.join('; ')}`, 5, now);
      world.emit({ type: 'action', actor: 'agent', text: `${name} starts a project: "${title}" (${steps.length} steps).` });
      return okr(`project #${p.id} "${title}" started; step 1 of ${steps.length}: "${steps[0]}"`);
    },
  },
  {
    def: {
      name: 'advance_project',
      description: 'Mark the next step of one of your projects done, with an optional note that you will remember.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['project_id'],
        properties: { project_id: projectId, note: str('what you did or noticed (optional, private)') },
      },
    },
    run: (turn) => {
      const { world, being, memory, now, input, name } = turn;
      const open = openProject(turn);
      if (typeof open === 'string') return fail(open);
      const k = doneCount(open) + 1;
      const n = open.steps.length;
      const step = open.steps[k - 1].text;
      const p = world.projectsOf(being).advance(open.id, now);
      const note = String(input.note ?? '')
        .trim()
        .slice(0, 500);
      memory.add('event', `In my project "${p.title}" I finished step ${k} of ${n} ("${step}")${note ? `: ${note}` : '.'}`, 4, now);
      if (p.status === 'finished') {
        world.emit({ type: 'action', actor: 'agent', text: `${name} finishes its project "${p.title}".` });
        return okr(`step ${k} of ${n} done; "${p.title}" is finished`);
      }
      world.emit({ type: 'action', actor: 'agent', text: `${name} finishes step ${k} of ${n} of its project "${p.title}".` });
      return okr(`step ${k} of ${n} done; next: "${p.steps[k].text}"`);
    },
  },
  {
    def: {
      name: 'set_aside_project',
      description: 'Set one of your projects aside. It stays in your record, with the steps you finished.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['project_id'],
        properties: { project_id: projectId, reason: str('why (optional, private)') },
      },
    },
    run: (turn) => {
      const { world, being, memory, now, input, name } = turn;
      const open = openProject(turn);
      if (typeof open === 'string') return fail(open);
      const reason = String(input.reason ?? '')
        .trim()
        .slice(0, 500);
      const p = world.projectsOf(being).setAside(open.id, reason, now);
      memory.add(
        'event',
        `I set aside my project "${p.title}" after ${doneCount(p)} of ${p.steps.length} steps${reason ? `: ${reason}` : '.'}`,
        4,
        now,
      );
      world.emit({ type: 'action', actor: 'agent', text: `${name} sets aside its project "${p.title}".` });
      return okr(`"${p.title}" is set aside; it stays in your record`);
    },
  },
];
