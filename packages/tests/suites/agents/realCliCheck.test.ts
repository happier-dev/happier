import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { selectRealCliAgentIds } from '../../src/testkit/providers/realCli/agents';
import { summarizeRealCliOutcomes, type RealCliOutcome } from '../../src/testkit/providers/realCli/outcome';
import type { startRealCliCheck } from '../../src/testkit/providers/realCli/runRealCliCheck';
import { createRunDirs } from '../../src/testkit/runDir';

// Opt-in: `pnpm providers:run <agent|all> check` uses this computer's CLIs and sign-ins.
const selection = (process.env.HAPPIER_E2E_REAL_CLI_CHECK ?? '').trim();

describe.skipIf(!selection)('one short check against each real Agent CLI', () => {
  const chosen = selection ? selectRealCliAgentIds(selection) : [];
  const outcomes: RealCliOutcome[] = [];
  let run: Awaited<ReturnType<typeof startRealCliCheck>>;

  beforeAll(async () => {
    const { startRealCliCheck } = await import('../../src/testkit/providers/realCli/runRealCliCheck');
    run = await startRealCliCheck(createRunDirs({ runLabel: 'real-cli-check' }).testDir('real-cli-check'));
  }, 600_000);
  afterAll(async () => run?.stop(), 120_000);

  it.for(chosen)('%s answers, stops and reopens its conversation', { timeout: 900_000 }, async (agentId, context) => {
    let outcome: RealCliOutcome;
    try {
      outcome = await run.check(agentId);
    } catch (error) {
      outcomes.push({ agentId, status: 'failed', detail: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    outcomes.push(outcome);
    if (outcome.status !== 'passed') context.skip(`${outcome.status}: ${outcome.detail}`);
  });

  it('has no failure and really ran every Agent it was asked for by name', () => {
    const summary = summarizeRealCliOutcomes(outcomes, chosen, { all: selection === 'all' });
    // eslint-disable-next-line no-console
    console.log(`\n${summary.table}\n`);
    expect(summary.ok, summary.table).toBe(true);
  });
});
