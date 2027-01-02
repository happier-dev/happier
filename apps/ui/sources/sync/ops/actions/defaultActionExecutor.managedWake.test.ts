import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readMachineProvisionerActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ActionsSettingsV1Schema, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { standardCleanup } from '@/dev/testkit';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import { storage } from '@/sync/domains/state/storage';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/machine-vercel/src/manifest';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { bindPresentUserActionConfirmation } from './presentUserConfirmation';
import { ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodeBase64 } from '@/encryption/base64';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { invalidateServerReachabilitySupervisor } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

installApprovalCommonModuleMocks();
afterEach(async () => { await standardCleanup(); });

it.each(['denied', 'transport', 'malformed', 'cancelled'] as const)(
    'keeps canonical control denial distinct from a failed power review read, read=%s', async read => {
    const homeId = `srv_power_read_${read}`;
    const cancellation = new AbortController();
    let admissions = 0;
    const nativeRequests: string[] = [];
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://power-read-${read}.test`,
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true }], route: request => {
        if (request.path === '/v1/machines/managed/actions/get') {
            if (read === 'denied') return Response.json({ code: 'permission_denied' }, { status: 403 });
            if (read === 'transport') throw new TypeError('Review transport unavailable');
            if (read === 'cancelled') {
                cancellation.abort();
                throw new DOMException('Review cancelled', 'AbortError');
            }
            return Response.json({ invalid: 'not a managed row' });
        }
        if (request.path.endsWith('/admit-control')) {
            admissions++;
            return Response.json({ code: 'managed_power_required' }, { status: 403 });
        }
        if (request.path.includes('/machines/managed/')) nativeRequests.push(request.path);
        return undefined;
    } });
    try {
        const state = storage.getState();
        state.applySettings({ ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) },
            (state.settingsVersion ?? 0) + 1);
        const input = { homeId, managedId: 'foreign-managed', expectedRevision: 4, when: 'now' as const, intent: 'stop' as const };
        const result = await createDefaultActionExecutor().execute('machines.managed.power.set', input,
            bindPresentUserActionConfirmation('machines.managed.power.set', input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: homes.homes.a!.id, serverIdentityId: homeId, runtimeAccountId: 'requester',
                actionRequestId: `power-read-${read}`, signal: cancellation.signal,
            }));
        expect(result).toMatchObject({ ok: false, errorCode: read === 'denied' ? 'managed_power_required'
            : read === 'transport' ? 'managed_request_failed' : read === 'cancelled' ? 'cancelled' : 'managed_response_invalid' });
        expect(admissions).toBe(read === 'denied' ? 1 : 0);
        expect(nativeRequests).toEqual([]);
    } finally { await homes.dispose(); }
});

it.each(['power', 'send'] as const)('reviews Account %s before native work, keeping accepted-input wake with Home', async mode => {
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const unrelated = PluginPortableReleaseManifestV1Schema.parse({ ...manifest, id: 'acme.unrelated-compute' });
    const loaded: string[] = [];
    onTestFinished(installBundledPluginUiDeclarationsForTests([manifest, unrelated].map(declaration => {
        const full = { pluginId: declaration.id, pluginVersion: declaration.version,
            packageName: `@happier-dev/plugins-${declaration.id}`, displayName: typeof declaration.displayName === 'string'
                ? declaration.displayName : declaration.displayName.fallback,
            normalizedManifest: declaration, hasMachineProvisioners: true,
            entriesById: projectPluginPortableUiDeclarationsV1(declaration, []) };
        // App asset suppliers are the boundary; discovery and exact selection remain real.
        return { ...full, normalizedManifest: undefined, presentationManifest: declaration,
            loadDeclaration: async () => { loaded.push(declaration.id); return full; } };
    })));
    const provisioner = manifest.contributes.machineProvisioners![0]!;
    const reconcile = readMachineProvisionerActionRolesV1(provisioner).find(({ role }) => role === 'reconcile')!;
    const bootstrapTransport = provisioner.bootstrapTransport;
    if (bootstrapTransport?.kind !== 'native') throw new Error('The enrolled Vercel fixture requires native guest startup');
    const homeId = `srv_account_${mode}_review`;
    const launch = { provider: { pluginId: manifest.id, localId: provisioner.id }, schemaVersion: 1,
        name: 'Guest', choices: {} };
    const machine = ManagedMachineV1Schema.parse({ id: 'managed', homeId, custodianAccountId: 'owner', launch,
        allocation: 'bound', enrolledMachineId: 'guest', resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} },
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 4,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: 1 },
        reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
            retentionCapabilities: provisioner.retention, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
    const actionsSettings = mode === 'send' ? setActionApprovalOverride({
        settings: ActionsSettingsV1Schema.parse({ v: 1 }), actionId: 'session.message.send',
        surface: 'agent', approvalRequired: true,
    }) : ActionsSettingsV1Schema.parse({ v: 1 });
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
    const queries: unknown[] = [];
    const guest = createPlainMachineRowFixture({ id: 'guest', accountId: 'owner', machine: createMachineFixture({
        id: 'guest', active: false, managedMachineRef: { homeId, managedId: machine.id },
    }) });
    const sessions = createSessionReadBatchHttpBoundary(async request => request.path === '/v2/sessions/account-send'
        ? Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: 'account-send',
            metadata: { machineId: 'guest', path: '/workspace', host: 'qa-host' } }) }) : undefined);
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://account-${mode}-review.test`,
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
        settings: { actionsSettingsV1: actionsSettings } }], route: request => {
        if (request.path === '/v1/machines') return Response.json([guest]);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
            machineId => machineId === guest.id ? guest : null);
        const artifact = artifacts.handle(request.path, { method: request.method, body: JSON.stringify(request.body) });
        if (artifact) return artifact;
        if (request.path === '/v1/machines/managed/actions/get') {
            queries.push(request.body);
            return Response.json(machine);
        }
        if (request.path.includes('/machines/managed/')) throw new Error('Preparation cannot issue native work');
        return sessions.handle(request);
    } });
    try {
        const account = await captureLazyActionAccountContext(homes.homes.a!.id);
        onTestFinished(() => account.dispose());
        // Account bootstrap is a persisted network projection boundary, not an uninitialised catalog.
        replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const state = storage.getState();
        state.applySettings({ ...state.settings, actionsSettingsV1: actionsSettings }, (state.settingsVersion ?? 0) + 1);
        const prepared = await createDefaultActionExecutor().prepare(mode === 'power' ? 'machines.managed.power.set' : 'session.message.send',
            mode === 'power' ? { homeId, managedId: machine.id, when: 'now', expectedRevision: 4, intent: 'start' }
                : { sessionId: 'account-send', message: 'Requested Send', reply: 'none' }, {
            surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
            ...(mode === 'send' ? { defaultSessionId: 'caller', callerPermissionMode: 'default',
                causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' },
                sessionInputSource: { sourceSessionId: 'caller', sourceTurnId: 'turn-1', via: 'action' as const } } : {}),
            serverId: homes.homes.a!.id, expectedAccountId: 'owner', actionRequestId: 'original-power',
            externalActionTarget: mode === 'power' ? { kind: 'machine', machineId: 'guest' }
                : { kind: 'session', sessionId: 'account-send' } });
        expect(prepared, JSON.stringify({ prepared, queries }))
            .toMatchObject({ kind: 'settled', result: { ok: true, result: { kind: 'approval_request_created' } } });
        const rows = artifacts.list();
        expect(rows).toHaveLength(1);
        const approval = JSON.parse(artifacts.readPlainBody(rows[0]!.id)!);
        if (mode === 'send') {
            expect(approval).toMatchObject({ actionId: 'session.message.send' });
            expect(approval.preview?.hostReviewedChildren).toBeUndefined();
            expect(queries).toEqual([]);
        } else {
            expect(approval).toMatchObject({ preview: { hostReviewedChildren: { children: [
                { action: { pluginId: manifest.id, localId: provisioner.actions.bootstrap }, role: 'bootstrap' },
                { action: { pluginId: manifest.id, localId: provisioner.actions.inspect }, role: 'inspect' },
                { action: { pluginId: manifest.id, localId: provisioner.actions.power }, role: 'power' },
                { action: { pluginId: manifest.id, localId: bootstrapTransport.exec }, role: 'exec' },
                { action: { pluginId: manifest.id, localId: reconcile.action }, role: 'reconcile' },
            ] } } });
            expect(queries).toEqual([{ homeId, managedId: machine.id }]);
        }
        // The app may reuse already-loaded declarations, but never acquire an unrelated provider.
        expect(loaded.filter(pluginId => pluginId !== manifest.id)).toEqual([]);
    } finally { await homes.dispose(); }
});

it.each(['agent', 'person', 'running', 'manual', 'passive', 'required', 'waived', 'agent-send', 'person-send', 'person-send-now', 'warm-send', 'send-after-wake', 'send-after-outage', 'send-still-offline'] as const)(
    'prepares %s runtime demand through default UI admission without extra effects or passive reads', async mode => {
    // Each external Account has its own real Settings baseline; retained live Settings must not mask a new fixture document.
    const homeId = `srv_wake_${mode}`;
    const settings = setActionApprovalOverride({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
        actionId: 'machines.managed.power.set', surface: mode === 'required' ? 'ui' : 'agent',
        approvalRequired: mode === 'required' ? true : mode === 'waived' ? false : null });
    const warmSend = mode === 'warm-send';
    const sendAfterWake = mode === 'send-after-wake';
    const outageSend = mode === 'send-after-outage' || mode === 'send-still-offline';
    const deliverSend = warmSend || sendAfterWake || outageSend;
    const outageMessage = 'Send after the link returns';
    let machine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId, custodianAccountId: 'owner',
        controller: { machineId: 'controller', installationId: 'installation' },
        enrolledMachineId: 'guest', allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 4,
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        observation: { availability: 'present', power: mode === 'running' ? 'running' : 'stopped', storage: 'retained', observedAt: 1 },
    });
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
    const queries: unknown[] = [];
    const wakeAdmissions: unknown[] = [];
    const inventoryRequests: string[] = [];
    const managedMachineRef = warmSend || outageSend || mode === 'manual' ? null : { homeId, managedId: machine.id };
    const guestMachine = createMachineFixture({
        id: 'guest', active: warmSend || mode === 'running', presenceProtocolVersion: 1, managedMachineRef,
    });
    const guest = createPlainMachineRowFixture({ id: 'guest', accountId: 'owner', machine: guestMachine });
    const deliveryGuest = deliverSend ? { ...guest, installationId: 'guest-installation',
        installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey, 'base64url') } : guest;
    const sendTrace: string[] = [];
    let hostPid = 1;
    const sessions = createSessionReadBatchHttpBoundary(request => {
        if (request.path !== '/v2/sessions/requested-session') return undefined;
        const metadata = { machineId: 'guest', path: '/workspace', host: 'qa-host' };
        if (!deliverSend) return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: 'requested-session', metadata }) });
        sendTrace.push(`detail:${hostPid}`);
        return Response.json({ session: createPlainSessionWithDisplayRecordFixture({ id: 'requested-session',
            metadataVersion: hostPid, metadata: { ...metadata, hostPid } }) });
    });
    let serverId: string;
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://wake-${mode}.test`,
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
        settings: { actionsSettingsV1: settings } }], route: async request => {
        if (outageSend && (request.path === '/v1/features' || request.path === '/v1/features/authenticated')) {
            const { CURRENT_PENDING_INPUT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/primitives');
            return Response.json({
                features: {},
                capabilities: { session: { pendingInput: { protocolVersion: CURRENT_PENDING_INPUT_PROTOCOL_VERSION } } },
            });
        }
        if (outageSend && request.method === 'POST' && request.path === '/v2/sessions/requested-session/pending') {
            const { StrictSessionStoredMessageContentEnvelopeSchema } = await import('@happier-dev/protocol/sessions/messages/sessionStoredMessageContent');
            const localId = 'test-send';
            const requestedAction = { v: 1, kind: 'steer_if_active' } as const;
            expect(request.body).toMatchObject({ localId, requestedAction });
            if (!request.body || typeof request.body !== 'object' || !('content' in request.body)) {
                throw new Error('Pending request must carry the message content');
            }
            const content = StrictSessionStoredMessageContentEnvelopeSchema.parse(request.body.content);
            expect(content).toMatchObject({ t: 'plain', v: { role: 'user', content: { type: 'text', text: outageMessage } } });
            sendTrace.push('pending');
            return Response.json({ didWrite: true, requestedAction, pending: {
                localId, requestedAction, content, status: 'queued', deliveryStatus: { status: 'queued' },
                position: 0, createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: null, authorAccountId: 'owner', accountActor: null,
            }, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 });
        }
        if (request.path === '/v1/machines') {
            inventoryRequests.push(request.path);
            return Response.json([deliveryGuest]);
        }
        if (request.path === '/v1/machines/read-batch') {
            inventoryRequests.push(request.path);
            return createMachineReadBatchResponseFixture(request.body, machineId => machineId === guest.id ? deliveryGuest : null);
        }
        if (deliverSend && request.path === '/v1/machines/guest') return Response.json({ machine: deliveryGuest });
        const artifact = artifacts.handle(request.path, { method: request.method, body: JSON.stringify(request.body) });
        if (artifact) return artifact;
        if (request.path === '/v1/machines/managed/actions/get') {
            queries.push(request.body);
            return Response.json(machine);
        }
        if ((mode === 'person-send-now' || sendAfterWake) && request.path === '/v1/actions/machines.managed.power.set') {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
            expect(envelope.target).toEqual({ kind: 'machine', machineId: 'controller' });
            expect(envelope.input).toMatchObject({ managedId: machine.id, intent: 'start' });
            wakeAdmissions.push(envelope);
            if (sendAfterWake) {
                sendTrace.push('wake');
                hostPid++;
                machine = { ...machine, intentRevision: 5,
                    observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 2 } };
                storage.getState().applyMachines([{ ...guestMachine, active: true, activeAt: 2 }], false,
                    { sourceServerId: serverId, sourceAccountId: 'owner' });
                publishHomeAccountChange(serverId, [machine.id], { source: 'socket', machineResourcesAffect: true });
                return Response.json({ v: 1, actionId: 'machines.managed.power.set', requestId: envelope.requestId,
                    execution: { ok: true, result: { kind: 'accepted', managedId: machine.id, intentRevision: 5 } } });
            }
            return Response.json({ v: 1, actionId: 'machines.managed.power.set', requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'native_resource_unavailable', error: 'native_resource_unavailable' } });
        }
        if ((mode === 'person-send-now' || sendAfterWake) && request.path.endsWith('/actions/list')) return Response.json({ machines: [] });
        if (deliverSend && request.path === '/v1/actions/session.message.send/execution-authorization') {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
            return Response.json({ v: 1, token: 'send-root', installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(7)), 'guest-installation'), binding: {
                accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId: homeId, machineId: 'guest', installationId: 'guest-installation', custodianAccountId: 'owner',
                accountEncryptionMode: 'plain', actionId: 'session.message.send', requestId: envelope.requestId,
                target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } });
        }
        if (deliverSend && request.path === '/v1/actions/session.message.send') {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
            expect(envelope.target).toEqual({ kind: 'machine', machineId: 'guest' });
            sendTrace.push('send');
            return Response.json({ v: 1, actionId: 'session.message.send', requestId: envelope.requestId,
                execution: { ok: true, result: { status: 'accepted', localId: 'test-send' } } });
        }
        if (request.path.includes('/machines/managed/')) throw new Error('Preparation cannot issue native work');
        return sessions.handle(request);
    } });
    serverId = homes.homes.a!.id;
    try {
        // Admission consumes the active Account's admitted Settings projection, not an incidental bootstrap fetch.
        const state = storage.getState();
        state.applySettings({ ...state.settings, actionsSettingsV1: settings }, (state.settingsVersion ?? 0) + 1);
        const person = mode === 'person' || mode === 'required' || mode === 'person-send' || mode === 'person-send-now' || deliverSend;
        const send = mode === 'agent-send' || mode === 'person-send' || mode === 'person-send-now' || deliverSend;
        const actionId = send ? 'session.message.send' : mode === 'passive' ? 'daemon.filesystem.listDirectory' : 'daemon.filesystem.readFile';
        const confirmations: unknown[] = [];
        const executor = createDefaultActionExecutor({
            presentUserActionConfirmation: async ({ actionId: reviewedActionId, preview }) => {
                confirmations.push({ actionId: reviewedActionId, preview });
                return false;
            },
        });
        const reviewedWake = { action: 'machines.managed.power.set', role: 'managed-wake',
            input: { homeId, managedId: machine.id, expectedRevision: 4, when: 'now', intent: 'start' } };
        if (outageSend) {
            const { serverUrl } = homes.homes.a!;
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
            if (!credentials) throw new Error('Missing Home credentials');
            await vi.waitFor(() => expect(storage.getState().endpointStatus).toBe('online'));
            let offline = true;
            let probes = 0;
            setRuntimeFetch((url, init) => {
                if (new URL(String(url)).pathname === '/v1/auth/ping') probes++;
                if (offline) return Promise.reject(new TypeError('Failed to fetch'));
                return homes.fetch(url, init);
            });
            await invalidateServerReachabilitySupervisor({ serverUrl, token: credentials.token, supersede: true });
            expect(storage.getState().endpointStatus).toBe('offline');
            expect(sendTrace).toEqual([]);

            offline = mode === 'send-still-offline';
            probes = 0;
            const result = await executor.execute('session.message.send', {
                sessionId: 'requested-session', message: outageMessage, reply: 'none', localId: 'test-send',
            }, { surface: 'ui', serverId, expectedAccountId: 'owner', actionRequestId: 'send-after-outage',
                externalActionTarget: { kind: 'session', sessionId: 'requested-session' } });
            if (offline) {
                expect(result).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
                expect(sendTrace).toEqual([]);
            } else {
                expect(result, JSON.stringify({ result, sendTrace })).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'test-send' } });
                expect(sendTrace).toEqual(['detail:1', 'detail:1', 'pending']);
            }
            expect(probes).toBe(1);
            return;
        }
        const prepared = await executor.prepare(actionId, send
            ? { sessionId: 'requested-session', message: 'Wake only after accepted input', reply: 'none',
                ...(deliverSend ? { localId: 'test-send' } : {}),
                ...(mode === 'person-send-now' || sendAfterWake ? { requestedAction: { v: 1, kind: 'send_now' } } : {}) }
            : { rootPath: '/workspace', path: 'README.md' }, {
            surface: person ? 'ui' : 'agent', authority: person ? 'present_user' : 'account_automation', actionCaller: { kind: 'host' },
            ...(mode === 'agent-send' ? { defaultSessionId: 'caller', callerPermissionMode: 'default',
                causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' },
                sessionInputSource: { sourceSessionId: 'caller', sourceTurnId: 'turn-1', via: 'action' as const } } : {}),
            serverId: homes.homes.a!.id, expectedAccountId: 'owner', actionRequestId: 'original-read',
            externalActionTarget: send ? { kind: 'session', sessionId: 'requested-session' } : { kind: 'machine', machineId: 'guest' } });
        if (mode === 'required') {
            expect(prepared.kind).toBe('ready');
            if (prepared.kind !== 'ready') throw new Error('Expected a prepared UI invocation');
            expect(confirmations).toEqual([]);
            expect(await prepared.invocation.run()).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(confirmations).toEqual([expect.objectContaining({
                actionId, preview: expect.objectContaining({ hostReviewedChildren: { children: [reviewedWake] } }),
            })]);
            expect(artifacts.list()).toHaveLength(0);
        } else if (mode === 'agent') {
            expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'settled', result: { ok: true,
                result: { kind: 'approval_request_created' } } });
            const rows = artifacts.list();
            expect(rows).toHaveLength(1);
            expect(JSON.parse(artifacts.readPlainBody(rows[0]!.id)!)).toMatchObject({
                actionId,
                preview: { hostReviewedChildren: { children: [reviewedWake] } },
            });
        } else {
            expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'ready' });
            expect(artifacts.list()).toHaveLength(0);
        }
        const wakeBeforeSend = mode === 'person-send-now' || sendAfterWake;
        const placedByHome = send && !wakeBeforeSend;
        expect(queries).toEqual(mode === 'passive' || mode === 'manual' || placedByHome
            ? [] : [{ homeId, managedId: machine.id }]);
        const inventoryRead = '/v1/machines';
        const addressedMachineRead = '/v1/machines/read-batch';
        // An explicit wake for Send resolves the Session's target. Direct work starts with its addressed Machine.
        const expectedInventoryRequests = mode === 'passive' || placedByHome ? []
            : wakeBeforeSend ? [inventoryRead, addressedMachineRead]
                : mode === 'manual' ? [addressedMachineRead]
                    : [addressedMachineRead, inventoryRead];
        expect(inventoryRequests).toEqual(expectedInventoryRequests);
        if (mode === 'person-send-now') {
            if (prepared.kind !== 'ready') throw new Error('expected_ready_send');
            const result = await prepared.invocation.run();
            expect(wakeAdmissions, JSON.stringify(result)).toHaveLength(1);
            expect(result).toMatchObject({ ok: false, errorCode: 'native_resource_unavailable' });
        }
        if (deliverSend) {
            if (prepared.kind !== 'ready') throw new Error('expected_ready_send');
            const result = await prepared.invocation.run();
            expect(result, JSON.stringify({ result, sendTrace })).toMatchObject({ ok: true,
                result: { status: 'accepted', localId: 'test-send' } });
            expect(sendTrace).toEqual(sendAfterWake ? ['detail:1', 'wake', 'detail:2', 'send'] : ['detail:1', 'send']);
        }
    } finally { await homes.dispose(); }
});

it('refuses a prepared Resume whose exact Home Session moved Machines before any native transport', async () => {
    let machineId = 'machine-a';
    const nativeRequests: unknown[] = [];
    const machines = ['machine-a', 'machine-b'].map(id => createPlainMachineRowFixture({ id, accountId: 'owner',
        machine: createMachineFixture({ id, presenceProtocolVersion: 1 }) }));
    const sessionBoundary = createSessionReadBatchHttpBoundary(async request => {
        if (request.path === '/v2/sessions/moving-session') return Response.json({
            session: createPlainSessionCurrentProjectionRecordFixture({ id: 'moving-session',
                metadata: { machineId, path: '/workspace', host: 'qa-host', flavor: 'claude', claudeSessionId: 'runtime' } }),
        });
        if (request.path === '/v1/sessions/moving-session/turns') {
            return Response.json({ v: 1, sessionId: 'moving-session', updatedAt: 1, turns: [] });
        }
        return undefined;
    });
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://moving-resume.test',
        serverIdentityId: 'srv_moving_resume', accountId: 'owner', currentAccount: true }], route: request => {
        if (request.path === '/v1/machines') return Response.json(machines);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
            id => machines.find(machine => machine.id === id) ?? null);
        if (request.path.startsWith('/v1/machines/')) nativeRequests.push({ path: request.path, body: request.body });
        return sessionBoundary.handle(request);
    } });
    try {
        const prepared = await createDefaultActionExecutor().prepare('session.open', {
            sessionId: 'moving-session', intent: 'resume',
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: homes.homes.a!.id, expectedAccountId: 'owner', actionRequestId: 'original-resume',
            externalActionTarget: { kind: 'session', sessionId: 'moving-session' } });
        expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'ready' });
        if (prepared.kind !== 'ready') throw new Error('The original Resume must prepare');
        machineId = 'machine-b';
        const result = await prepared.invocation.run();
        expect(nativeRequests, JSON.stringify({ result, nativeRequests })).toEqual([]);
        expect(result, JSON.stringify({ result, nativeRequests, reads: sessionBoundary.componentRequests }))
            .toMatchObject({ ok: false, errorCode: 'machine_target_mismatch' });
    } finally { await homes.dispose(); }
});
