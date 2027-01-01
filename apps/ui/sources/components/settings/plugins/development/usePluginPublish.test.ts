import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { BotTemplateReleaseV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { ScmHostingRepositoryPublishTargetSchema } from '@happier-dev/protocol/scm/repositoryProvisioning';
import type { PluginPublishController } from './usePluginPublish';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createMachineFixture, createDeferred, createActionExecutorBoundaryFixture, renderHook, renderScreen, standardCleanup, flushHookEffects } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ForgeReleaseActionInputSchemasV1, ForgeReleaseActionResultSchemasV1 } from '@happier-dev/triage-protocol/releases/v1';
import { createForgeReleaseV1Fixture } from '@happier-dev/triage-protocol/releases/testing/v1';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ View: 'View',
    Linking: { openURL: async () => { throw new Error('No native opener in this web client'); } } }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const push = vi.hoisted(() => vi.fn());
const PUBLISH_ROUTE = { projectRoot: '/project', machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' };
const route = vi.hoisted(() => ({ params: null as Record<string, string> | null }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/settings/plugins/publish', params: () => route.params ?? PUBLISH_ROUTE, router: { push },
}).module);
vi.mock('@/sync/domains/state/browserRecordStorage', async () => (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
const modal = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { show: modal.show } }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { usePluginPublish, githubPublicationTargetId } = await import('./usePluginPublish');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const ids = ['plugins.dev.publication.inspect', 'plugins.dev.publication.prepare', 'plugins.dev.publish', 'plugins.dev.publication.status'] as const;
const publication = { packageName: '@acme/triage', title: 'Triage', description: 'Triage issues', version: '1.2.0', keywords: [], readme: '', changelog: '' };
const profile = { profileId: 'npm', displayName: 'npm', origin: 'https://registry.npmjs.org', scopes: [], useAsDefault: true,
    allowPrivateNetwork: false, hasCredentials: true, authenticationState: 'configured', availability: 'available', lastSuccessfulCheckAtMs: null, updatedAtMs: 1 };
const report = { status: 'prepared', projectRoot: '/project', packageName: publication.packageName, version: publication.version,
    publication, archiveIntegrity: 'sha256-reviewed', npmIntegrity: 'sha512-reviewed', archiveSizeBytes: 20,
    files: [{ path: 'package.json', sizeBytes: 20 }], diagnostics: [] };
let serverId: string;
// The App names a Home by its own identity once it knows it.
async function activateAccount(scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'publisher-owner' }) {
    homes.answer(serverId, '/v1/auth/ping', { body: { success: true } });
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://publisher.test');
    if (!credentials) throw new Error('Expected signed-in publisher Home');
    await restoreConnectionToActiveServer(credentials);
    getStorage().getState().activateProfileScope(scope);
}
const key = installationKeyPairFixture(new Uint8Array(32).fill(42));
function answer(actionId: typeof ids[number], result: unknown, delivery?: Promise<void>) {
    const receipts: ReturnType<typeof ExternalActionResponseEnvelopeV1Schema.parse>[] = [];
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        const carried = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
        const request = ExternalActionRequestEnvelopeV1Schema.parse(carried.success ? carried.data.envelope : body);
        const receipt = ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: request.requestId,
            execution: { ok: true, result: { ok: true, kind: actionId.replaceAll('.', '_'), result } } });
        receipts.push(receipt);
        return delivery ? delivery.then(() => ({ body: receipt })) : { body: receipt };
    } });
    return receipts;
}
beforeEach(async () => {
    await homes.reset(); await loadSyncSingletonForTests();
    resetSessionDraftRepositoryForTests(); await prepareSessionDraftPersistenceStorage(); push.mockReset();
    serverId = await homes.addHome({ name: 'Publisher', serverUrl: 'https://publisher.test', serverIdentityId: 'srv_publisher',
        accountId: 'publisher-owner', currentAccount: true });
    const machine = createMachineFixture({ id: 'publisher-machine', activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId, accountId: 'publisher-owner' }, [machine]);
    homes.answer(serverId, '/v1/machines/publisher-machine', { body: { machine: {
        ...createPlainMachineRowFixture({ id: machine.id, accountId: 'publisher-owner', machine }),
        installationId: 'publisher-installation', installationMlDsa65PublicKey: encodeBase64(key.publicKey, 'base64url'),
    } } });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: Object.fromEntries(ids.map(id => [id, ['ui']])) },
    } } } });
    for (const actionId of [...ids, ACTION_INVOKE_ACTION_ID_V1] as const) homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-test-invocation', installationRecipient: installationRecipientAnswerFixture(key, 'publisher-installation'), binding: {
            accountId: 'publisher-owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_publisher',
            machineId: 'publisher-machine', installationId: 'publisher-installation', custodianAccountId: 'publisher-owner',
            accountEncryptionMode: 'plain', actionId, requestId: request.envelope.requestId, target: request.envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
            ...(actionId === ACTION_INVOKE_ACTION_ID_V1 ? { contributedActionId: 'happier.scm.forge.github/actions/github/releases/list' } : {}),
        } }) };
    } });
    answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile] });
    answer('plugins.dev.publication.prepare', report);
    modal.show.mockReset().mockReturnValue('connect');
});
afterEach(async () => { route.params = null; vi.unstubAllGlobals(); standardCleanup(); await disconnectActiveServerConnection(); await homes.reset(); });
const mount = (projectRoot = '/project') => renderHook(() => usePluginPublish({ projectRoot,
    initialTarget: { machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' } }));

describe('mounted plugin publisher', () => {
    it.each(['ui', 'agent-declined', 'agent-approved', 'prepare-denied', 'connect-refused'] as const)('connects, selects and publishes through mounted opaque publisher commands and retires them on close: %s', async invocation => {
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(homes.request);
        await activateAccount();
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { CurrentUiContextProvider, useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { CurrentUiContextActionHost } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        const { PluginPublishScreen } = await import('./PluginPublishScreen');
        const { t } = await import('@/text');
        const credentials = (await TokenStorage.getCredentialsForServerUrl('https://publisher.test'))!;
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader>;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials,
            children: React.createElement(MainAppTabStateProvider, null, React.createElement(AppPaneProvider, null,
                React.createElement(CurrentUiContextProvider, null, React.createElement(CurrentUiContextActionHost),
                    React.createElement(Observe), React.createElement(PluginPublishScreen)))),
        }));
        const title = (key: 'connect' | 'npmProfile' | 'publicationMode' | 'prepare' | 'publish') => t(`settingsPlugins.publish.${key}`);
        const command = (key: Parameters<typeof title>[0]) => reader?.readCurrentUiContext()?.commands.find(value => value.title === title(key));
        await vi.waitFor(() => expect(command('prepare')).toBeDefined());
        expect(command('publish')).toBeUndefined();
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        const invoke = (id: string, input?: import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1) =>
            executor.execute('ui.current_context.command.invoke', { commandId: id, ...(input === undefined ? {} : { input }) }, { surface: 'ui' });
        expect(command('connect')).toBeDefined();
        let connecting: ReturnType<typeof invoke> | undefined;
        await act(async () => { connecting = invoke(command('connect')!.id); await flushHookEffects(); });
        const config = modal.show.mock.calls.at(-1)?.[0] as { props: {
            onResult: (value: unknown) => void;
            request: { onOperationError?: (code: string) => void };
        } };
        if (invocation === 'connect-refused') {
            await act(async () => {
                config.props.request.onOperationError?.('authentication_required');
                config.props.onResult({ kind: 'dismissed' });
                await connecting;
            });
            expect(screen.getTextContent()).toContain('authentication_required');
            expect(command('publish')).toBeUndefined();
            expect(command('connect')).toBeDefined();
            expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
            return;
        }
        await act(async () => { config.props.onResult({ kind: 'selected', profile }); await connecting; });
        await act(async () => { expect(await invoke(command('npmProfile')!.id, { profileId: 'npm' })).toMatchObject({ ok: true }); });
        await act(async () => { expect(await invoke(command('publicationMode')!.id, { mode: 'invalid' })).toMatchObject({ ok: false }); });
        await act(async () => { expect(await invoke(command('publicationMode')!.id, { mode: 'staged' })).toMatchObject({ ok: true }); });
        if (invocation === 'prepare-denied') {
            homes.answer(serverId, '/v1/actions/plugins.dev.publication.prepare', { select: body => {
                const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'plugins.dev.publication.prepare',
                    requestId: request.requestId, execution: { ok: false, errorCode: 'permission_denied', error: 'denied' } }) };
            } });
            await act(async () => { expect(await invoke(command('prepare')!.id)).toMatchObject({ ok: false, errorCode: 'permission_denied' }); });
            expect(command('publish')).toBeUndefined();
            expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
            expect(screen.getTextContent()).toContain('permission_denied');
            answer('plugins.dev.publication.prepare', report);
        }
        await screen.pressByTestIdAsync('plugin-publish.prepare');
        await vi.waitFor(() => expect(command('publish')).toBeDefined());
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        const publish = command('publish')!;
        if (invocation === 'ui' || invocation === 'prepare-denied') {
            await act(async () => { expect(await invoke(publish.id)).toMatchObject({ ok: true }); });
        } else {
            const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
            const { decideApprovalRequestTransition } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
            const { createActionExecutor, buildActionExecuteResultFromRecordedApprovalExecution } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { openExternalActionRequesterAccountContextV1 } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
            let stored: import('@happier-dev/protocol/approvals/approvalRequestV1').ApprovalRequest | null = null;
            let publications = 0;
            let boundaryFailure: unknown = null;
            // Home/Machine HTTP and approval persistence are external boundaries;
            // the remote Action admission, policy and approval transition stay real.
            const machine = createActionExecutor(createActionExecutorBoundaryFixture({
                approvalsCreate: async ({ request }) => { stored = ApprovalRequestSchema.parse(request); return { artifactId: 'publication-review' }; },
                approvalsGet: async () => stored,
                approvalsUpdate: async ({ request, expectedStatus }) => {
                    if (!stored) throw new Error('Missing publication review');
                    const next = ApprovalRequestSchema.parse(request);
                    const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
                    if (transition.ok) stored = next;
                    return transition;
                },
                isApprovalExecutionOriginCurrent: async () => true,
                pluginsDevLoopAction: async () => {
                    publications++;
                    return { ok: true, kind: 'plugins_dev_publish', result: { status: 'published',
                        packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' } };
                },
            }));
            homes.answer(serverId, '/v1/actions/plugins.dev.publish', { select: async body => {
                try {
                const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const request = ExternalActionRequestEnvelopeV1Schema.parse(carried.envelope);
                const opened = openExternalActionRequesterAccountContextV1({ authorization: carried.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: 'publisher-machine', installationId: 'publisher-installation',
                    serverIdentityId: 'srv_publisher', installationXWing: installationXWingFixture(key.secretKey), includeInvocation: true });
                expect(opened?.invocation).toMatchObject({ surface: 'agent', authority: 'account_automation', caller: { kind: 'host' } });
                const origin = opened!.invocation!;
                const proposed = await machine.execute('plugins.dev.publish', request.input, {
                    surface: origin.surface, authority: origin.authority, actionCaller: origin.caller, serverId,
                    serverIdentityId: 'srv_publisher', runtimeAccountId: 'publisher-owner', actionRequestId: request.requestId,
                });
                expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                expect(publications).toBe(0);
                const decided = await machine.execute('approval.request.decide', { artifactId: 'publication-review',
                    decision: invocation === 'agent-approved' ? 'approve' : 'reject' },
                { surface: 'ui', authority: 'present_user', serverId, serverIdentityId: 'srv_publisher', runtimeAccountId: 'publisher-owner' });
                expect(decided).toMatchObject({ ok: true, result: { status: invocation === 'agent-approved' ? 'executed' : 'rejected' } });
                const execution = invocation === 'agent-approved' && decided.ok
                    ? buildActionExecuteResultFromRecordedApprovalExecution(ApprovalRequestSchema.parse(stored))
                    : { ok: false as const, errorCode: 'permission_denied', error: 'denied' };
                expect(execution).not.toBeNull();
                return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'plugins.dev.publish',
                    requestId: request.requestId, execution }) };
                } catch (cause) { boundaryFailure = cause; throw cause; }
            } });
            await act(async () => {
                const outcome = await executor.execute('ui.current_context.command.invoke', { commandId: publish.id },
                    { surface: 'agent', authority: 'account_automation', serverId,
                        actionRequestId: `publisher-command-${invocation}`, actionCaller: { kind: 'host' } });
                expect(boundaryFailure).toBeNull();
                if (invocation === 'agent-approved') expect(outcome).not.toHaveProperty('errorCode');
                expect(outcome).toMatchObject({ ok: invocation === 'agent-approved' });
            });
            expect(stored).toMatchObject({ status: invocation === 'agent-approved' ? 'executed' : 'rejected' });
            expect(publications).toBe(invocation === 'agent-approved' ? 1 : 0);
        }
        if (invocation !== 'agent-declined') {
            const input = homes.requestsFor('/v1/actions/plugins.dev.publish').at(-1)?.input;
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(carried.success ? carried.data.envelope : input);
            expect(envelope.input).toMatchObject({ profileId: 'npm', mode: 'staged', access: 'public' });
        }
        await screen.unmount();
        expect(await invoke(publish.id)).toMatchObject({ ok: false });
    });
    describe('asks for what publishing needs before its editable surface mounts', () => {
        async function mountPublisher(serverUrl = 'https://publisher.test') {
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { CurrentUiContextProvider, useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const { PluginPublishScreen } = await import('./PluginPublishScreen');
            const { t } = await import('@/text');
            const credentials = (await TokenStorage.getCredentialsForServerUrl(serverUrl))!;
            let reader: ReturnType<typeof useOptionalCurrentUiContextReader>;
            function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
            const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials,
                children: React.createElement(MainAppTabStateProvider, null, React.createElement(AppPaneProvider, null,
                    React.createElement(CurrentUiContextProvider, null, React.createElement(Observe), React.createElement(PluginPublishScreen)))),
            }));
            // The draft patch and publication mode belong to the editable surface (VP-07).
            const draftCommands = () => (reader?.readCurrentUiContext()?.commands ?? [])
                .filter(value => value.title === t('settingsPlugins.publish.patchDraft') || value.title === t('settingsPlugins.publish.publicationMode'))
                .map(value => value.title).sort();
            return { screen, draftCommands, t };
        }
        // The Home's Machine list is what the selection owner reads when no target is chosen: answer it with the
        // same rows the sync inventory carries, so an unanswered list (a typed read error) is not mistaken for either.
        async function publishHomeMachines(machines: ReturnType<typeof createMachineFixture>[]) {
            homes.answer(serverId, '/v1/machines', { body: machines.map(machine =>
                createPlainMachineRowFixture({ id: machine.id, accountId: 'publisher-owner', machine })) });
            await publishMachineInventoryForTest({ serverId, accountId: 'publisher-owner' }, machines);
        }
        // Which prerequisite the page shows, so a wrong state names itself instead of waiting out the test.
        const shownPrerequisite = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
            ['loading', 'refused', 'noMachine', 'choose', 'project'].find(kind => screen.findByTestId(`plugin-publish.prerequisite.${kind}`) !== null)
                ?? (screen.findByTestId('plugin-publish.submit') !== null ? 'form' : 'none');
        const editable = (screen: Awaited<ReturnType<typeof renderScreen>>) => ({
            form: screen.findByTestId('plugin-publish.submit') !== null,
            footer: screen.findByTestId('plugin-publish.footer.reason') !== null || screen.findByTestId('plugin-publish.submit') !== null,
        });

        it('mounts the form, footer and draft commands once a project and a Machine are chosen', async () => {
            await activateAccount();
            const { screen, draftCommands, t } = await mountPublisher();
            await vi.waitFor(() => expect(screen.findByTestId('plugin-publish.submit')).not.toBeNull());
            await vi.waitFor(() => expect(draftCommands()).toEqual([t('settingsPlugins.publish.patchDraft'), t('settingsPlugins.publish.publicationMode')].sort()));
            for (const state of ['noMachine', 'choose', 'project', 'loading', 'refused']) {
                expect(screen.findByTestId(`plugin-publish.prerequisite.${state}`)).toBeNull();
            }
            await screen.unmount();
        });

        it('offers Add a machine on the publisher\'s Home, with no form, footer or draft commands, when the Home has no Machine', async () => {
            route.params = { projectRoot: '/project' };
            await activateAccount();
            await publishHomeMachines([]);
            const { screen, draftCommands } = await mountPublisher();
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('noMachine'), { timeout: 5_000 });
            expect(editable(screen)).toEqual({ form: false, footer: false });
            expect(draftCommands()).toEqual([]);
            await screen.pressByTestIdAsync('plugin-publish.prerequisite.noMachine:action');
            expect((modal.show.mock.calls.at(-1)?.[0] as { chrome?: { testID?: string } }).chrome?.testID).toBe('machine-add-sheet');
            await screen.unmount();
        });

        it('leads to the Machine chip when Machines exist but none is chosen', async () => {
            route.params = { projectRoot: '/project' };
            await activateAccount();
            await publishHomeMachines([
                createMachineFixture({ id: 'publisher-machine', activeAt: Date.now() }),
                createMachineFixture({ id: 'second-machine', activeAt: Date.now() }),
            ]);
            const { screen, draftCommands } = await mountPublisher();
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('choose'), { timeout: 5_000 });
            expect(screen.findByTestId('plugin-publish.prerequisite.choose:action')).toBeNull();
            expect(editable(screen)).toEqual({ form: false, footer: false });
            expect(draftCommands()).toEqual([]);
            await screen.unmount();
        });

        // R23 review: a route without a Machine leaves the choice to the selection owner, so a sole or saved Machine still reaches the form.
        it('reaches the form with no Machine in the route when the Home has one live Machine', async () => {
            route.params = { projectRoot: '/project' };
            await activateAccount();
            await publishHomeMachines([createMachineFixture({ id: 'publisher-machine', activeAt: Date.now() })]);
            const { screen } = await mountPublisher();
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('form'), { timeout: 5_000 });
            await screen.unmount();
        });

        it('reaches the form with no Machine in the route when a Machine was chosen before', async () => {
            route.params = { projectRoot: '/project' };
            await activateAccount();
            await publishHomeMachines([
                createMachineFixture({ id: 'publisher-machine', activeAt: Date.now() }),
                createMachineFixture({ id: 'second-machine', activeAt: Date.now() }),
            ]);
            const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
            getStorage().setState(state => ({ settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({
                [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins]: { serverIdentityId: 'srv_publisher', machineId: 'publisher-machine' },
            })} }));
            const { screen } = await mountPublisher();
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('form'), { timeout: 5_000 });
            await screen.unmount();
        });

        it('waits for the Home\'s Machine list while it loads, with no form or Add a machine', async () => {
            route.params = { projectRoot: '/project' };
            const freshId = await homes.addHome({ name: 'Fresh', serverUrl: 'https://fresh.test', serverIdentityId: 'srv_fresh',
                accountId: 'fresh-owner', currentAccount: true });
            homes.answer(freshId, '/v1/auth/ping', { body: { success: true } });
            homes.answer(freshId, '/v1/machines', { body: [], respondAfter: new Promise<void>(() => {}) });
            await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl('https://fresh.test'))!);
            getStorage().getState().activateProfileScope({ serverId: freshId, accountId: 'fresh-owner' });
            const { screen, draftCommands } = await mountPublisher('https://fresh.test');
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('loading'), { timeout: 5_000 });
            await flushHookEffects();
            expect(shownPrerequisite(screen)).toBe('loading');
            expect(editable(screen)).toEqual({ form: false, footer: false });
            expect(draftCommands()).toEqual([]);
            await screen.unmount();
        });

        it('says the Home\'s Machine list failed and retries it', async () => {
            // A Home whose first list read fails: a list that loaded once keeps its last rows through a failed refresh.
            // Leave the publisher Home the way the app does, so its Machines are not carried into the next Home.
            route.params = { projectRoot: '/project' };
            await activateAccount();
            await disconnectActiveServerConnection();
            const freshId = await homes.addHome({ name: 'Fresh', serverUrl: 'https://fresh.test', serverIdentityId: 'srv_fresh',
                accountId: 'fresh-owner', currentAccount: true });
            homes.answer(freshId, '/v1/auth/ping', { body: { success: true } });
            homes.answer(freshId, '/v1/machines', { status: 500, body: { error: 'unavailable' } });
            await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl('https://fresh.test'))!);
            getStorage().getState().activateProfileScope({ serverId: freshId, accountId: 'fresh-owner' });
            const { sync } = await import('@/sync/sync');
            await sync.refreshMachines({ serverId: freshId }).catch(() => undefined);
            const { screen } = await mountPublisher('https://fresh.test');
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('refused'), { timeout: 5_000 });
            expect(editable(screen)).toEqual({ form: false, footer: false });
            // Only a new read can settle a failed list, so reaching the empty-Home state proves Retry read it again.
            homes.answer(freshId, '/v1/machines', { body: [] });
            await screen.pressByTestIdAsync('plugin-publish.prerequisite.refused:action');
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('noMachine'), { timeout: 5_000 });
            await screen.unmount();
        });

        it('opens Development for the project once a Machine is chosen, with no form, footer or draft commands', async () => {
            route.params = { machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' };
            await activateAccount();
            const { screen, draftCommands } = await mountPublisher();
            await vi.waitFor(() => expect(shownPrerequisite(screen)).toBe('project'), { timeout: 5_000 });
            expect(editable(screen)).toEqual({ form: false, footer: false });
            expect(draftCommands()).toEqual([]);
            await screen.pressByTestIdAsync('plugin-publish.prerequisite.project:action');
            expect(push).toHaveBeenCalledWith('/settings/plugins/development');
            await screen.unmount();
        });
    });

    it('surfaces a failed publication link and opens it after the client opener recovers', async () => {
        await activateAccount();
        const packageUrl = 'https://www.npmjs.com/package/@acme/triage';
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            history: { versions: [{ version: publication.version, versionUrl: packageUrl }] } });
        const { PluginPublishScreen } = await import('./PluginPublishScreen');
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderScreen(React.createElement(PluginPublishScreen));
        const version = () => screen.findAllByType(Item).find(row => row.props.title === publication.version)!;
        await vi.waitFor(() => expect(version()).toBeDefined());
        const open = vi.fn();
        vi.stubGlobal('open', undefined);
        await act(async () => { await version().props.onPress(); });
        expect(screen.getTextContent()).toContain('external_link_unavailable');
        vi.stubGlobal('open', open);
        await act(async () => { await version().props.onPress(); });
        expect(open).toHaveBeenCalledWith(packageUrl, '_blank', 'noopener,noreferrer');
        expect(screen.getTextContent()).not.toContain('external_link_unavailable');
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
        await screen.unmount();
    });
    it('opens a Bot template listing with the template identity before any Machine is inspected', async () => {
        const release: BotTemplateReleaseV1 = { v: 1, version: '1.2.0', changelog: 'First release', releasedAtMs: 123,
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
        const hook = await renderHook(() => usePluginPublish({ projectRoot: '',
            botTemplate: { draftArtifactId: '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d', expectedRevision: { headerVersion: 2, bodyVersion: 3 }, release } }));
        expect(hook.getCurrent().draft.getState().fields).toMatchObject({
            title: 'Garden', description: 'Plant care', version: '1.2.0', changelog: 'First release', push: false });
    });
    it('reads the Machine need from the template\'s Home, loading while only the active Home has settled', async () => {
        const templatesId = await homes.addHome({ name: 'Templates', serverUrl: 'https://templates.test', serverIdentityId: 'srv_templates',
            accountId: 'template-owner', active: false });
        homes.answer(templatesId, '/v1/machines', { body: [], respondAfter: new Promise<void>(() => {}) });
        await activateAccount();
        const source = await resolveServerCredentialAccountScope(templatesId);
        if (source.kind !== 'bound') throw new Error('Expected signed-in template Account');
        const { readMachineAdministrationTargetNeed } = await import('@/sync/domains/machines/administration/targetSelection');
        const hook = await renderHook(() => usePluginPublish({ projectRoot: '/project', sourceScope: source.scope }));
        await flushHookEffects();
        expect(hook.getCurrent().administration.selection.candidates).toEqual([]);
        expect(readMachineAdministrationTargetNeed(hook.getCurrent().administration.selection)).toEqual({ kind: 'loading' });
    });
    it('prepares a saved Bot template after its original Account target resolves with one version and changelog', async () => {
        const release: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: 'Seed', releasedAtMs: 123,
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
        const botTemplate = { draftArtifactId: '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d',
            expectedRevision: { headerVersion: 2, bodyVersion: 3 }, release };
        await activateAccount();
        const source = await resolveServerCredentialAccountScope(serverId);
        if (source.kind !== 'bound') throw new Error('Expected signed-in template Account');
        const hook = await renderHook(() => usePluginPublish({ projectRoot: '', botTemplate,
            sourceScope: source.scope,
            initialTarget: { machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' } }));
        await vi.waitFor(() => expect(hook.getCurrent().inspection?.status).toBe('ready'));
        await act(async () => { hook.getCurrent().draft.getState().patch({ version: '2.0.0', changelog: 'More herbs' }); });
        await act(async () => { await hook.getCurrent().prepare(); });
        const prepared = ExternalActionRequestEnvelopeV1Schema.parse(homes.requestsFor('/v1/actions/plugins.dev.publication.prepare').at(-1)?.input);
        expect(prepared.input).toMatchObject({ botTemplate, publication: { version: '2.0.0', changelog: 'More herbs' } });
        expect(prepared.input).not.toHaveProperty('projectRoot');
        expect(homes.requestsFor('/v1/actions/plugins.dev.publication.inspect')).toHaveLength(1);
        expect(homes.requestsFor('/v1/actions/template.release')).toHaveLength(0);
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
    });
    it('reuses the known template timestamp across publisher mounts and keeps a fresh timestamp for an edited version', async () => {
        const previousRelease: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: 'Seed', releasedAtMs: 123,
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
        const existingPublication = { ...publication, version: previousRelease.version, changelog: previousRelease.changelog };
        answer('plugins.dev.publication.inspect', { status: 'ready', publication: existingPublication, profiles: [profile] });
        answer('plugins.dev.publication.prepare', { ...report, version: existingPublication.version, publication: existingPublication });
        await activateAccount();
        const source = await resolveServerCredentialAccountScope(serverId);
        if (source.kind !== 'bound') throw new Error('Expected signed-in template Account');
        const mountTemplate = (releasedAtMs: number) => renderHook(() => usePluginPublish({ projectRoot: '',
            botTemplate: { draftArtifactId: '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d',
                expectedRevision: { headerVersion: 2, bodyVersion: 3 }, release: { ...previousRelease, releasedAtMs } },
            previousRelease, sourceScope: source.scope,
            initialTarget: { machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' } }));
        const preparedInput = () => ExternalActionRequestEnvelopeV1Schema.parse(
            homes.requestsFor('/v1/actions/plugins.dev.publication.prepare').at(-1)?.input).input;
        const first = await mountTemplate(456);
        await vi.waitFor(() => expect(first.getCurrent().inspection?.status).toBe('ready'));
        await act(async () => { await first.getCurrent().prepare(); });
        expect(preparedInput()).toMatchObject({ botTemplate: { release: previousRelease }, publication: { version: '1.0.0' } });
        await act(async () => { first.getCurrent().draft.getState().patch({ version: '2.0.0', changelog: 'More herbs' }); });
        await act(async () => { await first.getCurrent().prepare(); });
        expect(preparedInput()).toMatchObject({ botTemplate: { release: { ...previousRelease, releasedAtMs: 456 } },
            publication: { version: '2.0.0', changelog: 'More herbs' } });
        await first.unmount();
        const reopened = await mountTemplate(789);
        await vi.waitFor(() => expect(reopened.getCurrent().inspection?.status).toBe('ready'));
        await act(async () => { await reopened.getCurrent().prepare(); });
        expect(preparedInput()).toMatchObject({ botTemplate: { release: previousRelease }, publication: { version: '1.0.0' } });
        expect(homes.requestsFor('/v1/actions/template.release')).toHaveLength(0);
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
    });
    it('publishes a rootless Bot package with a deliberately selected GitHub release repository', async () => {
        const release: BotTemplateReleaseV1 = { v: 1, version: '1.0.0', changelog: 'Seed', releasedAtMs: 123,
            content: { v: 1, identity: { name: 'Garden', description: 'Plant care' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } };
        const botTemplate = { draftArtifactId: '20fe6b6d-2a3e-4fdb-ae3d-00c0e7cd664d',
            expectedRevision: { headerVersion: 2, bodyVersion: 3 }, release };
        const selected = { ...publication, version: '2.0.0', changelog: 'More herbs' };
        const { projectRoot: _root, ...rootlessReport } = report;
        answer('plugins.dev.publication.inspect', { status: 'ready', publication: selected, profiles: [profile] });
        answer('plugins.dev.publication.prepare', { ...rootlessReport, version: selected.version, publication: selected });
        answer('plugins.dev.publish', { status: 'published', packageName: selected.packageName, version: selected.version,
            registryOrigin: profile.origin });
        const hook = await renderHook(() => usePluginPublish({ projectRoot: '', botTemplate,
            initialTarget: { machineId: 'publisher-machine', serverIdentityId: 'srv_publisher' } }));
        await vi.waitFor(() => expect(hook.getCurrent().inspection?.status).toBe('ready'));
        await act(async () => { await hook.getCurrent().selectProfile(profile.profileId); });
        await act(async () => { hook.getCurrent().draft.getState().patch({ github: true, push: false, release: true,
            repository: 'acme/bots', repositoryDeployment: 'https://github.com', branch: 'main' }); });
        await act(async () => { await hook.getCurrent().prepare(); });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        await vi.waitFor(() => expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1));
        const submitted = ExternalActionRequestEnvelopeV1Schema.parse(homes.requestsFor('/v1/actions/plugins.dev.publish')[0]?.input);
        expect(submitted.input).toMatchObject({ botTemplate, publication: selected,
            github: { repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/bots' },
                release: { tagName: 'v2.0.0', body: 'More herbs' } } });
        expect(submitted.input).not.toHaveProperty('projectRoot');
        expect(submitted.input).not.toHaveProperty('github.source');
    });
    it('renders a source-preserving scaffold handoff and keeps publication disabled for an unprepared source', async () => {
        const account = await resolveServerCredentialAccountScope(serverId);
        if (account.kind !== 'bound') throw new Error('Expected the signed-in publisher Account');
        await activateAccount(account.scope);
        const actionId = 'plugins.dev.publication.inspect';
        const receipts = answer(actionId, { status: 'failed', diagnostics: [{ code: 'publication_scaffold_required', message: 'Source needs a package' }],
            scaffold: { sourceRootPath: '/plugins/source.ts', sessionDirectory: '/plugins' } });
        const { PluginPublishScreen } = await import('./PluginPublishScreen');
        const screen = await renderScreen(React.createElement(PluginPublishScreen));
        await act(async () => { await vi.dynamicImportSettled(); });
        const inspectPath = `/v1/actions/${actionId}`;
        await vi.waitFor(() => expect(receipts).toHaveLength(1));
        const body = homes.requestsFor(inspectPath)[0]?.input;
        const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
        const submitted = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
        expect(submitted.target).toEqual({ kind: 'machine', machineId: 'publisher-machine' });
        expect(submitted.input).toMatchObject({ projectRoot: '/project', machineId: 'publisher-machine' });
        expect(receipts[0]).toMatchObject({ actionId, requestId: submitted.requestId, execution: { ok: true,
            result: { result: { status: 'failed', diagnostics: [{ code: 'publication_scaffold_required' }] } } } });
        expect(screen.findByTestId('plugin-publish.submit')?.props.disabled).toBe(true);
        await vi.waitFor(() => expect(screen.findByTestId('plugin-publish.scaffold')).not.toBeNull());
        await screen.pressByTestIdAsync('plugin-publish.scaffold');
        await vi.waitFor(() => expect(push).toHaveBeenCalled());
        const navigation = push.mock.calls.at(-1)?.[0] as { pathname: string; params: { draftId: string } };
        expect(navigation.pathname).toBe('/new');
        const draft = readNewSessionDraftFromRepository({ scope: account.scope, draftId: navigation.params.draftId });
        expect(draft).toMatchObject({ input: expect.stringContaining('/plugins/source.ts'), selectedPath: '/plugins',
            executionTarget: { kind: 'machine', target: { machineId: 'publisher-machine' } } });
        if (draft?.executionTarget?.kind !== 'machine') throw new Error('Expected the scaffold draft to name a Machine');
        expect(areServerProfileIdentifiersEquivalent(draft.executionTarget.target.serverId, serverId)).toBe(true);
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
    });
    it('keeps a known Action refusal retryable without claiming an uncertain npm upload', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { select: body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'plugins.dev.publish', requestId: request.requestId,
                execution: { ok: false, errorCode: 'access_denied', error: 'access_denied', effectAttempted: false } }) };
        } });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().result?.status).toBe('failed');
        expect(hook.getCurrent().attempt?.integrity).toBeUndefined();
        expect(hook.getCurrent().canPublish).toBe(true);
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
    });
    it('retains read-only recovery for a malformed publication receipt after transport issuance', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { body: { malformed: true } });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().result?.status).toBe('outcome_unknown');
        expect(hook.getCurrent().attempt?.integrity).toBe('sha512-reviewed');
        expect(hook.getCurrent().canPublish).toBe(false);
    });
    it('keeps an authenticated pre-open refusal retryable even after issuing its HTTP request', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        const refusal = projectExternalActionHttpError('credential_scope_denied');
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { status: refusal.statusCode, body: refusal.payload });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().result).toMatchObject({ status: 'failed', code: 'credential_scope_denied' });
        expect(hook.getCurrent().attempt?.integrity).toBeUndefined();
        expect(hook.getCurrent().canPublish).toBe(true);
    });
    it('retains repository attachment on retry and reviews the newly selected unused remote', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        const target = ScmHostingRepositoryPublishTargetSchema.parse({
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            owner: 'acme', ownerKind: 'org', label: 'Acme', supportedVisibilities: ['public'], supportedRemoteUrlKinds: ['https'],
        });
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', branch: 'main', remote: 'origin', publishTargets: { success: true,
                auth: { state: 'authenticated', profileKind: 'provider_cli' }, defaultRepositoryName: 'triage', targets: [target] } } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true);
            hook.getCurrent().draft.getState().patch({ github: true, createRepository: true, githubOwner: githubPublicationTargetId(target) }); });
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed',
            github: { status: 'partial', phase: 'repository', pushed: false, repositoryUrl: 'https://github.com/acme/triage', errorCode: 'REMOTE_ALREADY_EXISTS' } });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        await act(async () => { hook.getCurrent().draft.getState().patch({ remote: 'published' }); await hook.getCurrent().retryGithub(); });
        expect(hook.getCurrent().canRetryGithub).toBe(true);
        const requests = homes.requestsFor('/v1/actions/plugins.dev.publish');
        expect(requests).toHaveLength(2);
        expect(ExternalActionRequestEnvelopeV1Schema.parse(requests[1]?.input).input).toMatchObject({ githubOnly: true,
            github: { createRepository: { remoteName: 'published' }, source: { remote: 'published' } } });
        const refusal = projectExternalActionHttpError('credential_scope_denied');
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { status: refusal.statusCode, body: refusal.payload });
        await act(async () => { await hook.getCurrent().retryGithub(); });
        expect(hook.getCurrent().published?.status).toBe('published');
        expect(hook.getCurrent().canPublish).toBe(false);
        expect(hook.getCurrent().result).toMatchObject({ status: 'published', github: { status: 'partial', phase: 'repository' } });
        await act(async () => { await hook.getCurrent().retryGithub(); });
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(4);
    });
    it('refuses to publish while a repository to create has no owner', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        const target = ScmHostingRepositoryPublishTargetSchema.parse({
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            owner: 'acme', ownerKind: 'org', label: 'Acme', supportedVisibilities: ['public'], supportedRemoteUrlKinds: ['https'],
        });
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/existing' }, branch: 'main', remote: 'origin',
                publishTargets: { success: true, auth: { state: 'authenticated', profileKind: 'provider_cli' }, defaultRepositoryName: 'triage', targets: [target] } } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true);
            hook.getCurrent().draft.getState().patch({ github: true, createRepository: true, release: true }); });
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
        expect(hook.getCurrent().error).toBe('publication_github_selection_required');
    });
    it('asks for a GitHub choice before npm work, and offers no retry when nothing is left to do', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/triage' }, branch: 'main', remote: 'origin' } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true);
            hook.getCurrent().draft.getState().patch({ github: true, push: false, commit: false, release: false }); });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().error).toBe('publication_github_selection_required');
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);

        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed',
            github: { status: 'partial', phase: 'push', pushed: true, errorCode: 'REMOTE_STATUS_UNAVAILABLE' } });
        await act(async () => { hook.getCurrent().draft.getState().patch({ push: true }); });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().canRetryGithub).toBe(false);
        await act(async () => { await hook.getCurrent().retryGithub(); });
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
    });
    it('keeps publication recovery scoped to the selected registry origin', async () => {
        const sameRegistry = { ...profile, profileId: 'same-registry' };
        const anotherRegistry = { ...profile, profileId: 'another-registry', origin: 'https://npm.example.test' };
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile, sameRegistry, anotherRegistry] });
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version,
            integrity: 'sha512-reviewed', registryOrigin: profile.origin });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        await act(async () => { await hook.getCurrent().selectProfile(sameRegistry.profileId); });
        expect(hook.getCurrent().canPublish).toBe(false);
        await act(async () => { await hook.getCurrent().selectProfile(anotherRegistry.profileId); });
        expect(hook.getCurrent().canPublish).toBe(true);
    });
    it('requires provider review when publication cancellation leaves GitHub effects unconfirmed', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/triage' }, branch: 'main', remote: 'origin' } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true); hook.getCurrent().draft.getState().patch({ github: true }); });
        const response = createDeferred<{ body: unknown }>();
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { select: async () => response.promise });
        let publishing!: ReturnType<PluginPublishController['publishSelected']>;
        await act(async () => { publishing = hook.getCurrent().publishSelected(); });
        await act(async () => { hook.getCurrent().cancel(); });
        response.reject(new Error('aborted transport'));
        await act(async () => { await publishing; });
        answer('plugins.dev.publication.status', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        await act(async () => { await hook.getCurrent().checkPublication(); });
        expect(hook.getCurrent().canContinueGithub).toBe(false);
        expect(hook.getCurrent().attempt?.githubOutcomeUnconfirmed).toBe(true);
        await act(async () => { await hook.getCurrent().retryGithub(); });
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
    });
    it('reads GitHub history only on request and surfaces an unavailable contributed reader', async () => {
        const hook = await mount();
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/triage' } } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true); });
        expect(hook.getCurrent().githubHistory).toBeNull();
        await act(async () => { await hook.getCurrent().readGithubHistory(); });
        expect(hook.getCurrent().githubHistory?.kind).toBe('unavailable');
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(0);
    });
    it('reads and pages canonical GitHub releases through the selected Machine contributed Action', async () => {
        await activateAccount();
        const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/triage' };
        const action: PluginUiActionProjection = {
            ...PluginProjectedActionV2Schema.parse({ id: 'github/releases/list', pluginId: 'happier.scm.forge.github',
                occurrenceId: 'publisher-releases-current', title: 'Releases', scopes: ['global'], surfaces: ['ui'],
                execution: { target: 'daemon' }, dangerLevel: 'safe', available: true }),
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { machineId: 'publisher-machine', serverId,
                interactionEnabled: true, phase: 'current', executionOrigin: { serverIdentityId: 'srv_publisher',
                    materializationRef: { pluginId: 'happier.scm.forge.github', machineId: 'publisher-machine', materializationId: 'publisher-github' } } },
        };
        const unpublish = publishCommittedAppShellPluginUiProjection(read => read && areServerProfileIdentifiersEquivalent(read.scope.serverId, serverId)
            && read.scope.accountId === 'publisher-owner' ? { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 27,
                actionsById: { 'happier.scm.forge.github/github/releases/list': action } } : null);
        const first = createForgeReleaseV1Fixture({ repository, releaseId: '1', tagName: 'v1', draft: false });
        const second = createForgeReleaseV1Fixture({ repository, releaseId: '2', tagName: 'v2', draft: false });
        // The chosen computer runs the contributed Action through the Account's signed request.
        const invokePath = `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`;
        const readInvocation = (body: unknown) => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            return ExternalActionRequestEnvelopeV1Schema.parse(carried.success ? carried.data.envelope : body);
        };
        homes.answer(serverId, invokePath, { select: body => {
            const envelope = readInvocation(body);
            const input = ForgeReleaseActionInputSchemasV1.listReleases.parse(z.object({ input: z.unknown() }).parse(envelope.input).input);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId,
                execution: { ok: true, result: ForgeReleaseActionResultSchemasV1.listReleases.parse({ kind: 'value', value: {
                    rows: [input.cursor ? second : first], omittedRowCount: input.cursor ? 0 : 1,
                    projectionTruncated: !input.cursor, continuation: input.cursor ? null : 'next-releases',
                    incomplete: input.cursor ? null : 'pagination',
                } }) } }) };
        } });
        try {
            const hook = await mount();
            answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
                github: { status: 'ready', repository } });
            await act(async () => { await hook.getCurrent().inspect(undefined, true); });
            expect(homes.requestsFor(invokePath)).toHaveLength(0);
            await act(async () => { await hook.getCurrent().readGithubHistory(); });
            expect(hook.getCurrent().githubHistory).toMatchObject({ kind: 'ready', rows: [first],
                continuation: 'next-releases', canLoadMore: true, omittedRowCount: 1, projectionTruncated: true, incomplete: 'pagination' });
            await act(async () => { await hook.getCurrent().readGithubHistory('next-releases'); });
            expect(hook.getCurrent().githubHistory).toMatchObject({ kind: 'ready', rows: [first, second],
                continuation: null, canLoadMore: false, omittedRowCount: 1, projectionTruncated: true });
            const invoked = homes.requestsFor(invokePath).map(request => readInvocation(request.input));
            const releases = { pluginId: 'happier.scm.forge.github', localId: 'github/releases/list' };
            expect(invoked.map(envelope => envelope.target)).toEqual(Array(2).fill({ kind: 'machine', machineId: 'publisher-machine' }));
            expect(invoked.map(envelope => envelope.input)).toEqual([
                { action: releases, input: { repository }, expectedContributorOccurrenceId: 'publisher-releases-current' },
                { action: releases, input: { repository, cursor: 'next-releases' }, expectedContributorOccurrenceId: 'publisher-releases-current' },
            ]);
        } finally { unpublish(); }
    });
    it('continues selected GitHub effects only after a staged version is explicitly proven public', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().inspection?.status).toBe('ready'));
        await act(async () => { await hook.getCurrent().selectProfile('npm'); hook.getCurrent().setMode('staged'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            github: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/triage' }, branch: 'main', remote: 'origin' } });
        await act(async () => { await hook.getCurrent().inspect(undefined, true); hook.getCurrent().draft.getState().patch({ github: true }); });
        const coordinate = { packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' };
        const reviewUrl = 'https://npm.example.test/stage/review';
        answer('plugins.dev.publish', { status: 'awaiting_maintainer', ...coordinate, reviewUrl });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().result).toMatchObject({ status: 'awaiting_maintainer', reviewUrl });
        expect(hook.getCurrent().canContinueGithub).toBe(false);
        answer('plugins.dev.publication.status', { status: 'missing', ...coordinate, registryOrigin: profile.origin });
        await act(async () => { await hook.getCurrent().checkPublication(); });
        expect(hook.getCurrent().result).toMatchObject({ status: 'awaiting_maintainer', reviewUrl });
        expect(hook.getCurrent().canPublish).toBe(false);
        answer('plugins.dev.publication.status', { status: 'failed', ...coordinate, registryOrigin: profile.origin, code: 'invalid_response' });
        await act(async () => { await hook.getCurrent().checkPublication(); });
        expect(hook.getCurrent().result).toMatchObject({ status: 'awaiting_maintainer', reviewUrl });
        expect(hook.getCurrent().error).toBe('invalid_response');
        expect(hook.getCurrent().canPublish).toBe(false);
        answer('plugins.dev.publication.status', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        await act(async () => { await hook.getCurrent().checkPublication(); });
        expect(hook.getCurrent().canContinueGithub).toBe(true);
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed',
            github: { status: 'published', phase: 'release', pushed: true } });
        await act(async () => { await hook.getCurrent().retryGithub(); });
        const requests = homes.requestsFor('/v1/actions/plugins.dev.publish');
        expect(requests).toHaveLength(2);
        expect(ExternalActionRequestEnvelopeV1Schema.parse(requests[1]?.input).input).toMatchObject({ githubOnly: true, expectedArchiveIntegrity: 'sha256-reviewed' });
    });
    it.each(['ready', 'failed'] as const)('keeps draft edits until the first successful inspection after an initial %s result', async status => {
        const response = createDeferred<void>();
        const ready = { status: 'ready', projectRoot: '/project', publication, profiles: [profile] };
        const failed = { status: 'failed', diagnostics: [{ code: 'publication_source_missing', message: 'Publication source unavailable' }] };
        const receipts = answer('plugins.dev.publication.inspect', status === 'ready' ? ready : failed, response.promise);
        const hook = await mount();
        await vi.waitFor(() => expect(receipts).toHaveLength(1));
        await act(async () => {
            hook.getCurrent().draft.getState().patch({ title: 'Edited title', readme: 'Edited README' });
            response.resolve();
        });
        if (status === 'failed') {
            await vi.waitFor(() => expect(hook.getCurrent().result).toMatchObject(failed));
            answer('plugins.dev.publication.inspect', ready);
            await act(async () => { await hook.getCurrent().inspect(); });
        }
        await vi.waitFor(() => expect(hook.getCurrent().inspection?.status).toBe('ready'));
        expect(hook.getCurrent().draft.getState().fields).toMatchObject({
            title: 'Edited title', readme: 'Edited README', description: publication.description,
        });
    });

    it('keeps keystrokes local and preserves edits while private Connect is open', async () => {
        const hook = await mount('/project/source.ts');
        expect(hook.getCurrent().inspection?.status).toBe('ready');
        const initialReads = homes.requestsFor('/v1/actions/plugins.dev.publication.inspect').length;
        let connect!: ReturnType<PluginPublishController['connect']>;
        await act(async () => { connect = hook.getCurrent().connect(); });
        const config = modal.show.mock.calls.at(-1)?.[0] as { props: { request: { projectDir?: string }; onResult: (value: unknown) => void } };
        expect(config.props.request.projectDir).toBe('/project');
        await act(async () => {
            hook.getCurrent().draft.getState().patch({ title: 'Edited while signing in' });
            config.props.onResult({ kind: 'selected', profile }); await connect;
        });
        expect(hook.getCurrent().draft.getState().fields.title).toBe('Edited while signing in');
        expect(hook.getCurrent().profile?.profileId).toBe('npm');
        expect(homes.requestsFor('/v1/actions/plugins.dev.publication.inspect')).toHaveLength(initialReads + 1);
        expect(ExternalActionRequestEnvelopeV1Schema.parse(homes.requestsFor('/v1/actions/plugins.dev.publication.inspect').at(-1)?.input).input)
            .toMatchObject({ profileId: 'npm', packageName: '@acme/triage' });
        await act(async () => { await hook.getCurrent().prepare(); });
        expect(ExternalActionRequestEnvelopeV1Schema.parse(homes.requestsFor('/v1/actions/plugins.dev.publication.prepare').at(-1)?.input).input)
            .toMatchObject({ projectRoot: '/project' });
        answer('plugins.dev.publish', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(ExternalActionRequestEnvelopeV1Schema.parse(homes.requestsFor('/v1/actions/plugins.dev.publish').at(-1)?.input).input)
            .toMatchObject({ projectRoot: '/project' });
    });

    it('retains exact-version recovery after cancelling a publication with no terminal reply', async () => {
        const hook = await mount();
        await act(async () => { await hook.getCurrent().selectProfile('npm'); });
        await act(async () => { await hook.getCurrent().prepare(); });
        expect(hook.getCurrent().preparation?.archiveIntegrity).toBe('sha256-reviewed');
        const response = createDeferred<{ body: unknown }>();
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { select: async () => response.promise });
        let publishing!: ReturnType<PluginPublishController['publishSelected']>;
        await act(async () => { publishing = hook.getCurrent().publishSelected(); });
        expect(hook.getCurrent().attempt?.integrity).toBe('sha512-reviewed');
        await act(async () => { hook.getCurrent().cancel(); });
        // The network adapter has no response: cancellation must expose read-only recovery.
        response.reject(new Error('aborted transport'));
        await act(async () => { await publishing; });
        expect(hook.getCurrent().result?.status).toBe('outcome_unknown');
        await act(async () => { await hook.getCurrent().publishSelected(); });
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
        answer('plugins.dev.publication.status', { status: 'published', packageName: publication.packageName, version: publication.version, integrity: 'sha512-reviewed' });
        await act(async () => {
            hook.getCurrent().draft.getState().patch({ packageName: '@acme/another-package', version: '2.0.0' });
            await hook.getCurrent().checkPublication();
        });
        expect(hook.getCurrent().result?.status).toBe('published');
        const request = homes.requestsFor('/v1/actions/plugins.dev.publication.status').at(-1);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request?.input);
        expect(envelope.input).toMatchObject({ packageName: '@acme/triage', version: '1.2.0', integrity: 'sha512-reviewed' });
        await flushHookEffects();
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
    });

    it('says why Publish is off, holds the draft while publishing and corrects an occupied version at its field', async () => {
        await activateAccount();
        answer('plugins.dev.publication.inspect', { status: 'ready', projectRoot: '/project', publication, profiles: [profile],
            nextVersions: { patch: '1.2.1', minor: '1.3.0', major: '2.0.0' } });
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { CurrentUiContextProvider, useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { CurrentUiContextActionHost } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        const { PluginPublishScreen } = await import('./PluginPublishScreen');
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        const { t } = await import('@/text');
        const credentials = (await TokenStorage.getCredentialsForServerUrl('https://publisher.test'))!;
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader>;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials,
            children: React.createElement(MainAppTabStateProvider, null, React.createElement(AppPaneProvider, null,
                React.createElement(CurrentUiContextProvider, null, React.createElement(CurrentUiContextActionHost),
                    React.createElement(Observe), React.createElement(PluginPublishScreen)))),
        }));
        const copy = (key: 'npmProfile' | 'prepare' | 'publish' | 'patchDraft' | 'signInToPublish' | 'versionTakenReason' | 'versionConflict' | 'prepareRequired') =>
            t(`settingsPlugins.publish.${key}`);
        const command = (key: Parameters<typeof copy>[0]) => reader?.readCurrentUiContext()?.commands.find(value => value.title === copy(key));
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        const invoke = (id: string, input?: import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1) =>
            executor.execute('ui.current_context.command.invoke', { commandId: id, ...(input === undefined ? {} : { input }) }, { surface: 'agent' });
        const versionField = () => screen.findAllByType(FieldTextInput).find(field => field.props.testID === 'plugin-publish.field.version')!;
        await vi.waitFor(() => expect(command('prepare')).toBeDefined());
        // No profile yet: the footer states the one reason Publish is off.
        expect(screen.getTextContent()).toContain(copy('signInToPublish'));
        await act(async () => { expect(await invoke(command('npmProfile')!.id, { profileId: 'npm' })).toMatchObject({ ok: true }); });
        expect(screen.getTextContent()).not.toContain(copy('signInToPublish'));
        await screen.pressByTestIdAsync('plugin-publish.prepare');
        await vi.waitFor(() => expect(command('publish')).toBeDefined());

        const response = createDeferred<{ body: unknown }>();
        homes.answer(serverId, '/v1/actions/plugins.dev.publish', { select: async body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const request = ExternalActionRequestEnvelopeV1Schema.parse(carried.success ? carried.data.envelope : body);
            await response.promise;
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'plugins.dev.publish', requestId: request.requestId,
                execution: { ok: true, result: { ok: true, kind: 'plugins_dev_publish', result: { status: 'version_conflict',
                    packageName: publication.packageName, version: publication.version } } } }) };
        } });
        await act(async () => { screen.findByTestId('plugin-publish.submit')!.props.onPress(); await flushHookEffects(); });
        // While the publication is pending the person and the agent both see a read-only draft.
        expect(versionField().props.editable).toBe(false);
        await act(async () => { expect(await invoke(command('patchDraft')!.id, { version: '9.9.9' })).toMatchObject({ ok: false }); });
        await act(async () => { response.resolve({ body: null }); await flushHookEffects(); });
        await vi.waitFor(() => expect(versionField().props.editable).not.toBe(false));

        // The occupied version is corrected at its own field with the inspected next version.
        expect(versionField().props.error).toBe(copy('versionConflict'));
        expect(screen.getTextContent()).toContain(copy('versionTakenReason'));
        expect(screen.findByTestId('plugin-publish.submit')!.props.disabled).toBe(true);
        expect(command('publish')).toBeUndefined();
        await screen.pressByTestIdAsync('plugin-publish.version.next');
        expect(versionField().props.value).toBe('1.2.1');
        expect(versionField().props.error ?? null).toBeNull();
        expect(screen.getTextContent()).toContain(copy('prepareRequired'));
        expect(homes.requestsFor('/v1/actions/plugins.dev.publish')).toHaveLength(1);
        await screen.unmount();
    });
});
