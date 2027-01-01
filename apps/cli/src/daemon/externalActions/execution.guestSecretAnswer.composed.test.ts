import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { RunBrowserSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import { readFile } from 'node:fs/promises';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { installDaemonMachineAdmissionTransport } from '../machineAdmissionTransport';
import type { SpawnResourceCleanupByKey } from '../sessions/cleanupSessionResources';
import { createSessionSecretRequestTargetResolver, projectSessionCommandSecretCustody } from '../sessions/sessionSecretRequests';
import { mintSessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createConfidentialActionInputsExecutor } from '../surfaces/confidentialSecretFill';
import type { TrackedSession } from '../types';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

const sessionId = 'guests-session';
const value = 'guest-typed-secret';
type Machine = Parameters<Parameters<typeof onAnotherPersonsMachine<unknown>>[1]>[0];

afterEach(() => { vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

/** The guest's running Agent asked for a secret with Happier's own tool; the daemon's real secret owners serve this Machine. */
async function withAskedSecret(input: Readonly<{ mode: 'plain' | 'e2ee'; signerId?: string }>, run: (machine: Machine) => Promise<void>) {
  await onAnotherPersonsMachine({ ...input, async ask(serverId) {
    const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon', happySessionId: sessionId,
      commandSecretCustody: projectSessionCommandSecretCustody({ accountId: requesterId, daemonAccountId: custodianId }) };
    const cleanup: SpawnResourceCleanupByKey = new Map();
    const resolveSessionSecretRequestTarget = createSessionSecretRequestTargetResolver({ trackedSessions: new Map([[tracked.trackingKey, tracked]]),
      cleanup, machineId: () => machineId, daemonAccountId: custodianId, isQuiescing: () => false,
      // The running Session's own process is the boundary.
      registerTranscriptSecrets: async () => {} });
    const noTransport = async () => { throw new Error('No Session message belongs to this answer'); };
    onTestFinished(installDaemonMachineAdmissionTransport({ serverId, transport: noTransport, resolveSessionSecretRequestTarget,
      confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: 'custodian-scope', expectedAccountId: custodianId,
        serverId, machineId, readHostIdentity: async () => ({ serverIdentityId: homeId, machineId }), readAccountMode: async () => 'plain' }) }));
    const asked: { request?: ApprovalRequest } = {};
    const created = await createActionExecutor({ resolveSessionSecretRequestTarget, approvalsGet: async () => asked.request ?? null,
      approvalsCreate: async ({ request }) => { asked.request = request; return { artifactId: 'asked-secret' }; },
      approvalsUpdate: async () => ({ ok: true }), sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId: localId ?? 'outcome' }) })
      .execute(SECRET_REQUEST_ACTION_ID_V1, { purpose: 'Deploy', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } }, {
        surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        serverId, serverIdentityId: homeId, defaultSessionMachineId: machineId, runtimeAccountId: requesterId, actionRequestId: 'asked-secret-1' });
    if (!asked.request) throw new Error(`The Agent's call created no request: ${JSON.stringify(created)}`);
    return { request: asked.request, header: buildApprovalRequestArtifactHeaderV1(asked.request) };
  } }, run);
}
const statusOf = (machine: Machine) => ApprovalRequestV2Schema.parse(machine.readStored()).status;

it.each(['plain', 'e2ee'] as const)('gives a %s guest\'s Agent the secret they sent, once, and keeps it out of the request', async mode => {
  await withAskedSecret({ mode }, async machine => {
    const sealed = await machine.sealDecision({ secretAnswer: { value } });
    expect(JSON.stringify(sealed)).not.toContain(value);

    const answered = await machine.deliver(sealed);
    expect(answered, JSON.stringify({ answered, requests: machine.requests })).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
    const { locator } = (answered as { result: { locator: string } }).result;
    expect(await readFile(locator, 'utf8')).toBe(value);
    expect(statusOf(machine)).toBe('executed');
    expect(JSON.stringify([answered, machine.readStored()])).not.toContain(value);

    // The very same sealed decision again: whatever it answers, no second file.
    const again = await machine.deliver(sealed) as { ok: boolean; result?: { locator?: string } };
    if (again.ok) expect(again.result?.locator).toBe(locator);
    expect(JSON.stringify(again)).not.toContain(value);
    expect(statusOf(machine)).toBe('executed');
  });
}, 120_000);

it('refuses another guest who answers with the guest\'s request, and leaves it open', async () => {
  await withAskedSecret({ mode: 'plain', signerId: 'second-guest' }, async machine => {
    const shown = machine.row();
    expect(await machine.deliver(await machine.sealDecision({ secretAnswer: { value } }))).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(machine.row()).toBe(shown);
    expect(statusOf(machine)).toBe('open');
  });
}, 120_000);

it('refuses an answer to a request that changed since it was shown, and leaves it open', async () => {
  await withAskedSecret({ mode: 'e2ee' }, async machine => {
    const shown = machine.row();
    expect(await machine.deliver(await machine.sealDecision({ secretAnswer: { value }, openedAskDigest: 'a'.repeat(64) }))).toMatchObject({ ok: false });
    expect(machine.row()).toBe(shown);
  });
}, 120_000);


it('refuses another Run, another App and a replay at the signed answer boundary between encrypted Accounts', async () => {
  const request: RunBrowserSecretFillRequestV1 = {
    serverId: homeId, machineId, purpose: 'Sign in', browserSessionId: 'browser', viewId: 'view',
    tabId: 'tab', frameId: 'frame', documentId: 'document', navigationGeneration: 1,
    origin: 'https://example.test', field: { fieldId: 'password', focusId: 'focus', locator: '#password' },
    executionOrigin: { kind: 'run', runId: 'run', invocationRecordId: 'invocation' },
    savedSecretReference: { ref: 'guest-secret' },
  };
  const secretAnswer = { kind: 'browser_fill', value, artifactId: 'carried-ask-1', requestId: 'invocation', request } as const;
  const cases = [
    { signerId: requesterId, request: { ...request, executionOrigin: { ...request.executionOrigin, runId: 'other-run' } }, closed: false },
    { signerId: custodianId, request, closed: false },
    { signerId: requesterId, request, closed: true },
  ];
  for (const testCase of cases) {
    await onAnotherPersonsMachine({ mode: 'e2ee', encryptedCustodian: true, signerId: testCase.signerId, async ask(serverId) {
      let asked: ApprovalRequest | undefined;
      const created = await createActionExecutor({
        approvalsCreate: async ({ request }) => { asked = request; return { artifactId: secretAnswer.artifactId }; },
      }).execute(BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, request, {
        surface: 'agent', authority: 'account_automation', serverId, serverIdentityId: homeId,
        defaultSessionMachineId: machineId, runtimeAccountId: requesterId, actionRequestId: 'invocation',
        actionCaller: { kind: 'workflowRun', runId: 'run',
          authenticatedStarterV1: { requestRef: 'run-start', requester: { accountId: requesterId, serverId: homeId } },
          authorization: {
          principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
        } },
        executionRunWorkflowRunId: 'run', workflowSessionInput: {
          purpose: 'invocation', runId: 'run', invocationRecordId: 'invocation',
        },
      });
      if (!asked || asked.v !== 2) throw new Error(`The Run created no Ask: ${JSON.stringify(created)}`);
      const stored = testCase.closed ? { ...asked, status: 'canceled' as const } : asked;
      return { request: stored, header: buildApprovalRequestArtifactHeaderV1(stored) };
    } }, async machine => {
      const row = machine.row();
      const sealed = await machine.sealDecision({ secretAnswer: { ...secretAnswer, request: testCase.request } });
      expect(JSON.stringify(sealed)).not.toContain(value);
      expect(await machine.deliver(sealed)).toMatchObject({ ok: false });
      expect(machine.row()).toBe(row);
    });
  }
}, 120_000);
