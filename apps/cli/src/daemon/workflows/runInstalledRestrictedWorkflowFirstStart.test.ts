import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationKeptStartClaimV1Schema, AutomationRunCauseSchema, automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { prepareAutomationKeptStartGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import axios from '@/api/client/credentialAxios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { createAutomationClaimClient, type AutomationClaimClient } from '../automation/automationClaimClient';
import type { WorkflowClaimCoordinationResult } from './production';
import type { WorkflowClaimForCoordination } from './worker';
import { createInstalledRestrictedWorkflowFirstStartWorker, describeRestrictedStartError, type PressedRestrictedWorkflowStart } from './runInstalledRestrictedWorkflowFirstStart';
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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

type Home = { attempt: number; state: string; heldUntil: number; begun: boolean; reachable: boolean };
/** A computer that the Home made for one Run. The Home and the steps are stand-ins; the claim is opened for real. */
async function createComputer(
  coordinate: (claim: WorkflowClaimForCoordination, home: Home) => Promise<WorkflowClaimCoordinationResult>,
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
  const claimRun = vi.fn<AutomationClaimClient['claimRun']>(async () => {
    if (home.state !== 'queued' && !(home.state === 'claimed' && home.heldUntil <= Date.now())) {
      return { protocol: 'v3', run: null, automation: null };
    }
    Object.assign(home, { state: 'claimed', attempt: home.attempt + 1, heldUntil: Date.now() + lease });
    return { protocol: 'v3', accountCurrentness, run: { id: runId, automationId: scope.automationId, attempt: home.attempt, revision: 0, recipeKind: 'workflow-v2',
      leaseExpiresAt: home.heldUntil, triggerId: null, resultDelivery: { kind: 'none' },
      causeWorkDepth: 0, cause: { kind: 'manual', invokedAt: 1 }, invokedByOwner: true, executionInputEnvelope: '{"t":"encrypted","c":"admitted"}',
      ...(home.begun ? { workflowAcceptedSnapshotEnvelope: '{"t":"encrypted","c":"accepted"}' } : {}) },
      automation: { id: scope.automationId, name: 'At night', enabled: true } };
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
    coordinate: async (claim: WorkflowClaimForCoordination) => { starts.push(claim); return await coordinate(claim, home); },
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

it('ends restricted cleanup when a terminal wake follows the first Stop', async () => {
  const { home, worker, starts, results } = await createComputer(async claim => {
    const { storageSignal, cleanupStop } = claim;
    if (!storageSignal || !cleanupStop) throw new Error('Missing cleanup lifetime');
    const unregister = cleanupStop.registerStep(new AbortController());
    try {
      await new Promise<void>(resolve => storageSignal.addEventListener('abort', () => resolve(), { once: true }));
      return { state: 'cancelled' };
    } finally {
      unregister();
    }
  });
  const control = (seq: number, state: 'running' | 'cancelled', attempt: number, workflowControl?: 'cancel_requested') =>
    worker.handleServerUpdate({ id: String(seq), seq, createdAt: 1, body: { t: 'automation-run-updated',
      runId, automationId: 'automation-1', machineId: 'machine-1', targetMachineId: 'machine-1', state,
      attempt, scheduledAt: 1, updatedAt: 1, ...(workflowControl ? { workflowControl } : {}),
    } });
  try {
    expect(starts).toHaveLength(1);
    control(1, 'running', home.attempt, 'cancel_requested');
    expect(starts[0]?.signal?.aborted).toBe(true);
    expect(starts[0]?.storageSignal?.aborted).toBe(false);
    control(2, 'cancelled', home.attempt - 1);
    expect(starts[0]?.storageSignal?.aborted).toBe(false);
    control(3, 'cancelled', home.attempt);
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ state: 'cancelled' }]);
    expect(starts).toHaveLength(1);
  } finally {
    await worker.stop();
  }
});

function createPressedComputer(
  claimNext: () => { runId: string; attempt: number } | null,
  coordinate: (claim: WorkflowClaimForCoordination, start: PressedRestrictedWorkflowStart) => Promise<WorkflowClaimCoordinationResult>,
  automationId?: string,
) {
  const custodianAccountId = 'installed-account';
  const actorAccountId = 'workflow-requester';
  const machineId = 'shared-machine';
  const installationId = '11c4d65c-d3b7-4868-a416-b18d9ee29c1c';
  const homeId = `srv_${'r'.repeat(32)}`;
  const acceptedEnvelope = JSON.stringify({ t: 'plain', v: { title: 'Water the balcony plants' } });
  const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const workflowRunProviderSignIns = { providerKeys: [{ ref: formatSharedSavedSecretRefV1('only-for-this-run'), content: { value: 'scoped-plain-key' } }] };
  const automation = automationId ? { id: automationId, name: 'Evening', enabled: true } : null;
  const cause = { kind: 'manual', invokedAt: 1 } as const;
  const takeClaim = () => {
    const next = claimNext();
    if (!next) return { protocol: 'v3' as const, run: null, automation: null, accountCurrentness };
    const { runId, attempt } = next;
    const pressedWorkflowStart = {
      v: 1 as const, token: 'home-issued-workflow-start', binding: {
        serverIdentityId: homeId, machineId, installationId, accountId: actorAccountId, custodianAccountId,
        authentication: { kind: 'account' as const, tokenEpoch: 0 }, accountEncryptionMode: 'plain' as const,
        admittedMachineRole: 'use' as const, actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'workflow-start',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine' as const, machineId },
        restrictedTarget: true as const, restrictedWorkflowStart: true as const,
        workflowRequesterConfirmation: { runId, inputDigest: 'a'.repeat(43),
          requesterDisclosure: { custodianAccountId, effectiveAccessClass: 'restricted' as const } },
      },
    };
    return {
      protocol: 'v3' as const, automation: null, pressedWorkflowStart, workflowRunProviderSignIns, accountCurrentness,
      run: { id: runId, automationId: null, leaseExpiresAt: Date.now() + lease, attempt, revision: attempt,
        origin: { kind: 'direct' as const }, workflowAcceptedSnapshotEnvelope: acceptedEnvelope, triggerId: null,
        machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role: 'use' as const, encryptionMode: 'plain' as const } },
    };
  };
  const makeClaimClient = () => {
    const client = runWithServerHttpBaseUrl('https://home.example.test', () =>
      createAutomationClaimClient({ token: 'installed-token', createPublisherHeader: async () => null }));
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://home.example.test/v3/automations/runs/claim');
      expect(body).toEqual({ machineId, scope: 'workflow', leaseDurationMs: lease });
      const { protocol: _protocol, ...claim } = takeClaim();
      if (!claim.run) return { data: { ...claim, accountCurrentness: null } };
      const { origin: _origin, ...run } = claim.run;
      return { data: { ...claim, automation,
        run: { ...run, automationId, recipeKind: 'workflow-v2', triggerRetired: false,
          cause, executionInputEnvelope: null, automationEvidenceEnvelope: null, invokedByOwner: true },
      } };
    });
    return client;
  };
  const claimRun = vi.fn<AutomationClaimClient['claimRun']>(automation ? makeClaimClient().claimRun : async () => takeClaim());
  const loadInstallationXWingSeed = vi.fn(async () => { throw new Error('A plain Workflow has no sealed Run key'); });
  const reportResult = vi.fn();
  const reportError = vi.fn();
  const start = () => createInstalledRestrictedWorkflowFirstStartWorker({
    serverId: 'server-1', homeId, accountId: custodianAccountId, machineId, installationId, leaseDurationMs: lease,
    ...(automationId ? { pressedRunId: runId } : {}),
    loadInstallationXWingSeed, claimRun, failRun: vi.fn(),
    heartbeatRun: async () => Date.now() + lease, coordinate, canStart: () => true, reportResult, reportError,
  });
  return { start, claimRun, reportResult, reportError, loadInstallationXWingSeed,
    acceptedEnvelope, actorAccountId, workflowRunProviderSignIns };
}

it.each(['direct', 'automation'] as const)('reclaims a pressed Plain Workflow (%s) on the same Restricted installation after restart', async origin => {
  const automationId = origin === 'automation' ? 'rented-automation' : undefined;
  let attempt = 0;
  let queued = true;
  const coordinate = vi.fn(async (_claim: WorkflowClaimForCoordination, _start: PressedRestrictedWorkflowStart) => ({ state: 'paused' as const }));
  const { start, claimRun, acceptedEnvelope, actorAccountId, workflowRunProviderSignIns, loadInstallationXWingSeed, reportError } =
    createPressedComputer(() => {
      if (!queued) return null;
      queued = false;
      return { runId, attempt: ++attempt };
    }, coordinate, automationId);
  const before = start();
  try {
    if (automationId) {
      const announce = (announcedRunId: string) => before.handleServerUpdate({ id: announcedRunId, seq: 1, createdAt: 1,
        body: { t: 'automation-run-updated', runId: announcedRunId, automationId, state: 'queued', scheduledAt: 1,
          updatedAt: 1, targetMachineId: 'shared-machine' } });
      announce(otherRunId);
      await vi.advanceTimersByTimeAsync(0);
      expect(claimRun).not.toHaveBeenCalled();
      announce(runId);
    } else await before.catchUp();
    await vi.advanceTimersByTimeAsync(0);
  } finally { await before.stop(); }
  queued = true;
  const after = start();
  try {
    await after.catchUp();
    await vi.advanceTimersByTimeAsync(0);
  } finally { await after.stop(); }
  const expectedClaim = (attempt: number) => ({
    runId, acceptedEnvelope, attempt, requester: actorAccountId, birth: null, providerSignIns: workflowRunProviderSignIns,
    automationId, cause: automationId ? { kind: 'manual', invokedAt: 1 } : undefined,
    invokedByOwner: automationId ? true : undefined, content: undefined, omissions: ['project_setup', 'skill'],
  });
  expect(coordinate.mock.calls.map(([claim, start]) => ({
    runId: claim.runId, acceptedEnvelope: claim.acceptedEnvelope, attempt: claim.attempt,
    requester: start.machineAdmission.actorAccountId, birth: start.birth, providerSignIns: start.providerSignIns,
    automationId: claim.automationId, cause: claim.automationCause, invokedByOwner: claim.invokedByOwner,
    content: start.signIns?.startContent, omissions: start.signIns?.startContentOmissions,
  }))).toEqual([1, 2].map(expectedClaim));
  expect(loadInstallationXWingSeed).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

const otherRunId = 'c0d3bd85-e8e2-498d-a12a-a01448807e48';

it.each(['plain', 'e2ee'] as const)('opens a kept %s Automation for its requester and reclaims the accepted Run after restart', async mode => {
  const homeId = `srv_${'r'.repeat(32)}`;
  const automationId = 'saved-automation';
  const machineId = 'shared-machine';
  const installationId = '11c4d65c-d3b7-4868-a416-b18d9ee29c1c';
  const armingGrantId = 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7';
  const accountId = 'workflow-requester';
  const custodianAccountId = 'installed-account';
  const accountCurrentness = { mode, version: 1, contentKeyFingerprint: mode === 'plain' ? null : 'requester-root' };
  const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId, installationId, role: 'use' as const, encryptionMode: mode };
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule-1',
    triggerRevision: 1, occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } });
  if (cause.kind !== 'trigger' || cause.triggerKind !== 'schedule') throw new Error('Expected schedule');
  const acceptedEnvelope = JSON.stringify(mode === 'plain' ? { t: 'plain', v: { title: task } } : { t: 'encrypted', c: 'accepted' });
  const definition = AutomationStoredWorkflowDefinitionV2Schema.parse({ inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'wait', id: 'approval', execution: {}, document: { text: task, references: [], attachments: [] } },
  ] }, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } });
  const seed = random(32);
  const installationRecipient = await createXWingDraft11Recipient(seed);
  const ownerRecipient = await createXWingDraft11Recipient(random(32));
  const computer = { homeId, accountId, automationId, machineId, installationId,
    installationXWingPublicKey: encodeBase64(installationRecipient.publicKey, 'base64url') };
  const grantInput = { armingGrantId, settings: AccountSettingsSchema.parse({}), keepStartContent: false, computer,
    start: { automationId, templateVersion: 4, content: definition, workflowCopy: { children: {} } } };
  const grant = await prepareAutomationKeptStartGrantV1(mode === 'plain' ? { ...grantInput, mode } : {
    ...grantInput, mode, contentRoot: random(32), randomBytes: random, runKeyCensus: { ownerAccountId: accountId,
      ownerAccountCurrentness: accountCurrentness, ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(ownerRecipient.publicKey),
        bindingFingerprint: computeContentPublicKeyFingerprint(ownerRecipient.publicKey) } },
  });
  const { keptMaterial, stepActionIds } = grant;
  if (keptMaterial.partB === 'keep_saved') throw new Error('An explicit Save brings Part B');
  const keptStart = AutomationKeptStartClaimV1Schema.parse({ v: 1, runId, homeId, automationId, templateVersion: 4, armingGrantId,
    ...machineAdmission, tokenEpoch: 0, stepActionIds, keptMaterial });
  const automation = { id: automationId, name: 'Evening', enabled: true };
  const runKeys: string[] = [];
  const coordinate = vi.fn(async (_claim: WorkflowClaimForCoordination, start: PressedRestrictedWorkflowStart) => {
    if (start.kept?.mode === 'e2ee') runKeys.push(encodeBase64(start.kept.start.runDataKey));
    return { state: 'paused' as const };
  });
  const loadInstallationXWingSeed = vi.fn(async () => {
    if (mode === 'plain') throw new Error('A plain Automation has no sealed Run key');
    return seed.slice();
  });
  const run = async (attempt: number, record = keptStart, admission = machineAdmission) => {
    const claimed = { protocol: 'v3' as const, automation, keptStart: record, accountCurrentness,
      run: { id: runId, automationId, recipeKind: 'workflow-v2' as const, leaseExpiresAt: Date.now() + lease, attempt, revision: attempt,
        triggerId: cause.triggerId, cause, executionInputEnvelope: JSON.stringify(mode === 'plain'
          ? { t: 'plain', v: definition } : { t: 'encrypted', c: 'sealed-template' }),
        resultDelivery: { kind: 'none' as const }, causeWorkDepth: 0, machineAdmission: admission,
        ...(attempt === 1 ? {} : { workflowAcceptedSnapshotEnvelope: acceptedEnvelope }) } };
    const failRun = vi.fn<AutomationClaimClient['failRun']>();
    const worker = createInstalledRestrictedWorkflowFirstStartWorker({ serverId: 'server-1', homeId, accountId: custodianAccountId,
      machineId, installationId, leaseDurationMs: lease, loadInstallationXWingSeed, coordinate,
      claimRun: vi.fn<AutomationClaimClient['claimRun']>().mockResolvedValueOnce(claimed).mockResolvedValue({ protocol: 'v3', run: null, automation: null }),
      heartbeatRun: async () => Date.now() + lease, failRun, canStart: () => true, reportResult: vi.fn(), reportError: vi.fn() });
    try { await worker.catchUp(); await vi.advanceTimersByTimeAsync(0); } finally { await worker.stop(); }
    return failRun.mock.calls;
  };
  expect(await run(1)).toEqual([]);
  expect(await run(2)).toEqual([]);
  const anotherRequester = { ...machineAdmission, actorAccountId: 'different-requester' };
  for (const [record, admission] of [
    [{ ...keptStart, automationId: 'different-automation' }, machineAdmission],
    [{ ...keptStart, templateVersion: 5 }, machineAdmission],
    [{ ...keptStart, installationId: '11c4d65c-d3b7-4868-a416-b18d9ee29c1d' }, machineAdmission],
    [{ ...keptStart, ...anotherRequester }, anotherRequester],
  ] as const) {
    expect(await run(1, record, admission)).toEqual([[expect.objectContaining({ runId, errorCode: 'content_unavailable',
      errorDetailEnvelope: null, pressedWorkflowRun: true })]]);
  }
  expect(coordinate.mock.calls).toEqual([
    [expect.objectContaining({ runId, automationId, attempt: 1, automationCause: cause, restrictedFirstStart: expect.objectContaining({ definition }) }),
      expect.objectContaining({ machineAdmission, birth: null })],
    [expect.objectContaining({ runId, automationId, attempt: 2, acceptedEnvelope }),
      expect.objectContaining({ machineAdmission, birth: null })],
  ]);
  expect(runKeys).toEqual(mode === 'plain' ? [] : [expect.any(String), runKeys[0]]);
  if (mode === 'plain') expect(loadInstallationXWingSeed).not.toHaveBeenCalled();
});

it('drains two pressed Workflows from one wake and settles when the queue is empty', async () => {
  const queued = [{ runId, attempt: 1 }, { runId: otherRunId, attempt: 1 }];
  const coordinated: string[] = [];
  const { start, claimRun, reportResult, reportError } = createPressedComputer(() => queued.shift() ?? null, async claim => {
    coordinated.push(claim.runId);
    return { state: 'succeeded' };
  });
  const worker = start();
  try {
    await worker.catchUp();
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinated).toEqual([runId, otherRunId]);
    expect(reportResult.mock.calls).toEqual([[{ state: 'succeeded' }], [{ state: 'succeeded' }]]);
    expect(reportError).not.toHaveBeenCalled();
    expect(claimRun).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10 * lease);
    // The existing catch-up check after a lease still happens once, then the worker stays idle.
    expect(claimRun).toHaveBeenCalledTimes(4);
  } finally { await worker.stop(); }
});

it('finishes a second pressed Workflow while the first waits for an answer', async () => {
  const queued = [{ runId, attempt: 1 }, { runId: otherRunId, attempt: 1 }];
  const answer = Promise.withResolvers<void>();
  const completed: string[] = [];
  const { start } = createPressedComputer(() => queued.shift() ?? null, async claim => {
    if (claim.runId === runId) await answer.promise;
    completed.push(claim.runId);
    return { state: 'succeeded' };
  });
  const worker = start();
  try {
    await worker.catchUp();
    await vi.advanceTimersByTimeAsync(0);
    expect(completed).toEqual([otherRunId]);
    await expect(worker.liveWorkProducer.read()).resolves.toMatchObject({
      items: [{ category: 'workflow_run', ownerRef: runId, state: 'active' }],
    });
    answer.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(completed).toEqual([otherRunId, runId]);
  } finally {
    answer.resolve();
    await worker.stop();
  }
});

it('keeps the first interruption of each pressed Workflow with that Run', async () => {
  const queued = [{ runId, attempt: 1 }, { runId: otherRunId, attempt: 1 }];
  const observed: Array<{ runId: string; attempt: number; endsRun: boolean }> = [];
  const failure = new Error('temporary local failure');
  const { start, reportResult, reportError } = createPressedComputer(() => queued.shift() ?? null, async claim => {
    observed.push({ runId: claim.runId, attempt: claim.attempt, endsRun: claim.endsRun!(failure) });
    if (claim.attempt === 1) throw failure;
    return { state: 'succeeded' };
  });
  const worker = start();
  try {
    await worker.catchUp();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(lease + 1);
    expect(observed).toEqual([{ runId, attempt: 1, endsRun: false }, { runId: otherRunId, attempt: 1, endsRun: false }]);
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportResult).not.toHaveBeenCalled();
    queued.push({ runId, attempt: 2 }, { runId: otherRunId, attempt: 2 });
    await vi.advanceTimersByTimeAsync(lease + 1);
    expect(observed.slice(2)).toEqual([{ runId, attempt: 2, endsRun: true }, { runId: otherRunId, attempt: 2, endsRun: true }]);
    expect(reportResult.mock.calls).toEqual([[{ state: 'succeeded' }], [{ state: 'succeeded' }]]);
  } finally { await worker.stop(); }
});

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
  const refused = { state: 'failed', reason, admission: 'refused' } satisfies WorkflowClaimCoordinationResult;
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

it('starts the Run when this computer becomes current without a new announcement', async () => {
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
