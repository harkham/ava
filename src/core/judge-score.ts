// How far to trust a model of your own servers when it checks corrections (judge.ts): it is asked about made-up answers
// whose verdict is known, in Ava's language. Claude was measured the same way (scripts/check-judge.ts); a small model may
// say that a rule holds when it is broken, and you would never know.
import { CASES } from './judge-cases.ts';
import { judgeRequest, parseJudgment } from './judge.ts';
import { language } from './language.ts';
import { splitModel } from './llm.ts';
import { getModelServer, isPrivateHost, saveJudgeScore } from './model-servers.ts';
import { callModel, explainApi } from './providers.ts';
import { textOf } from '../sdk.ts';

export interface Judging {
  done: number;
  total: number;
  /** Why it stopped before the end. */
  error: string | null;
}
const current = new Map<string, Judging>();
export const judging = (model: string): Judging | null => current.get(model) ?? null;

/** In the background: a small machine needs several minutes. A second request while it runs changes nothing. */
export function measureJudge(model: string): Promise<void> {
  const before = current.get(model);
  if (before && before.error === null) return Promise.resolve();
  const cases = CASES.filter((c) => c.language === language());
  const state: Judging = { done: 0, total: cases.length, error: null };
  current.set(model, state);
  let right = 0;
  let missed = 0;
  let next = 0;
  const work = async () => {
    while (next < cases.length && state.error === null) {
      const { rule, task, answer, expected } = cases[next++]!;
      const { verdict } = parseJudgment(textOf(await callModel(judgeRequest(model, { rule, task, answer }), AbortSignal.timeout(5 * 60_000))), answer);
      if (verdict === expected) right++;
      if (expected === 'broken' && verdict === 'holds') missed++;
      state.done++;
    }
  };
  // One at a time at home, where a machine answers one question at once.
  const server = getModelServer(splitModel(model)?.server ?? '');
  const atOnce = server && isPrivateHost(new URL(server.url).hostname) ? 1 : 4;
  return Promise.all(Array.from({ length: atOnce }, work)).then(
    () => {
      saveJudgeScore(model, { right, total: cases.length, missed });
      current.delete(model);
    },
    (error: unknown) => {
      state.error = explainApi(error) ?? (error instanceof Error ? error.message : String(error));
    },
  );
}
