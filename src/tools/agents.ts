// The other agents, usable as tools: the main chat (or any agent that declares them) can hand them a task and receive
// their answer.
//
// Each task handed over is a normal run of the called agent (started by “another agent”), visible in History with its
// log and linked to the run that asked for it. The called agent keeps its own tools, its notebook and its access
// levels: its “with your approval” actions arrive in “Approvals”, as usual, and the caller receives only its final
// answer.
import { delegationToolName, listAgents, type ReadyAgent } from '../core/registry.ts';
import type { AnyTool } from '../core/types.ts';
import { defineTool, z } from '../sdk.ts';
import { t } from '../core/language.ts';

/** One tool per loaded agent, named agent_<id> (the platform removes the one of the agent that is running). */
export function agentTools(): AnyTool[] {
  return listAgents()
    .filter((agent): agent is ReadyAgent => !!agent.def)
    .map((agent) =>
      defineTool({
        name: delegationToolName(agent.id),
        // What Claude reads to choose who to hand a task to: the agent's description matters.
        description: [
          t('Hands a task to the agent “{name}” and returns its final answer.', { name: agent.def.name }),
          t('Its role: {description}', { description: agent.def.description }),
          t('It does not see this conversation: put all the useful context in the task. It can take several minutes.'),
        ].join('\n\n'),
        input: z.object({ tache: z.string().min(1).describe(t('What you are asking it to do, with the necessary context')) }),
        // “read”: handing over a task changes nothing in itself. The called agent applies its own access levels, and
        // the simulation is passed on (in a simulation, it changes nothing either).
        access: 'lecture',
        // Never “with your approval”: if approved later, the task would no longer have a run to return its answer to.
        needsRun: true,
        external: true,
        run: async ({ tache: task }, ctx) => {
          if (!ctx.delegate) throw new Error(t('Cannot hand a task to another agent here.'));
          const run = await ctx.delegate(agent.id, task);
          if (run.status === 'termine') return run.result || t('(finished, without a written answer)');
          // A task declared not done keeps the agent's report: it says what was missing.
          throw new Error(t('{name} did not finish ({status}): {error}{extra}', { name: agent.def.name, status: run.status, error: run.error ?? t('no details'), extra: run.result ? t('\n\nIts report:\n{result}', { result: run.result }) : '' }));
        },
      }),
    );
}
