// Free pre-flight: asks Anthropic's token counter (no model run, no charge) whether every tool schema
// the being uses is accepted in strict mode by each model it thinks with. Prints token counts too.
import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import { TIDY_TOOL } from '../server/src/brain/consolidate.js';
import { BIRTH_TOOL, REFLECT_TOOL } from '../server/src/brain/loop.js';
import { MAX_STRICT_TOOLS, WORLD_TOOLS } from '../server/src/world/actions.js';
import type { ToolDef } from '../server/src/llm/provider.js';

const models = [
  ...new Set(
    [process.env.BRAIN_QUICK, process.env.BRAIN_NORMAL, process.env.BRAIN_DEEP].map((s) => s?.split(':')[1]).filter(Boolean) as string[],
  ),
];
const MODELS = models.length ? models : ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const client = new Anthropic();
let failed = false;
// The token counter does not enforce the strict-tool limit (the real call does), so check it here.
const strictCount = WORLD_TOOLS.filter((t) => t.strict ?? true).length;
if (strictCount > MAX_STRICT_TOOLS) {
  failed = true;
  console.log(`  FAIL  ${strictCount} strict tools; the API allows ${MAX_STRICT_TOOLS}`);
} else console.log(`  ok    ${strictCount} of ${WORLD_TOOLS.length} tools are strict (limit ${MAX_STRICT_TOOLS})`);
const sets: Array<[string, ToolDef[]]> = [
  ['moment', WORLD_TOOLS],
  ['birth', [BIRTH_TOOL]],
  ['reflect', [REFLECT_TOOL]],
  ['tidy', [TIDY_TOOL]],
];
for (const model of MODELS) {
  for (const [name, tools] of sets) {
    try {
      const r = await client.beta.messages.countTokens({
        model,
        tool_choice: { type: 'auto' },
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.input_schema as Anthropic.Tool.InputSchema,
          strict: t.strict ?? true,
        })),
        system: 'validation',
        messages: [{ role: 'user', content: 'validation' }],
      });
      console.log(`  ok    ${model.padEnd(18)} ${name.padEnd(8)} ${tools.length} tools, ${r.input_tokens} tokens`);
    } catch (e) {
      failed = true;
      console.log(`  FAIL  ${model.padEnd(18)} ${name.padEnd(8)} ${String((e as Error).message).slice(0, 400)}`);
    }
  }
}
process.exit(failed ? 1 : 0);
