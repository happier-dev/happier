import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { selectRealCliAgentIds } from '../../src/testkit/providers/realCli/agents';
import { summarizeRealCliOutcomes, type RealCliOutcome } from '../../src/testkit/providers/realCli/outcome';
import type { startRealCliCheck } from '../../src/testkit/providers/realCli/runRealCliCheck';
import { createRunDirs } from '../../src/testkit/runDir';

// Opt-in: `pnpm providers:run <agent|all> check` uses this computer's CLIs and sign-ins.
const selection = (process.env.HAPPIER_E2E_REAL_CLI_CHECK ?? '').trim();
/** Each journey asks a few short questions; HAPPIER_E2E_REAL_CLI_JOURNEY names one alone, to spend less. */
const JOURNEYS = (['session', 'run'] as const).filter((journey) => (process.env.HAPPIER_E2E_REAL_CLI_JOURNEY ?? journey) === journey);

describe.skipIf(!selection)('one short check against each real Agent CLI', () => {
  const chosen = selection ? selectRealCliAgentIds(selection) : [];
  if (JOURNEYS.length === 0) throw new Error('HAPPIER_E2E_REAL_CLI_JOURNEY is neither session nor run');
  let run: Awaited<ReturnType<typeof startRealCliCheck>>;
  let testDir: string;

  beforeAll(async () => {
    const { startRealCliCheck } = await import('../../src/testkit/providers/realCli/runRealCliCheck');
    testDir = createRunDirs({ runLabel: 'real-cli-check' }).testDir('real-cli-check');
    run = await startRealCliCheck(testDir);
  }, 600_000);
  afterAll(async () => run?.stop(), 120_000);

  describe.for(JOURNEYS)('as a %s', (journey) => {
    const outcomes: RealCliOutcome[] = [];
    afterAll(async () => {
      if (journey === 'session' && run) {
        await writeFile(join(testDir, 'session-results.json'), JSON.stringify(outcomes, null, 2) + '\n');
      }
    });
    it.for(chosen)('%s answers, stops and reopens its conversation', { timeout: 900_000 }, async (agentId, context) => {
      let outcome: RealCliOutcome;
      try {
        outcome = await run.check(agentId, journey);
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
      console.log(`\nAs a ${journey}\n${summary.table}\n`);
      expect(summary.ok, summary.table).toBe(true);
    });
  });
});
