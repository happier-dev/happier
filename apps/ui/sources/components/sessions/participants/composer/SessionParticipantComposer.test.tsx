import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { MENTION_KIND_V1, buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { sync as syncInstance } from '@/sync/sync';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { Modal } from '@/modal';
import * as serverScopedMachineRpc from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { t } from '@/text';
import {
    applyComposerPresentationTransaction,
    createComposerPresentationHostHandlers,
    createComposerPresentationTransactionApplier,
    readMountedComposerPickedAttachments,
    readComposerPresentationSnapshot,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import {
    attachBrowserContextToComposer,
    captureBrowserPageReference,
    createBrowserContextState,
    markBrowserContextViewNavigation,
    type BrowserContextState,
} from '@/sync/domains/browser/context';
import {
    DaemonPluginUiComposerSurfaceCatalogEntryV1Schema,
    type DaemonPluginUiComposerSurfaceCatalogEntryV1,
    type PluginProjectionV2,
    type PluginProjectedComposerAttachmentEntryV1,
    type PluginProjectedComposerRegionEntryV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    type BrowserAdapterCapabilitiesV1} from '@happier-dev/protocol/browser/adapters/v1';
import {
    type BrowserContextCapabilities} from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    installSessionActionsCommonModuleMocks,
    resetSessionActionsCommonModuleMockState,
} from '../../actions/sessionActionsTestHelpers';
import {
    clearSessionAttachmentDrafts,
    readSessionAttachmentDrafts,
    sessionAttachmentDraftKey,
    writeSessionAttachmentDrafts,
} from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { flushAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import {
    createEphemeralComposerDocumentOwner,
    promoteAcceptedComposerDocument,
    type MutableComposerDocumentOwner,
} from '@/components/sessions/composer/composerDocumentOwner';
import type { ParticipantComposerPreparedSubmission } from './SessionParticipantComposer';
import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const agentInputSpy = vi.fn();
const modalAlertSpy = vi.fn<typeof Modal.alert>();
const secureStorageBoundary = createDesktopSecureStorageBoundary();
type SubmitMessage = typeof syncInstance.submitMessage;
const acceptedSubmission: Awaited<ReturnType<SubmitMessage>> = {
    type: 'success', persistence: 'pending', wake: { attempted: false, state: 'not_needed' },
};
const syncSubmitMessageSpy = vi.fn<SubmitMessage>(async () => acceptedSubmission);
const sessionExecutionRunSendSpy = vi.fn<
    (sessionId: string, request: { runId: string; message: string; delivery?: 'prompt' | 'steer_if_supported' | 'interrupt' }) => Promise<{ ok: boolean; error?: string }>
>(async () => ({ ok: true }));
const isExecutionRunNotRunningSendErrorSpy = vi.fn(() => false);
const randomUUIDSpy = vi.hoisted(() => vi.fn(() => 'participant-composer-scope'));
const machineRpcWithServerScopeSpy = vi.hoisted(() => vi.fn<
    (params: unknown) => Promise<unknown>
>(async () => ({})));
const sessionAttachmentsUploadFileSpy = vi.hoisted(() => vi.fn());
const participantDaemonProjectionState = vi.hoisted(() => ({
    current: null as unknown,
}));
const participantAccountBindingState = vi.hoisted(() => ({
    accountId: 'account-1',
    bindings: new Map<string, Readonly<{
        serverId: string;
        accountId: string;
        scope: Readonly<{ serverId: string; accountId: string }>;
        isCurrent: () => boolean;
        onRetire: () => Readonly<{ dispose: () => void }>;
    }>>(),
}));
const pluginSurfaceHostSpy = vi.hoisted(() => vi.fn());
const participantFeatureFixture = vi.hoisted(() => ({ useHomeSnapshots: false }));

const issueAttachmentCatalogEntry = {
    id: 'acme.issues/issue',
    pluginId: 'acme.issues',
    identity: { pluginId: 'acme.issues', localId: 'issue' },
    occurrenceId: 'issues-generation-1',
    definition: {
        id: 'issue',
        title: 'Issue',
        icon: 'file',
        cardinality: 'many',
        valueSchema: {
            type: 'object',
            required: ['issueId'],
            properties: { issueId: { type: 'integer' } },
            additionalProperties: false,
        },
    },
} satisfies PluginProjectedComposerAttachmentEntryV1;

const participantRegion = {
    id: 'acme.issues/participant-region',
    pluginId: 'acme.issues',
    identity: { pluginId: 'acme.issues', localId: 'participant-region' },
    occurrenceId: 'issues-generation-1',
    definition: {
        id: 'participant-region',
        placement: 'beforeComposer',
        renderer: { renderer: 'participant-region-renderer' },
        scopes: ['participantMessage'],
    },
} satisfies PluginProjectedComposerRegionEntryV1;

function createParticipantComposerCatalogEntry(): DaemonPluginUiComposerSurfaceCatalogEntryV1 {
    return DaemonPluginUiComposerSurfaceCatalogEntryV1Schema.parse({
        contribution: participantRegion.identity,
        occurrenceId: participantRegion.occurrenceId,
        projectionGeneration: 7,
        role: 'region',
        rendererChain: [{ pluginId: 'acme.issues', localId: 'participant-region-renderer' }],
        selectedRenderer: {
            identity: { pluginId: 'acme.issues', localId: 'participant-region-renderer' },
            renderer: {
                kind: 'declarative',
                contributionId: 'participant-region-renderer',
            },
            availability: { state: 'available', reason: 'available', diagnostics: [] },
        },
        executionOrigin: {
            serverIdentityId: 'srv_server-1',
            materializationRef: {
                machineId: 'machine-1',
                materializationId: 'issues-materialization-1',
                pluginId: 'acme.issues',
            },
        },
        resourceCapability: { readable: true, dynamic: true },
        contributorTargetedContributions: {
            target: {
                pluginId: 'acme.issues',
                occurrenceId: 'issues-generation-1',
                sourceCustody: { kind: 'development', registeredRootId: 'issues-root' },
            },
            points: [],
        },
    });
}

function currentParticipantDaemonProjection(entriesById: Readonly<Record<string, PluginProjectedComposerAttachmentEntryV1>>) {
    const pluginProjectionV2: PluginProjectionV2 = {
        v: 2,
        generation: 7,
        installedPackagesById: {},
        agentsById: {},
        actionsById: {},
        resourcesById: {},
        settingsById: {},
        familiesById: {
            composerAttachments: { family: 'composerAttachments', entriesById },
            composerRegions: {
                family: 'composerRegions',
                entriesById: { [participantRegion.id]: participantRegion },
            },
        },
        contributionIntrospection: {
            version: 1,
            generation: 7,
            contributions: [{
                version: 1,
                occurrenceId: '7',
                contribution: {
                    kind: 'localId',
                    pluginId: 'acme.issues',
                    family: 'composerReferences',
                    qualifiedId: 'acme.issues/issues',
                    localId: 'issues',
                },
                progression: { declared: true, normalized: true, merged: true },
                registration: { requirement: 'required', state: 'bound', occurrenceId: '7' },
                activation: { state: 'active', occurrenceId: '7' },
                projection: { state: 'projected' },
                presentation: {
                    kind: 'composerReference',
                    title: 'Issues',
                    icon: 'search',
                    triggers: ['@'],
                },
                consumer: 'composer-reference-host',
                platforms: ['cli', 'web'],
                diagnostics: [],
            }],
            diagnostics: [],
        },
        diagnostics: [],
    };
    return {
        phase: 'ready' as const,
        inputs: publishDaemonMergedProjectionInputs({
            projection: pluginProjectionV2,
            composerSurfaceCatalog: [createParticipantComposerCatalogEntry()],
        }),
    };
}

function createIssueAttachmentTransactionApplier() {
    return createComposerPresentationTransactionApplier({
        composerAttachmentsById: {
            [issueAttachmentCatalogEntry.id]: {
                ...issueAttachmentCatalogEntry,
                valueValidator: () => true,
            },
        },
    });
}

const participantComposerRef = {
    kind: 'participantMessage' as const,
    sessionId: 's1',
    instanceId: 'participant-composer-scope',
};

/** A stored draft tells its edits apart by id; the composer itself takes the first one. */
function useUniqueIdsAfterComposer() {
    let next = 0;
    randomUUIDSpy.mockImplementation(() => `id-${next += 1}`).mockReturnValueOnce('participant-composer-scope');
}

async function seedParticipantComposerSemanticSnapshot() {
    const initial = readComposerPresentationSnapshot(participantComposerRef);
    if (!initial) throw new Error('expected mounted participant composer target');
    await act(async () => {
        expect(applyComposerPresentationTransaction({
            ref: participantComposerRef,
            transaction: {
                expectedRevision: initial.revision,
                operations: [
                    { kind: 'text.set', text: 'Captured participant @issue @new' },
                    {
                        kind: 'reference.insert',
                        reference: {
                            kind: 'partner.reference',
                            ref: 'partner:issue-42',
                            token: '@issue',
                            start: 21,
                            end: 27,
                            label: 'Issue #42',
                        },
                    },
                ],
            },
        }).status).toBe('applied');
        await flushHookEffects({ cycles: 1, turns: 1 });
    });
    const withReference = readComposerPresentationSnapshot(participantComposerRef);
    if (!withReference) throw new Error('expected participant reference snapshot');
    await act(async () => {
        expect(createIssueAttachmentTransactionApplier().apply({
            ref: participantComposerRef,
            admittedContributor: {
                identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                occurrenceId: 'issues-generation-1',
            },
            transaction: {
                expectedRevision: withReference.revision,
                operations: [{
                    kind: 'attachment.add',
                    attachmentLocalId: 'issue',
                    value: {
                        key: '42',
                        value: { issueId: 42 },
                        presentation: { label: 'Issue #42' },
                    },
                }],
            },
        }).status).toBe('applied');
        await flushHookEffects({ cycles: 1, turns: 1 });
    });
    const submitted = readComposerPresentationSnapshot(participantComposerRef);
    if (!submitted) throw new Error('expected participant semantic snapshot');
    return submitted;
}

const contextCapabilities = {
    enabled: true,
    available: true,
    supportedContextKinds: ['browserPageReference'],
    supportedAdapterKinds: ['localPreview'],
    screenshot: {
        supported: false,
        requiresAttachmentUploads: true,
    },
    text: {
        maxSelectionChars: 2048,
        maxSummaryChars: 8192,
    },
    disabledReasons: [],
    policyDeniedReasons: [],
} satisfies BrowserContextCapabilities;

const adapterCapabilities = {
    adapterKind: 'localPreview',
    supportedTargetKinds: ['localServicePreview'],
    supportedRenderEngines: ['webIframe'],
    navigation: {
        canNavigate: true,
        canGoBack: false,
        canGoForward: false,
        canReload: true,
        canStop: false,
    },
    diagnosticsFidelityByFamily: {
        pageInfo: 'previewProxy',
    },
    contextKinds: ['browserPageReference'],
    inputRouting: 'none',
    supportsDownloads: false,
    supportsUploads: false,
    supportsPopups: false,
    supportsPermissions: false,
    supportsStreamingDisplay: false,
    disabledReasons: [],
} satisfies BrowserAdapterCapabilitiesV1;

function createAttachedBrowserContextState(options: Readonly<{ stale?: boolean }> = {}): BrowserContextState {
    const captured = captureBrowserPageReference({
        state: createBrowserContextState(),
        browserContextEnabled: true,
        contextCapabilities,
        adapterCapabilities,
        viewId: 'view_1',
        target: {
            kind: 'localServicePreview',
            targetId: 'preview_1',
            sessionId: 's1',
            machineId: 'machine_1',
            display: {
                title: 'Dashboard',
                addressLabel: 'localhost:5173',
            },
        },
        page: {
            url: 'https://preview.localhost.test/dashboard?token=secret#panel',
            title: 'Dashboard',
            navigationGeneration: 2,
            capturedAtMs: 4_000,
        },
    });
    if (captured.status !== 'captured') throw new Error('failed to build browser context fixture');

    const attached = attachBrowserContextToComposer(captured.state, {
        attachmentId: 'attachment_1',
        contextId: captured.itemId,
    });
    if (attached.status !== 'attached') throw new Error('failed to attach browser context fixture');

    return options.stale === true
        ? markBrowserContextViewNavigation(attached.state, {
            viewId: 'view_1',
            navigationGeneration: 3,
        })
        : attached.state;
}

installSessionActionsCommonModuleMocks({
    text: () => vi.importActual<typeof import('@/text')>('@/text'),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { alert: modalAlertSpy } }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: ({ children, ...props }: { children?: React.ReactNode }) => React.createElement('View', props, children),
        });
    },
});

vi.mock('@/components/sessions/agentInput', () => ({
    AgentInput: (props: unknown) => {
        agentInputSpy(props);
        return React.createElement('AgentInput', props as Record<string, unknown>);
    },
}));

// The participant contract asserts its own projection and physical target.
// Popover chrome is separately covered by the AgentInput primitive.
vi.mock('@/components/sessions/agentInput/components/AgentInputContentPopover', () => ({
    AgentInputContentPopover: (props: Readonly<{ content: () => React.ReactNode }>) => (
        <>{props.content()}</>
    ),
}));
vi.mock('@/components/sessions/agentInput/components/AgentInputPopoverSurface', () => ({
    AgentInputPopoverSurface: (props: Readonly<{ children?: React.ReactNode }>) => <>{props.children}</>,
}));

vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
    useDaemonMergedProjectionInputs: () => participantDaemonProjectionState.current,
}));
vi.mock('@/components/plugins/surfaces/PluginSurfaceHost', () => ({
    PluginSurfaceHost: (props: Record<string, unknown>) => {
        pluginSurfaceHostSpy(props);
        return React.createElement('PluginSurfaceHost', props);
    },
}));
// Composer-control chrome and contextual Resource transport have their own
// owner suites. This consumer test keeps the real catalog-to-physical-mount
// projection while replacing those already-covered descendants.
vi.mock('@/components/plugins/actions/pluginContributedActionComposerChips', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/plugins/actions/pluginContributedActionComposerChips')>(),
    createPluginContributedActionComposerChips: () => [],
}));
vi.mock('@/components/plugins/surfaces/PluginContextualResourceStoreProvider', () => ({
    PluginContextualResourceStoreProvider: (props: Readonly<{ children?: React.ReactNode }>) => <>{props.children}</>,
    PluginContextualResourceState: (props: Readonly<{
        children: (snapshot: null) => React.ReactNode;
    }>) => <>{props.children(null)}</>,
}));
vi.mock('@/components/sessions/model/useSessionMachineTarget', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/sessions/model/useSessionMachineTarget')>(),
    useSessionMachineTarget: () => ({ machineId: 'machine-1' }),
}));
vi.mock('@/hooks/server/useFeatureEnabled', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/server/useFeatureEnabled')>();
    return {
        useFeatureEnabled: (...args: Parameters<typeof actual.useFeatureEnabled>) => participantFeatureFixture.useHomeSnapshots
            ? actual.useFeatureEnabled(...args)
            : args[0] === 'attachments.uploads',
    };
});
vi.mock('@/components/sessions/files/useSessionFileUploadAvailability', () => ({
    useSessionFileUploadAvailability: () => true,
}));
vi.mock('@/components/sessions/attachments/AttachmentFilePicker', () =>
    import('@/components/sessions/attachments/AttachmentFilePicker.web'));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/scope/useServerCredentialAccountScopes')>(),
    useServerCredentialAccountScopeBindings: (serverIds: readonly string[]) => new Map(serverIds.map(serverId => {
        const accountId = participantAccountBindingState.accountId;
        const key = JSON.stringify([serverId, accountId]);
        let binding = participantAccountBindingState.bindings.get(key);
        if (!binding) {
            binding = { serverId, accountId, scope: { serverId, accountId },
                isCurrent: () => participantAccountBindingState.accountId === accountId,
                onRetire: () => ({ dispose: () => undefined }) };
            participantAccountBindingState.bindings.set(key, binding);
        }
        return [serverId, binding];
    })),
}));
// Only the active-scope read is stubbed, for the host-primary case; every other read stays the module's own.
const activeScopeState = vi.hoisted(() => ({ value: null as null | Readonly<{ serverId: string; accountId: string }> }));
vi.mock('@/sync/domains/scope/activeServerAccountScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>();
    return { ...actual, getActiveServerAccountScope: () => activeScopeState.value ?? actual.getActiveServerAccountScope() };
});
vi.mock('@/sync/domains/transfers/ops/uploadSessionAttachment', () => ({
    sessionAttachmentsUploadFile: (args: unknown) => sessionAttachmentsUploadFileSpy(args),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => 'server-1',
}));

vi.mock('@/sync/ops/sessionExecutionRuns', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/sessionExecutionRuns')>(),
    sessionExecutionRunSend: (...args: Parameters<typeof sessionExecutionRunSendSpy>) => sessionExecutionRunSendSpy(...args),
    isExecutionRunNotRunningSendError: (...args: Parameters<typeof isExecutionRunNotRunningSendErrorSpy>) => isExecutionRunNotRunningSendErrorSpy(...args),
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        submitMessage: (...args: Parameters<SubmitMessage>) => syncSubmitMessageSpy(...args),
        // The Home holds nothing of a refused Send.
        fetchPendingMessages: async () => {},
    },
}));

vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

vi.mock('@/platform/randomUUID', () => ({
    randomUUID: () => randomUUIDSpy(),
}));

describe('SessionParticipantComposer', () => {
    beforeEach(() => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secureStorageBoundary.invoke });
        resetSessionActionsCommonModuleMockState();
        // Presentation imports this RPC module before the shared factories run.
        vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope')
            .mockImplementation(params => machineRpcWithServerScopeSpy(params) as never);
        agentInputSpy.mockClear();
        modalAlertSpy.mockClear();
        syncSubmitMessageSpy.mockClear();
        sessionExecutionRunSendSpy.mockClear();
        isExecutionRunNotRunningSendErrorSpy.mockClear();
        randomUUIDSpy.mockReset().mockReturnValue('participant-composer-scope');
        sessionAttachmentsUploadFileSpy.mockReset();
        sessionAttachmentsUploadFileSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/messages/first-input-1/notes.txt',
            sizeBytes: 5,
            sha256: 'sha-notes',
            attachmentHandle: { v: 1, sessionId: 's1', id: 'issued-notes' },
        });
        machineRpcWithServerScopeSpy.mockReset();
        machineRpcWithServerScopeSpy.mockResolvedValue({});
        pluginSurfaceHostSpy.mockClear();
        participantAccountBindingState.accountId = 'account-1';
        participantAccountBindingState.bindings.clear();
        participantDaemonProjectionState.current = currentParticipantDaemonProjection({
            [issueAttachmentCatalogEntry.id]: issueAttachmentCatalogEntry,
        });
    });

    it('admits execution-run sends through canonical Session input with the exact target and delivery', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            executionRunRequestedAction={{ v: 1, kind: 'send_now' }}
            initialLocalId="first-input-1"
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Refine the current review');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        // The composer's persisted delivery selection is normalized into the one
        // canonical pending vocabulary; `interrupt` means cancel-then-send, which is
        // `send_now`, not a Run-only delivery word.
        await vi.waitFor(() => expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Refine the current review',
            undefined,
            expect.objectContaining({
                happier: expect.objectContaining({
                    kind: 'participant_message.v1',
                }),
            }),
            expect.objectContaining({
                recipient: { kind: 'execution_run', runId: 'run_1' },
                requestedAction: { v: 1, kind: 'send_now' },
                callerSurface: 'participant_composer',
                localId: 'first-input-1',
            }),
        ));
        expect(sessionExecutionRunSendSpy).not.toHaveBeenCalled();
    });

    it.each([true, false])('uses the Run Home for the picker and drop/paste intake (Run uploads enabled: %s)', async (runUploadsEnabled) => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const focusedHome = await selectActiveTestHomeForTests('https://focused-attachments.test');
        const runHome = await upsertServerProfile({ serverUrl: 'https://run-attachments.test', name: 'Run Home' });
        for (const [serverId, enabled] of [[focusedHome.id, !runUploadsEnabled], [runHome.id, runUploadsEnabled]] as const) {
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
                features: createRootLayoutFeaturesResponse({ features: { attachments: { uploads: { enabled } } } }),
            } });
        }
        participantFeatureFixture.useHomeSnapshots = true;
        const scope = { serverId: runHome.id, accountId: 'account-1', sessionId: 's1', occurrenceId: 'run-home-attachments' };
        const screen = await renderScreen(<SessionParticipantComposer
            sessionId={scope.sessionId}
            serverId={scope.serverId}
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            draftOccurrenceId={scope.occurrenceId}
        />);
        try {
            const readInput = () => agentInputSpy.mock.lastCall?.[0] as {
                extraActionChips: readonly AgentInputExtraActionChip[];
                onAttachmentsAdded?: (files: readonly File[]) => void;
            };
            const picker = screen.tree.root.findAllByType('input');
            const attach = readInput().extraActionChips.find(chip => chip.key === 'attachments-add');
            if (runUploadsEnabled) {
                expect(attach).toBeDefined();
                expect(picker).toHaveLength(1);
                const intake = readInput().onAttachmentsAdded;
                expect(intake).toBeTypeOf('function');
                const pick = new File(['pick'], 'picked.txt');
                const drop = new File(['drop'], 'dropped.txt');
                const paste = new File(['paste'], 'pasted.txt');
                await act(async () => {
                    picker[0].props.onChange({ target: { files: [pick], value: pick.name } });
                    intake?.([drop]);
                    intake?.([paste]);
                });
                expect(readSessionAttachmentDrafts(scope).map(draft => draft.source))
                    .toEqual([pick, drop, paste].map(file => ({ kind: 'web', file })));
            } else {
                expect(attach).toBeUndefined();
                expect(picker).toHaveLength(0);
                expect(readInput().onAttachmentsAdded).toBeUndefined();
                expect(readSessionAttachmentDrafts(scope)).toEqual([]);
            }
        } finally {
            await screen.unmount();
            participantFeatureFixture.useHomeSnapshots = false;
            clearSessionAttachmentDrafts(scope);
            deleteServerFeaturesSnapshot({ serverId: runHome.id });
            deleteServerFeaturesSnapshot({ serverId: focusedHome.id });
        }
    });

    it('uploads an immediately attached file through the ordinary Session transfer owner before admitting the exact Run input', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        syncSubmitMessageSpy.mockImplementation(async (...args) => {
            args[4]?.onOutboundHandoff?.({ persistence: 'pending', localId: 'first-input-1' });
            return acceptedSubmission;
        });

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            initialLocalId="first-input-1"
            draftOccurrenceId="run-draft-1"
        />);

        const props = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded: (files: readonly File[]) => void;
            onSend: (options?: { inputTextOverride?: string }) => void;
        };
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
        await act(async () => {
            props.onAttachmentsAdded([file]);
            // Sending in the same turn proves the process-local attachment
            // owner, rather than a later React render, owns admission state.
            props.onSend({ inputTextOverride: 'Inspect the final edit' });
            await flushHookEffects({ cycles: 4, turns: 2 });
        });

        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1',
            sessionTarget: {
                serverId: 'server-1',
                accountId: 'account-1',
                sessionId: 's1',
            },
            messageLocalId: 'first-input-1',
            file: expect.objectContaining({ kind: 'web', file }),
        }));
        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Inspect the final edit',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({ sessionAttachments: [expect.objectContaining({ sessionId: 's1' })] }),
            }),
            expect.objectContaining({
                serverId: 'server-1',
                localId: 'first-input-1',
                recipient: { kind: 'execution_run', runId: 'run_1' },
            }),
        );
    });

    it('keeps a replacement picture after the original upload is accepted', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const { replaceComposerPicture } = await import('@/components/sessions/composer/replaceComposerPicture');
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const draftScope = { ...scope, sessionId: 's1', occurrenceId: 'marked-picture' };
        activeScopeState.value = scope;
        const upload = createDeferred<{
            success: true;
            path: string;
            sizeBytes: number;
            sha256: string;
            attachmentHandle: { v: 1; sessionId: string; id: string };
        }>();
        sessionAttachmentsUploadFileSpy.mockReturnValueOnce(upload.promise);
        const replacement = { kind: 'memory', name: 'marked.png', mimeType: 'image/png', bytes: new Uint8Array([9, 8, 7]) } as const;
        const readAttachments = () => readMountedComposerPickedAttachments({ scope, ref: participantComposerRef, editable: false });
        const submitted = vi.fn(async (submission: ParticipantComposerPreparedSubmission) => {
            expect.soft(readAttachments()?.getDraftsSnapshot()).toEqual([{
                id: pictureId, source: replacement, sourceRevision: expect.any(String), status: 'pending',
            }]);
            submission.onOutboundHandoff();
        });
        const composer = () => <SessionParticipantComposer sessionId="s1" serverId="server-1" canSendMessages
            recipient={null} initialLocalId="marked-picture" draftOccurrenceId="marked-picture" submitPreparedMessage={submitted} />;
        const screen = await renderScreen(composer());
        const input = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded(files: readonly File[]): void;
            onSend(): Promise<void>;
        };
        const original = new File(['picture'], 'original.png', { type: 'image/png' });
        await act(async () => { input.onAttachmentsAdded([original]); });
        const attachments = readAttachments()!;
        const pictureId = attachments.getDraftsSnapshot()[0]!.id;
        await act(async () => { void input.onSend(); await flushHookEffects({ cycles: 4, turns: 2 }); });
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledWith(expect.objectContaining({
            file: expect.objectContaining({ kind: 'web', file: original }),
        }));
        await act(async () => {
            expect(replaceComposerPicture({ ...attachments, kind: 'picked', attachmentId: pictureId }, { source: replacement })).toBe(true);
        });
        await act(async () => {
            upload.resolve({ success: true, path: '.happier/uploads/messages/marked-picture/original.png',
                sizeBytes: original.size, sha256: 'original-sha', attachmentHandle: { v: 1, sessionId: 's1', id: 'original-handle' } });
            await flushHookEffects({ cycles: 4, turns: 2 });
        });
        expect(submitted).toHaveBeenCalledTimes(1);
        await screen.unmount();
        const reopened = await renderScreen(composer());
        expect(readAttachments()?.getDraftsSnapshot()).toMatchObject([{ id: pictureId, source: replacement, status: 'pending' }]);
        await reopened.unmount();
        activeScopeState.value = null;
        clearSessionAttachmentDrafts(draftScope);
    });

    it('settles a scoped upload silently when its composer is withdrawn', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        sessionAttachmentsUploadFileSpy.mockImplementationOnce(async (args: { signal: AbortSignal }) =>
            await new Promise((_resolve, reject) => {
                args.signal.addEventListener('abort', () => reject(args.signal.reason), { once: true });
            }));
        const screen = await renderScreen(<SessionParticipantComposer sessionId="s1" serverId="server-1"
            canSendMessages recipient={{ kind: 'execution_run', runId: 'run_1' }}
            initialLocalId="first-input-1" draftOccurrenceId="cancel-upload" />);
        const props = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded: (files: readonly File[]) => void;
            onSend: (options?: { inputTextOverride?: string }) => void;
        };
        await act(async () => {
            props.onAttachmentsAdded([new File(['hello'], 'notes.txt')]);
            props.onSend({ inputTextOverride: 'Inspect this file' });
            await flushHookEffects({ cycles: 4, turns: 2 });
        });
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledOnce();
        await screen.unmount();
        await act(async () => { await flushHookEffects({ cycles: 4, turns: 2 }); });
        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it('hands a post-capture edit to the known Run document after a delayed upload admits the captured input', async () => {
        const upload = createDeferred<{
            success: true;
            path: string;
            sizeBytes: number;
            sha256: string;
            attachmentHandle: { v: 1; sessionId: string; id: string };
        }>();
        sessionAttachmentsUploadFileSpy.mockReturnValueOnce(upload.promise);
        const runOwner: { current: MutableComposerDocumentOwner | null } = { current: null };
        let admittedDraft: ParticipantComposerPreparedSubmission['draft'] | null = null;
        const submitPreparedMessage = vi.fn(async (submission: ParticipantComposerPreparedSubmission) => {
            admittedDraft = submission.draft;
            const destination = createEphemeralComposerDocumentOwner({
                ref: { kind: 'participantMessage', sessionId: 's1', instanceId: 'run-1' },
                capabilities: { text: true, references: true, attachments: true, submit: true },
                initialDocument: {
                    text: submission.draft.text,
                    structuredInputMentions: submission.draft.mentions,
                    composerAttachments: submission.draft.attachments,
                },
            });
            const destinationAcceptedCurrentness = destination.captureCurrentness();
            const residual = submission.onOutboundHandoff();
            promoteAcceptedComposerDocument({
                residual: {
                    text: residual.text,
                    structuredInputMentions: residual.mentions,
                    composerAttachments: residual.attachments,
                },
                destination,
                destinationAcceptedCurrentness,
            });
            runOwner.current = destination;
        });
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={null}
            initialLocalId="first-input-1"
            draftOccurrenceId="rowless-draft-1"
            submitPreparedMessage={submitPreparedMessage}
        />);

        let input = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded: (files: readonly File[]) => void;
            onChangeText: (text: string) => void;
            onSend: () => Promise<void>;
        };
        await act(async () => {
            input.onAttachmentsAdded([new File(['hello'], 'notes.txt', { type: 'text/plain' })]);
            input.onChangeText('A');
        });
        input = agentInputSpy.mock.lastCall?.[0] as typeof input;
        let sending: Promise<void> | undefined;
        act(() => { sending = input.onSend(); });
        await act(async () => {
            await Promise.resolve();
        });
        expect(submitPreparedMessage).not.toHaveBeenCalled();

        input = agentInputSpy.mock.lastCall?.[0] as typeof input;
        await act(async () => {
            input.onChangeText('B');
        });
        upload.resolve({
            success: true,
            path: '.happier/uploads/messages/first-input-1/notes.txt',
            sizeBytes: 5,
            sha256: 'sha-notes',
            attachmentHandle: { v: 1, sessionId: 's1', id: 'issued-notes' },
        });
        await act(async () => {
            await sending;
            await flushHookEffects({ cycles: 4, turns: 2 });
        });

        expect(admittedDraft).toMatchObject({ text: 'A' });
        expect(runOwner.current?.read().document.text).toBe('B');
        expect(readComposerPresentationSnapshot(participantComposerRef)?.text).toBe('B');
    });

    it('admits a separate sticker through the participant owner and keeps the existing draft', async () => {
        const { buildExpressionAttachment } = await import('@/components/expressions/expressionChoice');
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const sticker = buildExpressionAttachment({
            kind: 'pack_asset', packId: 'launch-crew', assetId: 'ship-it', version: '2', label: 'Ship it',
        }, 'Sticker');
        const draftEmoji = buildExpressionAttachment({
            kind: 'pack_asset', packId: 'launch-crew', assetId: 'thinking', version: '2', label: 'Thinking',
        }, 'Emoji');
        const recipient = { kind: 'execution_run', runId: 'run_1' } as const;
        const submitPreparedMessage = vi.fn(async (submission: ParticipantComposerPreparedSubmission) => {
            submission.onOutboundHandoff();
        });
        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={recipient}
            initialLocalId="existing-reply"
            submitPreparedMessage={submitPreparedMessage}
        />);
        const input = () => agentInputSpy.mock.lastCall?.[0] as React.ComponentProps<typeof import('@/components/sessions/agentInput').AgentInput>;

        await act(async () => {
            input().onChangeText?.('Keep this unfinished reply');
            input().onExpressionAttachment?.(draftEmoji, 'draft');
        });
        await act(async () => {
            input().onExpressionAttachment?.(sticker, 'send');
            await flushHookEffects({ cycles: 4, turns: 2 });
        });

        expect(submitPreparedMessage).toHaveBeenCalledTimes(1);
        const separate = submitPreparedMessage.mock.calls[0]![0];
        expect(separate.recipient).toEqual(recipient);
        expect(separate.localId).not.toBe('existing-reply');
        expect(separate.draft).toMatchObject({ text: '', attachments: [sticker] });
        expect(separate.readCurrentDraft()).toMatchObject({
            text: 'Keep this unfinished reply', attachments: [draftEmoji],
        });

        await act(async () => {
            const send = input().onSend;
            if (!send) throw new Error('Expected the participant composer to support Send');
            await send();
            await flushHookEffects({ cycles: 4, turns: 2 });
        });
        expect(submitPreparedMessage).toHaveBeenCalledTimes(2);
        expect(submitPreparedMessage.mock.calls[1]![0]).toMatchObject({
            recipient,
            localId: 'existing-reply',
            draft: { text: 'Keep this unfinished reply', attachments: [draftEmoji] },
        });
    });

    it('starts from a host primary outside the input through the same submission owner as its own send', async () => {
        const submitPreparedMessage = vi.fn(async (_submission: ParticipantComposerPreparedSubmission) => undefined);
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const { requestRegisteredComposerSubmit } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        await renderScreen(<PluginSurfaceFocusEligibilityProvider active={false} presentationActive>
            <SessionParticipantComposer sessionId="s1" canSendMessages recipient={null} submitPreparedMessage={submitPreparedMessage} />
        </PluginSurfaceFocusEligibilityProvider>);
        const input = agentInputSpy.mock.lastCall?.[0] as React.ComponentProps<typeof import('@/components/sessions/agentInput').AgentInput>;
        if (!input.composerRef) throw new Error('Expected participant composer identity');
        const ref = input.composerRef;
        await act(async () => { input.onChangeText?.('Look at the settings modal first'); });

        const scope = { serverId: 'server-1', accountId: 'account-1' };
        activeScopeState.value = scope;
        let submitted: Awaited<ReturnType<typeof requestRegisteredComposerSubmit>> = null;
        await act(async () => {
            submitted = await requestRegisteredComposerSubmit({ ref, scope });
            await flushHookEffects({ cycles: 4, turns: 2 });
        });
        activeScopeState.value = null;

        expect(submitted).toMatchObject({ ok: true });
        expect(submitPreparedMessage).toHaveBeenCalledTimes(1);
        expect(submitPreparedMessage.mock.calls[0]![0].draft.text).toBe('Look at the settings modal first');
    });

    // U8 R2 E1: a sheet whose step Focus is the only focus input keeps this composer as the submission owner but
    // draws no second input; the host's primary submits the text it names through the same registered submit.
    it('submits through its registered owner without drawing an input when the host draws the only one', async () => {
        const submitPreparedMessage = vi.fn(async (_submission: ParticipantComposerPreparedSubmission) => undefined);
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const { requestRegisteredComposerSubmit } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        let ref: Parameters<NonNullable<React.ComponentProps<typeof SessionParticipantComposer>['onComposerRefAvailable']>>[0] = null;
        agentInputSpy.mockClear();
        const content = (presentationActive: boolean) => <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presentationActive}>
            <SessionParticipantComposer sessionId="s1" canSendMessages recipient={null} inputHidden
                onComposerRefAvailable={(next) => { ref = next; }} submitPreparedMessage={submitPreparedMessage} />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(content(true));
        expect(agentInputSpy).not.toHaveBeenCalled();
        if (!ref) throw new Error('Expected participant composer identity');

        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const mountedRef = ref;
        expect(requestRegisteredComposerSubmit({ ref: mountedRef, scope: { ...scope, accountId: 'foreign-account' } })).toBeNull();
        expect(requestRegisteredComposerSubmit({ ref: mountedRef, scope: { ...scope, serverId: 'foreign-home' } })).toBeNull();
        expect(submitPreparedMessage).not.toHaveBeenCalled();
        let submitted: Awaited<ReturnType<typeof requestRegisteredComposerSubmit>> = null;
        await act(async () => {
            submitted = await requestRegisteredComposerSubmit({ ref: ref!, scope,
                options: { inputTextOverride: 'Review these changes' } });
            await flushHookEffects({ cycles: 4, turns: 2 });
        });
        activeScopeState.value = null;

        expect(submitted).toMatchObject({ ok: true });
        expect(submitPreparedMessage).toHaveBeenCalledTimes(1);
        expect(submitPreparedMessage.mock.calls[0]![0].draft.text).toBe('Review these changes');

        await screen.update(content(false));
        expect(requestRegisteredComposerSubmit({ ref: mountedRef, scope })).toBeNull();
        await screen.unmount();
        expect(requestRegisteredComposerSubmit({ ref: mountedRef, scope })).toBeNull();
        expect(submitPreparedMessage).toHaveBeenCalledTimes(1);
    });

    it('rehydrates process-local file drafts instead of carrying them across an Account switch', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const accountOneScope = {
            serverId: 'server-1',
            accountId: 'account-1',
            sessionId: 's1',
            occurrenceId: 'run-draft-1',
        } as const;
        const accountTwoScope = { ...accountOneScope, accountId: 'account-2' } as const;
        clearSessionAttachmentDrafts(accountOneScope);
        clearSessionAttachmentDrafts(accountTwoScope);

        const composer = () => <SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            initialLocalId="first-input-1"
            draftOccurrenceId="run-draft-1"
        />;
        const screen = await renderScreen(composer());
        const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        expect(screen.findAllByType(SessionTranscriptSourceProvider).map((root) => root.props.source)).toEqual([
            expect.objectContaining({ kind: 'app', sessionId: 's1', serverId: 'server-1' }),
        ]);
        const firstProps = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded: (files: readonly File[]) => void;
        };
        const file = new File(['private account bytes'], 'private.txt', { type: 'text/plain' });
        await act(async () => {
            firstProps.onAttachmentsAdded([file]);
            await flushAttachmentDraftsForKey(sessionAttachmentDraftKey(accountOneScope));
        });
        expect(readSessionAttachmentDrafts(accountOneScope)).toHaveLength(1);

        participantAccountBindingState.accountId = 'account-2';
        await screen.update(composer());
        await flushHookEffects({ cycles: 3, turns: 1 });

        expect(readSessionAttachmentDrafts(accountOneScope)).toEqual([]);
        expect(readSessionAttachmentDrafts(accountTwoScope)).toEqual([]);
        const secondProps = agentInputSpy.mock.lastCall?.[0] as {
            attachmentRowItems?: readonly unknown[];
        };
        expect(secondProps.attachmentRowItems ?? []).toEqual([]);

        participantAccountBindingState.accountId = 'account-1';
        await screen.update(composer());
        await act(async () => { await flushAttachmentDraftsForKey(sessionAttachmentDraftKey(accountOneScope)); });
        expect(readSessionAttachmentDrafts(accountOneScope)[0]?.source).toMatchObject({
            kind: 'memory', bytes: new TextEncoder().encode('private account bytes'),
        });
        clearSessionAttachmentDrafts(accountOneScope);
        clearSessionAttachmentDrafts(accountTwoScope);
    });

    it.each([false, true])('carries staged transfer drafts and unsent text into a new draft occurrence for the same Session; destination intake=%s', async destinationIntake => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const firstOccurrence = {
            serverId: 'server-1',
            accountId: 'account-1',
            sessionId: 's1',
            occurrenceId: 'draft-occurrence-1',
        } as const;
        const secondOccurrence = { ...firstOccurrence, occurrenceId: 'draft-occurrence-2' } as const;
        clearSessionAttachmentDrafts(firstOccurrence);
        clearSessionAttachmentDrafts(secondOccurrence);

        const screen = await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={null}
            initialLocalId="first-input-1"
            draftOccurrenceId="draft-occurrence-1"
        />);
        let composerProps = agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded: (files: readonly File[]) => void;
            onChangeText: (text: string) => void;
        };
        await act(async () => {
            composerProps.onChangeText('Still unsent');
        });
        composerProps = agentInputSpy.mock.lastCall?.[0] as typeof composerProps;
        await act(async () => {
            composerProps.onAttachmentsAdded([new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
            await flushHookEffects({ cycles: 3, turns: 1 });
        });
        expect(readSessionAttachmentDrafts(firstOccurrence)).toHaveLength(1);
        if (destinationIntake) {
            writeSessionAttachmentDrafts(secondOccurrence, [{ id: 'destination-intake', status: 'pending',
                source: { kind: 'memory', name: 'newer.txt', bytes: new Uint8Array([7]) } }]);
        }

        await screen.update(<SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={null}
            initialLocalId="first-input-1"
            draftOccurrenceId="draft-occurrence-2"
        />);
        await act(async () => {
            await flushAttachmentDraftsForKey(sessionAttachmentDraftKey(secondOccurrence));
            await flushHookEffects({ cycles: 3, turns: 1 });
        });

        // A launcher starting another attempt rotates the draft occurrence. The unsent
        // text and staged file belong to the person, not to the abandoned attempt, and
        // the abandoned occurrence keeps no copy of those process-local bytes.
        const carriedProps = agentInputSpy.mock.lastCall?.[0] as {
            attachmentRowItems?: readonly unknown[];
            value?: string;
        };
        expect(carriedProps.value).toBe('Still unsent');
        expect(carriedProps.attachmentRowItems ?? []).toHaveLength(destinationIntake ? 2 : 1);
        expect(readSessionAttachmentDrafts(secondOccurrence)).toHaveLength(destinationIntake ? 2 : 1);
        expect(readSessionAttachmentDrafts(firstOccurrence)).toEqual([]);
        clearSessionAttachmentDrafts(firstOccurrence);
        clearSessionAttachmentDrafts(secondOccurrence);
    });

    it('keeps a staged file removable when its destination accepts text only', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const scope = { serverId: 'server-1', accountId: 'account-1', sessionId: 's1', occurrenceId: 'text-only-draft' };
        const submitPreparedMessage = vi.fn(async (_submission: ParticipantComposerPreparedSubmission) => undefined);
        const composer = (attachmentsEnabled: boolean) => <SessionParticipantComposer
            sessionId="s1"
            serverId="server-1"
            canSendMessages
            recipient={null}
            draftOccurrenceId={scope.occurrenceId}
            attachmentsEnabled={attachmentsEnabled}
            submitPreparedMessage={submitPreparedMessage}
        />;
        const input = () => agentInputSpy.mock.lastCall?.[0] as {
            onAttachmentsAdded?: (files: readonly File[]) => void;
            onChangeText: (text: string) => void;
            onSend: () => Promise<void>;
            extraActionChips: readonly AgentInputExtraActionChip[];
            attachmentRowItems: readonly { label: string; onRemove?: () => void }[];
        };
        const screen = await renderScreen(composer(true));
        expect(input().extraActionChips.some(chip => chip.key === 'attachments-add')).toBe(true);
        await act(async () => {
            input().onChangeText('Inspect the diff');
            input().onAttachmentsAdded?.([new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
        });
        expect(readSessionAttachmentDrafts(scope)).toHaveLength(1);

        await screen.update(composer(false));
        await act(async () => { await input().onSend(); });
        expect(submitPreparedMessage).not.toHaveBeenCalled();
        expect(input().onAttachmentsAdded).toBeUndefined();
        expect(input().extraActionChips.some(chip => chip.key === 'attachments-add')).toBe(false);
        expect(input().attachmentRowItems).toEqual([expect.objectContaining({ label: 'notes.txt', onRemove: expect.any(Function) })]);
        expect(readSessionAttachmentDrafts(scope)).toHaveLength(1);

        await act(async () => { input().attachmentRowItems[0]?.onRemove?.(); });
        await act(async () => { await input().onSend(); });
        await vi.waitFor(() => expect(submitPreparedMessage).toHaveBeenCalledOnce());
        expect(submitPreparedMessage.mock.calls[0]?.[0].draft.text).toBe('Inspect the diff');
        expect(readSessionAttachmentDrafts(scope)).toEqual([]);
    });

    it('lets the person remove a staged plugin attachment from a text-only destination', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const composer = (attachmentsEnabled: boolean) => <SessionParticipantComposer
            sessionId="s1" serverId="server-1" canSendMessages recipient={null} attachmentsEnabled={attachmentsEnabled}
        />;
        const screen = await renderScreen(composer(true));
        const staged = await seedParticipantComposerSemanticSnapshot();
        expect(staged.attachments).toHaveLength(1);
        await screen.update(composer(false));

        await act(async () => {
            const result = createIssueAttachmentTransactionApplier().apply({
                ref: participantComposerRef,
                admittedContributor: {
                    identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                    occurrenceId: 'issues-generation-1',
                },
                transaction: {
                    expectedRevision: staged.revision,
                    operations: [{
                        kind: 'attachment.add', attachmentLocalId: 'issue',
                        value: { key: '49', value: { issueId: 49 }, presentation: { label: 'Issue #49' } },
                    }],
                },
            });
            expect(result).toMatchObject({ status: 'invalidOperation', reason: 'attachments_unsupported' });
        });
        expect(readComposerPresentationSnapshot(participantComposerRef)?.attachments).toHaveLength(1);
        const input = agentInputSpy.mock.lastCall?.[0] as {
            attachmentRowItems: readonly { label: string; onRemove?: () => void }[];
        };
        expect(input.attachmentRowItems).toEqual([expect.objectContaining({ label: 'Issue #42', onRemove: expect.any(Function) })]);
        await act(async () => input.attachmentRowItems[0]?.onRemove?.());
        expect(readComposerPresentationSnapshot(participantComposerRef)?.attachments).toEqual([]);
    });

    it('reuses the mounted draft identity across an outcome-unknown retry', async () => {
        useUniqueIdsAfterComposer();
        syncSubmitMessageSpy
            .mockRejectedValueOnce(new Error('admission outcome unknown'))
            .mockImplementationOnce(async (_sessionId, _text, _displayText, _meta, options) => {
                options?.onOutboundHandoff?.({ persistence: 'pending', localId: 'first-input-1' });
                return acceptedSubmission;
            });
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            initialLocalId="first-input-1"
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Retry this exact input');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledTimes(2);
        expect(syncSubmitMessageSpy.mock.calls.map((call) => call[4]?.localId)).toEqual([
            'first-input-1',
            'first-input-1',
        ]);
    });

    it('normalizes the legacy steer_if_supported selection to the canonical steer_if_active action', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            executionRunRequestedAction={{ v: 1, kind: 'steer_if_active' }}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Steer the run');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Steer the run',
            undefined,
            expect.anything(),
            expect.objectContaining({
                requestedAction: { v: 1, kind: 'steer_if_active' },
            }),
        );
    });

    it('projects the mounted action-bar layout through the participant Composer snapshot', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const composerRef = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const inputProps = agentInputSpy.mock.lastCall?.[0] as Readonly<{
            onComposerActionBarLayoutChange?: (layout: 'wrap' | 'scroll' | 'collapsed') => void;
        }>;
        expect(readComposerPresentationSnapshot(composerRef)?.layout).toBe('wrap');
        expect(inputProps.onComposerActionBarLayoutChange).toEqual(expect.any(Function));

        inputProps.onComposerActionBarLayoutChange?.('scroll');
        expect(readComposerPresentationSnapshot(composerRef)?.layout).toBe('scroll');

        inputProps.onComposerActionBarLayoutChange?.('collapsed');
        expect(readComposerPresentationSnapshot(composerRef)?.layout).toBe('collapsed');
    });

    it('mounts participant regions through the shared host on the participant Session target', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        expect(pluginSurfaceHostSpy).toHaveBeenCalledWith(expect.objectContaining({
            composerMount: expect.objectContaining({
                physicalTarget: { kind: 'session', sessionId: 's1' },
                mount: expect.objectContaining({
                    kind: 'composer',
                    mount: expect.objectContaining({
                        role: 'region',
                        input: expect.objectContaining({
                            composer: {
                                kind: 'participantMessage',
                                sessionId: 's1',
                                instanceId: 'participant-composer-scope',
                            },
                        }),
                    }),
                }),
            }),
        }));
    });

    it('admits contributed drops on a presented participant without input focus and retires hidden hosts', async () => {
        const daemon = currentParticipantDaemonProjection({ [issueAttachmentCatalogEntry.id]: issueAttachmentCatalogEntry });
        const projection = daemon.inputs.pluginProjectionV2;
        if (!projection) throw new Error('Expected the published participant projection');
        const introspection = projection.contributionIntrospection!;
        participantDaemonProjectionState.current = { ...daemon, inputs: { ...daemon.inputs, pluginProjectionV2: {
            ...projection, contributionIntrospection: { ...introspection,
                contributions: introspection.contributions.map(record => ({ ...record, occurrenceId: '7' })),
            },
        } } };
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { resolveComposerEntityDrop } = await import('@/components/sessions/composer/composerEntityDrop');
        const { buildComposerReferenceMentionPayloadV1} = await import('@happier-dev/protocol/runtime/input/composerReferenceProviderV1');
        const render = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
            <SessionParticipantComposer sessionId="s1" canSendMessages recipient={null} />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(render(true));
        const input = agentInputSpy.mock.lastCall?.[0] as React.ComponentProps<typeof import('@/components/sessions/agentInput').AgentInput>;
        if (!input.composerRef) throw new Error('Expected participant composer identity');
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const item = { kind: 'plugin' as const, scope, contribution: { pluginId: 'acme.issues', localId: 'issue-drag' },
            reference: buildComposerReferenceMentionPayloadV1({ reference: { pluginId: 'acme.issues', localId: 'issues' },
                candidate: { id: 'issue-42', label: 'Issue #42' } }),
        };
        const context = { scope, ref: input.composerRef, snapshot: readComposerPresentationSnapshot(input.composerRef),
            workspace: null, sessions: [], referenceHost: input.composerReferenceHost,
            preview: { verb: 'Reference', target: 'Participant' }, reason: (code: string) => code,
        };
        expect(context.snapshot?.state.focused).toBe(false);
        expect(resolveComposerEntityDrop(item, context).status).toBe('allowed');
        await act(async () => { screen.tree.update(render(false)); });
        expect(resolveComposerEntityDrop(item, context).status).toBe('refused');
    });

    it.each([
        { sessionId: 's1', delivery: 'send', offersExpressions: true },
        { sessionId: 's2', delivery: 'draft', offersExpressions: true },
        { sessionId: 's2', delivery: 'unavailable', offersExpressions: false },
    ] as const)('offers shortcodes in $delivery participant composers', async ({ sessionId, delivery, offersExpressions }) => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const { findActiveWord } = await import('@/components/autocomplete/findActiveWord');
        await renderScreen(<SessionParticipantComposer
            sessionId={sessionId}
            canSendMessages
            recipient={null}
            expressionAttachmentDelivery={delivery}
        />);
        const input = agentInputSpy.mock.lastCall?.[0] as React.ComponentProps<typeof import('@/components/sessions/agentInput').AgentInput>;
        const { resolveActiveSuggestionsHandler } = await import('@/components/autocomplete/useActiveSuggestions');
        const text = ':wave';
        const word = findActiveWord(text, { start: text.length, end: text.length }, input.autocompleteKinds ?? []);
        if (!offersExpressions) {
            expect(word).toBeUndefined();
            return;
        }
        expect(word?.activeWord).toBe(text);
        const suggestions = await resolveActiveSuggestionsHandler(input.autocompleteSuggestions, text)(text, new AbortController().signal, () => {});
        expect(suggestions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'expression', text: '👋' })]));
    });

    it('shows provider rows only through the current focused participant scope', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const screen = await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        type ParticipantAutocompleteProps = Readonly<{
            autocompleteKinds: readonly string[];
            autocompleteSuggestions: (query: string, signal: AbortSignal) => Promise<unknown>;
            onComposerFocusChange: (focused: boolean) => void;
        }>;
        let firstProps = agentInputSpy.mock.lastCall?.[0] as ParticipantAutocompleteProps;
        expect(firstProps.autocompleteKinds).toEqual([
            'file',
            'vendorPlugin',
            'composerReference',
            'slashCommand',
            'expression',
        ]);
        machineRpcWithServerScopeSpy
            .mockResolvedValueOnce({
                ok: true,
                reference: { pluginId: 'acme.issues', localId: 'issues' },
                page: [{ id: 'participant-42', label: 'Participant issue #42' }],
            })
            .mockResolvedValueOnce({
                ok: true,
                reference: { pluginId: 'acme.issues', localId: 'issues' },
                page: [{ id: 'participant-99', label: 'Participant issue #99' }],
            });
        await act(async () => firstProps.onComposerFocusChange(true));
        firstProps = agentInputSpy.mock.lastCall?.[0] as ParticipantAutocompleteProps;
        await act(async () => {
            const suggestions = await firstProps.autocompleteSuggestions('@issue', new AbortController().signal);
            expect(suggestions).toEqual([
                expect.objectContaining({
                    kind: 'composerReference',
                    label: 'Participant issue #42',
                }),
            ]);
        });
        expect(machineRpcWithServerScopeSpy).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH,
            payload: expect.objectContaining({
                expectedOccurrenceId: '7',
                reference: { pluginId: 'acme.issues', localId: 'issues' },
                trigger: '@',
                query: 'issue',
            }),
            signal: expect.any(AbortSignal),
        }));

        await act(async () => {
            screen.tree.update(<SessionParticipantComposer
                sessionId="s2"
                canSendMessages
                recipient={null}
            />);
        });
        const callsBeforeStaleSearch = machineRpcWithServerScopeSpy.mock.calls.length;
        await act(async () => {
            await expect(firstProps.autocompleteSuggestions('@issue', new AbortController().signal)).resolves.toEqual([]);
        });
        expect(machineRpcWithServerScopeSpy).toHaveBeenCalledTimes(callsBeforeStaleSearch);

        let secondProps = agentInputSpy.mock.lastCall?.[0] as ParticipantAutocompleteProps;
        await act(async () => secondProps.onComposerFocusChange(true));
        secondProps = agentInputSpy.mock.lastCall?.[0] as ParticipantAutocompleteProps;
        await act(async () => {
            const suggestions = await secondProps.autocompleteSuggestions('@issue', new AbortController().signal);
            expect(suggestions).toEqual([
                expect.objectContaining({
                    kind: 'composerReference',
                    label: 'Participant issue #99',
                }),
            ]);
        });
        expect(machineRpcWithServerScopeSpy).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-1',
            method: RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH,
            payload: expect.objectContaining({ query: 'issue' }),
        }));
    });

    it.each([undefined, 'Default focus'])('projects a separate participant composer and submits its contentless attachments (emptyInputText=%s)', async emptyInputText => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
            emptyInputText={emptyInputText}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const initial = readComposerPresentationSnapshot(ref);
        expect(initial).toMatchObject({
            ref,
            text: '',
            attachments: [],
            capabilities: {
                text: true,
                references: true,
                attachments: true,
                submit: true,
            },
        });

        expect(initial).not.toBeNull();
        if (!initial) throw new Error('expected mounted participant composer target');

        await act(async () => {
            const applied = createIssueAttachmentTransactionApplier().apply({
                ref,
                admittedContributor: {
                    identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                    occurrenceId: 'issues-generation-1',
                },
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [{
                        kind: 'attachment.add',
                        attachmentLocalId: 'issue',
                        value: {
                            key: '42',
                            value: { issueId: 42 },
                            presentation: { label: 'Issue #42' },
                        },
                    }],
                },
            });
            expect(applied.status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            hasSendableAttachments?: boolean;
            onSend: () => void;
        };
        expect(agentInputProps.hasSendableAttachments).toBe(true);

        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            '',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: {
                    v: 1,
                    composerAttachments: [{
                        v: 1,
                        instanceId: expect.any(String),
                        attachment: { pluginId: 'acme.issues', localId: 'issue' },
                        key: '42',
                        value: { issueId: 42 },
                        presentation: { label: 'Issue #42', typeLabel: 'Issue' },
                    }],
                },
            }),
            expect.objectContaining({ callerSurface: 'participant_composer' }),
        );
        expect(readComposerPresentationSnapshot(ref)?.attachments).toEqual([]);
    });

    it('keeps an uninstalled or incompatible participant attachment visible and non-sendable until the current generation returns', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const initial = readComposerPresentationSnapshot(ref);
        if (!initial) throw new Error('expected mounted participant composer target');

        await act(async () => {
            expect(createIssueAttachmentTransactionApplier().apply({
                ref,
                admittedContributor: {
                    identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                    occurrenceId: 'issues-generation-1',
                },
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [{
                        kind: 'attachment.add',
                        attachmentLocalId: 'issue',
                        value: {
                            key: '42',
                            value: { issueId: 42 },
                            presentation: { label: 'Issue #42' },
                        },
                    }],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            attachmentRowItems: readonly { availability?: string; onRemove?: () => void }[];
            hasSendableAttachments?: boolean;
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        expect(agentInputProps.hasSendableAttachments).toBe(true);

        participantDaemonProjectionState.current = {
            phase: 'loading',
            inputs: null,
        };
        await act(async () => {
            agentInputProps.onChangeText('Keep this unavailable participant draft');
        });

        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        expect(agentInputProps.hasSendableAttachments).toBe(false);
        expect(agentInputProps.attachmentRowItems).toEqual([expect.objectContaining({
            availability: 'unavailable',
            onRemove: expect.any(Function),
        })]);
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), t('common.unavailable')));
        expect(readComposerPresentationSnapshot(ref)).toMatchObject({
            text: 'Keep this unavailable participant draft',
            attachments: [expect.objectContaining({
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            availability: { status: 'unavailable' },
            })],
        });

        const reinstalled = {
            ...issueAttachmentCatalogEntry,
            occurrenceId: 'issues-generation-2',
        };
        participantDaemonProjectionState.current = currentParticipantDaemonProjection({
            [reinstalled.id]: reinstalled,
        });
        await act(async () => {
            agentInputProps.onChangeText('Restored participant draft');
        });

        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        expect(agentInputProps.hasSendableAttachments).toBe(true);
        expect(readComposerPresentationSnapshot(ref)?.attachments).toEqual([expect.objectContaining({
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            availability: { status: 'ready' },
        })]);

        participantDaemonProjectionState.current = currentParticipantDaemonProjection({
            [issueAttachmentCatalogEntry.id]: {
                ...issueAttachmentCatalogEntry,
                occurrenceId: 'issues-generation-3',
                definition: {
                    ...issueAttachmentCatalogEntry.definition,
                    valueSchema: {
                        type: 'object',
                        required: ['slug'],
                        properties: { slug: { type: 'string' } },
                        additionalProperties: false,
                    },
                },
            },
        });
        await act(async () => {
            agentInputProps.onChangeText('Keep this invalid participant draft');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        expect(agentInputProps.hasSendableAttachments).toBe(false);
        expect(agentInputProps.attachmentRowItems).toEqual([expect.objectContaining({
            availability: 'invalid',
            onRemove: expect.any(Function),
        })]);
        modalAlertSpy.mockClear();
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), t('common.unavailable'));
        expect(readComposerPresentationSnapshot(ref)).toMatchObject({
            text: 'Keep this invalid participant draft',
            attachments: [expect.objectContaining({ availability: { status: 'invalid' } })],
        });
    });

    it('projects decorations and edit locks into the mounted participant input', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const snapshot = readComposerPresentationSnapshot(ref);
        expect(snapshot).not.toBeNull();
        if (!snapshot) throw new Error('expected mounted participant composer target');
        const handlers = createComposerPresentationHostHandlers({
            owner: {
                identity: { pluginId: 'acme.fixture', localId: 'composer-tools' },
                occurrenceId: 'generation-1',
                surfaceInstanceKey: 'mounted-1',
            },
        });
        const request = (method: 'setComposerDecorations' | 'acquireComposerInputLock' | 'disposeHostResource', payload: unknown) => ({
            version: 1,
            requestId: `request:${method}`,
            surface: {
                pluginId: 'acme.fixture',
                contributionId: 'composer-tools',
                surfaceId: 'composer-tools:mounted',
                placement: 'composerSurface',
                platform: 'web',
                channel: 'internal',
                resourceScope: [],
                diagnostics: [],
            },
            method,
            payload,
        }) as never;

        await act(async () => {
            expect(handlers.setComposerDecorations!(request('setComposerDecorations', {
                ref,
                key: 'analysis',
                decorations: {
                    revision: snapshot.revision,
                    ranges: [{ range: { start: 0, end: 0 }, treatment: 'warning' }],
                },
            }))).toEqual({ status: 'set' });
        });
        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as Readonly<{
            composerDecorations?: readonly Readonly<{ key: string }>[];
            composerInputLock?: unknown;
            disabled?: boolean;
            isSendDisabled?: boolean;
        }>;
        expect(agentInputProps.composerDecorations).toEqual([
            expect.objectContaining({ key: 'analysis' }),
        ]);

        await act(async () => {
            expect(handlers.acquireComposerInputLock!(request('acquireComposerInputLock', {
                subscriptionId: 'lock-1',
                ref,
                request: { reason: 'Review required', mode: 'editAndSubmit' },
            }))).toBeNull();
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        expect(agentInputProps.composerInputLock).toEqual({
            mode: 'editAndSubmit',
            reasons: ['Review required'],
        });
        expect(agentInputProps.disabled).toBe(true);
        expect(agentInputProps.isSendDisabled).toBe(true);

        await act(async () => {
            expect(handlers.disposeHostResource!(request('disposeHostResource', {
                subscriptionId: 'lock-1',
            }))).toBeNull();
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        expect(agentInputProps.composerInputLock).toBeNull();
        expect(agentInputProps.disabled).toBe(false);
        expect(agentInputProps.isSendDisabled).toBe(false);
        await act(async () => {
            handlers.dispose();
        });
    });

    it('uses the mounted participant input for active and exact focus requests', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const focus = vi.fn();

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const agentInputProps = agentInputSpy.mock.lastCall?.[0] as Readonly<{
            onComposerFocusChange: (focused: boolean) => void;
            onComposerFocusRequestChange: (request: (() => void) | null) => void;
        }>;
        expect(agentInputProps.onComposerFocusChange).toEqual(expect.any(Function));
        expect(agentInputProps.onComposerFocusRequestChange).toEqual(expect.any(Function));
        await act(async () => {
            agentInputProps.onComposerFocusRequestChange(focus);
            agentInputProps.onComposerFocusChange(true);
        });

        const handlers = createComposerPresentationHostHandlers({
            owner: {
                identity: { pluginId: 'acme.fixture', localId: 'composer-tools' },
                occurrenceId: 'generation-1',
                surfaceInstanceKey: 'mounted-1',
            },
        });
        const request = (method: 'activeComposer' | 'focusComposer', payload?: unknown) => ({
            version: 1,
            requestId: `request:${method}`,
            surface: {
                pluginId: 'acme.fixture',
                contributionId: 'composer-tools',
                surfaceId: 'composer-tools:mounted',
                placement: 'composerSurface',
                platform: 'web',
                channel: 'internal',
                resourceScope: [],
                diagnostics: [],
            },
            method,
            ...(payload === undefined ? {} : { payload }),
        }) as never;

        expect(handlers.activeComposer!(request('activeComposer'))).toEqual(ref);
        expect(handlers.focusComposer!(request('focusComposer', { ref })))
            .toEqual({ status: 'focused' });
        expect(focus).toHaveBeenCalledTimes(1);
        handlers.dispose();
    });

    it('sends only the new participant file after a synced draft drops an earlier attachment chip', async () => {
        useUniqueIdsAfterComposer();
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        activeScopeState.value = scope;
        const screen = await renderScreen(<SessionParticipantComposer sessionId="s1" serverId={scope.serverId} canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            initialLocalId="first-input-1" draftOccurrenceId="run-attachment-replacement" />);
        try {
            syncSubmitMessageSpy.mockImplementation(async (...args) => {
                args[4]?.onOutboundHandoff?.({ persistence: 'pending', localId: 'first-input-1' });
                return acceptedSubmission;
            });
            const setDocument = (text: string, reference?: NonNullable<ReturnType<typeof readComposerPresentationSnapshot>>['references'][number]) => {
                const snapshot = readComposerPresentationSnapshot(participantComposerRef);
                if (!snapshot) throw new Error('expected mounted participant composer target');
                expect(applyComposerPresentationTransaction({
                    ref: participantComposerRef,
                    transaction: { expectedRevision: snapshot.revision, operations: [
                        { kind: 'text.set', text },
                        ...(reference ? [{ kind: 'reference.insert' as const, reference }] : []),
                    ] },
                }).status).toBe('applied');
            };
            await act(async () => {
                const [file] = agentInputSpy.mock.lastCall?.[0].onAttachmentsAdded([new File(['old'], 'old.txt')], { inline: true });
                const ref = buildMentionRefV1('attachment', file.id);
                const token = formatInlineReferenceTokenV1({ label: 'old.txt', ref });
                setDocument(token, { kind: MENTION_KIND_V1.file, ref, token, label: 'old.txt', start: 0, end: token.length });
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
            await act(async () => {
                setDocument('Read the new file');
            });
            expect(readComposerPresentationSnapshot(participantComposerRef)).toMatchObject({ text: 'Read the new file', references: [] });
            const file = new File(['new'], 'new.txt');
            await act(async () => {
                agentInputSpy.mock.lastCall?.[0].onAttachmentsAdded([file]);
            });
            expect(agentInputSpy.mock.lastCall?.[0].attachmentRowItems).toEqual([
                expect.objectContaining({ label: file.name }),
            ]);
            await act(async () => {
                await agentInputSpy.mock.lastCall?.[0].onSend();
            });
            await vi.waitFor(() => expect(syncSubmitMessageSpy).toHaveBeenCalledWith('s1', 'Read the new file', undefined, expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({ sessionAttachments: [expect.objectContaining({ sessionId: 's1' })] }),
            }), expect.anything()));
            expect(modalAlertSpy).not.toHaveBeenCalled();
            expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                file: expect.objectContaining({ kind: 'web', file }),
            }));
        } finally {
            await screen.unmount();
            activeScopeState.value = null;
            clearSessionAttachmentDrafts({ ...scope, sessionId: 's1', occurrenceId: 'run-attachment-replacement' });
        }
    });

    it('alerts and keeps the participant draft when an attachment is missing', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        await renderScreen(<SessionParticipantComposer sessionId="s1" canSendMessages recipient={null} />);
        const initial = readComposerPresentationSnapshot(participantComposerRef);
        if (!initial) throw new Error('expected mounted participant composer target');

        const ref = buildMentionRefV1('attachment', 'missing-upload');
        const token = formatInlineReferenceTokenV1({ label: 'missing.png', ref });
        const prose = 'Review ';
        const text = prose + token;
        const reference = { kind: MENTION_KIND_V1.file, ref, token, start: prose.length, end: text.length, label: 'missing.png' };
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref: participantComposerRef,
                transaction: { expectedRevision: initial.revision, operations: [
                    { kind: 'text.set', text }, { kind: 'reference.insert', reference },
                ] },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        await act(async () => {
            agentInputSpy.mock.lastCall?.[0].onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).toHaveBeenCalledExactlyOnceWith(
            t('composerReferences.attachmentNotAvailableHere'), t('composerReferences.attachmentNotAvailableHereDetail'),
        );
        expect(readComposerPresentationSnapshot(participantComposerRef)).toMatchObject({ text, references: [reference] });
    });

    it('admits the detached participant snapshot through the coordinator and clears only its accepted document', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const initial = readComposerPresentationSnapshot(ref);
        expect(initial).not.toBeNull();
        if (!initial) throw new Error('expected mounted participant composer target');

        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref,
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [
                        { kind: 'text.set', text: 'Review @issue' },
                        {
                            kind: 'reference.insert',
                            reference: {
                                kind: 'partner.reference',
                                ref: 'partner:issue-42',
                                token: '@issue',
                                start: 7,
                                end: 13,
                                label: 'Issue #42',
                            },
                        },
                    ],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Review @issue',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: {
                    v: 1,
                    mentions: [{
                        kind: 'partner.reference',
                        ref: 'partner:issue-42',
                        token: '@issue',
                        label: 'Issue #42',
                    }],
                },
            }),
            expect.objectContaining({ callerSurface: 'participant_composer' }),
        );
        expect(readComposerPresentationSnapshot(ref)).toMatchObject({
            text: '',
            references: [],
            attachments: [],
        });
    });

    it.each([
        { recipient: null, answer: 'accepted' },
        { recipient: { kind: 'execution_run' as const, runId: 'run_1' }, answer: 'accepted' },
        { recipient: null, answer: 'refused' },
        { recipient: { kind: 'execution_run' as const, runId: 'run_1' }, answer: 'refused' },
    ])('empties the box at Send and keeps the words typed meanwhile when the Send is $answer ($recipient)', async ({ recipient, answer }) => {
        useUniqueIdsAfterComposer();
        const sending = createDeferred<void>();
        syncSubmitMessageSpy.mockImplementationOnce(async (...args) => {
            await sending.promise;
            args[4]?.onOutboundHandoff?.({ persistence: 'pending', localId: 'first-input-1' });
            return acceptedSubmission;
        });
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        await renderScreen(<SessionParticipantComposer sessionId="s1" serverId="server-1" canSendMessages recipient={recipient} />);
        type Input = { value: string; onChangeText: (text: string) => void; onSend: () => void };
        const input = () => agentInputSpy.mock.lastCall?.[0] as Input;
        const boxText = () => readComposerPresentationSnapshot(participantComposerRef)?.text;

        await act(async () => { input().onChangeText('first message'); });
        await act(async () => { input().onSend(); await flushHookEffects({ cycles: 1, turns: 1 }); });
        expect(syncSubmitMessageSpy).toHaveBeenCalledTimes(1);
        expect(boxText()).toBe('');
        await act(async () => { input().onChangeText('next one'); });
        await act(async () => {
            if (answer === 'accepted') sending.resolve(); else sending.reject(new Error('refused'));
            await flushHookEffects({ cycles: 2, turns: 2 });
        });
        expect(boxText()).toBe(answer === 'accepted' ? 'next one' : 'first message\n\nnext one');
    });

    it('retains the participant document when coordinator admission rejects it', async () => {
        syncSubmitMessageSpy.mockRejectedValueOnce(new Error('participant send rejected'));
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const submitted = await seedParticipantComposerSemanticSnapshot();
        const agentInputProps = agentInputSpy.mock.lastCall?.[0] as { onSend: () => void };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(readComposerPresentationSnapshot(participantComposerRef)).toMatchObject({
            text: submitted.text,
            references: submitted.references,
            attachments: submitted.attachments,
        });
        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), 'participant send rejected'));
    });

    it('presents a coded target-admission rejection as localized copy, never as the raw protocol code', async () => {
        syncSubmitMessageSpy.mockRejectedValueOnce(Object.assign(
            new Error('session_input_target_unavailable'),
            { code: 'session_input_target_unavailable' },
        ));
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
        />);

        await seedParticipantComposerSemanticSnapshot();
        const agentInputProps = agentInputSpy.mock.lastCall?.[0] as { onSend: () => void };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), t('session.pendingMessages.admissionRejected.targetUnavailable')));
        expect(modalAlertSpy).not.toHaveBeenCalledWith(t('common.error'), 'session_input_target_unavailable');
    });

    it('takes references and attachments out of the box at Send and keeps a reference added since', async () => {
        const submission = createDeferred<void>();
        syncSubmitMessageSpy.mockImplementationOnce(async () => { await submission.promise; return acceptedSubmission; });
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const initial = readComposerPresentationSnapshot(ref);
        if (!initial) throw new Error('expected mounted participant composer target');
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref,
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [
                        { kind: 'text.set', text: 'Captured participant @issue' },
                        {
                            kind: 'reference.insert',
                            reference: {
                                kind: 'partner.reference',
                                ref: 'partner:issue-42',
                                token: '@issue',
                                start: 21,
                                end: 27,
                                label: 'Issue #42',
                            },
                        },
                    ],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        const withReference = readComposerPresentationSnapshot(ref);
        if (!withReference) throw new Error('expected participant reference snapshot');
        await act(async () => {
            expect(createIssueAttachmentTransactionApplier().apply({
                ref,
                admittedContributor: {
                    identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                    occurrenceId: 'issues-generation-1',
                },
                transaction: {
                    expectedRevision: withReference.revision,
                    operations: [{
                        kind: 'attachment.add',
                        attachmentLocalId: 'issue',
                        value: {
                            key: '42',
                            value: { issueId: 42 },
                            presentation: { label: 'Issue #42' },
                        },
                    }],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onStructuredInputMentionsChange: (mentions: readonly Record<string, unknown>[]) => void;
            structuredInputMentions?: readonly Record<string, unknown>[];
            onSend: () => void;
        };
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        await act(async () => {
            agentInputProps.onSend();
            await Promise.resolve();
        });
        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Captured participant @issue',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({
                    mentions: [expect.objectContaining({ ref: 'partner:issue-42' })],
                    composerAttachments: [expect.objectContaining({
                        attachment: { pluginId: 'acme.issues', localId: 'issue' },
                        value: { issueId: 42 },
                    })],
                }),
            }),
            expect.objectContaining({ callerSurface: 'participant_composer' }),
        );

        const emptied = readComposerPresentationSnapshot(ref);
        expect(emptied).toMatchObject({ text: '', references: [], attachments: [] });
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref,
                transaction: {
                    expectedRevision: emptied!.revision,
                    operations: [
                        { kind: 'text.set', text: 'Newer participant @issue' },
                        { kind: 'reference.insert', reference: {
                            kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue', start: 18, end: 24, label: 'Issue #42',
                        } },
                    ],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        submission.resolve();
        await act(async () => {
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(readComposerPresentationSnapshot(ref)).toMatchObject({
            text: 'Newer participant @issue',
            references: [expect.objectContaining({ ref: 'partner:issue-42', token: '@issue' })],
            attachments: [],
        });
    });

    it('clears the accepted participant snapshot when durable pending admission later reports a wake failure', async () => {
        syncSubmitMessageSpy.mockImplementationOnce(async (
            _sessionId,
            _text,
            _displayText,
            _metaOverrides,
            options,
        ) => {
            options?.onOutboundHandoff?.({ persistence: 'pending', localId: 'participant-pending-1' });
            throw new Error('participant wake failed');
        });
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Durably queued participant draft');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as typeof agentInputProps;
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(readComposerPresentationSnapshot({
            kind: 'participantMessage',
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        })?.text).toBe('');
        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), 'participant wake failed'));
    });

    it('carries composer attachments into an execution-run send instead of rejecting them', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
        />);

        const ref = {
            kind: 'participantMessage' as const,
            sessionId: 's1',
            instanceId: 'participant-composer-scope',
        };
        const initial = readComposerPresentationSnapshot(ref);
        expect(initial).not.toBeNull();
        if (!initial) throw new Error('expected mounted participant composer target');

        await act(async () => {
            expect(createIssueAttachmentTransactionApplier().apply({
                ref,
                admittedContributor: {
                    identity: { pluginId: 'acme.issues', localId: 'composer-control' },
                    occurrenceId: 'issues-generation-1',
                },
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [{
                        kind: 'attachment.add',
                        attachmentLocalId: 'issue',
                        value: {
                            key: '42',
                            value: { issueId: 42 },
                            presentation: { label: 'Issue #42' },
                        },
                    }],
                },
            }).status).toBe('applied');
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        // A Run attachment belongs to the parent Session's media domain exactly like a
        // main-Session one; only the destination differs. The old direct send had no
        // metadata channel and had to refuse it.
        expect(sessionExecutionRunSendSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            expect.any(String),
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({
                    composerAttachments: [expect.objectContaining({
                        attachment: { pluginId: 'acme.issues', localId: 'issue' },
                        key: '42',
                    })],
                }),
            }),
            expect.objectContaining({
                recipient: { kind: 'execution_run', runId: 'run_1' },
            }),
        );
    });

    it('routes agent-team sends through sync.submitMessage with participant meta', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{
                kind: 'agent_team_member',
                teamId: 'qa-team',
                memberId: 'alpha@qa-team',
                memberLabel: 'alpha',
            }}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Please focus on regressions only');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Please focus on regressions only',
            undefined,
            expect.objectContaining({
                happier: expect.objectContaining({
                    kind: 'participant_message.v1',
                    payload: expect.objectContaining({
                        recipient: expect.objectContaining({
                            kind: 'agent_team_member',
                            teamId: 'qa-team',
                            memberId: 'alpha@qa-team',
                        }),
                    }),
                }),
            }),
            expect.objectContaining({
                callerSurface: 'participant_composer',
            }),
        );
        expect(sessionExecutionRunSendSpy).not.toHaveBeenCalled();
    });

    it('keeps the words and says so when the chosen helper cannot be reached', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const recipient = { kind: 'agent_team_member', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' } as const;
        const screen = await renderScreen(<SessionParticipantComposer sessionId="s1" canSendMessages recipient={recipient} recipientUnreachable />);
        await act(async () => { agentInputSpy.mock.lastCall?.[0].onChangeText('For alpha only'); });
        expect(screen.findByTestId('session-recipient-unreachable')).toBeNull();
        await act(async () => {
            agentInputSpy.mock.lastCall?.[0].onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('session-recipient-unreachable')).not.toBeNull();
        expect(agentInputSpy.mock.lastCall?.[0].value).toBe('For alpha only');
    });

    it('merges attached browser context metadata into participant message sends', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{
                kind: 'agent_team_member',
                teamId: 'qa-team',
                memberId: 'alpha@qa-team',
                memberLabel: 'alpha',
            }}
            browserContextState={createAttachedBrowserContextState()}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: (options?: { structuredInputMetaOverrides?: Record<string, unknown> }) => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Use the attached browser page');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: (options?: { structuredInputMetaOverrides?: Record<string, unknown> }) => void;
        };
        await act(async () => {
            agentInputProps.onSend({
                structuredInputMetaOverrides: {
                    happierStructuredInputV1: {
                        v: 1,
                        vendorPluginMentions: [{
                            vendorPluginRef: 'plugin://gmail@openai-curated',
                            label: 'Gmail',
                        }],
                    },
                },
            });
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Use the attached browser page',
            undefined,
            expect.objectContaining({
                happier: expect.objectContaining({
                    kind: 'participant_message.v1',
                }),
                happierStructuredInputV1: expect.objectContaining({
                    v: 1,
                    vendorPluginMentions: [{
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        label: 'Gmail',
                    }],
                    browserContext: expect.objectContaining({
                        contexts: [expect.objectContaining({
                            kind: 'browserPageReference',
                            url: 'https://preview.localhost.test/dashboard',
                        })],
                        attachments: [expect.objectContaining({
                            attachmentId: 'attachment_1',
                            state: 'available',
                        })],
                    }),
                }),
            }),
            expect.objectContaining({
                callerSurface: 'participant_composer',
            }),
        );
        expect(JSON.stringify(syncSubmitMessageSpy.mock.calls)).not.toContain('secret');
    });

    it('keeps structured input metadata on an un-routed participant composer send', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: (options?: { structuredInputMetaOverrides?: Record<string, unknown> }) => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Use the selected plugin');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: (options?: { structuredInputMetaOverrides?: Record<string, unknown> }) => void;
        };
        await act(async () => {
            agentInputProps.onSend({
                structuredInputMetaOverrides: {
                    happierStructuredInputV1: {
                        v: 1,
                        vendorPluginMentions: [{
                            vendorPluginRef: 'plugin://gmail@openai-curated',
                            label: 'Gmail',
                        }],
                    },
                },
            });
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Use the selected plugin',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({
                    v: 1,
                    vendorPluginMentions: [{
                        vendorPluginRef: 'plugin://gmail@openai-curated',
                        label: 'Gmail',
                    }],
                }),
            }),
            expect.objectContaining({
                callerSurface: 'participant_composer',
            }),
        );
    });

    it('blocks participant sends when attached browser context is stale', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={null}
            browserContextState={createAttachedBrowserContextState({ stale: true })}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('This should wait for fresh context');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), t('browserContext.composer.contextUnavailable')));
    });

    it('carries attached browser context into an execution-run send through the same metadata channel as the main Session', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            browserContextState={createAttachedBrowserContextState()}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Use the browser page');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(sessionExecutionRunSendSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
        expect(syncSubmitMessageSpy).toHaveBeenCalledWith(
            's1',
            'Use the browser page',
            undefined,
            expect.objectContaining({
                happierStructuredInputV1: expect.objectContaining({
                    v: 1,
                    browserContext: expect.objectContaining({
                        contexts: [expect.objectContaining({
                            kind: 'browserPageReference',
                            url: 'https://preview.localhost.test/dashboard',
                        })],
                        attachments: [expect.objectContaining({
                            attachmentId: 'attachment_1',
                            state: 'available',
                        })],
                    }),
                }),
            }),
            expect.objectContaining({
                recipient: { kind: 'execution_run', runId: 'run_1' },
            }),
        );
    });

    it('still refuses an execution-run send whose attached browser context has gone stale', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            browserContextState={createAttachedBrowserContextState({ stale: true })}
        />);

        let agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onChangeText('Use the browser page');
        });
        agentInputProps = agentInputSpy.mock.lastCall?.[0] as {
            onChangeText: (text: string) => void;
            onSend: () => void;
        };
        await act(async () => {
            agentInputProps.onSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(syncSubmitMessageSpy).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(modalAlertSpy).toHaveBeenCalledWith(t('common.error'), t('browserContext.composer.contextUnavailable')));
    });

    it('passes extra action chips through to AgentInput', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');
        const extraActionChips = [{
            key: 'recipient',
            render: () => null,
        }] satisfies readonly AgentInputExtraActionChip[];

        await renderScreen(<SessionParticipantComposer
            sessionId="s1"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
            extraActionChips={extraActionChips}
        />);

        expect(agentInputSpy).toHaveBeenCalledWith(expect.objectContaining({
            extraActionChips: expect.arrayContaining(extraActionChips),
        }));
    });

    it('passes the participant Session exact qualified address to Voice authoring', async () => {
        const { SessionParticipantComposer } = await import('./SessionParticipantComposer');

        await renderScreen(<SessionParticipantComposer
            sessionId="shared-session"
            serverId="server-b"
            canSendMessages
            recipient={{ kind: 'execution_run', runId: 'run_1' }}
        />);

        expect(agentInputSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionAddress: { serverId: 'server-b', sessionId: 'shared-session' },
        }));
    });
});
