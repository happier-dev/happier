import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent, MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol';
import { APPROVED_ASK_REPLAY_VERIFY_HEADER_V1, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
  bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MANAGED_EXEC_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { managedQb56Input } from '@/app/api/routes/actions/managedQb56Input.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

// A guest who may run commands on a managed Machine asks to run one; Allow is new admission, so the guest's current
// access to that managed Machine decides it again at the replay's root verification. Running work carries no mark
// and isn't cut off.
const homeId = managedQb56Input.selection.homeId;
let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({ tempDirPrefix: 'approved-managed-exec-role-', initAuth: true,
    env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

const metadata = (host: string) => encodePlainMachineStoredContent({ host, platform: 'linux', happyCliVersion: 'test',
  homeDir: `/home/${host}`, happyHomeDir: `/home/${host}/.happier` });

it('refuses the replay of an allowed managed exec once its guest lost Can manage, and runs it when unchanged', async () => {
  const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
  const guestAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
  const keys = installationKeyPairFixture();
  const controller = { machineId: randomUUID(), installationId: randomUUID() };
  await db.machine.create({ data: { id: controller.machineId, accountId: owner.id, active: true, metadata: metadata('controller'),
    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), installationId: controller.installationId,
    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
  const enrolled = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: false, installationId: randomUUID(),
    installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), metadata: metadata('guest'),
    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
  const launch = managedQb56Input.selection.launch;
  const { memoryGiB, diskGiB, ...identity } = launch.choices as Readonly<{ memoryGiB: number; diskGiB: number }>;
  const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
    controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId, enrolledMachineId: enrolled.id,
    admittedActionRequestId: randomUUID(), admittedInput: {}, launch, allocation: 'bound', creationState: 'active',
    resource: { contributionRef: launch.provider, schemaVersion: 1,
      value: { ...identity, memoryBytes: memoryGiB * 1_073_741_824, diskBytes: diskGiB * 1_073_741_824 } },
    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } } });
  const grant = (level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
    machineId: enrolled.id, principal: { kind: 'account', accountId: guestAccount.id }, level }));
  expect(await grant('admin')).toMatchObject({ kind: 'saved' });
  const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
  enableAuthentication(app as Parameters<typeof enableAuthentication>[0]);
  enableErrorHandlers(app as Parameters<typeof enableErrorHandlers>[0]);
  registerExternalActionRoutes(app as Parameters<typeof registerExternalActionRoutes>[0]);
  try {
    const token = await auth.createToken(guestAccount.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const target = { kind: 'machine' as const, machineId: controller.machineId };
    const envelope = { v: 1 as const, requestId: randomUUID(), target, input: { homeId, managedId: row.id, argv: ['true'] } };
    const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(MANAGED_EXEC_ACTION_ID_V1),
      headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: controller.machineId, envelope } });
    expect(minted.statusCode, minted.body).toBe(200);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
    const replay = async (marked: boolean) => {
      const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(MANAGED_EXEC_ACTION_ID_V1);
      const body = { v: 1, ...(root.binding.admittedMachineRole ? { admittedMachineRole: root.binding.admittedMachineRole } : {}) };
      const headers = {
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: MANAGED_EXEC_ACTION_ID_V1,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId: MANAGED_EXEC_ACTION_ID_V1, target, installationId: controller.installationId,
          requestId: root.binding.requestId, method: 'POST', path, body, privateKey: keys.secretKey }),
      };
      return await app.inject({ method: 'POST', url: path, payload: body,
        headers: { ...headers, ...(marked ? { [APPROVED_ASK_REPLAY_VERIFY_HEADER_V1]: '1' } : {}) } });
    };
    // The guest's CLI signs first and asks its person next, so Allow presents that same root to Home.
    const present = () => app.inject({ method: 'POST', url: `/v1/actions/${MANAGED_EXEC_ACTION_ID_V1}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { v: 1, machineId: controller.machineId, envelope, executionAuthorization: root } });
    // Unchanged: runs.
    expect((await replay(true)).statusCode).toBe(200);
    // Admitted; there is no daemon behind this Home to run it.
    expect((await present()).statusCode).not.toBe(403);
    // Lowered after asking: the allowed replay is refused like a direct request; running work (no mark) is not cut off.
    const lowering = await grant('view');
    expect(lowering).toMatchObject({ kind: 'saved', grant: { level: 'view' } });
    const lowered = await replay(true);
    expect.soft(lowered.statusCode, lowered.body).toBe(403);
    expect.soft(lowered.json()).toMatchObject({ error: 'credential_scope_denied' });
    expect((await replay(false)).statusCode).toBe(200);
    const presented = await present();
    expect.soft(presented.statusCode, presented.body).toBe(403);
    // Raised again before Allow: runs.
    await grant('admin');
    expect((await replay(true)).statusCode).toBe(200);
    expect((await present()).statusCode).not.toBe(403);
    // Removed altogether.
    await db.machineGrant.deleteMany({ where: { machineId: enrolled.id } });
    expect((await replay(true)).statusCode).toBe(403);
    expect((await present()).statusCode).toBe(403);
  } finally { await app.close(); }
}, 120_000);
