import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import Fastify from 'fastify';
import rawAxios, { AxiosError } from 'axios';
import { randomBytes } from 'node:crypto';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { buildMachineContentRootUpgradePathV1, readMachineContentRootUpgradeStateV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { prepareMissingMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveManagedRestrictedMachineIdV1, ManagedRestrictedEnrollmentActionV1Schema,
  type ManagedBootstrapRegistrationV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { readOwnMachineExecutorKeyPinV1, readOwnMachineRecipientV1, sealMachineInstallationKeySelfBindingV1, signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { decodePlainMachineStoredContent, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MACHINE_ACCESS_CLASS_READ_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';

import axios from '@/api/client/credentialAxios';
import { approveTerminalAuthRequest } from '@/auth/terminalAuthApproval';
import { runRemoteTerminalEnrollment, type RemoteTerminalEnrollmentPairingRequest } from '@/auth/remoteTerminalEnrollment';
import { handleAuthRequest } from '@/cli/commands/auth/request';
import { handleAuthWait } from '@/cli/commands/auth/wait';
import { createProbeTempDir, writeProbeCommand } from '@/capabilities/probes/agentModelsProbe.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createEncryptedRpcTestClient } from '@/rpc/handlers/encryptedRpc.testkit';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseCapabilitiesInvokeResponse } from '../../../../ui/sources/sync/api/capabilities/capabilitiesProtocol';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { readRestrictedMachineStartup } from '@/api/machine/readRestrictedMachineStartup';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyHostedPlainBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '@/auth/restrictedBootstrapEnrollment';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { configuration } from '@/configuration';
import { upgradeOwnMachineContentRoot } from '@/daemon/identity/upgradeMachineContentRoot';
import * as installationXWing from '@/daemon/identity/readInstallationXWingPublicKey';
import * as installationStore from '@/daemon/identity/store';
import { readMachineRegistration, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resolveMachineRegistrationIdentity } from '@/daemon/machineIdentity/resolveMachineRegistrationIdentity';
import { readConfirmedRestrictedMachineInstallation, recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { readStoredCredentialsForServerId, removeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { readNamedAccountPluginIntentReads } from '@/plugins/availability/accountReads';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { createStablePluginSettingsModel } from '@/plugins/runtime/invocation/services/settings';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { readMachineInstallationRecipientInTx } from '../../../../server/sources/app/encryption/accountContentKeyAdmission';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPluginAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerPluginAccountSettingsRoutes';
import { authRoutes } from '../../../../server/sources/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { auth } from '../../../../server/sources/app/auth/auth';
import { readMachineIdsMadeForOneRunInTx } from '../../../../server/sources/app/machines/machineAccess';
import { issueRestrictedControllerMachineEnrollmentInTx, issueRestrictedPlainMachineEnrollmentInTx, readRestrictedControllerEnrollmentInTx } from '../../../../server/sources/app/machines/managed/restrictedControllerEnrollment';
import { ManagedControllerReportV1Schema, ManagedControllerSubmitInputV1Schema, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { reportManagedAcquire, submitManagedAcquire } from '../../../../server/sources/app/machines/managed/managedMutations';
import { ManagedMachineError } from '../../../../server/sources/app/machines/managed/managedRows';
import { ManagedMachineControllerError } from './acquire';
import { getActivePrismaRuntime } from '../../../../server/sources/storage/prisma';
import { registerPluginAvailabilityRoutes } from '../../../../server/sources/app/plugins/availability/routes';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { resolveMachineRegistrationPath } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { reconcileManagedMachine } from './reconcile';
import { createReconcileAuthorityHarness } from './reconcileAuthority.testkit';

// Reuse the App's producer and decoder. Replace the cross-computer transport only.
await vi.hoisted(async () => {
  const { installVitestRnShim } = await import(new URL('../../../../ui/sources/dev/vitestRnShim.ts', import.meta.url).href);
  installVitestRnShim();
});
const invokeOnMachine = vi.hoisted(() =>
  vi.fn<typeof import('../../../../ui/sources/sync/ops/capabilities')['machineCapabilitiesInvoke']>());
vi.mock('../../../../ui/sources/sync/ops/capabilities', () => ({ machineCapabilitiesInvoke: invokeOnMachine }));
const { probeAgentInventory, probeAgentModelsForActions } = await import('../../../../ui/sources/sync/ops/actions/agentInventoryProbe');

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const homeId = `srv_${'a'.repeat(32)}`;
const managedId = 'managed-same-account-1';
const requestId = 'acquire-request-1';

async function computer(seedByte: number, installationId: string) {
  const seed = new Uint8Array(32).fill(seedByte);
  const signer = installationKeyPairFixture(seed);
  const recipient = await createXWingDraft11Recipient(seed);
  const facts = { installationId, installationMlDsa65Pk: b64url(signer.publicKey), installationXWingPk: b64url(recipient.publicKey) };
  recipient.secretKey.fill(0);
  return { seed, facts, identity: { version: 1 as const, installationId, publicKey: b64url(signer.ed25519PublicKey),
    privateKey: b64url(signer.secretKey), createdAt: 1 } };
}
type Computer = Awaited<ReturnType<typeof computer>>;

/** The code under test runs on one computer at a time; each keeps its own identity. */
function runOn({ seed, facts, identity }: Computer) {
  vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
  vi.spyOn(installationStore, 'readInstallationIdentityIfExists').mockResolvedValue(identity);
  vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(identity);
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(async () => seed.slice());
  vi.spyOn(installationXWing, 'readInstallationXWingPublicKey').mockResolvedValue(facts.installationXWingPk);
}

async function setup(mode: 'e2ee' | 'plain' = 'e2ee') {
  vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
  const harness = await createLightSqliteHarness({ tempDirPrefix: 'restricted-machine-', initAuth: true, initEncrypt: true });
  onTestFinished(() => harness.close());
  onTestFinished(() => removeStoredCredentialsForServerId(configuration.activeServerId));
  const locator = deriveEd25519KeyPair(new Uint8Array(32).fill(16));
  const recoverySecret = new Uint8Array(32).fill(17);
  const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
  const contentRoot = deriveAccountContentRootV2(recoverySecret);
  const mlDsa65 = await deriveAccountMlDsa65PublicKey(signingSeed);
  const xWing = await deriveAccountXWingDraft11PublicKey(contentRoot);
  const { id: accountId } = await db.account.create({ data: { publicKey: Buffer.from(locator.publicKey).toString('hex'),
    encryptionMode: mode, cloudMachineDefaultAccess: 'restricted' } });
  const binding = { v: 2 as const, homeId, accountId, ed25519Pk: b64url(locator.publicKey), mlDsa65Pk: b64url(mlDsa65),
    xWingDraft11Pk: b64url(xWing), previousBindingDigest: b64url(new Uint8Array(32).fill(3)),
    historyDigest: b64url(new Uint8Array(32).fill(4)), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
  const encryptAccount = async () => { await db.account.update({ where: { id: accountId }, data: {
    encryptionMode: 'e2ee',
    pqSigningPublicKey: Buffer.from(mlDsa65), xWingContentPublicKey: Buffer.from(xWing), contentPublicKey: Buffer.from(locator.publicKey),
    contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({ accountSigningSecretKey: locator.secretKey, contentPublicKey: locator.publicKey })),
    pqRecoveryRotationProofV1: { binding, possessionSignature: b64url(await signAccountMlDsa65(
      createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes)) },
    accountScopedWriteV2At: new Date(),
  } }); };
  if (mode === 'e2ee') await encryptAccount();

  const controller = await computer(23, 'installation-1');
  const guest = await computer(30, 'guest-installation');
  const pairedAs = async (secret: Uint8Array) => (await signMachineInstallationBindingV1({
    payload: { v: 1, homeId, accountId, machineId: 'controller-1', ...controller.facts }, recoverySecret: secret, randomBytes,
    accountMlDsa65Pk: b64url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret))) }))!;
  const pairing = await pairedAs(recoverySecret);
  const signed = mode === 'e2ee';
  await updateMachineRegistration(() => ({ machineId: 'controller-1', accountId, ...(signed ? { installationBindingByMachineId: { 'controller-1': pairing } } : {}) }));
  await db.machine.create({ data: { id: 'controller-1', accountId, accessClass: 'full', metadata: '{}', signInId: 'signin-controller-1',
    active: true, installationId: controller.facts.installationId, ...(signed ? { installationBinding: pairing } : {}),
    installationMlDsa65PublicKey: Buffer.from(controller.facts.installationMlDsa65Pk, 'base64url'),
    installationXWingPublicKey: Buffer.from(controller.facts.installationXWingPk, 'base64url') } });
  await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: accountId, controllerMachineId: 'controller-1',
    controllerInstallationId: controller.facts.installationId, admittedActionRequestId: requestId, admittedInput: {}, presetId: 'preset-1', presetRevision: 1,
    launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Test' } }, recipients: [] },
    intentRevision: 1, allocation: 'bound', creationState: 'active', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
  return { accountId, binding, contentRoot, controller, guest, pairing, pairedAs, encryptAccount, recoverySecret };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** The controller creates the computer; Home's own functions answer it. Stops where the new computer would start. */
async function create(world: Setup, encryption: StoredCredentials['encryption'] = {
  type: 'dataKey', publicKey: new Uint8Array(32), machineKey: new Uint8Array(32), contentRoot: world.contentRoot }) {
  const { accountId, controller, guest, binding } = world;
  const origin = { machineId: 'controller-1', installationId: controller.facts.installationId };
  const readContext = () => inTx(async tx => await readRestrictedControllerEnrollmentInTx(tx,
    await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } }), requestId, origin));
  let registration: ManagedBootstrapRegistrationV1 | undefined;
  runOn(controller);
  const transport = await createReconcileAuthorityHarness({ custodianAccountId: accountId, installationKeys: guest.facts, readEnrollmentContext: readContext,
    issue: async body => {
      const { restrictedEnrollment } = ManagedRestrictedEnrollmentActionV1Schema.parse(body);
      if (restrictedEnrollment.kind !== 'issue-machine' && restrictedEnrollment.kind !== 'issue-machine-plain') {
        throw new Error('Expected a computer of its own');
      }
      const { token } = await inTx(async tx => {
        const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const current = await readRestrictedControllerEnrollmentInTx(tx, row, requestId, origin);
        if (current.kind === 'machine-plain' && restrictedEnrollment.kind === 'issue-machine-plain') {
          return await issueRestrictedPlainMachineEnrollmentInTx(tx, { homeId, accountId, managedId, requestId, installation: restrictedEnrollment.installation });
        }
        if (current.kind !== 'machine' || restrictedEnrollment.kind !== 'issue-machine') throw new Error('Expected a computer of its own');
        return await issueRestrictedControllerMachineEnrollmentInTx(tx, { ...current, ...restrictedEnrollment, row,
          homeId, accountId, requestId, controllerMachineId: origin.machineId });
      });
      registration = restrictedEnrollment.kind === 'issue-machine-plain' ? { kind: 'hosted-plain', managedId, token,
        machineId: deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: guest.facts.installationId }),
        installationId: guest.facts.installationId, installationMlDsa65Pk: guest.facts.installationMlDsa65Pk,
      } : { kind: 'machine', managedId, token, installationId: guest.facts.installationId,
        installationBinding: restrictedEnrollment.installationBinding, accountMlDsa65Pk: binding.mlDsa65Pk, accountXWingPk: binding.xWingDraft11Pk };
      throw Object.assign(new Error('The new computer starts here'), { code: 'test_guest_boundary' });
    } });
  onTestFinished(() => transport.dispose());
  const input = { ...transport.createInput(), credentials: { token: transport.custodianToken, encryption } };
  const failure = await reconcileManagedMachine({ input, client: transport.createClient(), machine: transport.baseMachine,
    action: MANAGED_ACQUIRE_ACTION_ID_V1, options: { requestId, workflowEnrollmentCredentials: input.credentials,
      context: { surface: 'agent', authority: 'account_automation', externalActionExecutionAuthorization: transport.authorization,
        operationOwnerUpdate: { update: () => {} } } } }).then(() => null, (error: unknown) => error);
  return { registration, failure };
}

/** The new computer talks to Home's real registration route. */
async function openHome() {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  enableAuthentication(app);
  machinesRoutes(app);
  registerAccountEncryptionRoutes(app);
  registerPluginAccountSettingsRoutes(app);
  authRoutes(app);
  registerPluginAvailabilityRoutes(app);
  featuresRoutes(app);
  await app.ready();
  onTestFinished(() => app.close());
  for (const request of [rawAxios.post, rawAxios.get]) if (vi.isMockFunction(request)) request.mockRestore();
  const previousAdapter = axios.defaults.adapter;
  onTestFinished(() => { axios.defaults.adapter = previousAdapter; });
  axios.defaults.adapter = async config => {
    const { pathname, search } = new URL(axios.getUri(config));
    const response = await app.inject({ method: config.method === 'post' ? 'POST' : 'GET', url: `${pathname}${search}`,
      headers: Object.fromEntries(Object.entries(config.headers).map(([name, value]) => [name, String(value)])),
      ...(config.data === undefined ? {} : { payload: String(config.data) }) });
    const result = { data: response.json(), status: response.statusCode, statusText: '', headers: {}, config };
    if (response.statusCode !== 200) throw new AxiosError(response.body, undefined, config, undefined, result);
    return result;
  };
  return app;
}

/** The computer asks as its daemon does, before it offers an Agent: which of the plugins it names did the person turn off? */
async function expectPluginSwitches(app: Awaited<ReturnType<typeof openHome>>, accountId: string, token: string) {
  // Its person made it, not a Run: it reads whenever it runs.
  expect((await readMachineIdsMadeForOneRunInTx(db, [readRestrictedMachineCredentialScope(token)!.machineId])).size).toBe(0);
  const other = await db.account.create({ data: { publicKey: 'other-person' } });
  const plugin = { writableCollections: [], offlineUiHosting: 'enabled' };
  await db.accountPluginIntent.createMany({ data: [
    { ...plugin, accountId, pluginId: 'happier.agent.codex', enabled: false, projectScope: { kind: 'only', projectKeys: ['private-project'] } },
    { ...plugin, accountId: other.id, pluginId: 'happier.agent.claude', enabled: false },
  ] });
  const pluginIds = ['happier.agent.claude', 'happier.agent.codex'];
  const read = (bearer: string) => readNamedAccountPluginIntentReads({ credentials: { token: bearer, encryption: null }, serverUrl: 'http://localhost', pluginIds });
  // A computer connected by hand carries no enrollment in its sign-in.
  const { managedEnrollment: _made, ...byHand } = readRestrictedMachineCredentialScope(token)!;
  const { signInId } = await db.machine.findUniqueOrThrow({ where: { id: byHand.machineId } });
  const paired = await auth.createToken(accountId, { restrictedMachine: byHand },
    { signIn: { existing: signInId! }, kind: 'restricted_machine', authority: 'account_automation' });
  for (const bearer of [token, paired]) {
    const reads = await read(bearer);
    expect(reads.get('happier.agent.claude')).toMatchObject({ intent: null });
    // Off stays off, and the project it was limited to isn't told.
    expect(reads.get('happier.agent.codex')).toMatchObject({ intent: { enabled: false, projectScope: { kind: 'only', projectKeys: [] } } });
  }
  const url = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
  const ask = async (body: Readonly<Record<string, unknown>>, signature: string | null) => (await app.inject({ method: 'POST', url, payload: body,
    headers: { authorization: `Bearer ${token}`, ...(signature ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signature } : {}) } })).statusCode;
  const sign = (body: Readonly<Record<string, unknown>>) => createDefaultPluginInstallationPublisherHeader({ method: 'POST', path: url, body });
  expect(await ask({ pluginIds }, await sign({ pluginIds }))).toBe(200);
  // Not the whole list, and not with a copied sign-in.
  expect(await ask({}, await sign({}))).toBe(403);
  expect(await ask({ pluginIds }, null)).toBe(403);
}

/** The person signs in on that computer with their own sign-in, approved by a device that signs nothing; then its daemon starts. */
async function signInByHand(app: Awaited<ReturnType<typeof openHome>>, { accountId, contentRoot, guest }: Setup, machineId: string) {
  const token = await auth.createToken(accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
  await recordPairedInstallationBinding({ binding: undefined, token, homeServerIdentityId: homeId });
  const read = async () => {
    const response = await app.inject({ method: 'GET', url: `/v1/machines/${machineId}`, headers: { authorization: `Bearer ${token}`,
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), [MACHINE_ACCESS_CLASS_READ_HEADER_V1]: '1' } });
    return response.json().machine;
  };
  const row = await read();
  const encrypted = row.access?.resourceMode === 'e2ee';
  const register = async (payload: Readonly<Record<string, unknown>>) => {
    const response = await app.inject({ method: 'POST', url: '/v1/machines', payload: { id: machineId, metadata: row.metadata,
      dataEncryptionKey: row.dataEncryptionKey, ...payload },
      headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() } });
    expect(response.statusCode, response.body).toBe(200);
  };
  const { payload: _signed, ...rePair } = await resolveMachineRegistrationIdentity({ row: null, machineId, token, rePairInstallation: guest.identity });
  await register({ ...rePair, rePairSignIn: true });
  const paired = await read();
  const { payload: _again, ...started } = await resolveMachineRegistrationIdentity({ row: null, machineId, token });
  await register({ ...started, ...(encrypted ? { installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot,
    randomBytes: length => new Uint8Array(randomBytes(length)), target: { homeId, accountId, machineId, installationId: guest.facts.installationId,
      installationMlDsa65PublicKey: Buffer.from(guest.facts.installationMlDsa65Pk, 'base64url'),
      installationXWingPublicKey: Buffer.from(guest.facts.installationXWingPk, 'base64url') } }) } : {}) });
  return { paired, started: await read() };
}

const readRefusalCause = (failure: unknown) => {
  const cause = failure && typeof failure === 'object' && 'failureCause' in failure ? ActionFailureCauseV1Schema.safeParse(failure.failureCause) : undefined;
  return cause?.success && !('kind' in cause.data) ? { code: cause.data.errorCode } : null;
};

const enrollment = { homeId, managedId, requestId, expectedIntentRevision: 1,
  controller: { machineId: 'controller-1', installationId: 'installation-1' } };

describe('creating a Restricted computer on an encrypted Account', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it('needs no recovery key: the paired computer signs, the new one registers, and the person can trust its keys', async () => {
    const world = await setup();
    const { accountId, contentRoot, guest } = world;
    const { registration, failure } = await create(world);
    if (!registration || !('kind' in registration) || registration.kind !== 'machine') throw new Error('Expected a registration', { cause: failure });
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: guest.facts.installationId });
    expect(registration.installationBinding).toMatchObject({ v: 3, machineId, approver: world.pairing });

    // From here on this is the new computer: it holds nothing of the controller.
    runOn(guest);
    await updateMachineRegistration(() => ({}));
    for (const tampered of [
      { registration, enrollment: { ...enrollment, controller: { ...enrollment.controller, machineId: 'controller-2' } } },
      { registration: { ...registration, installationBinding: { ...registration.installationBinding, approverSignature: b64url(new Uint8Array(64)) } }, enrollment },
    ]) {
      await expect(verifyRestrictedBootstrapEnrollment(tampered)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    }
    const verified = await verifyRestrictedBootstrapEnrollment({ registration, enrollment });

    const app = await openHome();
    await expect(registerAndPersistRestrictedBootstrapEnrollment({ verified, runtimeOrigin: 'http://localhost',
      serverId: configuration.activeServerId, timeoutMs: () => 10_000 })).resolves.toEqual({ machineId, encryptionType: 'tokenOnly' });
    // A restarted computer still finds its signed keys.
    const scope = readRestrictedMachineCredentialScope(registration.token);
    if (!scope) throw new Error('Expected a computer sign-in');
    expect(await readConfirmedRestrictedMachineInstallation({ scope, token: registration.token })).toMatchObject({ accountId, installation: guest.identity });
    await expectPluginSwitches(app, accountId, registration.token);

    const personToken = await auth.createToken(accountId, undefined,
      { kind: 'account', authority: 'present_user', signIn: 'new', signInMethod: 'email_password' });
    const { machine } = (await app.inject({ method: 'GET', url: `/v1/machines/${machineId}`, headers: { authorization: `Bearer ${personToken}`,
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), [MACHINE_ACCESS_CLASS_READ_HEADER_V1]: '1' } })).json();
    expect(machine).toMatchObject({ id: machineId, accessClass: 'restricted' });
    const published = (row: typeof machine) => ({ homeId, accountId, contentRoot, machine: {
      id: row.id, installationId: row.installationId, installationMlDsa65PublicKey: row.installationMlDsa65PublicKey,
      installationXWingPublicKey: row.installationXWingPublicKey ?? guest.facts.installationXWingPk,
      installationKeySelfBindingV1: row.installationKeySelfBindingV1 } });
    const recognize = (row: typeof machine) => readOwnMachineRecipientV1(published(row));
    expect(recognize(machine)).toEqual({ machineId, installationId: guest.facts.installationId,
      installationMlDsa65PublicKey: guest.facts.installationMlDsa65Pk, installationXWingPublicKey: guest.facts.installationXWingPk });
    expect(recognize({ ...machine, id: 'another-computer' })).toBeNull();
    // Its keys are the person's own, but whatever a Home calls it, it never counts as one for their sign-in.
    expect(readOwnMachineExecutorKeyPinV1(published({ ...machine, accessClass: 'full' }))).toBeNull();

    // Then its person signs in on it: from there it is a Full computer, also for their other devices.
    const { paired, started } = await signInByHand(app, world, machineId);
    expect(paired.accessClass).toBe('full');
    expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toMatchObject({ accessClass: 'full', installationBinding: null });
    expect(readOwnMachineExecutorKeyPinV1(published(started))).toMatchObject({ machineId });
  });

  it.each<Readonly<{ reason: string; code: string; change: (world: Setup) => Promise<StoredCredentials['encryption'] | void> }>>([
    { reason: 'the controller was paired without the Account\'s keys', code: 'controller_pairing_required', change: async () => null },
    { reason: 'the controller lost its own pairing', code: 'controller_pairing_required',
      change: async () => { await updateMachineRegistration(() => ({ machineId: 'controller-1' })); } },
    { reason: 'the controller was paired before the Account\'s keys were replaced', code: 'controller_pairing_required',
      change: async world => { const old = await world.pairedAs(new Uint8Array(32).fill(18));
        await updateMachineRegistration(current => ({ ...current, installationBindingByMachineId: { 'controller-1': old } })); } },
    { reason: 'Home knows another pairing for the controller', code: 'controller_pairing_required',
      change: async world => { await db.machine.update({ where: { id: 'controller-1' }, data: {
        installationBinding: await world.pairedAs(new Uint8Array(32).fill(18)) } }); } },
  ])('creates nothing when $reason', async ({ change, code }) => {
    const world = await setup();
    const encryption = await change(world);
    const { registration, failure } = await create(world, ...(encryption === undefined ? [] : [encryption]));
    expect(registration).toBeUndefined();
    // A refusal by Home arrives as the cause of the failed setup.
    expect([failure, readRefusalCause(failure)]).toContainEqual(expect.objectContaining({ code }));
    expect(await db.accountSignIn.count({ where: { accountId: world.accountId } })).toBe(0);
    expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).admittedInput).toEqual({});
  });

  it.each([
    { pairing: 'missing', access: 'restricted', mode: 'e2ee', expectedCreates: 0, olderController: false },
    { pairing: 'stale', access: 'restricted', mode: 'e2ee', expectedCreates: 0, olderController: false },
    { pairing: 'current', access: 'restricted', mode: 'e2ee', expectedCreates: 1, olderController: false },
    { pairing: 'missing', access: 'full', mode: 'e2ee', expectedCreates: 1, olderController: false },
    { pairing: 'missing', access: 'restricted', mode: 'plain', expectedCreates: 1, olderController: false },
    { pairing: 'missing', access: 'restricted', mode: 'e2ee', expectedCreates: 1, olderController: true },
    { pairing: 'untrusted', access: 'restricted', mode: 'e2ee', expectedCreates: 0, olderController: false },
    { pairing: 'lost-answer', access: 'restricted', mode: 'e2ee', expectedCreates: 0, olderController: false },
  ] as const)('starts a new $access computer on a $mode Account with $pairing controller pairing ($expectedCreates native creates, older controller $olderController)',
  async ({ pairing, access, mode, expectedCreates, olderController }) => {
    const world = await setup(mode);
    if (access === 'full') {
      await db.account.update({ where: { id: world.accountId }, data: { cloudMachineDefaultAccess: 'full' } });
    }
    const storedPairing = pairing === 'missing' ? getActivePrismaRuntime().DbNull
      : pairing === 'stale' ? await world.pairedAs(new Uint8Array(32).fill(18)) : world.pairing;
    await db.machine.update({ where: { id: 'controller-1' }, data: { installationBinding: storedPairing,
      ...(pairing === 'untrusted' ? { accessClass: 'restricted' as const } : {}),
    } });
    await db.managedMachine.update({ where: { id: managedId }, data: { allocation: 'unsubmitted' } });
    runOn(world.controller);
    let providerCreates = 0;
    const transport = await createReconcileAuthorityHarness({
      custodianAccountId: world.accountId, onAcquire: () => { providerCreates++; },
    });
    onTestFinished(() => transport.dispose());
    const { resource: _resource, ...available } = transport.baseMachine;
    const machine = { ...available, allocation: 'unsubmitted' as const };
    const client: ReturnType<typeof transport.createClient> = {
      ...transport.createClient(),
      submit: async (_machine, _presetContent, _digest, controllerGuestEnrollment) => {
        try {
          const { submitted } = await submitManagedAcquire(ManagedControllerSubmitInputV1Schema.parse({
            ...enrollment, ...(!olderController && controllerGuestEnrollment ? { controllerGuestEnrollment } : {}),
          }));
          if (pairing === 'lost-answer') throw new ManagedMachineControllerError('managed_controller_request_failed');
          return { submitted, machine: { ...machine, allocation: 'may-exist' as const } };
        } catch (error) {
          if (error instanceof ManagedMachineError) throw new ManagedMachineControllerError(error.code, 409);
          throw error;
        }
      },
      row: async (path, body) => {
        if (path !== 'report') return machine;
        if (body === null || typeof body !== 'object' || !('result' in body)) throw new Error('Missing native result');
        const result = AcquireResultV1Schema.parse(body.result);
        const { machine: reported } = await reportManagedAcquire(ManagedControllerReportV1Schema.parse({
          ...enrollment, result: projectManagedOpaquePresetAcquireResultV1(result),
          presetContent: { t: 'plain', v: { v: 1, name: 'Test', nativeResult: result } },
        }));
        return { ...machine, allocation: reported.allocation };
      },
    };
    const input = { ...transport.createInput(), credentials: { token: transport.custodianToken,
      encryption: mode === 'plain' ? null : { type: 'dataKey' as const, publicKey: new Uint8Array(32),
        machineKey: new Uint8Array(32), contentRoot: world.contentRoot } } };
    const failure = await reconcileManagedMachine({ input, client, machine, action: MANAGED_ACQUIRE_ACTION_ID_V1,
      options: { requestId, context: { surface: 'ui', authority: 'present_user',
        externalActionExecutionAuthorization: transport.authorization, operationOwnerUpdate: { update: () => {} } } } })
      .then(() => null, (error: unknown) => error);
    expect(providerCreates).toBe(expectedCreates);
    if (expectedCreates === 0) {
      const code = pairing === 'lost-answer' ? 'managed_controller_request_failed'
        : pairing === 'untrusted' ? 'no_trusted_machine_online' : 'controller_pairing_required';
      expect(failure).toMatchObject({ code });
      expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).allocation)
        .toBe(pairing === 'lost-answer' ? 'may-exist' : 'confirmed-absent');
    }
  });

  it('a Restricted computer cannot create another one', async () => {
    const world = await setup();
    await db.machine.update({ where: { id: 'controller-1' }, data: { accessClass: 'restricted' } });
    await expect(create(world)).resolves.toMatchObject({ registration: undefined, failure: { code: 'no_trusted_machine_online' } });
  });
});

describe('creating a Restricted computer on a plain Account', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  async function createPlain() {
    const world = await setup('plain');
    const { registration, failure } = await create(world, null);
    if (!registration || !('kind' in registration) || registration.kind !== 'hosted-plain') throw new Error('Expected a registration', { cause: failure });
    runOn(world.guest);
    await updateMachineRegistration(() => ({}));
    const verified = await verifyHostedPlainBootstrapEnrollment({ registration, enrollment });
    if (verified.kind !== 'restricted-plain') throw new Error('Expected a Restricted sign-in');
    const register = () => registerAndPersistRestrictedBootstrapEnrollment({ verified, runtimeOrigin: 'http://localhost',
      serverId: configuration.activeServerId, machineDisplayName: 'My cloud computer', timeoutMs: () => 10_000 });
    const scope = readRestrictedMachineCredentialScope(registration.token);
    if (!scope) throw new Error('Expected a computer sign-in');
    const start = () => readRestrictedMachineStartup({ scope, machineId: registration.machineId, credentials: { token: registration.token, encryption: null } });
    return { ...world, registration, register, start };
  }

  it('needs no signature, starts again after a restart, and gets no keys once the Account is encrypted', async () => {
    const { accountId, registration, register, start, encryptAccount } = await createPlain();
    const { machineId } = registration;
    for (const wrong of [
      { registration: { ...registration, machineId: 'another-computer' }, enrollment },
      { registration, enrollment: { ...enrollment, requestId: 'another-request' } },
    ]) {
      await expect(verifyHostedPlainBootstrapEnrollment(wrong)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    }
    const app = await openHome();
    await expect(register()).resolves.toEqual({ machineId, encryptionType: 'tokenOnly' });
    // An interrupted start repeats itself.
    await expect(register()).resolves.toEqual({ machineId, encryptionType: 'tokenOnly' });
    expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toMatchObject({
      accessClass: 'restricted', installationBinding: null, installationDataEncryptionKey: null });
    const { row, dataKey } = await start();
    expect(dataKey).toBeNull();
    expect(decodePlainMachineStoredContent(row.metadata!)).toMatchObject({ displayName: 'My cloud computer' });

    expect(await inTx(tx => readMachineInstallationRecipientInTx(tx, { machineId }))).toMatchObject({ status: 'available' });
    await expectPluginSwitches(app, accountId, registration.token);

    await encryptAccount();
    await expect(start()).rejects.toMatchObject({ code: 'machine_registration_sign_in_required' });
    expect(await inTx(tx => readMachineInstallationRecipientInTx(tx, { machineId }))).toEqual({ status: 'unavailable', reason: 'installation_unbound' });
  });

  it('becomes Full once its person signs in on it', async () => {
    const world = await createPlain();
    const app = await openHome();
    const { machineId } = await world.register();
    expect((await signInByHand(app, world, machineId)).started.accessClass).toBe('full');
  });

  it('does not register once the Account is encrypted', async () => {
    const { registration, register, encryptAccount } = await createPlain();
    await encryptAccount();
    await openHome();
    await expect(register()).rejects.toMatchObject({ response: { status: 400 } });
    expect(await db.machine.findUnique({ where: { id: registration.machineId } })).toBeNull();
  });

  it('creates nothing when the Home calls an Account plain whose keys this computer holds', async () => {
    const world = await setup('plain');
    const { registration, failure } = await create(world);
    expect(registration).toBeUndefined();
    expect(failure).toMatchObject({ code: 'account_mode_downgrade_unverified' });
    expect(await db.accountSignIn.count({ where: { accountId: world.accountId } })).toBe(0);
  });
});

describe('a computer somebody else makes for a member with an encrypted Account', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each([
    { road: 'one command that stays open, then grants Full access', buffered: false, revoke: false },
    { road: 'one command to ask and one to wait, then grants Full access', buffered: true, revoke: false },
    { road: 'a converted controller keeps the new pairing and approves a Restricted computer',
      buffered: false, revoke: false, convertedController: true },
    { road: 'one command that stays open, then removes the Restricted sign-in', buffered: false, revoke: true },
  ])('keeps the enrolled computer scoped to the member’s Restricted sign-in ($road)', async scenario => {
    const { buffered, revoke } = scenario;
    const convertedController = 'convertedController' in scenario && scenario.convertedController;
    const world = await setup(convertedController ? 'plain' : 'e2ee');
    const { accountId, binding, contentRoot, controller: own, guest } = world;
    const managingPerson = await db.account.create({ data: { publicKey: 'managing-person', encryptionMode: 'plain' } });
    const teamController = { machineId: 'team-controller', installationId: 'team-installation' };
    await db.account.update({ where: { id: accountId }, data: { cloudMachineDefaultAccess: 'full' } });
    await db.managedMachine.update({ where: { id: managedId }, data: { custodianAccountId: managingPerson.id,
      controllerMachineId: teamController.machineId, controllerInstallationId: teamController.installationId, admittedInput: { enrollmentAccountId: accountId } } });
    const app = await openHome();
    const descriptor = { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
      endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] };
    const target = resolveHomeTargetFromDescriptor({ descriptor, authority: 'trusted_enrollment' });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
      // Whether a sign-in may read them is the Home's decision.
      const authorization = new Headers(init?.headers).get('authorization');
      if (authorization) {
        const { pathname } = new URL(String(url));
        const answer = await app.inject({ method: 'GET', url: pathname, headers: { authorization } });
        if ([401, 403].includes(answer.statusCode)) return new Response(answer.body, { status: answer.statusCode });
      }
      return new Response(JSON.stringify({ features: {}, homeConnectionDescriptor: descriptor,
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } } }), { status: 200 });
    }));

    // The member's own computer: paired, encrypted, and signed in as itself.
    const ownToken = await auth.createToken(accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
    await db.machine.update({ where: { id: 'controller-1' }, data: { signInId: (await auth.verifyToken(ownToken))!.signIn!.id } });
    const rotated = { type: 'rotatedContent' as const, contentRoot, recoveryLocator: Buffer.from(binding.ed25519Pk, 'base64url') };
    if (convertedController) {
      // The switch itself is exercised with a separate real App/daemon journey.
      await world.encryptAccount();
      const controllerMachineId = 'controller-1';
      const selfBinding = sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes, target: {
        homeId, accountId, machineId: controllerMachineId, installationId: own.facts.installationId,
        installationMlDsa65PublicKey: Buffer.from(own.facts.installationMlDsa65Pk, 'base64url'),
        installationXWingPublicKey: Buffer.from(own.facts.installationXWingPk, 'base64url'),
      } });
      await db.machine.update({ where: { id: controllerMachineId }, data: {
        installationPublicKey: Buffer.from(own.identity.publicKey, 'base64url'),
        installationKeySelfBindingV1: Buffer.from(selfBinding, 'base64'),
      } });
      runOn(own);
      expect(Object.hasOwn((await readMachineRegistration()).installationBindingByMachineId ?? {}, controllerMachineId)).toBe(false);
      const daemon = {
        credentials: { token: ownToken, encryption: rotated, credentialProvenance: 'stored_session' as const },
        serverId: configuration.activeServerId, serverHttpBaseUrl: descriptor.canonicalServerUrl,
        homeId, installation: { machineId: controllerMachineId, identity: own.identity }, signal: new AbortController().signal,
      };
      expect(await upgradeOwnMachineContentRoot({ ...daemon, recovery: { secret: world.recoverySecret } })).toBe(true);
      const path = buildMachineContentRootUpgradePathV1(controllerMachineId);
      const holder = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
      const headers = { authorization: `Bearer ${holder}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
      const offer = await app.inject({ method: 'GET', url: path, headers });
      expect(offer.statusCode).toBe(200);
      const state = readMachineContentRootUpgradeStateV1(offer.json());
      if (!state) throw new Error('Home did not describe the installation awaiting approval');
      const operation = await prepareMissingMachineInstallationBindingV1({
        state, homeId, accountId, machineId: controllerMachineId, recoverySecret: world.recoverySecret, randomBytes,
      });
      if (!operation) throw new Error('The recovery holder could not sign the installation');
      expect((await app.inject({ method: 'POST', url: path, payload: JSON.stringify(operation),
        headers: { ...headers, 'content-type': 'application/json' } })).statusCode).toBe(204);
      expect(await upgradeOwnMachineContentRoot(daemon)).toBe(true);
      const afterDelivery = await readMachineRegistration();
      expect(afterDelivery.installationBindingByMachineId?.[controllerMachineId]).toMatchObject({ v: 1 });
      expect(Object.hasOwn(afterDelivery.accountMlDsa65PkByMachineId ?? {}, controllerMachineId)).toBe(false);
      // Re-register the same sign-in using its persisted identity, as on daemon restart.
      const current = await app.inject({ method: 'GET', url: `/v1/machines/${controllerMachineId}`, headers });
      expect(current.statusCode).toBe(200);
      const machine = current.json().machine;
      const { metadata, dataEncryptionKey } = machine;
      const { payload: _signed, ...registration } = await resolveMachineRegistrationIdentity({
        row: machine, machineId: controllerMachineId, token: ownToken,
      });
      const savedBinding = afterDelivery.installationBindingByMachineId?.[controllerMachineId];
      const isTheSavedBinding = (binding: unknown) => Boolean(binding && savedBinding
        && createCanonicalJsonSigningInput(binding) === createCanonicalJsonSigningInput(savedBinding));
      expect(isTheSavedBinding(registration.installationBinding)).toBe(true);
      const registered = await app.inject({ method: 'POST', url: '/v1/machines',
        payload: { id: controllerMachineId, metadata, dataEncryptionKey, ...registration },
        headers: { ...headers, authorization: `Bearer ${ownToken}` } });
      expect(registered.statusCode).toBe(200);
      const persisted = await db.machine.findUniqueOrThrow({ where: { id: controllerMachineId }, select: { installationBinding: true } });
      expect(isTheSavedBinding(persisted.installationBinding)).toBe(true);
    }
    const ownRegistration = await readMachineRegistration();
    const managedMachine = { homeId, managedId };
    let guestRegistration: Awaited<ReturnType<typeof readMachineRegistration>> = {};
    vi.stubEnv('HAPPIER_AUTH_POLL_INTERVAL_MS', '1');
    const readCommandAnswer = async (command: () => Promise<void>) => {
      const lines: string[] = [];
      const pipe = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array, ...rest: unknown[]) => {
        lines.push(String(chunk));
        for (const done of rest) if (typeof done === 'function') done();
        return true;
      });
      try { await command(); } finally { pipe.mockRestore(); }
      return JSON.parse(lines.find(line => line.startsWith('{"kind":"remote_home_enrollment'))!);
    };
    const enrollGuest = async (answer: Omit<Parameters<typeof approveTerminalAuthRequest>[0], 'publicKey' | 'pairing' | 'target'>, signal?: AbortSignal) => {
      runOn(guest);
      await updateMachineRegistration(() => guestRegistration);
      const managedEnrollment = { homeId, managedId, requestId, expectedIntentRevision: 1, controller: teamController };
      const approve = async (request: Pick<RemoteTerminalEnrollmentPairingRequest, 'publicKey' | 'pairing'>) => {
        const waiting = await readMachineRegistration();
        runOn(own);
        await updateMachineRegistration(() => ownRegistration);
        try {
          await approveTerminalAuthRequest({ ...answer, publicKey: request.publicKey, pairing: request.pairing, target, supportsTokenOnly: true });
        } finally {
          runOn(guest);
          await updateMachineRegistration(() => waiting);
        }
      };
      try {
        if (!buffered) {
          return await runRemoteTerminalEnrollment({ target, timeoutMs: 10_000, pollIntervalMs: 1, machineDisplayName: 'Team computer', signal,
            managedEnrollment, onPairingRequest: approve });
        }
        const input = JSON.stringify({ homeTarget: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' }, managedEnrollment, machineDisplayName: 'Team computer' });
        const request = await readCommandAnswer(() => handleAuthRequest(['--json', '--remote-enrollment', '--home-target-stdin', '--managed-enrollment-stdin',
          '--server-url', descriptor.canonicalServerUrl, '--no-persist'], undefined, Readable.from([input])));
        await approve(request);
        return await readCommandAnswer(() => handleAuthWait(['--json', '--remote-enrollment', '--server', request.remoteProfileId, '--no-persist',
          '--public-key', request.publicKey], signal));
      } finally {
        guestRegistration = await readMachineRegistration();
      }
    };
    const stored = async () => await readStoredCredentialsForServerId(configuration.activeServerId);

    const unattended = { accountCredentials: { token: ownToken, encryption: rotated }, invocationAuthority: 'admitted_acquire' as const, admittedManagedMachine: managedMachine };
    // An answer with the Account key needs the person, whatever they chose for new computers.
    await expect(enrollGuest(unattended)).rejects.toMatchObject({ code: 'present_user_required' });
    expect(await db.machine.count({ where: { accountId } })).toBe(1);

    const first = await enrollGuest({ ...unattended, restrictedManagedMachine: managedMachine });
    expect(first).toMatchObject({ success: true, encryptionType: 'tokenOnly' });
    const { machineId } = first;
    const restricted = (await stored())!;
    expect(restricted.encryption).toBeNull();
    const scope = readRestrictedMachineCredentialScope(restricted.token)!;
    expect(scope).toMatchObject({ homeId, machineId, installationId: guest.facts.installationId });
    expect(await readConfirmedRestrictedMachineInstallation({ scope, token: restricted.token })).toMatchObject({ accountId, installation: guest.identity });
    expect((await readRestrictedMachineStartup({ credentials: restricted, scope, machineId })).dataKey).toHaveLength(32);

    const model = createStablePluginSettingsModel({
      pluginId: 'happier.agent.pi',
      contribution: { id: 'agent-settings', version: 1, title: 'Pi', target: { kind: 'agent', agent: 'pi' },
        scope: 'account', fields: [{ id: 'piAgentDir', title: 'Agent directory', schema: { type: 'string' } }],
        presentation: { sections: [], subagentSections: [] } },
    });
    const settingsPath = '/v1/account/plugin-settings/happier.agent.pi';
    const modePath = '/v1/account/encryption';
    const readRoute = (token: string, url: string) => app.inject({ method: 'GET', url, headers: {
      authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), [MACHINE_ACCESS_CLASS_READ_HEADER_V1]: '1',
    } });
    expect((await readRoute(ownToken, settingsPath)).statusCode).toBe(200);
    expect((await readRoute(ownToken, modePath)).json()).toMatchObject({ mode: 'e2ee' });
    expect((await readRoute(restricted.token, settingsPath)).statusCode).toBe(403);
    expect((await readRoute(restricted.token, modePath)).statusCode).toBe(403);
    expect((await readRoute(restricted.token, '/v1/account/plugin-settings/happier.agent.claude')).statusCode).toBe(403);

    const paths: string[] = [];
    const storage = createAccountPluginSettingsRecordStorage({
      readCredentials: stored,
      isCurrentAccount: () => true,
      resolveBaseUrl: () => descriptor.canonicalServerUrl,
      http: {
        get: async (url, config) => {
          const path = new URL(url).pathname;
          paths.push(path);
          const response = await app.inject({ method: 'GET', url: path,
            headers: Object.fromEntries(Object.entries(config.headers ?? {}).map(([name, value]) => [name, String(value)])),
          });
          return { status: response.statusCode, data: response.json() };
        },
        post: async () => { throw new Error('Expected only a settings read'); },
      },
    });
    await expect((await storage.bindOperation()).readRecord(model)).resolves.toMatchObject({
      status: 'unavailable', error: { code: 'plugin_settings_record_http_error' },
    });
    expect(paths).toEqual([settingsPath]);

    if (!buffered && !revoke) {
      const fixture = await createProbeTempDir('happier-restricted-pi-models');
      onTestFinished(fixture.cleanup);
      await writeProbeCommand(fixture.dir, 'pi', String.raw`
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('1.0.0\n'); process.exit(0); }
if (args[0] === '--mode' && args[1] === 'json' && args.includes('--extension')) {
  process.stderr.write(JSON.stringify({
    type: 'happier-pi-model-catalog',
    models: [{ provider: 'local', id: 'guest-model', name: 'Guest model' }],
  }) + '\n');
  process.exit(0);
}
process.exit(1);
`);
      vi.stubEnv('HAPPIER_PI_PATH', join(fixture.dir, process.platform === 'win32' ? 'pi.cmd' : 'pi'));
      const runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.pi'], accountSettingsRecordAdapter: storage },
      });
      try {
        const encryptionKey = new Uint8Array(32).fill(7);
        const installationId = guest.facts.installationId;
        const capabilities = createEncryptedRpcTestClient({
          scopePrefix: machineId, encryptionKey, callerAuthority: 'present_user',
          machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
            installationId, role: 'manage', encryptionMode: 'e2ee' },
          manager: new RpcHandlerManager({
            scopePrefix: machineId, encryptionKey, encryptionVariant: 'legacy',
            authorizeRequest: request => authorizeMachineRpcRequest(request, {
              machineId, resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => installationId,
              resolveHomeServerIdentityId: async () => homeId, verifyMachineAdmission: async () => true,
            }),
          }),
          registerHandlers: manager => registerCapabilitiesHandlers(manager, {
            installedSignInToken: restricted.token,
            filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => homeId }),
          }),
        });
        const serverId = configuration.activeServerId;
        if (!serverId) throw new Error('Expected the guest Home');
        invokeOnMachine.mockImplementation(async (targetMachineId, request) => {
          expect(targetMachineId).toBe(machineId);
          const response = parseCapabilitiesInvokeResponse(await capabilities.call(RPC_METHODS.CAPABILITIES_INVOKE, request));
          if (!response) throw new Error('Invalid daemon capability response');
          return { supported: true, response };
        });
        paths.length = 0;
        const target = { agentId: 'pi', backendTargetParam: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'pi' }) };
        const probe = { cwd: fixture.dir, bypassCache: true, timeoutMs: 10_000 };
        const models = await probeAgentModelsForActions({ machineId, serverId,
          probe: { ...probe, includeConfiguredDefaultModel: true } }, target);
        expect.soft(models, JSON.stringify(models)).toMatchObject({ items: expect.arrayContaining([
          expect.objectContaining({ modelId: 'local/guest-model', label: 'Guest model' }),
        ]) });
        for (const method of ['probeModes', 'probeConfigOptions'] as const) {
          const inventory = await probeAgentInventory(machineId, target, method, serverId, probe);
          expect.soft(inventory, method + ' ' + JSON.stringify(inventory)).toMatchObject({ ok: true });
        }
        expect.soft(await probeAgentInventory(machineId, target, 'probeModels', serverId,
          { ...probe, profileId: 'account-profile' })).toMatchObject({
          ok: false, failure: { errorCode: 'profile-preflight-failed' },
        });
        expect(paths).toEqual([]);
      } finally {
        await runtime.dispose();
      }
    }

    if (revoke) {
      const otherInstallationId = 'another-person-installation';
      const otherMachineId = 'another-person-computer';
      await db.machine.create({ data: {
        id: otherMachineId, accountId: managingPerson.id, accessClass: 'full', active: true,
        installationId: otherInstallationId, metadata: encodePlainMachineStoredContent({}),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      const otherOwner = await auth.createToken(managingPerson.id, undefined,
        { kind: 'account', authority: 'present_user', signIn: 'new' });
      const otherMachinePath = `/v1/machines/${otherMachineId}`;
      expect((await readRoute(otherOwner, otherMachinePath)).statusCode).toBe(200);
      expect((await readRoute(restricted.token, otherMachinePath)).statusCode).toBe(403);

      const ownMachinePath = `/v1/machines/${machineId}`;
      expect((await readRoute(restricted.token, ownMachinePath)).statusCode).toBe(200);
      const owner = await auth.createToken(accountId, undefined,
        { kind: 'account', authority: 'present_user', signIn: 'new' });
      const removed = await app.inject({ method: 'POST', url: `${ownMachinePath}/revoke`, headers: {
        authorization: `Bearer ${owner}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      } });
      expect(removed.statusCode, removed.body).toBe(200);
      for (const path of [ownMachinePath, settingsPath, modePath]) {
        expect((await readRoute(restricted.token, path)).statusCode).toBe(401);
      }
      return;
    }

    const read = async (token: string) => (await app.inject({ method: 'GET', url: `/v1/machines/${machineId}`, headers: { authorization: `Bearer ${token}`,
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), [MACHINE_ACCESS_CLASS_READ_HEADER_V1]: '1' } })).json().machine;
    const row = await read(ownToken);
    // The member's devices recognize its keys, so they can start Sessions there.
    expect(readOwnMachineRecipientV1({ homeId, accountId, contentRoot, machine: { ...row,
      installationXWingPublicKey: row.installationXWingPublicKey ?? guest.facts.installationXWingPk } })).toMatchObject({ machineId });

    // The full sign-in fails to register: the computer keeps working with the one it has.
    const homeAdapter = axios.defaults.adapter;
    if (typeof homeAdapter !== 'function') throw new Error('Expected the Home adapter');
    const full = { accountCredentials: { token: ownToken, encryption: rotated } };
    axios.defaults.adapter = async config => {
      if (config.method === 'post' && String(config.url).endsWith('/v1/machines')) {
        throw new AxiosError('Refused', undefined, config, undefined, { data: { error: 'refused' }, status: 409, statusText: '', headers: {}, config });
      }
      return await homeAdapter(config);
    };
    await expect(enrollGuest(full)).rejects.toThrow();
    axios.defaults.adapter = homeAdapter;
    expect((await stored())?.token).toBe(restricted.token);
    expect((await readRestrictedMachineStartup({ credentials: restricted, scope, machineId })).dataKey).toHaveLength(32);

    // Stopped right after the new answer changed the signed keys, before anything was registered.
    const signedKeys = guestRegistration.installationBindingByMachineId?.[machineId];
    const registrationFile = resolveMachineRegistrationPath(configuration.serversDir, configuration.activeServerId);
    const stopping = new AbortController();
    Object.defineProperty(stopping.signal, 'aborted', { get: () => {
      const written = JSON.parse(readFileSync(registrationFile, 'utf8'));
      return written.machineId === machineId
        && JSON.stringify(written.installationBindingByMachineId?.[machineId]) !== JSON.stringify(signedKeys);
    } });
    stopping.signal.throwIfAborted = () => { if (stopping.signal.aborted) throw Object.assign(new Error('Stopped'), { code: 'AUTH_ENROLL_REMOTE_CANCELLED' }); };
    await expect(enrollGuest(full, stopping.signal)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_CANCELLED' });
    expect(guestRegistration.installationBindingByMachineId?.[machineId]).toEqual(signedKeys);
    expect((await readRestrictedMachineStartup({ credentials: restricted, scope, machineId })).dataKey).toHaveLength(32);

    expect(await enrollGuest(full)).toMatchObject({ success: true, machineId, encryptionType: 'dataKey' });
    expect((await stored())?.encryption).toMatchObject({ type: 'rotatedContent' });
    expect(await read((await stored())!.token)).toMatchObject({ id: machineId, accessClass: 'full' });
    expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).enrolledMachineId).toBe(machineId);
    expect(await db.machine.count({ where: { accountId } })).toBe(2);
  });
});
