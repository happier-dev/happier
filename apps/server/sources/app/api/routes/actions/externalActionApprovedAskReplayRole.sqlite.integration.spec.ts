import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, type ActionId } from '@happier-dev/protocol/actions';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { APPROVED_ASK_REPLAY_VERIFY_HEADER_V1, bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

// The CLI keeps its own compiler alias program; only this structural port crosses it.
const cliAuthorizationPath = '../../../../../../cli/src/api/externalActionExecutionAuthorization';
type ExecutionAuthorization = ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>;
const { createExternalActionAuthorizedRequestHeaders } = await import(cliAuthorizationPath) as {
  createExternalActionAuthorizedRequestHeaders(input: Readonly<{
    authorization: ExecutionAuthorization; effectActionId: ActionId; target: Readonly<{ kind: 'machine'; machineId: string }>;
    installationId: string; method: 'POST'; path: string; body: unknown; privateKey: Uint8Array;
  }>): Readonly<Record<string, string>>;
};

// Pressing Allow on a stored Ask is new admission: a guest who no longer has the Machine role the request was made with
// is refused. The daemon marks that one verification with APPROVED_ASK_REPLAY_VERIFY_HEADER_V1.
let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({ tempDirPrefix: 'approved-ask-replay-role-', initAuth: true,
    env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

async function fixture(accessLevel: 'view' | 'admin', actionId: ActionId = 'machines.command.run', input: Record<string, unknown> = { command: 'printf replay' },
  confirmation?: Readonly<{ runId: string }>) {
  const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
  const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
  const installation = installationKeyPairFixture();
  const installationId = crypto.randomUUID();
  const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, active: true,
    metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/shared',
      happyHomeDir: '/home/shared/.happier' }),
    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), installationId,
    installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } } } });
  const grant = (level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
    machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level }));
  expect(await grant(accessLevel)).toMatchObject({ kind: 'saved' });
  const app = Fastify({ logger: false }) as unknown as AppFastify;
  enableAuthentication(app);
  registerExternalActionRoutes(app, { dispatch: async () => ({ ok: false, errorCode: 'daemon_boundary', error: 'daemon_boundary' }) as never });
  const token = await auth.createToken(guest.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
  const target = { kind: 'machine' as const, machineId: machine.id };
  const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
  const mint = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
    headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: machine.id, envelope,
      ...(confirmation ? { workflowRequesterConfirmation: { ...confirmation, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
        requesterDisclosure: { custodianAccountId: owner.id, effectiveAccessClass: 'full' } } } : {}) } });
  return { owner, guest, machine, app, grant, actionId, target, installation, installationId, mint,
    remove: () => inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
      principal: { kind: 'account', accountId: guest.id } })),
    replay: async (root: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>, marked: boolean) => {
      const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
      const body = { v: 1, ...(root.binding.admittedMachineRole ? { admittedMachineRole: root.binding.admittedMachineRole } : {}) };
      const headers = createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: actionId, target,
        installationId, method: 'POST', path, body, privateKey: installation.secretKey });
      return await app.inject({ method: 'POST', url: path, payload: body,
        headers: { ...headers, ...(marked ? { [APPROVED_ASK_REPLAY_VERIFY_HEADER_V1]: '1' } : {}) } });
    } };
}

it('refuses the replay of an allowed Ask once its guest lost Can manage, and leaves running work alone', async () => {
  const f = await fixture('admin');
  try {
    expect(f.mint.statusCode, f.mint.body).toBe(200);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(f.mint.json());
    expect((await f.replay(root, true)).statusCode).toBe(200);

    // Lowered to Can use after the Ask was made: the allowed replay is refused like a direct request.
    await f.grant('view');
    const lowered = await f.replay(root, true);
    expect(lowered.statusCode, lowered.body).toBe(403);
    expect(lowered.json()).toMatchObject({ error: 'credential_scope_denied' });
    // Running work keeps its admission: an unmarked currentness check is today's check, and an older daemon omits the mark.
    expect((await f.replay(root, false)).statusCode).toBe(200);

    // Raised again before Allow: runs.
    await f.grant('admin');
    expect((await f.replay(root, true)).statusCode).toBe(200);

    // A removed grant stays refused.
    await f.remove();
    expect((await f.replay(root, true)).statusCode).not.toBe(200);
  } finally { await f.app.close(); }
});

it('lets a guest on Can use allow an Ask that never needed more', async () => {
  const f = await fixture('view', 'machines.terminal.list', {});
  try {
    expect(f.mint.statusCode, f.mint.body).toBe(200);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(f.mint.json());
    const replay = await f.replay(root, true);
    expect(replay.statusCode, replay.body).toBe(200);
  } finally { await f.app.close(); }
});

it("refuses a Workflow step's allowed Ask through the Run's start once its guest lost Can manage", async () => {
  // A Workflow keeps one signed root, its start; the daemon verifies that root when a step's Ask is allowed.
  const runId = crypto.randomUUID();
  const f = await fixture('admin', 'workflow.run.start', { runId,
    source: { kind: 'inline', definition: { version: 1, blocks: ['work'] } } }, { runId });
  try {
    expect(f.mint.statusCode, f.mint.body).toBe(200);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(f.mint.json());
    const admitted = await f.replay(root, true);
    expect(admitted.statusCode, admitted.body).toBe(200);
    await f.grant('view');
    const lowered = await f.replay(root, true);
    expect(lowered.statusCode, lowered.body).toBe(403);
    expect(lowered.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'credential_action_admission' });
    expect((await f.replay(root, false)).statusCode).toBe(200);
  } finally { await f.app.close(); }
});
