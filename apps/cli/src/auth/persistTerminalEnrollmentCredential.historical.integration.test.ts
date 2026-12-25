import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import predecessor from '@/api/machine/machineLegacyContent.predecessor.fixture.json';
import { CORE_MACHINE_ROLE_IDS_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
// Load this large real CLI graph during collection; each case reloads its
// environment-bound configuration after setting its isolated Home.
import './persistTerminalEnrollmentCredential';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
const token = (n: string) => {
  const provenance = { v: 1, kind: 'terminal', authority: 'account_automation' };
  const payload = Buffer.from(JSON.stringify({ sub: 'owner', n, tokenEpoch: 0, provenance })).toString('base64url');
  return `e30.${payload}.sig`;
};
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

it('stores a refresh credential with a newly paired token-only Machine before enrollment completes', async () => {
  await withTempDir('paired-refresh-custody-', async home => {
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://managed-home.test', HAPPIER_API_TOKEN: undefined });
    vi.resetModules();
    const initial = `e30.${Buffer.from(JSON.stringify({ sub: 'owner', sid: 'paired-signin',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.sig`;
    const renewed = `e30.${Buffer.from(JSON.stringify({ sub: 'owner', sid: 'paired-signin', exp: Math.floor(Date.now() / 1000) + 86400,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.sig`;
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname)
        .toBe('/v1/auth/refresh/bootstrap');
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${initial}` });
      return Response.json({ token: renewed, refreshCredential: 'hpr1.paired-signin.first' });
    }));
    const { persistTerminalEnrollmentCredential } = await import('./persistTerminalEnrollmentCredential');
    const { readStoredCredentials } = await import('@/persistence');
    const result = await persistTerminalEnrollmentCredential({ token: initial, opened: { type: 'tokenOnly', authenticated: true } });
    expect(result.credentials).toMatchObject({ token: renewed, refreshCredential: 'hpr1.paired-signin.first', encryption: null });
    expect(await readStoredCredentials()).toMatchObject({ token: renewed, refreshCredential: 'hpr1.paired-signin.first' });
  });
});

describe('managed enrollment historical custody', () => {
  it('durably restores a paired rotated Account with current C2 and the locator only', async () => {
    await withTempDir('rotated-terminal-custody-', async home => {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://managed-home.test', HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { default: nacl } = await import('tweetnacl');
      const { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
      const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
      const { sealTerminalProvisioningV3Response } = await import('@happier-dev/protocol/crypto/terminalProvisioningV2');
      const { resolveTerminalProvisioningMaterial } = await import('./terminalProvisioningMaterial');
      const { openTerminalProvisioningResponse } = await import('./terminalProvisioningResponse');
      const { persistTerminalEnrollmentCredential } = await import('./persistTerminalEnrollmentCredential');
      const { configuration } = await import('@/configuration');
      const { readStoredCredentialsForServerId } = await import('@/persistence');
      const secret = new Uint8Array(32).fill(17);
      const recoveryLocator = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(18)).publicKey;
      const contentRoot = deriveAccountContentRootV2(secret);
      const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
      const sender = { token: token('rotated'), encryption: { type: 'legacy' as const, secret, recoveryLocator } };
      const currentness = {
        mode: 'e2ee' as const, contentKeyFingerprint: 'legacy-fingerprint',
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator),
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey),
      };
      const material = await resolveTerminalProvisioningMaterial(sender, currentness);
      expect(material).toEqual({ type: 'rotatedContent', contentRoot, recoveryLocator });
      await expect(async () => await resolveTerminalProvisioningMaterial(sender, {
        ...currentness, rotatedContentKeyFingerprint: 'stale-recipient',
      })).rejects.toMatchObject({ code: 're_link_required' });

      const terminal = nacl.box.keyPair();
      const pairing = { secret: nacl.randomBytes(32), createdAtMs: 1, expiresAtMs: 10 };
      const payload = sealTerminalProvisioningV3Response({
        terminalEphemeralPublicKey: terminal.publicKey, pairingSecret: pairing.secret,
        createdAtMs: pairing.createdAtMs, expiresAtMs: pairing.expiresAtMs, randomBytes: nacl.randomBytes,
      }, material);
      const opened = openTerminalProvisioningResponse({
        payload, terminalSecretKey: terminal.secretKey, terminalPublicKey: terminal.publicKey,
        pairing, nowMs: 2,
      });
      expect(opened).toEqual({ type: 'rotatedContent', contentRoot, recoveryLocator, authenticated: true });
      if (opened.type !== 'rotatedContent') throw new Error('Authenticated rotated material was not returned');
      const { default: axios } = await import('axios');
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url !== 'https://managed-home.test/v1/account/encryption/currentness') throw new Error('Unexpected Home read');
        return { status: 200, data: { ...currentness, version: 1, updatedAt: 1 } };
      });
      const proofContext = { runtimeOrigin: 'https://managed-home.test' };
      await expect(persistTerminalEnrollmentCredential({ token: token('wrong-root'),
        opened: { ...opened, contentRoot: new Uint8Array(32).fill(42) }, ...proofContext }))
        .rejects.toMatchObject({ code: 're_link_required' });
      expect(await readStoredCredentialsForServerId(configuration.activeServerId)).toBeNull();
      await persistTerminalEnrollmentCredential({ token: token('paired'), opened, ...proofContext });
      const restored = await readStoredCredentialsForServerId(configuration.activeServerId);
      expect(restored?.encryption).toEqual({ type: 'rotatedContent', contentRoot, recoveryLocator });
      if (restored?.encryption?.type !== 'rotatedContent') throw new Error('Paired custody was not restored');
      const { createMachineDataEncryptionKeyV1 } = await import('@happier-dev/protocol/machines/machineStoredContent');
      const { openResourceDataKeyEnvelope } = await import('@/api/encryption/resourceDataKey');
      const machine = createMachineDataEncryptionKeyV1({ contentRoot: restored.encryption.contentRoot, randomBytes: nacl.randomBytes });
      const envelope = Buffer.from(machine.dataEncryptionKey!).toString('base64');
      await expect(openResourceDataKeyEnvelope({ credentials: restored, dataEncryptionKey: envelope, purpose: 'machine' }))
        .resolves.toEqual(machine.encryptionKey);
      await expect(openResourceDataKeyEnvelope({ credentials: restored, dataEncryptionKey: envelope, purpose: 'session' }))
        .resolves.toBeNull();
      const { createResourceDataKey } = await import('@/api/encryption/resourceDataKey');
      const { openSessionDataEncryptionKey } = await import('@/api/client/openSessionDataEncryptionKey');
      const session = await createResourceDataKey({ suite: 'self', purpose: 'session', credentials: restored, mode: 'e2ee' });
      if (session.mode !== 'e2ee') throw new Error('Current Session key was not created');
      expect(openSessionDataEncryptionKey({ credential: restored, encryptedDataEncryptionKeyBase64: session.dataEncryptionKey }))
        .toEqual(session.dataKey);
      await expect(createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials: restored, mode: 'e2ee' }))
        .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
      const stored = JSON.parse(await readFile(configuration.privateKeyFile, 'utf8'));
      expect(stored).toEqual({
        token: token('paired'),
        rotatedContent: {
          contentRoot: Buffer.from(contentRoot).toString('base64'),
          recoveryLocator: Buffer.from(recoveryLocator).toString('base64'),
        },
        encryptionOffAtMs: expect.any(Number),
      });
    });
  });
  it.each([false, true])('registers the Machine offered in pairing before activating guest roles (Home retained an explicit enable: %s)', async explicit => {
    await withTempDir('managed-enrollment-roles-', async home => {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://managed-home.test', HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { default: axios } = await import('axios');
      const persistence = await import('@/persistence');
      const { configuration } = await import('@/configuration');
      const { registerAndPersistTerminalEnrollmentCredential } = await import('./persistTerminalEnrollmentCredential');
      const { createDaemonMachineRolesRuntime } = await import('@/daemon/roles/machineRolesRuntime');
      const { createMachineRoleActivationRuntime } = await import('@/daemon/roles/machineRoleActivation');
      const { decodePlainMachineStoredContent, encodePlainMachineStoredContent } = await import('@happier-dev/protocol/machines/machineStoredContent');
      const managedEnrollment = { homeId: 'srv_managed_home', managedId: 'managed-child', expectedIntentRevision: 2,
        requestId: 'approved-create', controller: { machineId: 'physical-controller', installationId: 'host-installation' } };
      const { homeId, managedId, requestId } = managedEnrollment;
      const { buildTerminalInstallationBindingCandidate } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
      const { readMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const { machineId: pairingMachineId, installationId } = await buildTerminalInstallationBindingCandidate({
        pairingSecret: new Uint8Array(32).fill(17), terminalPublicKey: new Uint8Array(32).fill(18), homeServerIdentityId: homeId,
      });
      // The approving controller can admit a fresh guest without a stored Account binding.
      expect((await readMachineRegistration()).machineId).toBeUndefined();
      // The Home's persistent token generator writes managed enrollment as a top-level JWT claim.
      const pendingClaims = {
        sub: 'owner', tokenEpoch: 0, sid: 'managed-terminal-signin',
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
        managedEnrollment: { homeId, managedId, requestId, machineId: pairingMachineId, installationId },
      };
      const pendingCredential = `e30.${Buffer.from(JSON.stringify(pendingClaims)).toString('base64url')}.sig`;
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
      const initialMachineRoles = { active: CORE_MACHINE_ROLE_IDS_V1.filter(role => role !== 'broker') };
      const retainedRoles = { active: [...CORE_MACHINE_ROLE_IDS_V1] };
      let registeredMetadata: unknown;
      const preRegistrationReads: string[] = [];
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        preRegistrationReads.push(new URL(url).pathname);
        if (url.endsWith('/v1/account/encryption/currentness')) {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        }
        if (url.endsWith('/v1/account/encryption') || url.includes('/v1/machines/')) {
          throw new axios.AxiosError('Pending managed credential has no access to this route', 'ERR_BAD_REQUEST', undefined, undefined,
            { status: 403, statusText: 'Forbidden', data: { error: 'credential_scope_denied' }, headers: {},
              config: { headers: new axios.AxiosHeaders() } });
        }
        throw new Error('Unexpected Home read');
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
        if (!url.endsWith('/v1/machines') || !body || typeof body !== 'object' || !('metadata' in body)
          || typeof body.metadata !== 'string') throw new Error('Unexpected Home registration');
        registeredMetadata = decodePlainMachineStoredContent(body.metadata);
        expect(preRegistrationReads).toEqual(['/v1/account/encryption/currentness']);
        expect(body).toMatchObject({ id: pairingMachineId, installationId, managedEnrollment });
        expect(await persistence.readStoredCredentialsForServerId(configuration.activeServerId)).toBeNull();
        return { status: 200, data: { machine: { ...predecessor.rows[0]!.machine, ...body,
          ...(explicit ? { metadata: encodePlainMachineStoredContent({ ...registeredMetadata as object, rolesV1: retainedRoles }) } : {}),
          storageMode: 'plain', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 } } };
      });
      const params = { token: pendingCredential, opened: { type: 'tokenOnly' as const, authenticated: true as const }, pairingMachineId,
        runtimeOrigin: 'https://managed-home.test', initialMachineMetadata: { rolesV1: initialMachineRoles }, managedEnrollment,
        homeRetry: { deadlineMs: Date.now() + 5_000, pollIntervalMs: 1 }, assertCurrent() {} };
      const { machineId } = await registerAndPersistTerminalEnrollmentCredential(params);
      expect(await readMachineRegistration()).toMatchObject({ machineId: pairingMachineId, confirmedByServer: true });
      expect((await persistence.readStoredCredentialsForServerId(configuration.activeServerId))?.token).toBe(params.token);
      const roles = await createDaemonMachineRolesRuntime({ serverId: configuration.activeServerId, resolveMachineId: () => machineId, port: {
        read: async () => ({ status: 'unavailable' }), compareAndSwap: async () => ({ status: 'unavailable' }),
      } });
      const ingress: boolean[] = [];
      const activation = createMachineRoleActivationRuntime({ roles, contexts: { broker: {
        startApplication: async () => ({ close: async () => {} }),
        setIngressLive: async live => { ingress.push(live); },
      } } });
      try {
        // Startup can run without a readable Home snapshot. No controller-side
        // post-enrollment action has run when the registered guest starts.
        await activation.start();
        expect(ingress).toEqual(explicit ? [true] : []);
        expect([...roles.activeRoles()].sort()).toEqual([...(explicit ? retainedRoles : initialMachineRoles).active].sort());
        expect(registeredMetadata).toMatchObject({ rolesV1: initialMachineRoles });
      } finally { await activation.stop(); roles.stop(); }
    });
  });

  it.each([false, true])('prepares historical Machine material before admission, then persists only on success (denied=%s)', async denied => {
    await withTempDir('managed-enrollment-custody-', async home => {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://managed-home.test', HAPPIER_API_TOKEN: undefined });
      vi.resetModules();
      const { default: axios } = await import('axios');
      const persistence = await import('@/persistence');
      const { configuration } = await import('@/configuration');
      const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const fixture = predecessor.rows.find(row => row.credentialKind === 'dataKey');
      if (!fixture || !fixture.accountPublicKey) throw new Error('Missing captured predecessor data-key fixture');
      const encryption = { type: 'dataKey' as const, machineKey: new Uint8Array(Buffer.from(fixture.accountSecret, 'base64')),
        publicKey: new Uint8Array(Buffer.from(fixture.accountPublicKey, 'base64')) };
      const serverId = configuration.activeServerId;
      const oldToken = token('old');
      await persistence.writeStoredCredentialsForServerId(serverId, { token: oldToken, encryption });
      // The person already confirmed the conversion. A keyless enrollment alone cannot reclassify an active pin.
      await expect(persistence.writeAccountE2eeCustodyForServerId(serverId, oldToken, 'historical')).resolves.toBe(true);
      const originalCredentialBytes = await readFile(configuration.privateKeyFile, 'utf8');
      await updateMachineRegistration(registration => ({ ...registration,
        machineId: fixture.machine.id,
        accountId: 'owner',
        machineIdByAccountId: { owner: fixture.machine.id },
      }));
      const managedEnrollment = { homeId: 'srv_managed_home', managedId: 'managed-child', expectedIntentRevision: 2,
        requestId: 'approved-create', controller: { machineId: 'physical-controller', installationId: 'host-installation' },
        resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
          value: { containerId: 'native-child' }, devcontainerObservation: { nativeResourceId: 'native-child', user: 'developer',
            workspaceFolder: '/work/project', storage: { kind: 'child' as const, childPath: '/work/project' } } } };
      let row: Record<string, unknown> = { ...fixture.machine, storageMode: 'e2ee' };
      const writes: string[] = [];
      // Axios is the genuine Home transport boundary; registration, crypto,
      // identity, CAS preparation and credential files remain real.
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        expect(url.startsWith('https://managed-home.test/')).toBe(true);
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url.includes('/v1/machines/')) return { status: 200, data: { machine: row } };
        throw new Error('Unexpected Home read');
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
        expect(await persistence.readStoredCredentialsForServerId(configuration.activeServerId)).toMatchObject({ token: token('old'), encryption });
        if (!body || typeof body !== 'object') throw new Error('Missing Home request body');
        const input = body as Record<string, unknown>;
        if (url.endsWith('/content-key/transition')) {
          writes.push('transition');
          const next = input.next as Record<string, unknown>;
          expect(input.expected).toEqual({ dataEncryptionKey: fixture.machine.dataEncryptionKey, metadataVersion: 4, daemonStateVersion: 3 });
          row = { ...row, ...next, storageMode: 'plain', metadataVersion: 5, daemonStateVersion: 4 };
          return { status: 200, data: { kind: 'committed', machine: row } };
        }
        if (!url.endsWith('/v1/machines')) throw new Error('Unexpected Home write');
        writes.push('register');
        // Plain content has no active Account encryption pin, even when this
        // key-holding installation retains genuine predecessor custody.
        expect(input.contentPublicKeyFingerprint).toBeUndefined();
        expect(input.managedEnrollment).toEqual(managedEnrollment);
        expect(input.metadata).toBe(row.metadata);
        expect(input.dataEncryptionKey).toBe(row.dataEncryptionKey);
        if (denied) throw new axios.AxiosError('Managed enrollment was refused', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 403, statusText: 'Forbidden', data: { error: 'managed_enrollment_not_current' }, headers: {},
          config: { headers: new axios.AxiosHeaders() },
        });
        return { status: 200, data: { machine: row } };
      });
      const { registerAndPersistTerminalEnrollmentCredential } = await import('./persistTerminalEnrollmentCredential');
      const completion = registerAndPersistTerminalEnrollmentCredential({ token: token('new'), opened: { type: 'tokenOnly', authenticated: true },
        runtimeOrigin: 'https://managed-home.test', managedEnrollment,
        homeRetry: { deadlineMs: Date.now() + 5_000, pollIntervalMs: 1 }, assertCurrent() {} });
      if (denied) await expect(completion).rejects.toMatchObject({ isAxiosError: true, response: { status: 403, data: { error: 'managed_enrollment_not_current' } } });
      else await expect(completion).resolves.toMatchObject({ machineId: fixture.machine.id, encryptionType: 'tokenOnly' });
      expect(writes).toEqual(['transition', 'register']);
      if (denied) expect(await readFile(configuration.privateKeyFile, 'utf8')).toBe(originalCredentialBytes);
      const stored = await persistence.readStoredCredentialCustodyForServerId(serverId);
      expect(stored).toMatchObject({ token: token(denied ? 'old' : 'new'), encryption });
      expect(stored && persistence.readAccountE2eeCustody(stored)).toBe('historical');
    });
  });
});
