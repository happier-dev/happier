import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import axios, { AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { sealTerminalProvisioningV3Payload, sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import tweetnacl from 'tweetnacl';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
// Collect the real CLI graph before individual test lifetimes; reload its
// environment-bound configuration per case after setting the isolated Home.
import './remoteTerminalEnrollment';

const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_managed_home', canonicalServerUrl: 'https://home.example.test', revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] };
const target = resolveHomeTargetFromDescriptor({ descriptor, authority: 'trusted_enrollment' });
const correlation = { homeId: descriptor.homeServerIdentityId, managedId: 'managed-1', requestId: 'request-1', expectedIntentRevision: 1, controller: { machineId: 'controller', installationId: 'installation' }, resource: { contributionRef: { pluginId: 'test.provisioner', localId: 'vm' }, schemaVersion: 1, value: { nativeId: 'retained-1' } } };
const deploymentAppCorrelation = { source: 'deploymentApp' as const, homeId: descriptor.homeServerIdentityId,
  environmentId: 'environment-collector', deploymentId: 'deployment-collector', actionOperationId: 'operation-collector',
  controller: { machineId: 'controller', installationId: 'installation' } };
const deploymentAppBinding = { serviceName: 'private-collector-service', port: 4318 };

describe('managed remote terminal enrollment', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
  afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

  it.each([{ source: 'managed', enrollment: correlation }, { source: 'deploymentApp', enrollment: deploymentAppCorrelation }])('rejects a different admitted Home before any $source authentication request', async ({ enrollment }) => {
    const fetchBoundary = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchBoundary);
    const post = vi.spyOn(axios, 'post');
    const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
    await expect(runRemoteTerminalEnrollment({ target, managedEnrollment: { ...enrollment, homeId: 'srv_other_home' }, timeoutMs: 5_000, onPairingRequest: () => undefined })).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
    expect(fetchBoundary).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    { matches: true, run: true, hosted: false },
    { matches: true, run: false, hosted: false },
    { matches: false, run: true, hosted: false },
    { matches: false, run: false, hosted: false },
    { matches: true, run: false, hosted: true },
    { matches: true, run: false, hosted: false, sealed: true },
    { matches: true, run: false, hosted: false, sealed: true, plain: true },
    { matches: false, run: false, hosted: true },
    { matches: false, run: false, hosted: false, foreignApprover: true },
  ])('admits a Restricted bootstrap only for its installed guest (matches=$matches, run=$run, hosted=$hosted, foreignApprover=$foreignApprover, sealed=$sealed, plain=$plain)', async ({ matches, run, hosted, foreignApprover, sealed, plain }) => {
    await withTempDir('happier-restricted-enrollment-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: descriptor.canonicalServerUrl, HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
      const { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
      const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const { signMachineInstallationBindingV1, signMachineInstallationBindingV2, signMachineInstallationBindingV3 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
      const { automationRunGrantXWingContextV1 } = await import('@happier-dev/protocol/automations/automationApiV3');
      const { attestTeamControllerArmingKeyV1, readTeamControllerArmingSigningSeedV1,
        signHostedRestrictedRunGrantOriginV2, signRestrictedArmingDelegationV1, sealMachineSecretGrantBoxV1,
      } = await import('@happier-dev/protocol/deployments/machineSecretGrantV1');
      const secret = randomBytes(32);
      const key = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
      const accountMlDsa65Pk = key(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)));
      const recipient = await createXWingDraft11Recipient(randomBytes(32));
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const { readInstallationXWingPublicKey } = await import('@/daemon/identity/readInstallationXWingPublicKey');
      const local = await readOrCreateInstallationIdentity();
      const installation = { installationId: local.installationId, installationMlDsa65Pk: readInstallationMlDsa65PublicKey(local),
        installationXWingPk: matches || foreignApprover ? await readInstallationXWingPublicKey(local) : key(recipient.publicKey) };
      recipient.secretKey.fill(0);
      const { deriveManagedRestrictedMachineIdV1 } = await import('@happier-dev/protocol/machines/enrollmentV1');
      const plainMachineId = deriveManagedRestrictedMachineIdV1({ homeId: correlation.homeId, accountId: 'account',
        managedId: correlation.managedId, installationId: installation.installationId });
      const payload = { homeId: correlation.homeId, accountId: 'account', machineId: plain ? plainMachineId : 'machine', ...installation };
      // The paired computer that Home names as controller signs for the Restricted computer it creates.
      const approverKeys = installationKeyPairFixture();
      const approver = await signMachineInstallationBindingV1({ payload: { v: 1, ...payload, ...correlation.controller,
        ...(foreignApprover ? { machineId: 'another-computer' } : {}), installationMlDsa65Pk: key(approverKeys.publicKey) }, accountMlDsa65Pk, recoverySecret: secret, randomBytes });
      if (!approver) throw new Error('Expected the approving computer');
      const { installationMlDsa65Pk: _ed25519, installationXWingPk: _xWing, ...base } = payload;
      const scope = { ...base, managedId: correlation.managedId, runId: correlation.requestId, automationRunId: correlation.requestId,
        automationId: 'workflow', templateVersion: 1, armingGrantId: randomUUID() };
      const grantScope = { ...scope, ...installation };
      let restrictedRunGrant;
      let installationBinding: ReturnType<typeof signMachineInstallationBindingV3> | Awaited<ReturnType<typeof signMachineInstallationBindingV2>>
        = signMachineInstallationBindingV3({ payload: { v: 1, ...payload }, approver, approverInstallationSecretKey: approverKeys.secretKey, signMessage: signCliMachineInstallationMessage });
      if (run || hosted) {
        const arming = { v: 1 as const, homeId: scope.homeId, accountId: scope.accountId, automationId: scope.automationId,
          templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId, presetId: 'preset', resources: [],
          capability: 'restrictedEnrollmentAndFirstRun' as const };
        const controller = hosted ? null : installationKeyPairFixture();
        const attestation = controller ? await attestTeamControllerArmingKeyV1({
          scope: { ...arming, delegate: { kind: 'teamController', accountId: scope.accountId, ...correlation.controller } },
          installationSecretKey: controller.secretKey, contentRoot: deriveAccountContentRootV2(secret),
        }) : null;
        const homeSigningSeed = hosted ? randomBytes(32) : null;
        const delegationScope = attestation?.scope ?? (homeSigningSeed ? { ...arming, delegate: {
          kind: 'home' as const, keyId: scope.armingGrantId,
          mlDsa65Pk: key(await deriveAccountMlDsa65PublicKey(homeSigningSeed)),
        } } : null);
        if (!delegationScope) throw new Error('Expected the arming delegate');
        const delegation = await signRestrictedArmingDelegationV1({
          scope: delegationScope, accountMlDsa65Pk, recoverySecret: secret, randomBytes,
          ...(attestation ? { teamControllerProof: attestation.accountKeyProof } : {}),
        });
        if (!delegation) throw new Error('Expected the signed arming delegation');
        const delegateSigningSeed = homeSigningSeed ?? (controller ? await readTeamControllerArmingSigningSeedV1({
          delegation, installationId: correlation.controller.installationId, installationSecretKey: controller.secretKey,
        }) : null);
        controller?.secretKey.fill(0);
        if (!delegateSigningSeed) throw new Error('Expected the arming delegate signing seed');
        const signer = { scope: grantScope, delegation, delegateSigningSeed, randomBytes };
        installationBinding = await signMachineInstallationBindingV2(signer);
        if (run) {
          const sealedContent = await sealMachineSecretGrantBoxV1({ plaintext: new Uint8Array([5]),
            recipientXWingPublicKey: Buffer.from(installation.installationXWingPk, 'base64url'),
            context: automationRunGrantXWingContextV1(grantScope), randomBytes });
          const originProof = await signHostedRestrictedRunGrantOriginV2({ ...signer, sealedContent });
          if (!originProof) throw new Error('Expected the signed Run grant');
          restrictedRunGrant = { v: 1 as const, ...scope, sealedContent, originProof };
        }
        delegateSigningSeed.fill(0);
      }
      const accountBinding = sealed ? await signMachineInstallationBindingV1({
        payload: { v: 1, ...payload }, accountMlDsa65Pk, recoverySecret: secret, randomBytes,
      }) : null;
      const otherSigner = sealed ? randomBytes(32) : null;
      const otherSigningKey = otherSigner ? key(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(otherSigner))) : null;
      const otherAccountBinding = otherSigner && otherSigningKey ? await signMachineInstallationBindingV1({
        payload: { v: 1, ...payload }, accountMlDsa65Pk: otherSigningKey, recoverySecret: otherSigner, randomBytes,
      }) : null;
      otherSigner?.fill(0);
      secret.fill(0);
      if (!installationBinding) throw new Error('Expected a signed installation binding');
      const token = `header.${key(Buffer.from(JSON.stringify({ sub: payload.accountId, sid: 'managed-sign-in',
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' }, restrictedMachine: { v: 1,
          homeId: payload.homeId, machineId: payload.machineId, installationId: payload.installationId,
          managedEnrollment: { managedId: correlation.managedId, requestId: correlation.requestId },
        } })))}.signature`;
      const { default: transport } = await import('axios');
      const { controller: _controller, resource: _resource, ...hostedCorrelation } = correlation;
      const managedEnrollment = hosted || sealed ? hostedCorrelation : correlation;
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      vi.spyOn(transport, 'get').mockImplementation(async (url, options) => {
        expect(String(url)).toBe(`${descriptor.canonicalServerUrl}/v1/machines/${payload.machineId}`);
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        return httpResult({ machine: { id: payload.machineId, accessClass: 'restricted', installationId: local.installationId,
          installationPublicKey: Buffer.from(local.publicKey, 'base64url').toString('base64'), installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(local), metadata: 'encrypted', metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0, storageMode: plain ? 'plain' : 'e2ee' } });
      });
      const { configuration } = await import('@/configuration');
      const readRecordedKeys = async (): Promise<string | null> =>
        await readFile(join(configuration.activeServerDir, 'installed-machine-keys.json'), 'utf8').catch(() => null);
      let sent: Readonly<{ recordedKeys: string | null; machineKeyEnvelope?: string }> | undefined;
      const post = vi.spyOn(transport, 'post').mockImplementation(async (url, body: unknown, options) => {
        if (!String(url).endsWith('/v1/machines')) throw new Error('Ordinary pairing opened');
        sent = { recordedKeys: await readRecordedKeys(),
          machineKeyEnvelope: (body as { installationDataEncryptionKey?: string }).installationDataEncryptionKey };
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (plain) expect(body).toMatchObject({ id: payload.machineId, installationId: local.installationId, managedEnrollment,
          installationProof: expect.anything() });
        else if (hosted) expect(body).toEqual({ id: payload.machineId, installationId: local.installationId, managedEnrollment,
          installationBinding, installationProof: expect.anything() });
        else expect(body).toMatchObject({ id: payload.machineId, managedEnrollment, installationBinding: accountBinding ?? installationBinding,
          dataEncryptionKey: expect.any(String), installationDataEncryptionKey: expect.any(String) });
        return httpResult({ machine: { id: payload.machineId } });
      });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } } }), { status: 200 })));
      const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
      const { readManagedEnrollmentInputFromStdin } = await import('@/cli/commands/auth/enrollRemote');
      const legacyRegistration = hosted ? { kind: 'hosted' as const, token, installationBinding } : {
        token, managedId: correlation.managedId, installationId: installation.installationId,
        installationBinding, accountMlDsa65Pk, accountXWingPk: key(recipient.publicKey),
        ...(run ? { restrictedRunGrant } : { kind: 'machine' }) };
      const renterTrust = { accountMlDsa65Pk, accountXWingPk: key(recipient.publicKey) };
      const rentalBroker = { brokerId: 'broker', receiptPublicKey: accountMlDsa65Pk };
      const enrollFromStdin = async (bootstrapRegistration: unknown) => {
        const input = await readManagedEnrollmentInputFromStdin(Readable.from([JSON.stringify({
          homeTarget: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
          managedEnrollment, bootstrapRegistration,
        })]));
        return await runRemoteTerminalEnrollment({ ...input, target, timeoutMs: 5_000,
          onPairingRequest: () => { throw new Error('Ordinary pairing opened'); },
        });
      };
      const enroll = async () => {
        if (!sealed) return await enrollFromStdin(legacyRegistration);
        if (!accountBinding) throw new Error('Expected the Account-signed installation binding');
        const { sealBrokerComputerSignIn } = await import('@happier-dev/protocol/machines/enrollmentV1');
        const expiresAt = Date.now() + 60_000;
        const receipt = { v: 1 as const, homeId: correlation.homeId, managedId: correlation.managedId, operationId: correlation.requestId,
          brokerId: 'broker', entryDigest: 'entry-digest', retention: { kind: 'run' as const, endsAt: expiresAt }, size: 'standard' as const, installation };
        if (plain) {
          const registration = { kind: 'hosted-plain' as const, token, managedId: correlation.managedId,
            machineId: payload.machineId, installationId: installation.installationId, installationMlDsa65Pk: readInstallationMlDsa65PublicKey(local) };
          const outer = await sealBrokerComputerSignIn({ receipt, registration, expiresAt, randomBytes });
          if (!outer) throw new Error('Expected the sealed Plain registration');
          await expect(enrollFromStdin({ ...outer, renterTrust })).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });

          const plainTrust = { kind: 'plain' };
          const foreignToken = `header.${key(Buffer.from(JSON.stringify({ sub: 'other-account', sid: 'managed-sign-in',
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
            restrictedMachine: { v: 1, homeId: payload.homeId, machineId: payload.machineId, installationId: payload.installationId,
              managedEnrollment: { managedId: correlation.managedId, requestId: correlation.requestId } },
          })))}.signature`;
          const unauthorized = await sealBrokerComputerSignIn({ receipt, registration: { ...registration, token: foreignToken }, expiresAt, randomBytes });
          if (!unauthorized) throw new Error('Expected the sealed wrong-Account sign-in');
          await expect(enrollFromStdin({ ...unauthorized, renterTrust: plainTrust })).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
          expect(fetch).not.toHaveBeenCalled();
          expect(post).not.toHaveBeenCalled();
          return await enrollFromStdin({ ...outer, renterTrust: plainTrust, rentalBroker });
        }
        const registration = { kind: 'account-machine' as const, token, managedId: correlation.managedId,
          installationId: installation.installationId, installationBinding: accountBinding,
          accountMlDsa65Pk, accountXWingPk: key(recipient.publicKey) };
        const outer = await sealBrokerComputerSignIn({ receipt, registration, expiresAt, randomBytes });
        if (!outer) throw new Error('Expected the sealed registration');
        await expect(enrollFromStdin(registration)).rejects.toThrow();
        await expect(enrollFromStdin(outer)).rejects.toThrow();
        const enrollSealed = async (sealed: NonNullable<typeof outer>) => await enrollFromStdin({ ...sealed, renterTrust, rentalBroker });
        if (matches) {
          if (!otherAccountBinding || !otherSigningKey) throw new Error('Expected another valid Account signature');
          const otherEncryption = await createXWingDraft11Recipient(randomBytes(32));
          otherEncryption.secretKey.fill(0);
          for (const change of [
            { installationBinding: otherAccountBinding, accountMlDsa65Pk: otherSigningKey },
            { accountXWingPk: key(otherEncryption.publicKey) },
          ]) {
            const forged = await sealBrokerComputerSignIn({ receipt, registration: { ...registration, ...change }, expiresAt, randomBytes });
            if (!forged) throw new Error('Expected valid ciphertext for the confirmed installation');
            await expect(enrollSealed(forged)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
            expect(fetch).not.toHaveBeenCalled();
            expect(post).not.toHaveBeenCalled();
          }
        }
        await expect(enrollSealed({ ...outer, expiresAt: expiresAt + 1 })).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });

        const otherInstallation = { ...installation, installationId: 'foreign-installation', installationXWingPk: key(recipient.publicKey) };
        const foreign = await sealBrokerComputerSignIn({ receipt: { ...receipt, installation: otherInstallation },
          registration: { ...registration, installationId: otherInstallation.installationId,
            installationBinding: { ...accountBinding, ...otherInstallation } }, expiresAt, randomBytes });
        if (!foreign) throw new Error('Expected the sealed alternate installation');
        await expect(enrollSealed(foreign)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });

        // Anyone with the installation public key can seal valid ciphertext. The old verifier still checks the sign-in scope.
        const badToken = `header.${key(Buffer.from(JSON.stringify({ sub: payload.accountId, sid: 'managed-sign-in',
          provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
          restrictedMachine: { v: 1, homeId: payload.homeId, machineId: payload.machineId, installationId: payload.installationId,
            managedEnrollment: { managedId: correlation.managedId, requestId: 'another-operation' } },
        })))}.signature`;
        const unauthorized = await sealBrokerComputerSignIn({ receipt, registration: { ...registration, token: badToken }, expiresAt, randomBytes });
        if (!unauthorized) throw new Error('Expected the sealed unauthorized sign-in');
        await expect(enrollSealed(unauthorized)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
        expect(post).not.toHaveBeenCalled();
        expect((await readdir(homeDir, { recursive: true })).filter(path => path.endsWith('access.key'))).toEqual([]);

        return await enrollSealed(outer);
      };
      if (!matches) {
        await expect(enroll()).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
        expect(post).not.toHaveBeenCalled();
        expect((await readdir(homeDir, { recursive: true })).filter(path => path.endsWith('access.key'))).toEqual([]);
      } else {
        const result = await enroll();
        expect(result).toMatchObject({ success: true, machineId: payload.machineId, encryptionType: 'tokenOnly', pairingAuthentication: plain ? 'hostedPlain' : 'restrictedBootstrap' });
        const { readStoredCredentialsForServerId } = await import('@/persistence');
        expect(await readStoredCredentialsForServerId(result.remoteProfileId)).toMatchObject({ token, encryption: null });
        const { readInstalledRestrictedRunGrant, readMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        const installed = await readMachineRegistration(result.remoteProfileId);
        if (sealed) expect(installed.rentalBroker).toEqual({ ...rentalBroker, homeId: payload.homeId, machineId: payload.machineId,
          managedId: correlation.managedId, installationId: local.installationId });
        else expect(installed.rentalBroker).toBeUndefined();
        const expected = { ...scope, serverId: result.remoteProfileId };
        await expect(readInstalledRestrictedRunGrant(expected)).resolves.toEqual(run ? restrictedRunGrant : null);
        await expect(readInstalledRestrictedRunGrant({ ...expected, runId: 'other-run' })).resolves.toBeNull();
        const { readConfirmedRestrictedMachineInstallation } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
        const confirmedScope = { v: 1 as const, homeId: payload.homeId, machineId: payload.machineId,
          installationId: local.installationId, managedEnrollment: { managedId: correlation.managedId, requestId: correlation.requestId } };
        if (!plain) {
          await expect(readConfirmedRestrictedMachineInstallation({ scope: confirmedScope, token, serverId: result.remoteProfileId }))
            .resolves.toMatchObject({ accountId: payload.accountId, installation: { installationId: local.installationId } });
        }
        if (hosted || plain) {
          expect(await readRecordedKeys()).toBeNull();
        } else {
          // The key this computer made is on record before the Home sees it.
          expect(sent?.recordedKeys).not.toBeNull();
          const { openInstallationSealedDataKey } = await import('@/api/machine/openMachineInstallationDataKey');
          const encryptionKey = await openInstallationSealedDataKey({ envelope: sent?.machineKeyEnvelope, scope: { purpose: 'machine' },
            homeServerIdentityId: payload.homeId, accountId: payload.accountId, machineId: payload.machineId, installation: local });
          if (!encryptionKey) throw new Error('Expected the enrolled Machine key');
          const { createInstalledMachineKeyAdmission } = await import('@/api/machine/installedMachineKey');
          const row = { id: payload.machineId, encryptionMode: 'e2ee' as const, encryptionVariant: 'dataKey' as const, encryptionKey,
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
          await expect(createInstalledMachineKeyAdmission({ activeServerDir: configuration.activeServerDir,
            accountId: payload.accountId, machineId: payload.machineId, isOwnAccountKey: () => false,
            replaceKey: async () => { throw new Error('No replacement expected'); } }).admit(row)).resolves.toBe(row);
        }
      }
    });
  });

  it.each([true, false])("saves a plain Account's sign-in only on the installation Home enrolled (matches=%s)", async matches => {
    await withTempDir('happier-hosted-plain-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: descriptor.canonicalServerUrl, HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { default: transport } = await import('axios');
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const local = await readOrCreateInstallationIdentity();
      const signIn = (issue: string) => `header.${Buffer.from(JSON.stringify({ sub: 'plain-account', sid: 'cloud-sign-in', issue,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
      const token = signIn('first');
      const { controller: _controller, resource: _resource, ...managedEnrollment } = correlation;
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      let row: Record<string, unknown> | undefined;
      // Only Home HTTP is substituted; installation proof, Machine content and credential files stay real.
      vi.spyOn(transport, 'get').mockImplementation(async url => {
        const path = String(url);
        if (path.endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)) return httpResult(createAccountEncryptionCurrentnessFixture({
          mode: 'plain', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }));
        if (path.endsWith('/v1/account/encryption')) return httpResult({ mode: 'plain', updatedAt: 1 });
        if (path.includes('/v1/machines/') && row) return httpResult({ machine: row });
        throw new transport.AxiosError('Absent', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 404, statusText: 'Not Found', data: {}, headers: {}, config: { headers: new AxiosHeaders() } });
      });
      const post = vi.spyOn(transport, 'post').mockImplementation(async (url, body, options) => {
        if (!String(url).endsWith('/v1/machines')) throw new Error('Ordinary pairing opened');
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        expect(body).toMatchObject({ id: 'cloud-machine', installationId: local.installationId, managedEnrollment,
          installationProof: expect.anything() });
        row = { ...body as Record<string, unknown>, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain' };
        return httpResult({ machine: row });
      });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } } }), { status: 200 })));
      const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
      const { readManagedEnrollmentInputFromStdin } = await import('@/cli/commands/auth/enrollRemote');
      const enroll = async (bearer: string) => runRemoteTerminalEnrollment({
        ...await readManagedEnrollmentInputFromStdin(Readable.from([Buffer.from(JSON.stringify({
          homeTarget: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' }, managedEnrollment,
          bootstrapRegistration: { kind: 'hosted-plain', managedId: correlation.managedId, machineId: 'cloud-machine', token: bearer,
            installationId: matches ? local.installationId : 'another-installation', installationMlDsa65Pk: readInstallationMlDsa65PublicKey(local) },
        }))])), target, timeoutMs: 5_000, onPairingRequest: () => { throw new Error('Ordinary pairing opened'); },
      });
      if (!matches) {
        await expect(enroll(token)).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH' });
        expect(post).not.toHaveBeenCalled();
        expect((await readdir(homeDir, { recursive: true })).filter(path => path.endsWith('access.key'))).toEqual([]);
        return;
      }
      const result = await enroll(token);
      expect(result).toMatchObject({ success: true, machineId: 'cloud-machine', encryptionType: 'tokenOnly', pairingAuthentication: 'hostedPlain' });
      const { readStoredCredentialsForServerId } = await import('@/persistence');
      expect(await readStoredCredentialsForServerId(result.remoteProfileId)).toMatchObject({ token, encryption: null });
      // Home repeats the hand-over after its own crash: the guest keeps the sign-in it already uses.
      await expect(enroll(signIn('second'))).resolves.toEqual(result);
      expect(post).toHaveBeenCalledOnce();
      expect(await readStoredCredentialsForServerId(result.remoteProfileId)).toMatchObject({ token });
    });
  });

  it('identifies cancellation at the terminal-auth owner before starting any request', async () => {
    const controller = new AbortController();
    controller.abort();
    const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
    await expect(runRemoteTerminalEnrollment({ target, signal: controller.signal, timeoutMs: 5_000,
      onPairingRequest: () => undefined })).rejects.toMatchObject({ code: 'AUTH_ENROLL_REMOTE_CANCELLED' });
  });

  it.each([
    { mode: 'plain', refused: false, postClaimDescriptor: true, enrollment: correlation }, { mode: 'e2ee', refused: false, postClaimDescriptor: true, enrollment: correlation },
    { mode: 'plain', refused: true, postClaimDescriptor: true, enrollment: correlation }, { mode: 'e2ee', refused: true, postClaimDescriptor: true, enrollment: correlation },
    { mode: 'plain', refused: false, postClaimDescriptor: false, enrollment: correlation },
    { mode: 'plain', refused: false, postClaimDescriptor: true, enrollment: deploymentAppCorrelation },
    { mode: 'e2ee', refused: false, postClaimDescriptor: true, enrollment: deploymentAppCorrelation },
    { mode: 'plain', refused: false, postClaimDescriptor: true, enrollment: undefined },
    { mode: 'e2ee', refused: false, postClaimDescriptor: true, enrollment: undefined },
  ] as const)('persists the approved $mode credential in the selected Home (refused=$refused, descriptor=$postClaimDescriptor, managed=$enrollment)', async ({ mode, refused, postClaimDescriptor, enrollment }) => {
    await withTempDir('happier-requester-enrollment-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: descriptor.canonicalServerUrl, HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { default: transport } = await import('axios');
      const { configuration } = await import('@/configuration');
      const persistence = await import('@/persistence');
      const { readAccountIdFromToken } = await import('@/cloud/decodeJwtPayload');
      const fixtureToken = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub, session: 'terminal-enrollment' })).toString('base64url')}.signature`;
      const requesterToken = fixtureToken('requester-account');
      const custodianToken = fixtureToken('custodian-account');
      const profileOwner = await import('@/server/serverProfiles');
      const retainedDescriptor = { ...descriptor, canonicalServerUrl: 'https://old-home.example.test',
        endpoints: [{ kind: 'https' as const, url: 'https://old-home.example.test' }] };
      const retained = enrollment ? undefined : (await profileOwner.adoptServerProfileHomeConnectionDescriptor({
        descriptor: retainedDescriptor, suggestedName: 'custom', observation: 'exact',
      })).profile;
      const observedDescriptor = retained ? { ...descriptor, revision: 2 } : descriptor;
      const approvedToken = refused ? custodianToken : requesterToken;
      const requesterKey = new Uint8Array(randomBytes(32));
      const custodianKey = new Uint8Array(randomBytes(32));
      const issuedKey = refused ? custodianKey : requesterKey;
      const accountSecret = new Uint8Array(32).fill(91);
      const recipient = mode === 'e2ee' && enrollment && 'source' in enrollment
        ? await createArtifactOwnerRecipientFixture({ homeId: descriptor.homeServerIdentityId, accountId: 'requester-account', accountSecret }) : null;
      const contentRoot = recipient ? deriveAccountContentRootV2(accountSecret) : accountSecret;
      const initialAdminAccess = { version: 1, mode: 'ask', administratorUsername: 'operator' } as const;
      let response = '';
      let registrationAttempts = 0;
      let registeredRow: Record<string, unknown> | undefined;
      const expiresAt = Date.now() + 240_000;
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      const credentialFiles = async () => (await readdir(homeDir, { recursive: true })).filter(path => /(?:^|[\\/])access\.key$/u.test(path));
      // Only Home HTTP is substituted. V3 pairing, Machine registration/proof,
      // Account mode, encrypted Machine content and credential-file IO stay real.
      vi.spyOn(transport, 'get').mockImplementation(async url => {
        const path = String(url);
        if (path.endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)) return httpResult(createAccountEncryptionCurrentnessFixture({
          ...(recipient ? { mode, ...recipient, pqEnrollmentAvailable: true, accountScopedWriteV2At: null }
            : { mode, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }),
        }));
        if (path.endsWith('/v1/account/encryption')) return httpResult({ mode, updatedAt: 1 });
        if (path.includes('/v1/machines/') && registeredRow) return httpResult({ machine: registeredRow });
        if (path.includes('/v1/machines/')) throw new transport.AxiosError('Absent Machine', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 404, statusText: 'Not Found', data: {}, headers: {}, config: { headers: new AxiosHeaders() },
        });
        return httpResult({ status: 'authorized' });
      });
      vi.spyOn(transport, 'post').mockImplementation(async (url, body: unknown, options) => {
        const path = String(url);
        if (path.endsWith('/claim')) return httpResult({ state: 'authorized', serverIdentityId: descriptor.homeServerIdentityId,
          token: approvedToken, response });
        if (!path.endsWith('/v1/machines')) return httpResult({ state: 'requested', expiresAt });
        registrationAttempts++;
        if (enrollment) expect(await credentialFiles()).toEqual([]);
        expect(options?.headers?.Authorization).toBe(`Bearer ${approvedToken}`);
        if (!body || typeof body !== 'object') throw new Error('Expected registration body');
        const input = body as Record<string, unknown>;
        expect(input.managedEnrollment).toEqual(enrollment);
        expect(input).not.toHaveProperty('deploymentAppBinding');
        expect(input).not.toHaveProperty('serviceName');
        expect(input).not.toHaveProperty('port');
        if (enrollment) expect(JSON.stringify(input.managedEnrollment)).not.toContain(deploymentAppBinding.serviceName);
        if (recipient) {
          expect(input.contentPublicKey).toBeUndefined();
          expect(input.contentPublicKeyFingerprint).toBe(computeContentPublicKeyFingerprint(
            Buffer.from(recipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')));
          expect(openEncryptedDataKeyEnvelopeV1({ envelope: Buffer.from(String(input.dataEncryptionKey), 'base64'),
            purpose: 'machine', contentRoot })).toHaveLength(32);
        } else if (mode === 'plain') expect(input.contentPublicKey).toBeUndefined();
        else expect(input.contentPublicKey).toBe(Buffer.from(tweetnacl.box.keyPair.fromSecretKey(issuedKey).publicKey).toString('base64'));
        if (refused) throw new transport.AxiosError('Wrong enrollment Account', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 409, statusText: 'Conflict', data: { error: 'invalid-params', reason: 'resource_mismatch' }, headers: {},
          config: { headers: new AxiosHeaders() },
        });
        if (typeof input.metadata !== 'string') throw new Error('Expected published Machine metadata');
        if (mode === 'plain' && !enrollment) {
          expect(decodePlainMachineStoredContent(input.metadata)).toMatchObject({ adminAccess: initialAdminAccess });
        } else if (mode === 'plain' && enrollment) expect(decodePlainMachineStoredContent(input.metadata)).toMatchObject({ displayName: 'Managed design box' });
        else {
          expect(input.metadata).not.toContain('Managed design box');
          expect(JSON.stringify(input)).not.toContain(deploymentAppBinding.serviceName);
        }
        registeredRow = { ...input, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: mode };
        return httpResult({ machine: registeredRow });
      });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => new Response(JSON.stringify({ features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        ...(postClaimDescriptor && String(url).endsWith('/v1/features/authenticated') ? { homeConnectionDescriptor: observedDescriptor } : {}),
      }), { status: 200 })));
      const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
      const enrollmentInput = { target, managedEnrollment: enrollment, timeoutMs: 5_000,
        machineDisplayName: 'Managed design box',
        ...(enrollment && 'source' in enrollment ? { deploymentAppBinding } : {}),
        onPairingRequest(request: Parameters<Parameters<typeof runRemoteTerminalEnrollment>[0]['onPairingRequest']>[0]) {
          const context = { terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
            pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'), createdAtMs: request.pairing.createdAtMs,
            expiresAtMs: request.pairing.expiresAtMs, randomBytes: (length: number) => new Uint8Array(randomBytes(length)) };
          response = Buffer.from(mode === 'plain' ? sealTerminalProvisioningV3TokenOnlyPayload(context)
            : sealTerminalProvisioningV3Payload({ ...context, contentPrivateKey: issuedKey, contentRoot })).toString('base64');
        },
      };
      if (retained) {
        const { handleAuthEnrollRemote } = await import('@/cli/commands/auth/enrollRemote');
        const output: unknown[] = [];
        const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify({
          homeTarget: { kind: 'https_url', url: descriptor.canonicalServerUrl }, initialAdminAccess,
        }))]) as typeof process.stdin);
        try {
          await handleAuthEnrollRemote(['--json-lines', '--home-target-stdin'], undefined, {
            writeOutput: async value => {
              output.push(value);
              if (output.length === 1) {
                expect(value).toMatchObject({ kind: 'remote_home_enrollment_pairing_request' });
                enrollmentInput.onPairingRequest(value as Parameters<typeof enrollmentInput.onPairingRequest>[0]);
              }
            },
          });
        } finally {
          stdin.mockRestore();
        }
        await expect(profileOwner.adoptServerProfileHomeConnectionDescriptor({ descriptor: observedDescriptor,
          observation: 'exact', expectedProfileId: (await profileOwner.getActiveServerProfile()).id }))
          .resolves.toMatchObject({ outcome: 'unchanged' });
        expect(output.at(-1)).toMatchObject({ success: true, remoteProfileId: retained.id });
        const credentials = await persistence.readStoredCredentialsForServerId(retained.id);
        expect(credentials).toMatchObject({ token: requesterToken });
        if (mode === 'e2ee') {
          const { ApiClient } = await import('@/api/api');
          const api = await ApiClient.create(credentials!);
          expect((await api.getMachine(String(registeredRow!.id)))?.metadata?.adminAccess).toEqual(initialAdminAccess);
        }
        expect((await profileOwner.listServerProfiles()).map(profile => profile.id)).toEqual([retained.id]);
        return;
      }
      const completion = runRemoteTerminalEnrollment(enrollmentInput);
      if (!postClaimDescriptor) {
        await expect(completion).rejects.toMatchObject({ code: 'HOME_AUTHORITY_MISMATCH', authorityReason: 'descriptor' });
        // This non-retryable authority refusal settles after the first authenticated
        // observation; it must never re-poll or register/persist the credential.
        expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/v1/features/authenticated'))).toHaveLength(1);
        expect(await credentialFiles()).toEqual([]);
        expect(await persistence.readStoredCredentialsForServerId(configuration.activeServerId)).toBeNull();
      } else if (refused) {
        await expect(completion).rejects.toMatchObject({ response: { status: 409, data: { reason: 'resource_mismatch' } } });
        expect(await credentialFiles()).toEqual([]);
        expect(await persistence.readStoredCredentialsForServerId(configuration.activeServerId)).toBeNull();
      } else {
        expect(await completion).toMatchObject({ success: true, encryptionType: mode === 'plain' ? 'tokenOnly' : 'dataKey' });
        const credentials = await persistence.readStoredCredentialsForServerId(configuration.activeServerId);
        expect(credentials?.token).toBe(requesterToken);
        expect(readAccountIdFromToken(credentials!.token)).toBe('requester-account');
        expect(await credentialFiles()).toHaveLength(1);
        if (enrollment && 'source' in enrollment) {
          const { ApiClient } = await import('@/api/api');
          const api = await ApiClient.create(credentials!);
          expect((await api.getMachine(String(registeredRow!.id)))?.metadata?.deploymentApp).toEqual(deploymentAppBinding);
        }
        const raw = await readFile(configuration.privateKeyFile, 'utf8');
        expect(raw).not.toContain(custodianToken);
        expect(raw).not.toContain(Buffer.from(custodianKey).toString('base64'));
        if (mode === 'plain') expect(credentials?.encryption).toBeNull();
        else expect(credentials?.encryption).toEqual({ type: 'dataKey', machineKey: requesterKey,
          publicKey: tweetnacl.box.keyPair.fromSecretKey(requesterKey).publicKey, contentRoot });
      }
      expect(registrationAttempts).toBe(postClaimDescriptor ? 1 : 0);
    });
  });

  it('recovers a post-claim feature 503 within the relay lifetime, then preserves cancellation before bearer persistence', async () => {
    await withTempDir('happier-managed-enrollment-cancel-', async (homeDir) => {
      env.patch({ HAPPIER_HOME_DIR: homeDir });
      const controller = new AbortController();
      let response = '';
      const expiresAt = Date.now() + 240_000;
      let observedExpiry: number | undefined;
      let authenticatedObservations = 0;
      let claims = 0;
      // HTTP is the only mocked boundary: pairing, crypto, Home verification and credential IO stay real.
      const httpResult = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      vi.spyOn(axios, 'post').mockImplementation(async (url) => {
        if (String(url).endsWith('/claim')) {
          claims++;
          return httpResult({ state: 'authorized', serverIdentityId: descriptor.homeServerIdentityId, token: 'full-account-bearer', response });
        }
        return httpResult({ state: 'requested', expiresAt });
      });
      vi.spyOn(axios, 'get').mockResolvedValue(httpResult({ status: 'authorized' }));
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
        if (String(url).endsWith('/authenticated')) {
          authenticatedObservations++;
          if (authenticatedObservations === 1) return new Response('{}', { status: 503 });
          controller.abort();
        }
        return new Response(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } }, homeConnectionDescriptor: descriptor }), { status: 200 });
      }));
      const { runRemoteTerminalEnrollment } = await import('./remoteTerminalEnrollment');
      await expect(runRemoteTerminalEnrollment({ target, managedEnrollment: correlation, timeoutMs: 5_000, signal: controller.signal,
        onPairingRequest: (request) => {
          observedExpiry = request.pairing.expiresAtMs;
          response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
            terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
            pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'),
            createdAtMs: request.pairing.createdAtMs, expiresAtMs: request.pairing.expiresAtMs,
            randomBytes: (length) => new Uint8Array(randomBytes(length)),
          })).toString('base64');
        },
      })).rejects.toThrow(/cancel|abort/i);
      expect(observedExpiry).toBe(expiresAt);
      expect(authenticatedObservations).toBe(2);
      expect(claims).toBe(1);
      expect((await readdir(homeDir, { recursive: true })).some((path) => /(?:^|[\\/])access\.key$/u.test(path))).toBe(false);
    });
  });
});
