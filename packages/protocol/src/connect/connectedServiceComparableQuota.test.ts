import { expect, it } from 'vitest';

import { TeamCredentialQuotaWindowV4Schema } from '../teams/credentials/quotaWindowV4.js';
import { projectComparableQuotaContribution, projectTeamCredentialQuotaReadResult } from './connectedServiceComparableQuota.js';
import { projectBorrowedPoolQuotaMeter } from './connectedServicePoolSelection.js';
import { selectConnectedServiceQuotaMetersForLimitSelection } from './connectedServiceQuotaLimitSelection.js';
import type { ConnectedServiceQuotaMeterV1 } from './connectedServiceSchemas.js';

const meter = (meterId: string, providerLimitId: string, remainingPct: number, resetsAt: number): ConnectedServiceQuotaMeterV1 => ({
  meterId, providerLimitId, label: meterId, used: null, limit: null, unit: 'unknown', utilizationPct: 100 - remainingPct, remainingPct,
  resetsAt, status: 'ok', details: {} });
const ordinary = meter('session', 'session', 60, 1_000);
const spark = meter('codex_spark:primary', 'codex_spark', 80, 1_500);
const snapshot = { state: 'loaded_data' as const, fetchedAtMs: 100, staleAfterMs: 1_000 };
const account = { service: { pluginId: 'test.provider', localId: 'account' }, accountId: 'work' };
const onlySpark = { mode: 'selected' as const, providerLimitIds: ['codex_spark'] };

it('keeps the allowance of a borrowed limit, so a pool that uses only this allowance can compare it', () => {
  const { windows } = projectComparableQuotaContribution([{ account, snapshot, meters: [ordinary, spark] }], 500);
  const result = projectTeamCredentialQuotaReadResult(windows);
  if (!result.ok) throw new Error(result.reasonCode);
  const borrowed = result.windows.map(window => projectBorrowedPoolQuotaMeter(TeamCredentialQuotaWindowV4Schema.parse(window)));
  expect(selectConnectedServiceQuotaMetersForLimitSelection(borrowed, onlySpark))
    .toMatchObject([{ meterId: 'codex_spark:primary', remainingPct: 80 }]);
});

it('leaves the chosen allowance as it was read when the vendor refused another one', () => {
  const source = { account, snapshot, meters: [ordinary, spark], quotaRefusal: { untilMs: 1_000 } };
  expect(projectComparableQuotaContribution([source], 500, onlySpark).windows)
    .toMatchObject([{ meterId: 'codex_spark:primary', remainingPct: 80, resetsAt: 1_500 }]);
  expect(projectComparableQuotaContribution([source], 500).windows)
    .toMatchObject([{ meterId: 'session', remainingPct: 0 }, { meterId: 'codex_spark:primary', remainingPct: 80 }]);
});

it('keeps what each pool reports of one shared account, by the limit the vendor named', () => {
  const together = [meter('session', 'session', 60, 1_500), spark];
  const refused = (...refusals: { untilMs: number; providerLimitId?: string }[]) => projectComparableQuotaContribution(
    refusals.map(quotaRefusal => ({ account, snapshot, meters: together, quotaRefusal })), 500).windows
    .map(({ remainingPct, resetsAt }) => [remainingPct, resetsAt]);
  expect(refused({ untilMs: 1_500, providerLimitId: 'codex_spark' })).toEqual([[60, 1_500], [0, 1_500]]);
  // Another pool that no longer knows the name tells of the same refusal.
  expect(refused({ untilMs: 1_500 }, { untilMs: 1_500, providerLimitId: 'codex_spark' })).toEqual([[60, 1_500], [0, 1_500]]);
  expect(refused({ untilMs: 1_600, providerLimitId: 'codex_spark' }, { untilMs: 1_400, providerLimitId: 'session' })).toEqual([[0, 1_400], [0, 1_600]]);
  expect(refused({ untilMs: 1_400, providerLimitId: 'session' }, { untilMs: 1_600, providerLimitId: 'session' })).toEqual([[0, 1_600], [80, 1_500]]);
});
