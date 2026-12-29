// Is the judgment of corrections reliable (src/core/judge.ts)? Asks a real model about made-up answers whose verdict is
// known, then has it write rules from remarks. Billed: about 45 short calls.
//   ANTHROPIC_API_KEY=… npm run check-judge                       Claude Sonnet
//   npm run check-judge -- claude-haiku-5-5 claude-opus-5-6       other models, one after the other
// To run again after a change to the texts of judge.ts, or for a new model. The rule to beat: 90% of the verdicts right,
// and no broken rule taken for one that holds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A throwaway database: nothing from the Ava of this folder is read or changed.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-judge-'));
process.on('exit', () => fs.rmSync(data, { recursive: true, force: true }));
process.env.DATA_DIR = data;
const { judgeRequest, parseJudgment, parseRule, ruleRequest } = await import('../src/core/judge.ts');
const { callModel, isTemporary } = await import('../src/core/providers.ts');
const { costUsd } = await import('../src/core/cost.ts');
const { applyLanguage } = await import('../src/core/language.ts');
const { textOf } = await import('../src/sdk.ts');
const { CASES, REMARKS } = await import('../src/core/judge-cases.ts');

const AT_ONCE = 5;
let cost = 0;
async function ask(request: Parameters<typeof callModel>[0]): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await callModel(request, AbortSignal.timeout(90_000));
      cost += costUsd(response.model, response.usage);
      return textOf(response);
    } catch (error) {
      // A cut in the network says nothing about the judgment: the same question is asked again.
      if (attempt === 4 || !isTemporary(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}
async function each<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  }));
  return results;
}

const models = process.argv.slice(2);
let reliable = true;
for (const model of models.length ? models : ['claude-sonnet-5-6']) {
  cost = 0;
  const judge = async (rule: string, task: string, answer: string) => parseJudgment(await ask(judgeRequest(model, { rule, task, answer })), answer).verdict;
  // Each language with the texts Ava would send in it.
  const verdicts: Array<{ name: string; expected: string; got: string }> = [];
  for (const language of ['en', 'fr'] as const) {
    applyLanguage(language);
    verdicts.push(...(await each(CASES.filter((c) => c.language === language), async (c) => ({ name: c.name, expected: c.expected, got: await judge(c.rule, c.task, c.answer) }))));
  }
  const wrong = verdicts.filter((v) => v.got !== v.expected);
  const missed = wrong.filter((v) => v.expected === 'broken' && v.got === 'holds');

  const rules: Array<{ remark: string; rule: string | null; ok: boolean; why: string }> = [];
  for (const language of ['en', 'fr'] as const) {
    applyLanguage(language);
    rules.push(...(await each(REMARKS.filter((r) => r.language === language), async (r) => {
      const rule = parseRule(await ask(ruleRequest(model, r)));
      if (!r.checkable) return { remark: r.remark, rule, ok: rule === null, why: rule ? 'a rule for what an answer cannot show' : 'no rule, as expected' };
      if (!rule) return { remark: r.remark, rule, ok: false, why: 'no rule' };
      const [before, after] = await Promise.all([judge(rule, r.task, r.wrong), judge(rule, r.task, r.right)]);
      return { remark: r.remark, rule, ok: before === 'broken' && after === 'holds', why: `old answer: ${before}, corrected answer: ${after}` };
    })));
  }
  const badRules = rules.filter((r) => !r.ok);
  const ok = wrong.length <= CASES.length * 0.1 && missed.length === 0;
  reliable &&= ok;
  console.log(`\n${model}: ${CASES.length - wrong.length}/${CASES.length} verdicts right, ${missed.length} broken rule(s) missed, ${REMARKS.length - badRules.length}/${REMARKS.length} rules usable, $${cost.toFixed(3)}. ${ok ? 'Reliable.' : 'NOT reliable.'}`);
  for (const v of wrong) console.log(`  ✖ ${v.name}: expected ${v.expected}, got ${v.got}`);
  for (const r of rules) console.log(`  ${r.ok ? '✔' : '✖'} “${r.remark}” → ${r.rule ? `“${r.rule}”` : '(none)'} (${r.why})`);
}
process.exitCode = reliable ? 0 : 1;
