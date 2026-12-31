import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createPqAccountForeignMachineFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const account = createProviderSettingsAccountHarness();
const { useReviewCompare } = await import('./useReviewCompare');
let disposeExecutor: (() => void) | undefined;
beforeAll(async () => { disposeExecutor = await installRealActionExecutorModuleLoader(); });
afterAll(() => disposeExecutor?.());
afterEach(async () => { await standardCleanup(); await account.reset(); });

const round = { ordinal: 2, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['qa'], runs: [],
  comparisonCapture: { target: { machineId: 'code-machine' }, input: { cwd: '/repo/ledger' } } } as unknown as ReviewArtifactV1['rounds'][number];

const foreign = createPqAccountForeignMachineFailure();
const unnamed = { errorCode: 'artifact_encryption_material_unavailable', error: 'artifact_encryption_material_unavailable', effectAttempted: false };
async function open(answer: () => unknown, canEdit = true, machine: Partial<Machine> = {}) {
  await account.restore({ machines: [createMachineFixture({ id: 'code-machine', activeAt: Date.now(), ...machine })], currentAccount: true, serverIdentityId: 'srv_compare' });
  const { storage } = await import('@/sync/domains/state/storage');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const scope = storage.getState().profileScope!;
  const calls: unknown[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, { machineId: 'code-machine', actionId: REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, tokenEpoch: 0,
    requesterInvocation: 'credentials', execute: (input: unknown) => { calls.push(input); return answer(); },
    failure: result => result === foreign ? foreign : result === unnamed ? unnamed : null });
  const lifetime = captureActiveServerAccountScopeLifetime(scope)!;
  const hook = await renderHook(() => useReviewCompare({ lifetime, reviewId: 'review', round, canEdit }));
  return { compare: hook.getCurrent().compare!, calls };
}

it('starts on the computer and in the folder the round’s code was read from', async () => {
  const { compare, calls } = await open(() => ({ runId: 'run-1', baseUrl: 'http://localhost:5174/' }));
  await expect(compare.start!('qa', 'http://localhost:5174/?key=secret')).resolves.toEqual({ ok: true, link: { runId: 'run-1', baseUrl: 'http://localhost:5174/' } });
  expect(calls).toEqual([expect.objectContaining({ reviewId: 'review', roundOrdinal: 2, reviewerId: 'qa', baseUrl: 'http://localhost:5174/?key=secret', machineId: 'code-machine', cwd: '/repo/ledger' })]);
});

it('lets a reader read and not start', async () => {
  const { compare } = await open(() => ({}), false);
  expect(compare.start).toBeNull();
  expect(compare.read).toBeTypeOf('function');
});

const ofSomebodyElse = { isShared: true, access: { custodian: { accountId: 'olga', displayName: 'Olga' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as unknown as Partial<Machine>;

it('says why an encrypted guest can’t compare on somebody else’s computer', async () => {
  const { compare, calls } = await open(() => foreign, true, ofSomebodyElse);
  await expect(compare.start!('qa', 'http://localhost:5174/')).resolves.toEqual({ ok: false, message: t('errors.pqAccountForeignMachine') });
  expect(calls).toHaveLength(1);
});

it('never shows the code of a refusal it has no words for', async () => {
  const { compare } = await open(() => unnamed);
  await expect(compare.start!('qa', 'http://localhost:5174/')).resolves.toEqual({ ok: false, message: t('common.requestFailed') });
});
