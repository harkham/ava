// Live: the agents at work, who handed what to whom, and what each one is doing right now.
import type { LiveRun } from './api';
import { AgentEmblem, duration } from './lib';
import { t } from './language';

function LiveNode({ run, runs }: { run: LiveRun; runs: LiveRun[] }) {
  const children = runs.filter((r) => r.parentId === run.id);
  return (
    <li>
      <a className="live-run" href={`#/runs/${run.id}`}>
        <AgentEmblem id={run.agentId} />
        <span>
          <strong>{run.agentName}</strong>
          <span className="live-doing">{run.doing}</span>
          <small title={run.task}>{run.task}</small>
        </span>
        <time>{duration(run.startedAt, null)}</time>
      </a>
      {children.length > 0 && (
        <ul>
          {children.map((child) => (
            <LiveNode key={child.id} run={child} runs={runs} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function LiveTree({ runs }: { runs: LiveRun[] }) {
  const roots = runs.filter((r) => r.parentId === null);
  // The steps of the same scenario together, under its name; for the rest, one root per run.
  const scenarios = [...new Map(roots.filter((r) => r.scenario).map((r) => [r.scenario!.runId, r.scenario!])).values()];
  return (
    <div className="live">
      {scenarios.map((scenario) => (
        <div key={scenario.runId}>
          <a className="live-scenario" href={`#/scenario-runs/${scenario.runId}`}>
            {t('Scenario: {name}', { name: scenario.name })}
          </a>
          <ul>
            {roots.filter((r) => r.scenario?.runId === scenario.runId).map((run) => (
              <LiveNode key={run.id} run={run} runs={runs} />
            ))}
          </ul>
        </div>
      ))}
      <ul>
        {roots.filter((r) => !r.scenario).map((run) => (
          <LiveNode key={run.id} run={run} runs={runs} />
        ))}
      </ul>
    </div>
  );
}
