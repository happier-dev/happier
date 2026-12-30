import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readMachineProvisionerActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginAvailabilityIntentReadActionOutputV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { replacePluginAccountAvailabilityProjection, retirePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { standardCleanup } from '@/dev/testkit';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/machine-vercel/src/manifest';

import { PLUGIN as AGENT37_PLUGIN } from '../../../../../../packages/plugins/machine-agent37/src/manifest';
import { createHistoricalAgent37Machine, fakeAgent37PackageAssetArchive } from '../../../../../../packages/plugins/machine-agent37/src/machine/retainedProvisioner.testkit';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installApprovalCommonModuleMocks();
const { executeManagedMachineNativeAction } = await import('./managedMachineOrigination');
afterEach(standardCleanup);

it.each([
    { actionId: 'machines.managed.inspect', mode: 'plain', pendingPower: false },
    { actionId: 'machines.managed.inspect', mode: 'plain', pendingPower: false, removedProvider: 'confirmed-absent' },
    { actionId: 'machines.managed.inspect', mode: 'plain', pendingPower: false, removedProvider: 'bound' },
    { actionId: 'machines.managed.inspect', mode: 'e2ee', pendingPower: false },
    { actionId: 'machines.managed.inspect', mode: 'plain', pendingPower: true },
    { actionId: 'machines.managed.inspect', mode: 'e2ee', pendingPower: true },
    { actionId: 'machines.managed.bootstrap.retry', mode: 'plain', pendingPower: false },
    { actionId: 'machines.managed.bootstrap.retry', mode: 'e2ee', pendingPower: false },
    { actionId: 'machines.managed.bootstrap.retry', mode: 'plain', pendingPower: false, retainedGuest: true },
    { actionId: 'machines.managed.bootstrap.retry', mode: 'plain', pendingPower: false, retainedGuest: true, pressedInUpdates: true },
    { actionId: 'machines.managed.bootstrap.retry', mode: 'plain', pendingPower: false, retainedGuest: true, historicalAgent37: true },
] as const)(
    'resumes $mode Account $actionId against Home retained identity with no allocation or Machine operation (pending power: $pendingPower, retained guest: $retainedGuest, November Agent37: $historicalAgent37, removed provider: $removedProvider)', async scenario => {
    const { actionId, mode, pendingPower } = scenario;
    const retainedGuest = 'retainedGuest' in scenario;
    const removedProvider = 'removedProvider' in scenario ? scenario.removedProvider : undefined;
    const { Modal } = await import('@/modal');
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    onTestFinished(() => confirm.mockRestore());
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'recovery-owner';
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const credentials = mode === 'plain' ? { token }
        : { token, secret: encodeBase64(new Uint8Array(32).fill(19), 'base64url') };
    const serverUrl = 'https://account-recovery.example.test';
    const homeId = 'srv_account_recovery';
    const serverId = await homes.addHome({ name: 'Recovery', serverUrl, accountId, credentials,
        serverIdentityId: homeId, accountEncryptionMode: mode, credentialResourcesEnabled: true });
    await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId: homeId,
        canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, source: 'manual' });
    const homeFeatures = createRootLayoutFeaturesResponse({
        features: { encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId: homeId } },
    });
    homes.answer(serverId, '/v1/features', { body: homeFeatures });
    // Pairing asks the signed-in route whether this Home still admits a Plain machine.
    homes.answer(serverId, '/v1/features/authenticated', { body: homeFeatures });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    const historical = 'historicalAgent37' in scenario ? createHistoricalAgent37Machine(homeId, accountId) : undefined;
    const manifest = PluginPortableReleaseManifestV1Schema.parse(historical ? AGENT37_PLUGIN.manifest : PLUGIN_MANIFEST);
    const [provisioner] = manifest.contributes.machineProvisioners;
    if (!provisioner) throw new Error('Missing selected provisioner fixture');
    const provider = { pluginId: manifest.id, localId: provisioner.id };
    const selectedAccount = { service: { pluginId: provider.pluginId, localId: 'vercel-account' }, accountId: 'selected' };
    const launch = historical?.launch ?? { provider, schemaVersion: 1, name: 'Retained', choices: {}, credentials: [{
        purpose: { consumer: provider, purpose: 'cloud-api' }, account: selectedAccount,
    }] };
    let machine = ManagedMachineV1Schema.parse({ id: historical?.id ?? 'retained', homeId, custodianAccountId: accountId,
        enrollmentAccountId: accountId, enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, launch,
        allocation: removedProvider ?? 'bound', creationState: 'active', desired: pendingPower ? 'stop' : 'start', desiredWhen: 'now', intentRevision: 2,
        ...(retainedGuest ? { enrolledMachineId: 'joined', bootstrapInstalled: true } : {}),
        ...(pendingPower ? { submittedNativeEffect: { intent: 'stop', requestId: 'original-power', intentRevision: 1 } } : {}),
        ...(removedProvider === 'confirmed-absent' ? {} : {
            resource: historical?.resource ?? { contributionRef: provider, schemaVersion: 1, value: { id: 'same-native' } },
        }),
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        ...(removedProvider ? {} : { reviewedFacts: historical?.reviewedFacts ?? {
            launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
            retentionCapabilities: provisioner.retention, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } }),
    });
    onTestFinished(installBundledPluginUiDeclarationsForTests([{ pluginId: manifest.id, pluginVersion: manifest.version,
        packageName: '@fixture/compute', displayName: 'Cloud', normalizedManifest: manifest,
        hasMachineProvisioners: true, entriesById: projectPluginPortableUiDeclarationsV1(manifest, []) }]));
    const paths: string[] = [];
    let approvals = 0;
    const connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            paths.push(path);
            if (path.endsWith('/actions/get')) return Response.json(removedProvider ? machine : { ...machine,
                resource: { ...machine.resource, value: { id: 'stale-public' } } });
            if (path.endsWith('/controller/context')) {
                expect(await new Response(init?.body).json()).toEqual({ homeId, managedId: machine.id, expectedIntentRevision: 2 });
                return Response.json({ machine, requestId: 'retained-creation' });
            }
            if (path.endsWith('/controller/report')) {
                const body = await new Response(init?.body).json();
                expect(body).toMatchObject({ requestId: 'retained-creation', result: { kind: 'bound', resource: machine.resource } });
                machine = ManagedMachineV1Schema.parse({ ...machine, observation: body.observation });
                return Response.json({ machine });
            }
            if (path.endsWith('/controller/report-intent')) {
                const body = await new Response(init?.body).json();
                expect(pendingPower).toBe(true);
                expect(body).toMatchObject({ requestId: 'original-power', expectedIntentRevision: 1,
                    result: { kind: 'unknown' }, observation: { availability: 'present', power: 'stopped' } });
                const { submittedNativeEffect: _settled, ...current } = machine;
                machine = ManagedMachineV1Schema.parse({ ...current, observation: body.observation });
                return Response.json({ machine });
            }
            if (path.endsWith('/controller/current') || path.endsWith('/controller/enrollment-context')) {
                expect(await new Response(init?.body).json()).toMatchObject({ requestId: 'retained-creation' });
                return Response.json({ machine });
            }
            if (path === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
            if (path === '/v1/auth/response') {
                approvals++;
                machine = ManagedMachineV1Schema.parse({ ...machine, enrolledMachineId: 'joined' });
                return Response.json({ success: true });
            }
            return homes.request(url, init);
        } });
    onTestFinished(() => connection.dispose());
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: historical ? [{ pluginId: manifest.id,
            response: PluginAvailabilityIntentReadActionOutputV1Schema.parse({
                availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'enabled',
                    writableCollections: [], revision: 'agent37-intent' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: fakeAgent37PackageAssetArchive(manifest) },
                uiArtifacts: [], packageAssets: [],
            }) }] : [], materializations: [], snapshots: [] } });
    if (removedProvider) retirePluginAccountAvailabilityProjection([provider.pluginId]);
    const input = { homeId, managedId: machine.id,
        ...(actionId === 'machines.managed.bootstrap.retry' ? { expectedIntentRevision: 2 } : {}) };
    const base: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionRequestId: 'new-recovery-review',
        runtimeAccountId: accountId };
    const roles: string[] = [];
    let running = retainedGuest;
    let installed = 0;
    // Native role execution and Home HTTP are external effect boundaries. The
    // reviewed child port, reconciliation, bootstrap and pairing recipe stay real.
    const context: ActionExecutorContext = { ...base, hostReviewedChild: createHostReviewedChildPortV1({ actionId, input, context: base,
        ...(actionId === 'machines.managed.inspect' ? {} : { reviewAdmitted: true as const }),
        plan: { children: readMachineProvisionerActionRolesV1(provisioner).map(({ action, role }) => ({
            action: { pluginId: provider.pluginId, localId: action }, role })) },
        execute: async body => {
            if (!body || typeof body !== 'object' || !('action' in body) || !('input' in body)) throw new Error('Expected native role');
            const action = body.action;
            if (!action || typeof action !== 'object' || !('localId' in action)) throw new Error('Expected native identity');
            const role = readMachineProvisionerActionRolesV1(provisioner).find(candidate => candidate.action === action.localId)?.role;
            if (!role) throw new Error('Expected declared role');
            roles.push(role);
            if (role === 'inspect') {
                expect(body.input).toMatchObject({ resource: machine.resource!.value });
                return { ok: true, result: { observedAt: 2, availability: 'present', power: pendingPower ? 'stopped' : 'running', storage: 'retained' } };
            }
            if (role === 'bootstrap') {
                expect(body.input).toMatchObject({ resource: machine.resource!.value });
                return { ok: true, result: { kind: 'native',
                    ...(retainedGuest ? { guestHome: { homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier', daemonStartup: 'native-process' } } : {}),
                    transport: { contributionRef: provider, schemaVersion: 1 } } };
            }
            if (role !== 'exec' || !body.input || typeof body.input !== 'object' || !('argv' in body.input)
                || !Array.isArray(body.input.argv) || typeof body.input.argv[2] !== 'string') {
                throw new Error(`Unexpected native role ${role}`);
            }
            expect(body.input.argv.slice(0, 2)).toEqual(['sh', '-c']);
            if ('processConfig' in body.input) {
                running = true;
                return { ok: true, result: { kind: 'process-configured' } };
            }
            const command = body.input.argv[2];
            let stdout: string;
            if (command.includes('uname -s;')) stdout = 'Linux\nx86_64\n/home/guest\n';
            else if (command.includes("'auth' 'request'")) stdout = JSON.stringify({
                kind: 'remote_home_enrollment_pairing_request', protocolVersion: 1, homeServerIdentityId: homeId,
                publicKey: encodeBase64(new Uint8Array(32).fill(1)), supportsTokenOnly: true, pairingRequirement: 'v3', remoteProfileId: 'guest-home',
                pairing: { secretB64Url: encodeBase64(new Uint8Array(32).fill(23), 'base64url'), createdAtMs: Date.now(), expiresAtMs: Date.now() + 60000 } });
            else if (command.includes("'auth' 'wait'")) stdout = JSON.stringify({ kind: 'remote_home_enrollment_result',
                protocolVersion: 1, success: true, homeServerIdentityId: homeId, machineId: 'joined', encryptionType: mode === 'plain' ? 'tokenOnly' : 'dataKey',
                pairingAuthentication: 'v3', remoteProfileId: 'guest-home' });
            else {
                if (command.includes("'daemon' 'start'")) running = true;
                const status = { authenticated: true, credentialState: 'valid', machineRegistrationState: 'server-confirmed', machineId: 'joined',
                    services: [], service: { installed: false }, daemon: { running, healthy: running }, auth: { needsAuth: false, machineId: 'joined' },
                    server: { activeServerId: 'guest-home' } };
                stdout = JSON.stringify({ ...status, v: 1, ok: true, kind: 'auth_status', data: status });
            }
            return { ok: true, result: {
                stdoutBase64: encodeBase64(new TextEncoder().encode(stdout)), stderrBase64: '',
                stdoutTruncated: false, stderrTruncated: false,
                termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } },
            } };
        } }) };
    if ('pressedInUpdates' in scenario) {
        // Nothing here can reach the computer, so its installation fails.
        const { registerUpdatesActionOwner } = await import('@/updates/updatesActionRuntime');
        const { readMachineUpdateRuns } = await import('@/updates/machineUpdateRuns');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const review = vi.spyOn(await import('@/components/approvals/ActionConfirmationReview'), 'confirmActionReview').mockResolvedValue(true);
        onTestFinished(() => review.mockRestore());
        const scope = account.accountLifetime.scope;
        onTestFinished(registerUpdatesActionOwner(() => ({ scope, machineOnly: true, groups: [{ id: 'machine:joined', kind: 'machine',
            machineId: 'joined', machineName: 'Retained', online: true, lastSeenAt: null, managedMachineRef: { homeId, managedId: machine.id },
            items: [{ id: 'joined:happier-cli', subject: { kind: 'happier-cli' }, machineId: 'joined', title: 'Happier CLI', currentVersion: '0.3.0',
                latestVersion: null, state: 'unknown', progressPercent: null, step: null, managedBy: 'happier',
                action: { kind: 'run', verb: 'update' }, failure: null, skipped: false }] }] })));
        const pressed = await createFrontDoorActionExecute().confirmed('machines.cli.update', { target: { kind: 'machine', machineId: 'joined' } },
            { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
        // The person confirmed this update already.
        expect(review).not.toHaveBeenCalled();
        expect(pressed, JSON.stringify(pressed)).toMatchObject({ ok: false });
        expect(readMachineUpdateRuns(scope).get('joined:happier-cli')).toMatchObject({ status: 'failed' });
        return;
    }
    const result = await executeManagedMachineNativeAction({ account, actionId, input, context,
        installNativePayload: async () => { installed++; return { binaryPath: '/guest/happier', installedVersion: '1.0.0' }; } });
    if (removedProvider) {
        expect(result).toMatchObject(removedProvider === 'confirmed-absent'
            ? { ok: true, result: { machine: { id: machine.id, allocation: 'confirmed-absent' } } }
            : { ok: false, errorCode: 'provider_unavailable' });
        expect(roles).toEqual([]);
        expect(paths.filter(path => path.includes('/controller/')).map(path => path.split('/').at(-1))).toEqual(['context']);
        return;
    }
    expect(result, JSON.stringify(result)).toMatchObject(actionId === 'machines.managed.inspect'
        ? { ok: true, result: { machine: { id: machine.id, observation: { power: pendingPower ? 'stopped' : 'running' } } } }
        : { ok: true, result: { managedId: machine.id } });
    if (actionId === 'machines.managed.inspect') {
        if (pendingPower) {
            const observed = ManagedMachineActionOutputSchemasV1['machines.managed.inspect'].parse(result.ok ? result.result : null);
            expect(observed.machine.submittedNativeEffect).toBeUndefined();
        }
        expect(roles).toEqual(['inspect']);
        expect(approvals).toBe(0);
    }
    else { expect(roles).toContain('bootstrap'); expect(machine.enrolledMachineId).toBe('joined'); expect(approvals).toBe(retainedGuest ? 0 : 1); }
    if (retainedGuest) expect(installed).toBe(1);
    expect(roles).not.toContain('acquire');
    expect(paths.some(path => /admit|submit|operations|execution-authorization/.test(path))).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
});
