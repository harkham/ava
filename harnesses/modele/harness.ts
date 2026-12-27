/**
 * “Model” harness: the standard loop of an agent.
 *
 * This file is yours: run() below is all the logic, with nothing hidden.
 * The platform only provides the `ctx` context (recorded calls to Claude, tools, notebook, state, log).
 * It is shared: every agent that chose it (Notebook, those created on the site) runs with it, with its own name,
 * description and role (data/agents/<id>/). Changing it changes the behavior of all these agents.
 * For a custom loop: `npm run new-harness -- <id> "<Name>"` makes a copy of it, to be chosen for an agent.
 *
 * - instructions.md (in the agent's folder): its role, read again at each run (no need to restart).
 * - Debugging: `npm run agent:debug -- carnet "task"`, then attach the debugger and set a breakpoint here. Or in the
 *   interface: each run shows the exact request sent to Claude and its response.
 * - Testing without risk: the “Simulation” checkbox in the interface, or `npm run agent -- carnet --simulation "…"`.
 */
import { defineHarness, t, textOf, today, type BetaMessageParam, type BetaTextBlockParam } from '../../src/sdk.ts';
import { notebookTools } from '../../src/tools/notebook.ts';

const MAX_TURNS = 15;

export default defineHarness({
  name: 'Model',
  description: 'The standard loop: the role and the notebook in the prompt, the agent’s tools, up to 15 turns.',
  tools: [...notebookTools],
  defaults: {
    effort: 'medium',
    task: 'Do your usual work.',
    schedule: null, // e.g. '0 8 * * *': every day at 8:00 (to be turned on in Settings)
  },

  async run(ctx) {
    // The system prompt: the role (instructions.md) + the notebook (pinned notes in full, titles of the others). It
    // does not change during the run, so it is cached: the cache breakpoint (cache_control) on its last block also
    // covers the list of tools, sent before it. In the next rounds, the API reads both from the cache for a fraction of
    // the price (the cache lasts 5 minutes, extended at each read).
    const system: BetaTextBlockParam[] = [
      {
        type: 'text',
        text: `${ctx.instructions()}\n\n${t('Today: {date}.', { date: today() })}\n\n${ctx.notes.forPrompt()}${ctx.decisions ?? ''}`,
        cache_control: { type: 'ephemeral' },
      },
    ];
    const messages: BetaMessageParam[] = [{ role: 'user', content: ctx.task }];

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const response = await ctx.claude({
        model: ctx.settings.model,
        max_tokens: 16000,
        system,
        tools: ctx.toolDefinitions(),
        messages,
        // Automatic cache: a second cache breakpoint follows the end of the history, which grows at each round. The
        // next round therefore reads everything before it from the cache. The tokens read from the cache are shown in
        // the log of each round.
        cache_control: { type: 'ephemeral' },
        // Adaptive thinking, with a readable summary in the log (useful for debugging).
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: ctx.settings.effort },
        // If the safety filters refuse the request, the API tries again on a fallback model (not offered for Haiku).
        ...(ctx.settings.model.includes('haiku')
          ? {}
          : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      });

      // The full response (thinking included) goes back into the history: the API needs it in the next round.
      messages.push({ role: 'assistant', content: response.content });

      switch (response.stop_reason) {
        case 'tool_use':
          // Claude wants to use tools: we run them and send it the results.
          messages.push({ role: 'user', content: await ctx.runTools(response.content) });
          continue;
        case 'pause_turn':
          continue;
        case 'refusal':
          throw new Error(t('Request refused by the model: {explanation}', { explanation: response.stop_details?.explanation ?? t('no explanation') }));
        case 'max_tokens':
          throw new Error(t('Answer cut off: max_tokens reached.'));
        default:
          return textOf(response);
      }
    }
    throw new Error(t('Stopped after {max_turns} turns without a final answer.', { max_turns: MAX_TURNS }));
  },
});
