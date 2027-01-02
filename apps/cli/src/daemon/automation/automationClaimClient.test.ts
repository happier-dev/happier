import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } from '@happier-dev/protocol';
import axios from 'axios';
import { AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER } from '@happier-dev/protocol/automations/automationApiV3';
import { toWorkflowClaimForCoordination } from '../workflows/worker';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';

const { axiosGet, axiosPost, axiosLifecycleGet } = vi.hoisted(() => ({
  axiosGet: vi.fn(),
  axiosPost: vi.fn(),
  axiosLifecycleGet: vi.fn(),
}));

vi.mock('axios', async (importOriginal) => ({
  ...await importOriginal<typeof import('axios')>(),
  default: {
    ...((await importOriginal<typeof import('axios')>()).default),
    // This HTTP owner serves both assignment and native Run-source inventories.
    get: (url: string, ...args: unknown[]) => url.endsWith('/worker/run-lifecycle')
      ? axiosLifecycleGet(url, ...args) : axiosGet(url, ...args),
    post: axiosPost,
  },
}));

import type { CreatePluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { logger } from '@/ui/logger';
import { startAutomationLeaseHeartbeat } from './automationLeaseHeartbeat';

import {
  createAutomationClaimClient,
} from './automationClaimClient';
import { AUTOMATION_TEMPLATE_V02_PLAIN } from '../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';

const CLAIM_CURRENTNESS = {
  mode: 'plain' as const,
  version: 7,
  contentKeyFingerprint: null,
};

const START_CURRENTNESS = {
  mode: 'plain' as const,
  version: 8,
  contentKeyFingerprint: null,
};

const CLAIM_LEASE_EXPIRES_AT = 1_723_247_231_000;

const DEFAULT_WORKER_SETTINGS = {
  maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE,
} as const;

const START_RESPONSE = {
  run: {
    id: 'run/1',
    automationId: 'automation-1',
    state: 'running' as const,
    triggerId: null,
    cause: { kind: 'manual' as const, invokedAt: 1_723_247_201_000 },
    dueAt: 1_723_247_201_000,
    claimedAt: 1_723_247_201_000,
    startedAt: 1_723_247_201_001,
    finishedAt: null,
    claimedByMachineId: 'm1',
    leaseExpiresAt: 1_723_247_231_000,
    attempt: 2,
    revision: 1,
    triggerRetired: false,
    errorCode: null,
    producedSessionId: null,
    executionDispatchState: null,
    executionAttempt: 0,
    replyHandoffState: 'none' as const,
    replyHandoffAttempt: 0,
    replyHandoffDueAt: null,
    createdAt: 1_723_247_201_000,
    updatedAt: 1_723_247_201_001,
  },
  accountCurrentness: START_CURRENTNESS,
};

function createAxios404(url: string) {
  return {
    response: { status: 404 },
    config: { url },
  };
}

describe('createAutomationClaimClient', () => {
  beforeEach(() => {
    axiosGet.mockReset();
    axiosPost.mockReset();
    axiosLifecycleGet.mockReset().mockResolvedValue({ data: { sources: [] } });
  });

  it.each([5_500, 30_000])('spends only the renewal owner budget remaining after publisher proof preparation (%i)', async renewalDeadlineAtMs => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000);
    let releaseProof!: (proof: null) => void;
    const proof = new Promise<null>(resolve => { releaseProof = resolve; });
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: () => proof });
    axiosPost.mockResolvedValue({ status: 200, data: { ok: true, leaseExpiresAt: 30_000 } });
    const renewal = client.heartbeatRun({ protocol: 'v3', runId: 'budget-run', machineId: 'machine-1',
      attempt: 1, leaseDurationMs: 30_000, renewalDeadlineAtMs, signal: new AbortController().signal });
    try {
      vi.setSystemTime(1_750);
      releaseProof(null);
      await expect(renewal).resolves.toBe(30_000);
      expect(axiosPost).toHaveBeenCalledWith(expect.any(String), expect.any(Object),
        expect.objectContaining({ timeout: renewalDeadlineAtMs - 1_750 }));
    } finally { vi.useRealTimers(); }
  });

  it.each(['deadline', 'stop'] as const)('cancels pending publisher proof at the owning %s boundary', async boundary => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let releaseProof!: (proof: null) => void;
    const proof = new Promise<null>(resolve => { releaseProof = resolve; });
    const publisher = vi.fn().mockReturnValueOnce(proof).mockResolvedValue(null);
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: publisher });
    axiosPost.mockResolvedValue({ status: 200, data: { ok: true, leaseExpiresAt: 20_000 } });
    const onError = vi.fn();
    const lease = startAutomationLeaseHeartbeat({ heartbeatMs: 1_000, leaseExpiresAtMs: 10_000,
      onHeartbeat: (onProgress, renewalDeadlineAtMs, signal) => client.heartbeatRun({ protocol: 'v3',
        runId: 'proof-run', machineId: 'machine-1', attempt: 1, leaseDurationMs: 10_000,
        renewalDeadlineAtMs, signal, onProgress }), onError });
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      if (boundary === 'stop') {
        lease.stop();
      }
      await vi.advanceTimersByTimeAsync(9_000);
      expect(publisher).toHaveBeenCalledOnce();
      expect(axiosPost).not.toHaveBeenCalled();
      releaseProof(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(axiosPost).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(boundary === 'stop' ? 0 : 1);
    } finally { releaseProof(null); lease.stop(); vi.useRealTimers(); }
  });

  it.each(['refusal', 'cancellation'] as const)('preserves the HTTP outcome racing with renewal cancellation (%s)', async outcome => {
    let rejectHttp!: (error: unknown) => void;
    let enterHttp!: () => void;
    const entered = new Promise<void>(resolve => { enterHttp = resolve; });
    axiosPost.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectHttp = reject; enterHttp(); }));
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
    const controller = new AbortController();
    const renewal = client.heartbeatRun({ protocol: 'v3', runId: 'refused-run', machineId: 'machine-1',
      attempt: 1, leaseDurationMs: 30_000, renewalDeadlineAtMs: Date.now() + 15_000, signal: controller.signal });
    await entered;
    const timeout = Object.assign(new Error('renewal deadline'), { code: 'ETIMEDOUT' });
    controller.abort(timeout);
    const failure = outcome === 'refusal' ? { response: { status: 403 } } : new axios.CanceledError();
    rejectHttp(failure);
    await expect(renewal).rejects.toBe(outcome === 'refusal' ? failure : timeout);
  });

  it.each(['renewed', 'http_failure', 'decode_failure'] as const)('keeps healthy transport quiet and attributes failures without private data (%s)', async outcome => {
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const progress = vi.fn();
    let releaseProof!: (proof: string) => void;
    const proof = new Promise<string>(resolve => { releaseProof = resolve; });
    let releaseHttp!: (response: { status: number; data: unknown }) => void;
    let rejectHttp!: (error: Error) => void;
    axiosPost.mockImplementationOnce(() => new Promise((resolve, reject) => { releaseHttp = resolve; rejectHttp = reject; }));
    const client = createAutomationClaimClient({ token: 'private-account-token', createPublisherHeader: () => proof });
    const heartbeat = client.heartbeatRun({ protocol: 'v3', runId: 'lease-run', machineId: 'machine-1',
      attempt: 2, leaseDurationMs: 30_000, renewalDeadlineAtMs: Date.now() + 15_000,
      signal: new AbortController().signal, onProgress: progress });
    try {
      expect(log).not.toHaveBeenCalled();
      expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'publisher_proof' }));
      expect(axiosPost).not.toHaveBeenCalled();
      releaseProof('private-publisher-proof');
      await vi.waitFor(() => expect(axiosPost).toHaveBeenCalledOnce());
      expect(log).not.toHaveBeenCalled();
      expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'http', publisherProofDurationMs: expect.any(Number) }));
      if (outcome === 'renewed') {
        releaseHttp({ status: 200, data: { ok: true, leaseExpiresAt: 123_456 } });
        await expect(heartbeat).resolves.toBe(123_456);
        expect(log).not.toHaveBeenCalled();
        expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'response_decode',
          publisherProofDurationMs: expect.any(Number), httpDurationMs: expect.any(Number) }));
      } else if (outcome === 'http_failure') {
        const failure = Object.assign(new Error('private-error-message'), {
          response: { status: 503, data: { token: 'private-response-token' } },
        });
        rejectHttp(failure);
        await expect(heartbeat).rejects.toBe(failure);
        expect(log).toHaveBeenLastCalledWith('[DAEMON AUTOMATION] Lease renewal transport',
          expect.objectContaining({ event: 'failure', stage: 'http', status: 503, errorKind: 'server_error',
            runId: 'lease-run', machineId: 'machine-1', attempt: 2, publisherProofDurationMs: expect.any(Number),
            renewalStartedAtMs: expect.any(Number), stageStartedAtMs: expect.any(Number), durationMs: expect.any(Number) }));
      } else {
        releaseHttp({ status: 200, data: { ok: true, leaseExpiresAt: 'private-response-token' } });
        await expect(heartbeat).rejects.toMatchObject({ issues: expect.arrayContaining([
          expect.objectContaining({ code: 'invalid_type', path: ['leaseExpiresAt'] }),
        ]) });
        expect(log).toHaveBeenLastCalledWith('[DAEMON AUTOMATION] Lease renewal transport',
          expect.objectContaining({ event: 'failure', stage: 'response_decode', publisherProofDurationMs: expect.any(Number),
            httpDurationMs: expect.any(Number) }));
      }
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-account-token|private-publisher-proof|private-error-message|private-response-token/);
      expect(JSON.stringify(progress.mock.calls)).not.toMatch(/private-account-token|private-publisher-proof|private-error-message|private-response-token/);
    } finally { log.mockRestore(); }
  });

  it('preserves exact proof and HTTP durations on a failed renewal', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000);
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    let releaseProof!: (proof: null) => void;
    const proof = new Promise<null>(resolve => { releaseProof = resolve; });
    let rejectHttp!: (error: Error) => void;
    let enterHttp!: () => void;
    const httpEntered = new Promise<void>(resolve => { enterHttp = resolve; });
    axiosPost.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectHttp = reject; enterHttp(); }));
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: () => proof });
    const heartbeat = client.heartbeatRun({ protocol: 'v3', runId: 'timed-run', machineId: 'machine-1',
      attempt: 3, leaseDurationMs: 30_000, renewalDeadlineAtMs: Date.now() + 15_000, signal: new AbortController().signal });
    try {
      vi.setSystemTime(1_750);
      releaseProof(null);
      await httpEntered;
      vi.setSystemTime(3_000);
      const failure = Object.assign(new Error('private HTTP error'), { code: 'ECONNABORTED' });
      rejectHttp(failure);
      await expect(heartbeat).rejects.toBe(failure);
      expect(log).toHaveBeenCalledExactlyOnceWith('[DAEMON AUTOMATION] Lease renewal transport',
        expect.objectContaining({ stage: 'http', renewalStartedAtMs: 1_000, stageStartedAtMs: 1_750,
          publisherProofDurationMs: 750, durationMs: 1_250, errorKind: 'timeout' }));
    } finally { log.mockRestore(); vi.useRealTimers(); }
  });

  it.each([
    ['automation_run_not_found_or_not_claimed', 'automation_run_not_found_or_not_claimed'],
    ['not_found', 'not_found'],
    ['private response text', undefined],
  ])('logs only the typed Home refusal code for a failed renewal (%s)', async (error, responseError) => {
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const failure = new axios.AxiosError('private request details', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 404, statusText: 'Not Found', headers: {}, config: { headers: new axios.AxiosHeaders() },
      data: { error, message: 'private response details' },
    });
    axiosPost.mockRejectedValueOnce(failure);
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
    try {
      await expect(client.heartbeatRun({ protocol: 'v3', runId: 'refused-run', machineId: 'machine-1',
        attempt: 1, leaseDurationMs: 30_000, renewalDeadlineAtMs: Date.now() + 15_000,
        signal: new AbortController().signal })).rejects.toBe(failure);
      expect(log).toHaveBeenCalledExactlyOnceWith('[DAEMON AUTOMATION] Lease renewal transport',
        expect.objectContaining({ status: 404 }));
      const diagnostic = log.mock.calls[0]?.[1];
      if (responseError) expect(diagnostic).toHaveProperty('responseError', responseError);
      else expect(diagnostic).not.toHaveProperty('responseError');
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/ERR_BAD_REQUEST|private (request|response)/);
    } finally { log.mockRestore(); }
  });

  it.each(['proof_failure', 'http_failure', 'renewed'] as const)('isolates throwing phase/log observers from %s', async outcome => {
    const failure = Object.assign(new Error('private boundary failure'), { code: 'ECONNABORTED' });
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => { throw new Error('log failed'); });
    const progress = vi.fn(() => { throw new Error('observer failed'); });
    const client = createAutomationClaimClient({ token: 'private token', createPublisherHeader: async () => {
      if (outcome === 'proof_failure') throw failure;
      return null;
    } });
    axiosPost.mockImplementationOnce(async () => {
      if (outcome === 'http_failure') throw failure;
      return { status: 200, data: { ok: true, leaseExpiresAt: 123_456 } };
    });
    try {
      const heartbeat = client.heartbeatRun({ protocol: 'v3', runId: 'isolated-run', machineId: 'machine-1',
        attempt: 1, leaseDurationMs: 30_000, renewalDeadlineAtMs: Date.now() + 15_000,
        signal: new AbortController().signal, onProgress: progress });
      if (outcome === 'renewed') await expect(heartbeat).resolves.toBe(123_456);
      else {
        await expect(heartbeat).rejects.toBe(failure);
        expect(log).toHaveBeenCalledExactlyOnceWith('[DAEMON AUTOMATION] Lease renewal transport',
          expect.objectContaining({ stage: outcome === 'proof_failure' ? 'publisher_proof' : 'http', errorKind: 'timeout' }));
      }
      expect(progress).toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it.each(['assignments', 'run-lifecycle'] as const)('propagates a %s transport timeout and recovers on the next refresh', async source => {
    const timeout = Object.assign(new Error('private transport message'), { name: 'AxiosError', code: 'ECONNABORTED' });
    axiosGet.mockResolvedValue({ data: { assignments: [{ machineId: 'machine-1', automationId: 'automation-1',
      nextClaimAt: 1_723_247_201_000 }], settings: DEFAULT_WORKER_SETTINGS } });
    (source === 'assignments' ? axiosGet : axiosLifecycleGet).mockRejectedValueOnce(timeout);
    const client = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
    await expect(client.fetchAssignments('machine-1')).rejects.toBe(timeout);
    await expect(client.fetchAssignments('machine-1')).resolves.toMatchObject({ assignments: [{ automationId: 'automation-1' }],
      settings: DEFAULT_WORKER_SETTINGS, runLifecycleSources: [] });
  });

  it.each(['direct', 'automation'] as const)('retains consumed Resume intent and server expiry when rejoining a %s V3 claim', async origin => {
    // HTTP is the system boundary; the strict parser and private worker
    // normalization remain real so neither can silently discard the intent.
    const common = { id: 'resumed-run', attempt: 2, revision: 3, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT, recipeKind: 'workflow-v2',
      triggerId: null, triggerRetired: false, workflowResumeRequestedRevision: 2 };
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost.mockResolvedValue({ data: {
      run: origin === 'direct'
        ? { ...common, automationId: null, origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: 'accepted' }
        : { ...common, automationId: 'automation-1', executionInputEnvelope: 'definition', automationEvidenceEnvelope: null,
          workflowAcceptedSnapshotEnvelope: 'accepted',
          cause: { kind: 'manual', invokedAt: 1_723_247_201_000 } },
      automation: origin === 'direct' ? null : { id: 'automation-1', name: 'Resumed', enabled: true },
      accountCurrentness: CLAIM_CURRENTNESS,
    } });
    axiosPost.mockRejectedValueOnce(Object.assign(new Error('response_lost'), { code: 'ECONNABORTED' }));
    const client = createAutomationClaimClient({ token: 'token' });
    await client.fetchAssignments('machine-1');
    expect(await client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 }))
      .toMatchObject({ run: { id: 'resumed-run', workflowResumeRequestedRevision: 2, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        workflowAcceptedSnapshotEnvelope: 'accepted' } });
  });

  it('signs the complete installation-scoped first Run claim', async () => {
    const restrictedRunGrant = {
      v: 1 as const, homeId: 'home', accountId: 'account', automationId: 'automation-1',
      templateVersion: 4, armingGrantId: 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7',
      runId: 'first-run', automationRunId: 'first-run', managedId: 'allocation',
      machineId: 'machine-1', installationId: 'installation', sealedContent: 'sealed',
      originProof: { signature: 'detached-account-proof' },
    };
    axiosPost.mockResolvedValue({ data: { run: null, automation: null, accountCurrentness: null } });
    const createPublisherHeader = vi.fn(async () => null);
    const client = createAutomationClaimClient({ token: 'restricted-token', createPublisherHeader });
    await client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'workflow', restrictedRunGrant });
    const body = { machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'workflow', restrictedRunGrant };
    expect(createPublisherHeader).toHaveBeenCalledWith(expect.objectContaining({ body }));
    expect(axiosPost).toHaveBeenCalledWith(expect.stringMatching(/\/v3\/automations\/runs\/claim$/), body, expect.anything());
  });

  it('hands a guest computer the start its Home sent with the Run of an Automation', async () => {
    const bytes = (length: number) => Buffer.alloc(length).toString('base64url');
    const arm = { v: 1 as const, homeId: 'srv_home', automationId: 'automation-1', templateVersion: 4,
      armingGrantId: 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7' };
    const start = { restrictedRunGrant: {
      ...arm, accountId: 'account', runId: 'due-run', automationRunId: 'due-run', managedId: 'allocation',
      machineId: 'machine-1', installationId: 'installation', sealedContent: 'sealed',
      originProof: { v: 2, delegateSignature: bytes(3309), delegation: { ...arm, accountId: 'account', presetId: 'preset',
        resources: [], capability: 'restrictedEnrollmentAndFirstRun', accountSignature: bytes(3309),
        delegate: { kind: 'home', keyId: 'key', mlDsa65Pk: bytes(1952) } } },
    } };
    axiosPost.mockResolvedValue({ data: {
      run: { id: 'due-run', automationId: 'automation-1', attempt: 1, revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        recipeKind: 'workflow-v2', triggerId: null, triggerRetired: false,
        cause: { kind: 'manual', invokedAt: 1_723_247_201_000 }, executionInputEnvelope: 'frozen-input',
        automationEvidenceEnvelope: null, triggerDefinitionEnvelope: null },
      automation: { id: 'automation-1', name: 'Review', enabled: true }, accountCurrentness: CLAIM_CURRENTNESS, ...start,
    } });
    const client = createAutomationClaimClient({ token: 'token' });
    await expect(client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'workflow' }))
      .resolves.toMatchObject({ run: { id: 'due-run', automationId: 'automation-1' }, ...start });
  });

  it('claims only session-scoped work and preserves its scope and previous review checkpoint', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost.mockResolvedValue({ data: {
      run: {
        id: 'scoped-run', automationId: 'scoped-automation', attempt: 1, revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        recipeKind: 'legacy', triggerId: null, triggerRetired: false,
        cause: { kind: 'manual', invokedAt: 1_723_247_201_000 },
        executionInputEnvelope: 'frozen-input',
        lastSucceededRun: { runId: 'last-review', checkpointEnvelope: 'final-panel-checkpoint' },
      },
      automation: { id: 'scoped-automation', name: 'Review', enabled: true, scopeSessionId: 'origin-session' },
      accountCurrentness: CLAIM_CURRENTNESS,
    } });
    const client = createAutomationClaimClient({ token: 'scoped-token' });
    await client.fetchAssignments('machine-1');
    const claimed = await client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'session_scoped' });
    expect(readRequestOrigin(axiosPost.mock.calls[0][2].headers[REQUEST_ORIGIN_HEADER])).toMatchObject({
      owner: 'automation-worker', purpose: 'claim-run', callSite: 'daemon/automation/automationClaimClient.ts#claimRun',
    });
    expect(axiosPost).toHaveBeenCalledWith(expect.stringMatching(/\/v3\/automations\/runs\/claim$/), {
      machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'session_scoped',
    }, expect.anything());
    expect(claimed).toMatchObject({
      automation: { scopeSessionId: 'origin-session' },
      run: { lastSucceededRun: { runId: 'last-review', checkpointEnvelope: 'final-panel-checkpoint' } },
    });
  });

  it('surfaces a missing current assignment endpoint without falling back to V2', async () => {
    axiosGet.mockImplementationOnce(async (url: string) => { throw createAxios404(url); });
    const client = createAutomationClaimClient({ token: 'v2-scoped-token' });
    await expect(client.fetchAssignments('machine-1')).rejects.toMatchObject({ response: { status: 404 } });
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it('fetches current V3 worker assignments with auth headers and machine query', async () => {
    axiosGet.mockResolvedValue({
      data: {
        assignments: [],
        settings: DEFAULT_WORKER_SETTINGS,
      },
    });
    const createPublisherHeader = vi.fn(async () => 'signed-machine-proof');

    const client = createAutomationClaimClient({ token: 'token-123', createPublisherHeader });
    await client.fetchAssignments('machine-1');
    expect(readRequestOrigin(axiosGet.mock.calls[0][1].headers[REQUEST_ORIGIN_HEADER])).toMatchObject({
      owner: 'automation-worker', purpose: 'read-assignments',
      callSite: 'daemon/automation/automationClaimClient.ts#readAssignments',
    });

    expect(createPublisherHeader).toHaveBeenCalledWith({
      method: 'GET',
      path: '/v3/automations/worker/assignments',
      body: null,
    });

    expect(axiosGet).toHaveBeenCalledWith(
      expect.stringMatching(/\/v3\/automations\/worker\/assignments$/),
      expect.objectContaining({
        params: expect.objectContaining({ machineId: 'machine-1' }),
        timeout: 15_000,
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
          'Content-Type': 'application/json',
          'x-happier-plugin-installation-manifest-publisher': 'signed-machine-proof',
        }),
      }),
    );
  });

  it('preserves server-owned direct Run deadlines and older V3 omission without inventing a deadline', async () => {
    const client = createAutomationClaimClient({ token: String(), createPublisherHeader: async () => null });
    const response = { assignments: [], settings: DEFAULT_WORKER_SETTINGS };
    for (const directRunClaimDeadlines of [[], [{ runId: 'retained-direct-run', nextClaimAt: 1_723_247_231_001 }]]) {
      axiosGet.mockResolvedValue({ data: { ...response, directRunClaimDeadlines } });
      await expect(client.fetchAssignments('machine-1')).resolves.toEqual({
        ...response, directRunClaimDeadlines, runLifecycleSources: [],
      });
    }
    axiosGet.mockResolvedValue({ data: response });
    const olderResponse = await client.fetchAssignments('machine-1');
    expect(olderResponse).toEqual({ ...response, runLifecycleSources: [] });
    expect(olderResponse).not.toHaveProperty('directRunClaimDeadlines');
  });

  it('rejects a V3 assignment response that omits the server-owned execution setting', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [] } });

    const client = createAutomationClaimClient({ token: 'token-v3-malformed-settings' });

    await expect(client.fetchAssignments('machine-1')).rejects.toThrow();
  });

  it('projects the server-owned V3 per-machine execution budget without inventing it in the client', async () => {
    axiosGet.mockResolvedValue({
      data: {
        assignments: [{
          machineId: 'machine-1',
          automationId: 'automation-1',
          nextClaimAt: 1_723_247_201_000,
        }],
        settings: { maxActiveRunsPerMachine: 2 },
      },
    });

    const client = createAutomationClaimClient({ token: 'token-settings' });

    await expect(client.fetchAssignments('machine-1')).resolves.toEqual({
      assignments: [{
        machineId: 'machine-1',
        automationId: 'automation-1',
        nextClaimAt: 1_723_247_201_000,
      }],
      settings: { maxActiveRunsPerMachine: 2 },
      runLifecycleSources: [],
    });
  });

  it('preserves genuine retained predecessor bytes at the authenticated claim transport', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    const frozenExecutionInput = JSON.stringify({
      kind: 'happier_automation_run_execution_input_v1',
      targetType: 'new_session',
      templateVersion: 1,
      templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
      origin: { kind: 'manual', invokedAt: 1_723_247_201_000 },
    });
    const claimResponse = {
      run: {
        id: 'run-1',
        automationId: 'automation-1',
        attempt: 1,
        revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        recipeKind: 'legacy',
        triggerId: null,
        triggerRetired: false,
        cause: { kind: 'manual' as const, invokedAt: 1_723_247_201_000 },
        executionInputEnvelope: frozenExecutionInput,
      },
      automation: { id: 'automation-1', name: 'Frozen', enabled: true },
      accountCurrentness: CLAIM_CURRENTNESS,
    };
    axiosPost.mockImplementation(async (url: string) => {
      if (url.endsWith('/v3/automations/runs/claim')) return { data: claimResponse };
      throw new Error(`Unexpected POST ${url}`);
    });

    const client = createAutomationClaimClient({ token: 'token-abc' });
    await client.fetchAssignments('machine-2');
    const claimed = await client.claimRun({ machineId: 'machine-2', leaseDurationMs: 45_000 });
    expect(claimed).toEqual({
      protocol: 'v3',
      run: {
        id: 'run-1',
        automationId: 'automation-1',
        attempt: 1,
        revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        recipeKind: 'legacy',
        triggerId: null,
        cause: { kind: 'manual', invokedAt: 1_723_247_201_000 },
        executionInputEnvelope: frozenExecutionInput,
        resultDelivery: { kind: 'none' },
      },
      automation: { id: 'automation-1', name: 'Frozen', enabled: true },
      accountCurrentness: CLAIM_CURRENTNESS,
    });

    expect(axiosPost).toHaveBeenCalledWith(
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
      {
        machineId: 'machine-2',
        leaseDurationMs: 45_000,
      },
      expect.objectContaining({
        timeout: 15_000,
        headers: expect.objectContaining({
          Authorization: 'Bearer token-abc',
          'Content-Type': 'application/json',
        }),
      }),
    );
  });

  it('retries one ambiguous V3 claim response with the exact signed request', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    const createPublisherHeader = vi.fn<CreatePluginInstallationPublisherHeader>(async () => 'signed-machine-proof');
    axiosPost
      .mockRejectedValueOnce({ request: {} })
      .mockResolvedValueOnce({ data: { run: null, automation: null, accountCurrentness: null } });

    const client = createAutomationClaimClient({ token: 'token-claim-retry', createPublisherHeader });
    await client.fetchAssignments('machine-claim-retry');

    await expect(client.claimRun({ machineId: 'machine-claim-retry', leaseDurationMs: 45_000 })).resolves.toEqual({
      protocol: 'v3',
      run: null,
      automation: null,
    });
    expect(axiosPost).toHaveBeenCalledTimes(2);
    expect(axiosPost.mock.calls[0]?.[1]).toBe(axiosPost.mock.calls[1]?.[1]);
    expect(axiosPost.mock.calls[0]?.[2]?.headers).toBe(axiosPost.mock.calls[1]?.[2]?.headers);
    expect(createPublisherHeader.mock.calls.filter(([request]) => request.method === 'POST')).toHaveLength(1);
  });

  it('does not retry a V3 claim after receiving an HTTP response', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost.mockRejectedValue({ response: { status: 503 } });

    const client = createAutomationClaimClient({ token: 'token-claim-http-failure' });
    await client.fetchAssignments('machine-claim-http-failure');

    await expect(client.claimRun({ machineId: 'machine-claim-http-failure', leaseDurationMs: 45_000 })).rejects.toEqual({
      response: { status: 503 },
    });
    expect(axiosPost).toHaveBeenCalledTimes(1);
  });

  it('does not retry a cancelled V3 claim request', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    const cancelled = Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' });
    axiosPost.mockRejectedValue(cancelled);

    const client = createAutomationClaimClient({ token: 'token-claim-cancelled' });
    await client.fetchAssignments('machine-claim-cancelled');

    await expect(client.claimRun({ machineId: 'machine-claim-cancelled', leaseDurationMs: 45_000 })).rejects.toBe(cancelled);
    expect(axiosPost).toHaveBeenCalledTimes(1);
  });

  it('carries the admitted Event subject from Home to Workflow coordination', async () => {
    const eventSubject = { subjectKind: 'plugin', subjectKey: 'A'.repeat(43) };
    axiosPost.mockResolvedValue({ data: {
      run: {
        id: 'run-event', automationId: 'automation-event', attempt: 1, revision: 0,
        leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT, recipeKind: 'workflow-v2', triggerId: 'event-trigger',
        triggerRetired: false, executionInputEnvelope: 'frozen-definition',
        automationEvidenceEnvelope: 'frozen-evidence', triggerDefinitionEnvelope: 'frozen-trigger',
        cause: { kind: 'trigger', triggerId: 'event-trigger', triggerRevision: 1, triggerKind: 'pluginEvent',
          occurredAt: 1, occurrenceKey: 'A'.repeat(43),
          evidence: { eventRef: { pluginId: 'fixture.events', localId: 'changed' },
            sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' } },
      },
      automation: { id: 'automation-event', name: 'Check new Event', enabled: true },
      accountCurrentness: CLAIM_CURRENTNESS, eventSubject,
    } });
    const client = createAutomationClaimClient({ token: 'token' });
    const claimed = await client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000, scope: 'workflow' });
    expect(axiosPost.mock.calls[0]?.[2].headers[AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER]).toBe('1');
    if (!claimed.run) throw new Error('Expected the Event Run');
    expect(toWorkflowClaimForCoordination(claimed).eventSubject).toEqual(eventSubject);
  });

  it('preserves one server-admitted session-lifecycle trigger cause without re-evaluating it in the worker', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    const cause = {
      kind: 'trigger' as const,
      triggerId: 'trigger-parent-turn',
      triggerRevision: 7,
      triggerKind: 'sessionLifecycle' as const,
      occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      occurredAt: 1_723_247_201_000,
      evidence: {
        event: 'parentTurnCompleted' as const,
        sourceSessionId: 'session-1',
        sourceTurnId: 'turn-1',
        policy: { kind: 'currentTurn' as const },
      },
    };
    axiosPost.mockResolvedValue({
      data: {
        run: {
          id: 'run-parent-turn',
          automationId: 'automation-parent-turn',
          attempt: 1,
          revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
          recipeKind: 'legacy',
          triggerId: 'trigger-parent-turn',
          triggerRetired: false,
          cause,
          invokedByOwner: true,
          executionInputEnvelope: JSON.stringify({ v: 1 }),
        },
        automation: { id: 'automation-parent-turn', name: 'After parent turn', enabled: true },
        accountCurrentness: CLAIM_CURRENTNESS,
      },
    });

    const client = createAutomationClaimClient({ token: 'token-parent-turn' });
    await client.fetchAssignments('machine-parent-turn');

    await expect(client.claimRun({ machineId: 'machine-parent-turn', leaseDurationMs: 45_000 })).resolves.toEqual({
      protocol: 'v3',
      run: {
        id: 'run-parent-turn',
        automationId: 'automation-parent-turn',
        attempt: 1,
        revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
        recipeKind: 'legacy',
        triggerId: 'trigger-parent-turn',
        cause,
        invokedByOwner: true,
        executionInputEnvelope: JSON.stringify({ v: 1 }),
        resultDelivery: { kind: 'none' },
      },
      automation: { id: 'automation-parent-turn', name: 'After parent turn', enabled: true },
      accountCurrentness: CLAIM_CURRENTNESS,
    });
  });

  it('rejects a V3 legacy origin instead of deciding that a cause-free automatic Run is safe to retry through V2', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost.mockResolvedValue({
      data: {
        run: {
          id: 'run-legacy-origin',
          automationId: 'automation-legacy-origin',
          attempt: 1,
          origin: { kind: 'scheduled', scheduledFor: 1_723_247_201_000 },
          executionInputEnvelope: JSON.stringify({ v: 1 }),
        },
        automation: { id: 'automation-legacy-origin', name: 'Legacy', enabled: true },
        accountCurrentness: CLAIM_CURRENTNESS,
      },
    });

    const client = createAutomationClaimClient({ token: 'token-legacy-origin' });
    await client.fetchAssignments('machine-legacy-origin');

    await expect(client.claimRun({ machineId: 'machine-legacy-origin', leaseDurationMs: 45_000 })).rejects.toThrow();
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(axiosPost.mock.calls[0]?.[0]).toMatch(/\/v3\/automations\/runs\/claim$/);
  });

  it('preserves the server-frozen final-result correspondence on a V3 claim', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost.mockResolvedValue({
      data: {
        run: {
          id: 'run-final',
          automationId: 'automation-final',
          attempt: 1,
          revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
          recipeKind: 'legacy',
          triggerId: null,
          triggerRetired: false,
          cause: {
            kind: 'conversation',
            occurrenceKey: 'A'.repeat(43),
            occurredAt: 1_723_247_201_000,
          },
          executionInputEnvelope: JSON.stringify({
            kind: 'happier_automation_run_execution_input_v1',
            targetType: 'existing_session',
            templateVersion: 1,
            templateCiphertext: JSON.stringify({
              kind: 'happier_automation_template_plain_v1',
              payload: { sessionId: 'sess-final' },
            }),
            cause: {
              kind: 'conversation',
              occurrenceKey: 'A'.repeat(43),
              occurredAt: 1_723_247_201_000,
            },
          }),
          resultDelivery: {
            kind: 'finalResult',
            accountId: 'account-final',
            handoffId: 'automation-reply-handoff:run-final',
          },
        },
        automation: { id: 'automation-final', name: 'Final', enabled: true },
        accountCurrentness: CLAIM_CURRENTNESS,
      },
    });

    const client = createAutomationClaimClient({ token: 'token-final' });
    await client.fetchAssignments('machine-final');

    await expect(client.claimRun({ machineId: 'machine-final', leaseDurationMs: 45_000 })).resolves.toEqual(
      expect.objectContaining({
        protocol: 'v3',
        run: expect.objectContaining({
          id: 'run-final',
          resultDelivery: {
            kind: 'finalResult',
            accountId: 'account-final',
            handoffId: 'automation-reply-handoff:run-final',
          },
        }),
      }),
    );
  });

  it('sends lifecycle events to current V3 run-scoped endpoints', async () => {
    axiosGet.mockResolvedValue({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosPost
      .mockResolvedValueOnce({ data: START_RESPONSE })
      .mockResolvedValueOnce({ data: { ok: true, leaseExpiresAt: 123_456 } })
      .mockResolvedValue({ data: undefined });

    const client = createAutomationClaimClient({ token: 'token-z' });
    await client.fetchAssignments('m1');

    await expect(client.startRun({
      protocol: 'v3',
      runId: 'run/1',
      machineId: 'm1',
      attempt: 2,
      accountCurrentness: CLAIM_CURRENTNESS,
    })).resolves.toEqual(START_CURRENTNESS);
    await expect(client.heartbeatRun({ protocol: 'v3', runId: 'run/1', machineId: 'm1', attempt: 2, leaseDurationMs: 12_000,
      renewalDeadlineAtMs: Date.now() + 6_000, signal: new AbortController().signal }))
      .resolves.toBe(123_456);
    await client.succeedRun({
      protocol: 'v3',
      runId: 'run/1',
      machineId: 'm1',
      attempt: 2,
      accountCurrentness: START_CURRENTNESS,
      producedSessionId: 's1',
    });
    await client.failRun({
      protocol: 'v3',
      runId: 'run/1',
      machineId: 'm1',
      attempt: 2,
      accountCurrentness: START_CURRENTNESS,
      errorCode: 'x',
      errorDetailEnvelope: '{"t":"plain","v":{"v":1,"correspondence":{"automationId":"a1","runId":"run/1"},"detail":"y"}}',
    });

    const calls = axiosPost.mock.calls.map((call) => call[0]);
    expect(calls).toEqual([
      expect.stringMatching(/\/v3\/automations\/runs\/run%2F1\/start$/),
      expect.stringMatching(/\/v3\/automations\/runs\/run%2F1\/heartbeat$/),
      expect.stringMatching(/\/v3\/automations\/runs\/run%2F1\/succeed$/),
      expect.stringMatching(/\/v3\/automations\/runs\/run%2F1\/fail$/),
    ]);
    expect(axiosPost.mock.calls.map((call) => call[1])).toEqual([
      { machineId: 'm1', attempt: 2, accountCurrentness: CLAIM_CURRENTNESS },
      { machineId: 'm1', attempt: 2, leaseDurationMs: 12_000 },
      {
        machineId: 'm1',
        attempt: 2,
        accountCurrentness: START_CURRENTNESS,
        producedSessionId: 's1',
        resultEnvelope: null,
      },
      {
        machineId: 'm1',
        attempt: 2,
        accountCurrentness: START_CURRENTNESS,
        errorCode: 'x',
        errorDetailEnvelope: '{"t":"plain","v":{"v":1,"correspondence":{"automationId":"a1","runId":"run/1"},"detail":"y"}}',
      },
    ]);
  });

  it('surfaces a current assignment endpoint becoming unavailable after a successful read', async () => {
    let v3Available = true;
    axiosGet.mockImplementation((url: unknown) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith('/v3/automations/worker/assignments')) {
        if (!v3Available) {
          return Promise.reject(createAxios404(requestUrl));
        }
        return Promise.resolve({
          data: {
            assignments: [{
              machineId: 'machine-1',
              automationId: 'automation-event',
              nextClaimAt: 1,
            }],
            settings: DEFAULT_WORKER_SETTINGS,
          },
        });
      }
      return Promise.resolve({
        data: {
          assignments: [{
            machineId: 'machine-1',
            automation: { id: 'automation-schedule', nextRunAt: 1234 },
          }],
        },
      });
    });
    axiosPost
      .mockResolvedValueOnce({
        data: {
          run: {
            id: 'run-v3',
            automationId: 'automation-event',
            attempt: 1,
            revision: 0, leaseExpiresAt: CLAIM_LEASE_EXPIRES_AT,
            recipeKind: 'legacy',
            triggerId: 'trigger-event',
            triggerRetired: false,
            cause: {
              kind: 'trigger',
              triggerId: 'trigger-event',
              triggerRevision: 1,
              triggerKind: 'pluginEvent',
              occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
              occurredAt: 1_723_247_201_000,
              evidence: {
                eventRef: { pluginId: 'com.example.event', localId: 'issue-opened' },
                sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631',
              },
            },
            executionInputEnvelope: '{"kind":"happier_automation_run_execution_recipe_v1"}',
          },
          automation: { id: 'automation-event', name: 'Event', enabled: true },
          accountCurrentness: CLAIM_CURRENTNESS,
        },
      })
      .mockResolvedValueOnce({ data: START_RESPONSE })
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({
        data: { run: null, automation: null, accountCurrentness: null },
      });

    const client = createAutomationClaimClient({ token: 'token-active-v3-sticky' });
    await client.fetchAssignments('machine-1');
    await client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 });

    v3Available = false;
    await expect(client.fetchAssignments('machine-1')).rejects.toMatchObject({
      response: { status: 404 },
    });
    await client.startRun({
      protocol: 'v3',
      runId: 'run-v3',
      machineId: 'machine-1',
      attempt: 1,
      accountCurrentness: CLAIM_CURRENTNESS,
    });
    await client.succeedRun({
      protocol: 'v3',
      runId: 'run-v3',
      machineId: 'machine-1',
      attempt: 1,
      accountCurrentness: START_CURRENTNESS,
    });
    await expect(client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 })).resolves.toEqual({
      protocol: 'v3',
      run: null,
      automation: null,
    });

    expect(axiosPost.mock.calls.map((call) => call[0])).toEqual([
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
      expect.stringMatching(/\/v3\/automations\/runs\/run-v3\/start$/),
      expect.stringMatching(/\/v3\/automations\/runs\/run-v3\/succeed$/),
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
    ]);
  });

  it('surfaces a missing V3 claim endpoint after V3 assignments select the current protocol', async () => {
    axiosGet.mockResolvedValue({
      data: {
        assignments: [{
          machineId: 'machine-1',
          automationId: 'event-automation',
          nextClaimAt: 1,
        }],
        settings: DEFAULT_WORKER_SETTINGS,
      },
    });
    axiosPost.mockImplementationOnce((url: unknown) => Promise.reject(createAxios404(String(url))));

    const client = createAutomationClaimClient({ token: 'token-v3-claim-required' });
    await client.fetchAssignments('machine-1');
    await expect(client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 })).rejects.toMatchObject({
      response: { status: 404 },
    });

    expect(axiosPost.mock.calls.map((call) => call[0])).toEqual([
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
    ]);
  });

  it('keeps V3 selected when an overlapping older V3 claim fails after a newer V3 assignment read', async () => {
    let markV3ClaimStarted!: () => void;
    let rejectOlderV3Claim!: (error: unknown) => void;
    let v3ClaimCount = 0;
    let olderV3ClaimUrl = '';
    const v3ClaimStarted = new Promise<void>((resolve) => {
      markV3ClaimStarted = resolve;
    });
    const olderV3Claim = new Promise<never>((_resolve, reject) => {
      rejectOlderV3Claim = reject;
    });

    axiosGet.mockResolvedValue({
      data: {
        assignments: [{
          machineId: 'machine-1',
          automationId: 'automation-event',
          nextClaimAt: 1,
        }],
        settings: DEFAULT_WORKER_SETTINGS,
      },
    });
    axiosPost.mockImplementation((url: unknown) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith('/v3/automations/runs/claim')) {
        v3ClaimCount += 1;
        if (v3ClaimCount === 1) {
          olderV3ClaimUrl = requestUrl;
          markV3ClaimStarted();
          return olderV3Claim;
        }
        return Promise.resolve({
          data: { run: null, automation: null, accountCurrentness: null },
        });
      }
      throw new Error(`Unexpected Automation request: ${requestUrl}`);
    });

    const client = createAutomationClaimClient({ token: 'token-overlapping-v3-claim' });
    await client.fetchAssignments('machine-1');
    const olderClaim = client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 });
    await v3ClaimStarted;

    await client.fetchAssignments('machine-1');
    rejectOlderV3Claim(createAxios404(olderV3ClaimUrl));
    await expect(olderClaim).rejects.toMatchObject({ response: { status: 404 } });

    await expect(client.claimRun({ machineId: 'machine-1', leaseDurationMs: 30_000 })).resolves.toEqual({
      protocol: 'v3',
      run: null,
      automation: null,
    });
    expect(axiosPost.mock.calls.map((call) => call[0])).toEqual([
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
      expect.stringMatching(/\/v3\/automations\/runs\/claim$/),
    ]);
  });

  it('reads the standalone lifecycle inventory when the assignments response omits it', async () => {
    const source = { kind: 'execution_run', machineId: 'machine-1', runId: 'run-1' };
    axiosGet.mockResolvedValueOnce({ data: { assignments: [], settings: DEFAULT_WORKER_SETTINGS } });
    axiosLifecycleGet.mockResolvedValueOnce({ data: { sources: [source] } });

    const client = createAutomationClaimClient({ token: 'token-assignment-fallback' });
    const response = await client.fetchAssignments('machine-1');

    expect(response.runLifecycleSources).toEqual([source]);
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(axiosLifecycleGet).toHaveBeenCalledTimes(1);
  });
});
