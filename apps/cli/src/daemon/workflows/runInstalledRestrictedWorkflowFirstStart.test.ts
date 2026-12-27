import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import type { WorkflowClaimForCoordination } from './worker';
import { createInstalledRestrictedWorkflowFirstStartWorker, describeRestrictedStartError } from './runInstalledRestrictedWorkflowFirstStart';
import { createManagedActivityInventory } from '../lifecycle/managedActivity';

const random = (length: number) => new Uint8Array(randomBytes(length));
const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const lease = 30_000;
const task = 'Water the balcony plants';
const answered = (status: number, error: string) => new AxiosError(error, 'ERR_BAD_REQUEST',
  { url: `https://home.example.test/v3/automations/runs/workflow-storage?token=secret`, method: 'post', data: task } as InternalAxiosRequestConfig,
  undefined, { status, data: { error } } as AxiosResponse);
const lostConnection = () => new AxiosError('connect ECONNREFUSED', 'ECONNREFUSED');

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Home = { attempt: number; state: string; heldUntil: number; begun: boolean; reachable: boolean };
/** A computer that the Home made for one Run. The Home and the steps are stand-ins; the claim is opened for real. */
async function createComputer(
  coordinate: (claim: WorkflowClaimForCoordination, home: Home) => Promise<unknown>,
  canStart: () => boolean | Promise<boolean> = () => true,
  acceptReport: (errorCode?: string | null) => boolean = () => true,
) {
  const scope = { homeId: `srv_${'r'.repeat(32)}`, accountId: 'account-1', machineId: 'machine-1', installationId: '11c4d65c-d3b7-4868-a416-b18d9ee29c1c',
    managedId: 'allocation', runId, automationRunId: runId, automationId: 'automation-1', templateVersion: 4, armingGrantId: 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7' };
  const { homeId, accountId, machineId, installationId, managedId, automationRunId: _run, ...plain } = scope;
  const accountCurrentness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'owner' };
  const seed = random(32);
  const recipient = await createXWingDraft11Recipient(seed);
  const { publicKey } = tweetnacl.box.keyPair();
  const runDataKey = random(32);
  const owner = { recipientAccountId: accountId, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: runDataKey, recipientPublicKey: publicKey, randomBytes: random })) };
  const grant = { v: 1 as const, ...scope, originProof: { v: 1 as const, accountSignature: 'Home-verified' }, sealedContent: await sealMachineSecretGrantBoxV1({
    recipientXWingPublicKey: recipient.publicKey, randomBytes: random, context: automationRunGrantXWingContextV1(scope),
    plaintext: new TextEncoder().encode(JSON.stringify({ v: 1, accountId, automationRunId: runId, ...plain, accountCurrentness,
      definition: AutomationStoredWorkflowDefinitionV2Schema.parse({ inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'wait', id: 'approval', execution: {}, document: { text: task, references: [], attachments: [] } }] },
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } }),
      triggerDefinition: null, triggerEvidence: null, resources: [], runDataKey: encodeBase64(runDataKey), recipientKeyEnvelopes: [owner],
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.publicKey), bindingFingerprint: owner.recipientContentPublicKeyFingerprint },
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } })) }) };
  // What the Home knows: whose the Run is now, and until when.
  const home: Home = { attempt: 0, state: 'queued', heldUntil: 0, begun: false, reachable: true };
  const claimRun = vi.fn(async () => {
    if (home.state !== 'queued' && !(home.state === 'claimed' && home.heldUntil <= Date.now())) return { run: null, automation: null, accountCurrentness } as never;
    Object.assign(home, { state: 'claimed', attempt: home.attempt + 1, heldUntil: Date.now() + lease });
    return { protocol: 'v3', accountCurrentness, run: { id: runId, automationId: scope.automationId, attempt: home.attempt, revision: 0, recipeKind: 'workflow-v2',
      leaseExpiresAt: home.heldUntil, causeWorkDepth: 0, cause: { kind: 'manual', invokedAt: 1 }, invokedByOwner: true, executionInputEnvelope: '{"t":"encrypted","c":"admitted"}',
      ...(home.begun ? { workflowAcceptedSnapshotEnvelope: '{"t":"encrypted","c":"accepted"}' } : {}) },
      automation: { id: scope.automationId, name: 'At night', enabled: true } } as never;
  });
  const failRun = vi.fn(async (_request: { errorCode?: string | null }) => {
    if (!home.reachable) throw lostConnection();
    if (!acceptReport(_request.errorCode)) throw answered(403, 'credential_scope_denied');
    if (home.state !== 'claimed' || home.begun) throw answered(404, 'automation_run_not_found_or_not_claimed');
    home.state = 'failed';
  });
  const results: unknown[] = [], errors: unknown[] = [], starts: WorkflowClaimForCoordination[] = [];
  const worker = createInstalledRestrictedWorkflowFirstStartWorker({ serverId: 'server-1', homeId, accountId, machineId, installationId, leaseDurationMs: lease,
    managedEnrollment: { managedId, requestId: runId }, readGrant: async () => grant, loadInstallationXWingSeed: async () => seed.slice(),
    claimRun, failRun, heartbeatRun: async () => { if (home.state !== 'claimed') throw answered(404, 'automation_run_not_found_or_not_claimed'); home.heldUntil = Date.now() + lease; return home.heldUntil; },
    coordinate: async claim => { starts.push(claim); return await coordinate(claim, home) as never; },
    canStart, reportResult: result => { results.push(result); }, reportError: error => { errors.push(error); } });
  /** `Continue` or an answer: the Home gives the Run out again. */
  const giveOut = async () => {
    home.state = 'queued';
    worker.handleServerUpdate({ id: 'dispatch', seq: 1, createdAt: 1, body: { t: 'automation-run-updated', runId, automationId: scope.automationId, state: 'queued',
      scheduledAt: 1, startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, attempt: home.attempt, targetMachineId: machineId } });
    await vi.advanceTimersByTimeAsync(0);
  };
  await worker.catchUp();
  await vi.advanceTimersByTimeAsync(0);
  return { home, worker, claimRun, failRun, results, errors, starts, giveOut };
}

it('reports managed activity while a restricted Workflow holds its claim', async () => {
  const canStart = Promise.withResolvers<boolean>();
  const finish = Promise.withResolvers<void>();
  const { worker, starts } = await createComputer(async () => {
    await finish.promise;
    return { state: 'succeeded' };
  }, () => canStart.promise);
  const inventory = createManagedActivityInventory({ producers: [worker.liveWorkProducer] });
  const decision = vi.fn();
  const reading = inventory.readDecision().then(decision);
  try {
    expect(starts).toHaveLength(0);
    expect(decision).not.toHaveBeenCalled();
    canStart.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(1);
    expect(decision).toHaveBeenCalledWith({ kind: 'busy', reasons: ['workflow_run'] });
    await expect(inventory.readDecision()).resolves.toEqual({ kind: 'busy', reasons: ['workflow_run'] });
    finish.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expect(inventory.readDecision()).resolves.toMatchObject({ kind: 'idle' });
  } finally {
    canStart.resolve(false);
    finish.resolve();
    await reading;
    await worker.stop();
    inventory.dispose();
  }
});

it('ends the Run with the Home\'s own reason when the Home refuses the start', async () => {
  const { home, failRun, results, errors, worker } = await createComputer(async () => { throw answered(403, 'content_unavailable'); });
  expect(home).toMatchObject({ state: 'failed', attempt: 1 });
  expect(failRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorCode: 'content_unavailable', errorDetailEnvelope: null, attempt: 1 }));
  expect(results).toEqual([{ state: 'failed', reason: 'content_unavailable', admission: 'refused' }]);
  expect(errors).toEqual([]);
  // Nothing keeps the computer busy any more, and it asks for nothing again.
  await expect(worker.liveWorkProducer.read()).resolves.toMatchObject({ coverage: 'complete' });
  await vi.advanceTimersByTimeAsync(10 * lease);
  expect(home.attempt).toBe(1);
});

it.each([
  'project_files_copy_unavailable',
  'project_files_copy_source_offline',
  'project_files_copy_source_unreadable',
  'machines_unreachable',
  'machines_unreachable_no_relay',
])('reports Copy once failure %s to the Home as a content-free refusal', async (reason) => {
  const { home, failRun } = await createComputer(async () => ({ state: 'failed', reason, admission: 'refused' }));
  expect(home).toMatchObject({ state: 'failed', attempt: 1 });
  expect(failRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorCode: reason, errorDetailEnvelope: null, attempt: 1 }));
});

it('records the refused start on a Home that only accepts the earlier reason codes', async () => {
  const reason = 'machines_unreachable';
  const refused = { state: 'failed', reason, admission: 'refused' };
  const { home, failRun, results } = await createComputer(async () => refused, undefined, code => code === 'target_unavailable');
  expect(home).toMatchObject({ state: 'failed', attempt: 1 });
  expect(failRun.mock.calls.map(([report]) => report.errorCode)).toEqual([reason, 'target_unavailable']);
  expect(results).toEqual([refused]);
});

it('tells the person that the start failed when the Home\'s answer isn\'t for them', async () => {
  const { failRun } = await createComputer(async () => { throw answered(403, 'present_user_required'); });
  expect(failRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorCode: 'admission_unavailable' }));
});

it('takes the Run again by itself after a lost connection', async () => {
  let online = false;
  const { home, failRun, results, errors } = await createComputer(async () => {
    if (!online) throw lostConnection();
    return { state: 'succeeded' };
  });
  expect(errors).toHaveLength(1);
  expect(home.state).toBe('claimed');
  online = true;
  await vi.advanceTimersByTimeAsync(2 * lease + 1_000);
  expect(home.attempt).toBe(2);
  expect(results).toEqual([{ state: 'succeeded' }]);
  expect(failRun).not.toHaveBeenCalled();
});

it('starts the Run later when this computer couldn\'t start one at first, also after Workflows were off on the Home', async () => {
  let ready = false;
  const { home, results } = await createComputer(async () => ({ state: 'succeeded' }), () => ready);
  expect(home.state).toBe('queued');
  await vi.advanceTimersByTimeAsync(5 * lease);
  expect(home.state).toBe('queued');
  ready = true;
  await vi.advanceTimersByTimeAsync(lease + 1_000);
  expect([home.attempt, results]).toEqual([1, [{ state: 'succeeded' }]]);
});

it('still takes the Run once more after a lost connection when the person had paused it before', async () => {
  let paused = false;
  const { home, failRun, results, errors, giveOut } = await createComputer(async (claim, home) => {
    if (!paused) {
      // The person pauses it while this computer is set up. The computer learns it from the Home's next answer.
      home.state = 'paused';
      paused = true;
      const interrupted = new Promise((_, reject) => { claim.signal!.addEventListener('abort', () => reject(claim.signal!.reason)); });
      void vi.advanceTimersByTimeAsync(lease);
      await interrupted;
    }
    if (home.attempt === 2) throw lostConnection();
    return { state: 'succeeded' };
  });
  await vi.advanceTimersByTimeAsync(2 * lease);
  expect(home).toMatchObject({ state: 'paused', attempt: 1 });
  await giveOut();
  expect(errors).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2 * lease + 1_000);
  expect(home.attempt).toBe(3);
  expect(results).toEqual([{ state: 'succeeded' }]);
  expect(failRun).not.toHaveBeenCalled();
});

it.each([['a lost connection', lostConnection], ['an unknown error', () => new Error('no space left')]])('ends the Run with a reason when the second start breaks off too (%s)', async (_, thrown) => {
  const { home, failRun, results } = await createComputer(async () => { throw thrown(); });
  expect(home.state).toBe('claimed');
  await vi.advanceTimersByTimeAsync(2 * lease + 1_000);
  expect(home).toMatchObject({ state: 'failed', attempt: 2 });
  expect(failRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ errorCode: 'admission_unavailable', attempt: 2 }));
  expect(results).toHaveLength(1);
});

it('reports the reason again when the report itself was lost', async () => {
  const { home, failRun, results, errors } = await createComputer(async (_, home) => {
    home.reachable = home.attempt > 1;
    throw answered(403, 'content_unavailable');
  });
  expect(errors).toHaveLength(1);
  expect(home.state).toBe('claimed');
  await vi.advanceTimersByTimeAsync(2 * lease + 1_000);
  expect(home).toMatchObject({ state: 'failed', attempt: 2 });
  expect(failRun).toHaveBeenCalledTimes(2);
  expect(results).toEqual([{ state: 'failed', reason: 'content_unavailable', admission: 'refused' }]);
});

it('lets go of a Run it may no longer end, and starts it when the Home gives it out again', async () => {
  const { home, claimRun, failRun, results, errors, worker, giveOut } = await createComputer(async (_, home) => {
    if (home.attempt > 1) return { state: 'succeeded' };
    // The person paused it while this start was under way.
    home.state = 'paused';
    throw answered(403, 'run_access_denied');
  });
  expect(failRun).toHaveBeenCalledOnce();
  expect([results, errors]).toEqual([[], []]);
  await expect(worker.liveWorkProducer.read()).resolves.toMatchObject({ coverage: 'complete' });
  await vi.advanceTimersByTimeAsync(20 * lease);
  expect(home).toMatchObject({ state: 'paused', attempt: 1 });
  // One look after its own lease, and no more.
  expect(claimRun).toHaveBeenCalledTimes(2);
  await giveOut();
  expect(results).toEqual([{ state: 'succeeded' }]);
});

it('goes on with a Run that has begun, and never starts it from the beginning again', async () => {
  const { home, failRun, results, starts } = await createComputer(async (claim, home) => {
    if (home.attempt === 4) return { state: 'succeeded' };
    home.begun = true;
    // The steps end a Run that has begun, not the start. A lost connection never does.
    expect(claim.endsRun!(lostConnection())).toBe(false);
    expect(claim.endsRun!({ ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' })).toBe(false);
    expect(claim.endsRun!(answered(403, 'present_user_required'))).toBe(true);
    expect(claim.endsRun!(new Error('no space left'))).toBe(home.attempt > 1);
    throw lostConnection();
  });
  await vi.advanceTimersByTimeAsync(8 * lease);
  expect(home).toMatchObject({ state: 'claimed', attempt: 4 });
  expect(results).toEqual([{ state: 'succeeded' }]);
  expect(failRun.mock.settledResults.every(({ type }) => type === 'rejected')).toBe(true);
  expect(starts.map(claim => ['restrictedFirstStart' in claim, claim.acceptedEnvelope !== undefined]))
    .toEqual([[true, false], [false, true], [false, true], [false, true]]);
  expect(starts.every(claim => claim.invokedByOwner)).toBe(true);
});

it('goes on with a Run whose steps are done until its bill can be read', async () => {
  const { home, results } = await createComputer(async (_, home) => {
    home.begun = true;
    if (home.attempt < 4) throw new Error('workflow_usage_settlement_pending');
    return { state: 'succeeded' };
  });
  await vi.advanceTimersByTimeAsync(8 * lease);
  expect([home.attempt, results]).toEqual([4, [{ state: 'succeeded' }]]);
});

it('says in the log what the Home answered, without the task or a key', () => {
  const described = describeRestrictedStartError(Object.assign(answered(403, 'present_user_required'), { workflowStorageOperation: { operation: 'accepted-snapshot.resolve', durationMs: 1 } }));
  expect(described).toMatchObject({ status: 403, responseError: 'present_user_required', operation: 'accepted-snapshot.resolve',
    url: 'https://home.example.test/v3/automations/runs/workflow-storage' });
  expect(JSON.stringify(described)).not.toMatch(/balcony|secret/);
});
