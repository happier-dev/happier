import * as React from 'react';
import { act } from 'react-test-renderer';
import { SessionMetadataTuplePatchV1Schema, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { RoleActionInputSchemasV1, RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, AutomationActionAdmitRequestV1Schema, AutomationActionAdmitResultV1Schema } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { applyPromptLibraryCatalogSnapshot, resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { settingsParse } from '@/sync/domains/settings/settings';
import { readLocalConversationVoiceSettings, voiceSettingsParse, writeLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, createPlainSessionCurrentProjectionRecordFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { storage } from '@/sync/domains/state/storage';
import { ModalProvider } from '@/modal';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { t } from '@/text';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { APPROVAL_PROFILE_ACCOUNT_OPTION_ID } from '@/components/approvals/ApprovalProfileSelect';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

// Native presentation SDKs and HTTP/socket transports are genuine boundaries;
// the mounted setup host, profile reader and revision-aware Action executor stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover', async original =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const notesRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async importOriginal => {
    const { createServerScopedSessionRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedSessionRpcModuleMock({ importOriginal, overrides: { sessionRpcWithServerScope: notesRpc } });
});
installDisconnectedServerSocketBoundary();
const { SessionSetupSections } = await import('./SessionSetupSections');
const initialState = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(initialState, true); });

describe('Session setup approval profile', () => {
    it.each([
        [EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, 'approvalProfilePage.externalRestrictedTitle'],
        [READ_ONLY_APPROVAL_PROFILE_ID, 'settingsApiTokens.detail.readOnlyActions'],
    ] as const)('names the selected bundled profile %s in an empty catalog', async (profileId, titleKey) => {
        const account = await createSecretSettingsTestHarness({ mode: 'plain' });
        try {
            const session = createSessionFixture({ serverId: account.scope.serverId, metadataVersion: 5 });
            session.metadataLayoutVersion = 1;
            session.ownerMetadataView = { ...session.metadata!, approvalProfileId: profileId };
            storage.setState({ sessions: { ...storage.getState().sessions, [session.id]: session } });
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
                <ModalProvider><SessionSetupSections session={session} serverId={account.scope.serverId} /></ModalProvider>
            </InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(titleKey)));
                expect(screen.findByTestId('session-approval-profile-missing')).toBeNull();
                expect(account.request.mock.calls.some(([, init]) => String(init?.body).includes(profileId))).toBe(false);
                await screen.pressByTestIdAsync('session-approval-profile-row');
                await vi.waitFor(() => expect(screen.findByTestId(`session-approval-profile:${profileId}`)).not.toBeNull());
                expect(screen.findByTestId('session-approval-profile:edit')).toBeNull();
            } finally { await screen.unmount(); }
        } finally { await account.dispose(); }
    });

    it.each(['apply', 'keep'] as const)('shows the typed missing fallback and holds an explicit clear against a newer Session until %s', async decision => {
        const account = await createSecretSettingsTestHarness({ mode: 'plain' });
        const profile = { name: 'Release approval' };
        const header = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: profile.name, title: profile.name };
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'release-profile', isDecrypted: true,
            title: profile.name, header, rawHeader: header, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile }),
        }, account.scope.accountId));
        const disposeLoader = await installRealActionExecutorModuleLoader();
        try {
            const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
            const sessionRequest = createSessionReadBatchFetchBoundary(async (input, init) => sessionHttp.handle(input, init));
            const request = account.request.getMockImplementation();
            if (!request) throw new Error('Account HTTP boundary missing');
            account.request.mockImplementation(async (input, init) => await sessionRequest(input, init) ?? request(input, init));
            const current = createSessionFixture({ serverId: account.scope.serverId, metadataVersion: 5 });
            current.metadataLayoutVersion = 1;
            current.ownerMetadataView = { ...current.metadata!, approvalProfileId: 'custom:removed' };
            sessionHttp.replaceSession(current.id, createPlainSessionCurrentProjectionRecordFixture({
                id: current.id, metadata: current.ownerMetadataView, metadataVersion: current.metadataVersion,
                agentStateVersion: current.agentStateVersion,
            }));
            storage.setState({ sessions: { ...storage.getState().sessions, [current.id]: current } });
            const readPersistedProfile = async () => {
                const response = sessionHttp.handle(`https://fixture.invalid/v2/sessions/${current.id}`);
                if (!response) throw new Error('Session HTTP fixture missing');
                const payload: unknown = await response.json();
                if (!payload || typeof payload !== 'object' || !('session' in payload)) throw new Error('Session HTTP response missing');
                const row = SessionCurrentProjectionRecordV1Schema.parse(payload.session);
                if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected plain Session owner fixture');
                return row.ownerMetadata.v.runtime?.approvalProfileId;
            };
            const stale = { ...current, metadataVersion: 4 };
            const element = (session: typeof current) => <InjectedAuthProvider credentials={account.credentials}><ModalProvider><SessionSetupSections session={session} serverId={account.scope.serverId} /></ModalProvider></InjectedAuthProvider>;
            const screen = await renderScreen(element(stale));
            try {
                await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'session-approval-profile-missing' }).length).toBeGreaterThan(0));
                // Owner 11-15 C4: a collapsed value row like Role (glyph, label, current choice), not an open field.
                expect(screen.getTextContent()).toContain(t('workflows.triggers.guided.profile.deletedName'));
                expect(screen.tree.root.findAllByProps({ testID: 'session-approval-profile-row' }).length).toBeGreaterThan(0);
                expect(screen.findByTestId('session-approval-profile:release-profile')).toBeNull();
                await screen.pressByTestIdAsync('session-approval-profile-row');
                await vi.waitFor(() => expect(screen.findByTestId('session-approval-profile:release-profile')).not.toBeNull());
                // Clearing the stored choice uses Account settings at later admissions.
                await screen.pressByTestIdAsync(`session-approval-profile:${APPROVAL_PROFILE_ACCOUNT_OPTION_ID}`);
                await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'session-approval-profile-conflict' }).length).toBeGreaterThan(0));
                // The boundary counts attempted PATCHes, including independent projection
                // maintenance. The owner's persisted profile must retain the refused intent.
                expect(await readPersistedProfile()).toBe('custom:removed');
                await screen.update(element(storage.getState().sessions[current.id]!));
                await screen.pressByTestIdAsync(`session-approval-profile-conflict.${decision}`);
                await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'session-approval-profile-conflict' })).toHaveLength(0));
                if (decision === 'apply') {
                    await vi.waitFor(() => expect(readSessionOwnerMetadataView(storage.getState().sessions[current.id]!)?.approvalProfileId).toBeNull());
                    expect(await readPersistedProfile()).toBeNull();
                } else {
                    expect(await readPersistedProfile()).toBe('custom:removed');
                    expect(readSessionOwnerMetadataView(storage.getState().sessions[current.id]!)?.approvalProfileId).toBe('custom:removed');
                }
            } finally { await screen.unmount(); }
        } finally { disposeLoader(); await account.dispose(); }
    });
});

describe('Session setup with an approval from a failed before check', () => {
    it.each([
        ['notes', 'session.notes.set', 'approve'],
        ['memory', 'session.memory.set', 'approve'],
        ['context', 'session.context.update', 'approve'],
        ['voice', 'session.voice.preference.set', 'approve'],
        ['notes', 'session.notes.set', 'reject'],
        ['context', 'session.context.update', 'leave'],
    ] as const)('keeps the %s draft pending for %s (%s)', async (section, actionId, decision) => {
        const accountId = 'setup-owner';
        const check = { automationId: 'setup-check', triggerId: AutomationTriggerIdSchema.parse('before-setup') };
        const runId = 'setup-check-run';
        const matching = { actionIds: [actionId], phase: 'before' as const, mode: 'wait' as const, onFailure: 'ask' as const };
        const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        const ownerWrites: string[] = [];
        const sessionRequest = createSessionReadBatchFetchBoundary(async (input, init) => {
            const response = sessionHttp.handle(input, init);
            if (init?.method === 'PATCH' && response?.ok) {
                const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
                if (patch.mode === 'owner' && patch.ownerMetadata?.t === 'plain' && patch.expectedOwnerMetadata?.t === 'plain') {
                    const readEffect = (metadata: SessionOwnerMetadataV1) => {
                        if (section === 'notes') return readSessionRolesV1(metadata)?.notes;
                        if (section === 'memory') return metadata.work?.memoryEnabled;
                        if (section === 'context') return metadata.work?.promptStack;
                        return metadata.work?.voicePreference;
                    };
                    if (JSON.stringify(readEffect(patch.ownerMetadata.v)) !== JSON.stringify(readEffect(patch.expectedOwnerMetadata.v))) {
                        ownerWrites.push(new URL(String(input)).pathname);
                    }
                }
            }
            return response;
        });
        const providerId = 'happier.voice.google/google-cloud-tts';
        const provider = createDefaultVoiceProviderRegistry().get(providerId)?.providerSettings;
        if (!provider) throw new Error('Voice settings declaration missing');
        const baseVoice = voiceSettingsParse({ providerId: 'local_conversation', providers: {
            [providerId]: { schemaVersion: provider.schemaVersion, config: { ...provider.defaultConfig, voiceName: 'en-US-Neural2-A' } },
        } });
        const localVoice = readLocalConversationVoiceSettings(baseVoice);
        const voice = writeLocalConversationVoiceSettings(baseVoice, { ...localVoice, tts: { ...localVoice.tts, provider: providerId } });
        const disposeLoader = await installRealActionExecutorModuleLoader();
        const account = await createSecretSettingsTestHarness({
            accountId, mode: 'plain', voiceEnabled: true,
            settings: settingsParse({ experiments: true, featureToggles: { voice: true }, voiceSettingsV1: voice }),
            features: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }),
            handleRequest: async (route, init) => {
                if (route === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
                if (route === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
                    return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [{
                        ...check, ...matching, triggerRevision: 1, workflowId: 'setup-workflow', workflowRevision: 1, ownerAccountId: accountId,
                        ownDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                            binding: { v: 1, ...check, triggerRevision: 1, triggerKind: 'action' }, definition: { kind: 'action', ...matching } }),
                    }] }));
                }
                if (route === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) {
                    const { triggers } = AutomationActionAdmitRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    return Response.json(AutomationActionAdmitResultV1Schema.parse({ results: triggers.map(trigger => ({
                        automationId: trigger.automationId, triggerId: trigger.triggerId, kind: 'admitted', runId,
                    })) }));
                }
                if (route === '/v3/automations/runs/workflow-storage') {
                    const operation = JSON.parse(String(init?.body));
                    if (operation.operation !== 'wait' || operation.runId !== runId) return null;
                    return Response.json({ observation: 'terminal', run: createWorkflowRunSummaryFixture({ id: runId,
                        ownerAccountId: accountId, origin: { kind: 'automation', automationId: check.automationId },
                        state: 'failed', workflowCustodyState: 'settled', finishedAt: '2026-09-08T10:01:00.000Z',
                    }) });
                }
                return sessionRequest(`https://fixture.invalid${route}`, init);
            },
        });
        try {
            const serverId = account.scope.serverId;
            await updateEffectiveHomeViewState(() => ({ version: 1, groups: [], activeTargetKind: 'server', activeTargetId: serverId }), { scope: 'device' });
            storage.setState({ isDataReady: true, settingsVersion: 1 });
            applyProjectAccountRowsFixture(storage);
            const notes = {
                id: 'notes-doc', title: 'Release notes', ownerAccountId: accountId, access: 'owner' as const,
                header: { v: 1, kind: 'prompt_doc.v2', title: 'Release notes' }, body: null,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true as const,
            };
            account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(notes, accountId));
            storage.getState().applyArtifacts([notes]);
            applyPromptLibraryCatalogSnapshot({ serverId, accountId }, {
                catalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] }, rawSettings: {}, sourceSettingsVersion: 1,
            }, true);
            const session = createSessionFixture({ serverId, metadataVersion: 5, metadataLayoutVersion: 1,
                ownerMetadataView: { path: '/worktree', host: 'localhost', work: { memoryEnabled: false,
                    promptStack: [{ id: 'session.notes', ref: { kind: 'doc', artifactId: 'notes-doc', serverId }, enabled: true, placement: 'system_append' }],
                    voicePreference: { providerContributionId: providerId, settingFieldPath: 'voiceName', value: 'en-US-Neural2-D' },
                } } });
            sessionHttp.replaceSession(session.id, createPlainSessionWithDisplayRecordFixture({
                id: session.id, metadata: session.ownerMetadataView!, metadataVersion: session.metadataVersion, agentStateVersion: session.agentStateVersion,
            }));
            storage.setState({ sessions: { ...storage.getState().sessions, [session.id]: session } });
            notesRpc.mockReset();
            notesRpc.mockImplementation(async ({ serverId: targetHome, sessionId, method, payload }) => {
                expect({ targetHome, sessionId, method }).toEqual({ targetHome: serverId, sessionId: session.id, method: 'session.notes.set' });
                expect(RoleActionInputSchemasV1['session.notes.set'].parse(payload)).toEqual({ sessionId, notes: 'Keep the release branch clean' });
                return RoleActionOutputSchemasV1['session.notes.set'].parse({ updated: true });
            });
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
                <ModalProvider><SessionSetupSections session={session} serverId={serverId} /></ModalProvider>
            </InjectedAuthProvider>);
            try {
                const controls = {
                    notes: 'session-work-notes.add',
                    memory: 'session-work-memory.enabled.switch',
                    context: 'session-work-context.entry.session.session.notes.enabled',
                    voice: 'session-work-voice.picker',
                };
                if (!screen.findByTestId(controls[section])) await screen.pressByTestIdAsync(`session-work-${section}:row`);
                await vi.waitFor(() => expect(screen.findByTestId(controls[section])).not.toBeNull());
                if (section === 'notes') {
                    await screen.pressByTestIdAsync(controls.notes);
                    await act(async () => { screen.findByTestId('session-work-notes.field')!.props.onChangeText('Keep the release branch clean'); });
                    await act(async () => { screen.findByTestId('session-work-notes.save')!.props.onPress(); });
                } else if (section === 'voice') {
                    await act(async () => { screen.findAllByType(DropdownMenu).find(node => node.props.testID === controls.voice)!.props.onSelect('__follow__'); });
                } else {
                    await act(async () => { screen.findByTestId(controls[section])!.props.onValueChange(section === 'memory'); });
                }
                const readApproval = () => account.artifacts.list().flatMap(row => {
                    const body = account.artifacts.readPlainBody(row.id);
                    const request = body && ApprovalRequestV2Schema.safeParse(JSON.parse(body));
                    return request && request.success ? [{ id: row.id, request: request.data }] : [];
                });
                await vi.waitFor(() => expect(readApproval()).toMatchObject([{ request: { actionId, status: 'open',
                    automaticChecks: { phase: 'override', results: [{ ...check, runId, outcome: 'failed' }] },
                } }]));
                expect(ownerWrites).toEqual([]);
                expect(notesRpc).not.toHaveBeenCalled();
                const reviewControl = `session-work-${section}.approval.open`;
                await vi.waitFor(() => expect(screen.findByTestId(reviewControl)).not.toBeNull());
                if (section === 'notes') expect(screen.findByTestId('session-work-notes.field')?.props.value).toBe('Keep the release branch clean');
                if (decision === 'leave') {
                    await screen.unmount();
                    expect(readApproval()[0]?.request.status).toBe('open');
                    expect(ownerWrites).toEqual([]);
                    return;
                }
                const decided = await decideApprovalAsInbox(serverId, readApproval()[0]!.id, decision);
                expect(decided).toMatchObject({
                    ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' },
                });
                await vi.waitFor(() => expect(screen.findByTestId(reviewControl)).toBeNull());
                if (section === 'notes') {
                    expect(notesRpc).toHaveBeenCalledTimes(decision === 'approve' ? 1 : 0);
                    await vi.waitFor(() => expect(Boolean(screen.findByTestId('session-work-notes.field'))).toBe(decision === 'reject'));
                } else {
                    expect(ownerWrites).toEqual(decision === 'approve' ? ['/v2/sessions/' + session.id] : []);
                }
            } finally { await screen.unmount(); }
        } finally {
            resetPromptLibraryCatalogEngineForTests();
            resetPromptLibraryCatalogSnapshotsForTests();
            disposeLoader();
            await account.dispose();
        }
    });
});
