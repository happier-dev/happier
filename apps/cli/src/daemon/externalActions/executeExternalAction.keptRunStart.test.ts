import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitCliReportedAccountMode } from '@/api/client/accountModeAdmission';
import { executeExternalAction } from './executeExternalAction';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const home = `srv_${'c'.repeat(32)}`;

/** A computer gets the start of a Run that its Home says a person pressed for, before the computer was there. */
async function receiveKeptStart(accountEncryptionMode: 'plain' | 'e2ee', holdsKeys: boolean) {
  const [machineId, accountId, token] = ['new-computer', 'person', `kept-start-${randomUUID()}`];
  const target = { kind: 'machine' as const, machineId };
  const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'press-1', target, input: { runId: randomUUID(),
    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'tidy', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'echo tidy' } } }] } } } });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-by-home', binding: {
    accountId, authentication: { kind: 'terminal', tokenEpoch: 0 }, serverIdentityId: home, machineId, custodianAccountId: accountId,
    installationId: 'installation-1', actionId: 'workflow.run.start', requestId: 'press-1', target, accountEncryptionMode,
    managedContinuation: { managedId: 'managed-1', creationRequestId: 'press-1', expectedIntentRevision: 1, acquireRequestEnvelopeDigest: 'a'.repeat(43) },
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
  const credentials = { token, encryption: holdsKeys ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } : null };
  const execute = vi.fn(async () => ({ ok: true as const, result: {} }));
  const answer = await executeExternalAction({ actionId: 'workflow.run.start', envelope, placement: { machineId, target },
    principal: { authentication: { kind: 'terminal', tokenEpoch: 0 }, accountId, authority: 'account_automation' },
    executionAuthorization: authorization, currentMachineId: machineId, currentAccountId: accountId, currentServerId: home,
    currentServerHttpBaseUrl: 'https://kept-start.test', currentInstallationId: 'installation-1',
    externalActionMachineRequestPrivateKey: new Uint8Array(64),
    // As the daemon does it: its own sign-in decides whether it takes "not encrypted" from the Home.
    receivingCustody: { ...testAccountActionCustody, admitPlainOwnAccount: async () => { await admitCliReportedAccountMode('plain', credentials); } },
    verifyExecutionAuthorization: async () => ({ ok: true }), resolveTarget: async () => target,
    executor: { execute }, signal: new AbortController().signal,
    machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId: 'installation-1', role: 'manage', encryptionMode: 'plain' },
  } as unknown as Parameters<typeof executeExternalAction>[0]);
  return { answer, calls: execute.mock.calls as unknown as ReadonlyArray<readonly [string, unknown, { surface?: string }]> };
}

it('takes the start its Home kept as a press in the App when the Account is not encrypted', async () => {
  const { answer, calls } = await receiveKeptStart('plain', false);
  expect(calls.map(([actionId, , context]) => [actionId, context.surface]), JSON.stringify(answer)).toEqual([['workflow.run.start', 'ui']]);
});

it.each(['plain', 'e2ee'] as const)('never takes a signature that says %s as a press on a computer of an encrypted Account', async said => {
  const { answer, calls } = await receiveKeptStart(said, true);
  expect(calls, JSON.stringify(answer)).toEqual([]);
});
