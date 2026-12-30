import React from 'react';
import renderer from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMessageStructuredPresentationV1 } from '@happier-dev/protocol/sessions/messages/messageStructuredPresentationV1';
import { ScmDiffSummaryGenerateOutputSchema, ScmDiffSummaryGenerateSuccessSchema } from '@happier-dev/protocol/scm/diffSummary';
import { ScmDiffSummaryPublicationReceiptSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createToolCallMessageFixture, renderWithSessionTranscriptSource as renderScreen } from '@/dev/testkit';
import { matchFindText } from '@happier-dev/plugin-ui/presentation';
import { TranscriptFindProvider } from '../find/TranscriptFindContext';
import { createTranscriptFindRowStore } from '../find/transcriptFindRowStore';
import { buildCapturedComparisonFiles } from '@/components/sessions/files/comparison/capturedComparisonFiles';
import { createTestSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
    createPluginMessageActionHost,
    PluginMessageActionHostProvider,
} from '@/components/sessions/transcript/messageActions/PluginMessageActions';
import type { PluginContributedActionCurrentSnapshot } from '@/components/plugins/actions/pluginContributedActionController';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import { deriveTranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: (props: any) => React.createElement('MarkdownView', props),
}));

vi.mock('@/components/sessions/reviews/messages/ReviewFindingsMessageCard', () => ({
    ReviewFindingsMessageCard: (props: any) => React.createElement('ReviewFindingsMessageCard', props),
}));

vi.mock('@/components/sessions/reviews/messages/ReviewFollowUpMessageCard', () => ({
    ReviewFollowUpMessageCard: (props: any) => React.createElement('ReviewFollowUpMessageCard', props),
}));

vi.mock('@/components/sessions/plans/messages/PlanOutputMessageCard', () => ({
    PlanOutputMessageCard: (props: any) => React.createElement('PlanOutputMessageCard', props),
}));

vi.mock('@/components/sessions/delegations/messages/DelegateOutputMessageCard', () => ({
    DelegateOutputMessageCard: (props: any) => React.createElement('DelegateOutputMessageCard', props),
}));

const machinePluginStructuredMessageActionExecuteMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/machineContributionRegistryProjection', () => ({
    getMachineContributionRegistryProjectionRevision: () => 0,
    subscribeMachineContributionRegistryProjectionInvalidation: () => () => {},
    machinePluginStructuredMessageActionExecute: machinePluginStructuredMessageActionExecuteMock,
    machinePluginActionFormConnectedAccountOptionsResolve: vi.fn(),
    machinePluginSecretStatus: vi.fn(async () => ({ supported: false, reason: 'not-supported' })),
    machinePluginSecretSet: vi.fn(async () => ({ supported: false, reason: 'not-supported' })),
    machinePluginSecretDelete: vi.fn(async () => ({ supported: false, reason: 'not-supported' })),
    machinePluginSettingsGet: vi.fn(async () => ({ supported: false, reason: 'not-supported' })),
    machinePluginSettingsSet: vi.fn(async () => ({ supported: false, reason: 'not-supported' })),
}));

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
    readMachineControlTargetForSession: () => ({ machineId: 'machine-1' }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache', () => ({
    resolveServerIdForSessionIdFromLocalCache: () => 'server-1',
}));

const editableInteraction = deriveTranscriptInteraction({
    kind: 'session',
    access: createSessionAccessFixture('owner'),
    isSessionActive: true,
});

const { StructuredMessageBlock, renderStructuredMessage, projectStructuredMessageFindText } = await import('./StructuredMessageBlock');

beforeEach(() => {
    machinePluginStructuredMessageActionExecuteMock.mockReset();
    machinePluginStructuredMessageActionExecuteMock.mockResolvedValue({
        supported: true,
        result: { ok: true, result: null },
    });
});

describe('StructuredMessageBlock', () => {
    it.each(['render', 'Find'] as const)('admits a large SCM output once for %s and validates only its separate publication carrier', mode => {
        const payload = ScmDiffSummaryGenerateSuccessSchema.parse({ success: true, sourceKey: 'large-comparison', resultId: 'saved-large', revision: 2,
            metadata: { source: { kind: 'workingTree' }, sourceKey: 'large-comparison' },
            comparison: { id: 'large-comparison', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: {},
                inventory: { state: 'complete', reasons: [], files: Array.from({ length: 214 }, (_, index) => ({
                    path: `src/file-${index}.ts`, changeKind: 'modified', binary: false, generated: false, lockfile: false,
                    evidence: { state: 'available', unifiedDiff: `@@ -1 +1 @@\n-before ${index}\n+after ${index}\n` }, occurrences: [],
                })) } },
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete', value: {
                title: 'Large saved explanation', intro: '', stops: [], otherChangeRefs: [],
            } } }, analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
        });
        const message = { kind: 'agent-text' as const, id: 'large-publication', localId: null, createdAt: 1, text: 'Walkthrough saved.',
            meta: { happier: { kind: 'scm_diff_summary.v1', payload },
                scmResultUpdate: { status: 'published', canUndo: true, outputs: [{ kind: 'walkthrough', change: 'created' }] } } };
        // Call-through instruments the real admission owner; neither parser is replaced.
        const outputAdmissions = vi.spyOn(createStoredReadSchema(ScmDiffSummaryGenerateOutputSchema), 'safeParse');
        const publicationAdmissions = vi.spyOn(ScmDiffSummaryPublicationReceiptSchema, 'safeParse');
        try {
            const projected = mode === 'render'
                ? renderStructuredMessage({ message, sessionId: 's1', interaction: editableInteraction, onJumpToAnchor: () => {} })
                : projectStructuredMessageFindText(message);
            expect(projected).not.toBeNull();
            expect(outputAdmissions).toHaveBeenCalledTimes(1);
            expect(publicationAdmissions).toHaveBeenCalledTimes(1);
        } finally {
            outputAdmissions.mockRestore();
            publicationAdmissions.mockRestore();
        }
    });

    it.each(['pending', 'complete'] as const)('keeps the published SCM %s notice readable as transcript prose rather than an unavailable plugin', state => {
        const payload = ScmDiffSummaryGenerateSuccessSchema.parse({ success: true, sourceKey: 'comparison', summaryMarkdown: 'Captured changes.',
            metadata: { source: { kind: 'workingTree' }, sourceKey: 'comparison' },
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state,
                ...(state === 'complete' ? { value: { title: 'Invoice changes', intro: '', stops: [], otherChangeRefs: [] } } : {}) } } });
        const message = { kind: 'agent-text' as const, id: `notice-${state}`, localId: null, createdAt: 1,
            text: state === 'pending' ? 'Writing the walkthrough.' : 'Walkthrough saved.',
            meta: { happier: { kind: 'scm_diff_summary.v1', payload } } };
        expect(renderStructuredMessage({ message, sessionId: 's1', interaction: editableInteraction, onJumpToAnchor: () => {} })).toBeNull();
        expect(projectStructuredMessageFindText(message)).toBeNull();
    });
    it.each(['sidechain', 'tool-history', 'tool-single'] as const)('shows a saved SCM publication as one receipt that opens its exact captured comparison (%s)', async shape => {
        const payload = ScmDiffSummaryGenerateSuccessSchema.parse({ success: true, sourceKey: 'cmp-7', resultId: 'saved-1', revision: 3,
            metadata: { source: { kind: 'workingTree' }, sourceKey: 'cmp-7' },
            comparison: { id: 'cmp-7', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: {},
                inventory: { state: 'complete', reasons: [], files: [{ path: 'a.ts', changeKind: 'modified',
                    binary: false, generated: false, lockfile: false, occurrences: [],
                    evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n' } }] } },
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete', value: {
                title: 'Coupons apply per line', intro: '', stops: [], otherChangeRefs: [] } } },
            analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } });
        const notice = { kind: 'agent-text' as const, id: 'notice-published', localId: null, createdAt: 1, text: 'Walkthrough written.',
            meta: { scmResultCwd: '/repo/packages/ui', happier: { kind: 'scm_diff_summary.v1', payload },
                scmResultUpdate: { status: 'published', canUndo: true, outputs: [{ kind: 'walkthrough', change: 'created' }] } } };
        const base = createToolCallMessageFixture();
        const message = shape === 'sidechain' ? notice : createToolCallMessageFixture({
            meta: { ...notice.meta, happier: shape === 'tool-history' ? notice.meta.happier : { kind: 'scm_diff_summary.v1' } },
            tool: { ...base.tool, name: 'SubAgentRun', state: 'completed', result: payload },
        });
        const captured = buildCapturedComparisonFiles(payload.comparison!);
        expect(captured.diffByPath.get('a.ts')).toContain('+new');
        expect(captured.files[0]).toMatchObject({ fullPath: 'a.ts', linesAdded: 1, linesRemoved: 1 });
        const navigate = vi.fn();
        const screen = await renderScreen(
            <StructuredMessageBlock message={message} sessionId="s1" interaction={editableInteraction} onJumpToAnchor={() => {}} />,
            createTestSessionTranscriptSource({ navigate }),
        );

        expect(screen.findAllHostsByTestId('scm-result-receipt')).toHaveLength(1);
        expect(projectStructuredMessageFindText(message)?.map((block) => block.text)).toContain('Coupons apply per line');
        await screen.pressByTestIdAsync('scm-result-receipt-open');
        const href = String(navigate.mock.calls[0]?.[0]);
        expect(href).toContain('details=scmReview');
        expect(href).toContain('cmp-7');
        expect(decodeURIComponent(href)).toContain('/repo/packages/ui');
        expect(href).toContain('walkthrough');

        for (const publicationCarrier of [
            undefined,
            { status: 'invalid_output' },
            { status: 'published', canUndo: true, outputs: [] },
            { status: 'published', canUndo: true, outputs: [{ kind: 'commitPlan', change: 'created' }] },
            { status: 'published', canUndo: true, outputs: [{ kind: 'walkthrough', change: 'updated' }],
                updateNotice: { kind: 'generation', revision: 4, affectedStopIds: [] } },
        ]) {
            const rejected = { ...message, meta: { ...message.meta, scmResultUpdate: publicationCarrier } };
            expect(renderStructuredMessage({ message: rejected, sessionId: 's1', interaction: editableInteraction, onJumpToAnchor: () => {} })).toBeNull();
            expect(projectStructuredMessageFindText(rejected)).toBeNull();
        }
        const malformed = { ...message, meta: { ...message.meta,
            happier: { kind: 'scm_diff_summary.v1', payload: { ...payload, revision: -1 } } } };
        await screen.update(<StructuredMessageBlock message={malformed} sessionId="s1" interaction={editableInteraction} onJumpToAnchor={() => {}} />);
        expect(screen.findAllHostsByTestId('scm-result-receipt')).toHaveLength(0);
        expect(screen.findByTestId('structured-message-unavailable')).toBeTruthy();
        expect(projectStructuredMessageFindText(malformed)).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'structured-unavailable-title' }),
        ]));
    });

    it('shows and searches only the visible update facts, never inferring a merge from vanished stops', async () => {
        const stop = (id: string, title: string) => ({ id, title, explanationMarkdown: 'Why.', changeRefs: [] as string[] });
        const payload = ScmDiffSummaryGenerateSuccessSchema.parse({ success: true, sourceKey: 'cmp-8', resultId: 'saved-2', revision: 4,
            metadata: { source: { kind: 'workingTree' }, sourceKey: 'cmp-8' },
            comparison: { id: 'cmp-8', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: {},
                inventory: { state: 'complete', reasons: [], files: [] } },
            requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete', value: {
                title: 'Kept title', intro: '', stops: [stop('intro', 'Intro'), stop('checkout', 'Checkout'), stop('tests', 'Tests')],
                otherChangeRefs: [] } } },
            analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } });
        const message = (notice: Record<string, unknown>) => ({ kind: 'agent-text' as const, id: 'notice-updated', localId: null, createdAt: 1,
            text: 'Walkthrough updated.', meta: { happier: { kind: 'scm_diff_summary.v1', payload },
                scmResultUpdate: { status: 'published', canUndo: true, titleEditKept: true,
                    updateNotice: { revision: 4, ...notice }, outputs: [{ kind: 'walkthrough', change: 'updated' }] } } });
        const facts = (notice: Record<string, unknown>) => projectStructuredMessageFindText(message(notice))
            ?.find((block) => block.id === 'structured-scm-receipt:facts')?.text.trimStart().replace(/^· /, '');

        expect(facts({ kind: 'generation', affectedStopIds: ['checkout', 'tests', 'mechanical'] }))
            .toBe('stops 2–3 changed · 1 stop removed · your title edit kept');
        expect(facts({ kind: 'edit', affectedStopIds: ['checkout', 'mechanical'], mergedStopIds: ['checkout', 'mechanical'] }))
            .toBe('2 stops merged into stop 2 · your title edit kept');
        expect(facts({ kind: 'undo', affectedStopIds: ['checkout'] })).toBe('last change undone · your title edit kept');

        const update = message({ kind: 'undo', affectedStopIds: ['checkout'] });
        const blocks = projectStructuredMessageFindText(update)!;
        const factBlock = blocks.find(block => block.id === 'structured-scm-receipt:facts')!;
        const options = { regex: false, matchCase: true };
        const matches = matchFindText(factBlock.text, 'last change', options);
        const ranges = 'ranges' in matches ? matches.ranges : [];
        const store = createTranscriptFindRowStore();
        store.publish(new Map([[update.id, { blocks: [{ id: factBlock.id,
            sourceRanges: ranges.map(([start, end]) => ({ start, end, current: true })) }] }]]));
        const screen = await renderScreen(<TranscriptFindProvider store={store}>
            <StructuredMessageBlock message={update} sessionId="s1" interaction={editableInteraction} onJumpToAnchor={() => {}} />
        </TranscriptFindProvider>);
        expect.soft(screen.findAllHostsByTestId('find-match-current').map(node => node.children.join(''))).toEqual(['last change']);
        expect(blocks.map(block => block.text).join(' ')).not.toContain('Kept title');
    });

    it('renders a persisted structured snapshot without resolving current daemon content', async () => {
        const screen = await renderScreen(
            <StructuredMessageBlock
                message={{
                    kind: 'agent-text',
                    id: 'persisted-plugin-transcript',
                    localId: null,
                    createdAt: 1,
                    text: '',
                    // An old normalizer marker cannot override a valid
                    // persisted snapshot: snapshot replay stays the
                    // authoritative historical representation.
                    meta: { happierUnsupportedContentV1: 'unsupported-transcript-record' },
                    structuredPresentation: createMessageStructuredPresentationV1({
                        owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                        snapshot: { kind: 'status', label: 'Report', value: 'Ready' },
                    }),
                }}
                sessionId="s1"
                interaction={editableInteraction}
                onJumpToAnchor={() => {}}
            />,
        );

        expect(screen.findByTestId('plugin-structured-message-declarative')).toBeTruthy();
        expect(screen.findByTestId('plugin-declarative-status')).toBeTruthy();
        expect(machinePluginStructuredMessageActionExecuteMock).not.toHaveBeenCalled();
    });

    it('does not render a prohibited Field when corrupt content bypasses the upstream parser', async () => {
        const screen = await renderScreen(
            <StructuredMessageBlock
                // Boundary fixture: deliberately bypass the transport normalizer to exercise the replay losing path.
                message={{
                    kind: 'agent-text',
                    id: 'corrupt-plugin-transcript-field',
                    localId: null,
                    createdAt: 1,
                    text: '',
                    structuredPresentation: {
                        v: 1,
                        profile: 'pluginTranscriptV1',
                        owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                        snapshot: {
                            kind: 'field',
                            label: 'Forbidden persisted setting',
                            control: { kind: 'text', settingId: 'report-setting' },
                        },
                    },
                } as any}
                sessionId="s1"
                interaction={editableInteraction}
                onJumpToAnchor={() => {}}
            />,
        );

        expect(
            screen.tree.findAll((node: any) => (
                node.type === 'Text' && node.props.children === 'Forbidden persisted setting'
            )),
        ).toHaveLength(0);
    });

    it('retains a persisted Action as unavailable instead of silently hiding it', async () => {
        const screen = await renderScreen(
            <StructuredMessageBlock
                message={{
                    kind: 'agent-text',
                    id: 'persisted-plugin-action',
                    localId: null,
                    createdAt: 1,
                    text: '',
                    structuredPresentation: createMessageStructuredPresentationV1({
                        owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                        snapshot: {
                            kind: 'action',
                            action: 'open-report',
                            label: 'Open report',
                        },
                    }),
                }}
                sessionId="s1"
                interaction={editableInteraction}
                onJumpToAnchor={() => {}}
            />,
        );

        const action = screen.findByTestId('plugin-declarative-action:acme.preview/open-report');
        expect(action).toBeTruthy();
        expect(action?.props.disabled).toBe(true);
        expect(screen.findByTestId('plugin-declarative-action-label:acme.preview/open-report')).toBeTruthy();
        expect(machinePluginStructuredMessageActionExecuteMock).not.toHaveBeenCalled();
    });

    it('dispatches a persisted Action under current host Message intent without inventing a mounted caller', async () => {
        const messageActionReference = {
            v: 1 as const,
            sessionId: 's1',
            messageId: 'persisted-plugin-action-current',
            observedRevision: 'revision-1',
        };
        const actionSnapshot: PluginContributedActionCurrentSnapshot = {
            pluginProjectionById: {
                'acme.preview': {
                    pluginId: 'acme.preview',
                    title: 'Preview',
                    description: null,
                    version: '1.0.0',
                    enabled: true,
                    generation: 7,
                    generationLabel: '7',
                    status: null,
                    provenance: null,
                    diagnostics: [],
                    resources: [],
                    editableSettingsGroups: [],
                        actions: [{
                            id: 'open-report',
                            occurrenceId: 'open-report-occurrence-a',
                            title: 'Current report Action title',
                            description: null,
                            icon: null,
                            scopes: ['message'],
                            surfaces: ['ui'],
                            placementBindings: ['message.menu'],
                            inputHints: null,
                            priority: null,
                            dangerLevel: 'safe',
                        confirmation: null,
                        available: true,
                    }],
                },
            },
            // The canonical transcript host always supplies the executable
            // index alongside the catalog projection; canonical dispatch reads
            // the Action's execution target from it.
            resolveContributedAction: createPluginUiProjectedActionResolver({
                'acme.preview/open-report': {
                    id: 'open-report',
                    pluginId: 'acme.preview',
                    occurrenceId: 'open-report-occurrence-a',
                    title: 'Current report Action title',
                    scopes: ['message'],
                    surfaces: ['ui'],
                    execution: { target: 'daemon' },
                    placementBindings: ['message.menu'],
                    dangerLevel: 'safe',
                    available: true,
                },
            }),
            host: {
                machineId: 'machine-1',
                serverId: 'server-1',
                sessionId: 's1',
                isCurrent: () => true,
            },
        };
        const actionHost = createPluginMessageActionHost({
            resolveCurrent: () => actionSnapshot,
            sessionId: 's1',
        });
        const screen = await renderScreen(
            <PluginMessageActionHostProvider host={actionHost}>
                <StructuredMessageBlock
                    message={{
                        kind: 'agent-text',
                        id: 'persisted-plugin-action-current',
                        localId: null,
                        createdAt: 1,
                        text: '',
                        messageActionReference,
                        structuredPresentation: createMessageStructuredPresentationV1({
                            owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                            snapshot: {
                                kind: 'action',
                                action: 'open-report',
                                label: 'Historical report label',
                                input: { reportId: 'report-1' },
                            },
                        }),
                    }}
                    sessionId="s1"
                    interaction={editableInteraction}
                    onJumpToAnchor={() => {}}
                />
            </PluginMessageActionHostProvider>,
        );

        expect(
            screen.findByTestId('plugin-declarative-action-label:acme.preview/open-report')?.props.children,
        ).toBe('Historical report label');
        await act(async () => {
            screen.pressByTestId('plugin-declarative-action:acme.preview/open-report');
        });

        // The immutable owner is presentation data, not a current mounted
        // caller binding. The generic controller re-reads the Message-owned
        // intent at dispatch time and forwards it to the canonical daemon
        // action owner without reviving the retired structured-message route.
        expect(machinePluginStructuredMessageActionExecuteMock).toHaveBeenCalledWith('machine-1', {
            serverId: 'server-1',
            isCurrent: expect.any(Function),
            expectedContributorOccurrenceId: 'open-report-occurrence-a',
            qualifiedActionId: 'acme.preview/open-report',
            input: { reportId: 'report-1' },
            executionSurface: 'ui',
            sessionId: 's1',
            requestId: expect.any(String),
            messageActionReference,
            invocation: {
                kind: 'hostPresentedMessage',
                currentMessageIntent: messageActionReference,
            },
        });
    });

    it('shows a retired persisted Action as unavailable without rebinding its historical node', async () => {
        const messageActionReference = {
            v: 1 as const,
            sessionId: 's1',
            messageId: 'persisted-plugin-action-retired',
            observedRevision: 'revision-2',
        };
        const actionHost = createPluginMessageActionHost({
            resolveCurrent: () => ({
                pluginProjectionById: {
                    'acme.preview': {
                        pluginId: 'acme.preview',
                        title: 'Preview',
                        description: null,
                        version: '1.0.0',
                        enabled: true,
                        generation: 7,
                        generationLabel: '7',
                        status: null,
                        provenance: null,
                        diagnostics: [],
                        resources: [],
                        editableSettingsGroups: [],
                        actions: [{
                            id: 'open-report',
                            occurrenceId: 'open-report-occurrence-b',
                            title: 'New report Action title',
                            icon: null,
                            description: null,
                            scopes: ['message'],
                            surfaces: ['ui'],
                            placementBindings: ['rowAction'],
                            inputSchema: null,
                            inputHints: null,
                            priority: null,
                            dangerLevel: 'safe',
                            confirmation: null,
                            available: false,
                        }],
                    },
                },
                host: {
                    machineId: 'machine-1',
                    serverId: 'server-1',
                    expectedContributorOccurrenceId: '7',
                    sessionId: 's1',
                    isCurrent: () => true,
                },
            }),
            sessionId: 's1',
        });
        const screen = await renderScreen(
            <PluginMessageActionHostProvider host={actionHost}>
                <StructuredMessageBlock
                    message={{
                        kind: 'agent-text',
                        id: 'persisted-plugin-action-retired',
                        localId: null,
                        createdAt: 1,
                        text: '',
                        messageActionReference,
                        structuredPresentation: createMessageStructuredPresentationV1({
                            owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                            snapshot: {
                                kind: 'action',
                                action: 'open-report',
                                label: 'Historical report label',
                                input: { reportId: 'report-1' },
                            },
                        }),
                    }}
                    sessionId="s1"
                    interaction={editableInteraction}
                    onJumpToAnchor={() => {}}
                />
            </PluginMessageActionHostProvider>,
        );

        const action = screen.findByTestId('plugin-declarative-action:acme.preview/open-report');
        expect(action?.props.disabled).toBe(true);
        expect(
            screen.findByTestId('plugin-declarative-action-label:acme.preview/open-report')?.props.children,
        ).toBe('Historical report label');
        await act(async () => {
            screen.pressByTestId('plugin-declarative-action:acme.preview/open-report');
        });
        expect(machinePluginStructuredMessageActionExecuteMock).not.toHaveBeenCalled();
    });

    it('does not revive an unsupported historical record through the legacy plugin resolver', async () => {
        const screen = await renderScreen(
            <StructuredMessageBlock
                message={{
                    kind: 'agent-text',
                    id: 'future-plugin-transcript',
                    localId: null,
                    createdAt: 1,
                    text: '[Unsupported transcript record]',
                    meta: {
                        happier: {
                            kind: 'acme.preview/preview-card.v1',
                            payload: { previewId: 'should-not-resolve' },
                        },
                        happierUnsupportedContentV1: 'unsupported-transcript-record',
                    },
                }}
                sessionId="s1"
                interaction={editableInteraction}
                onJumpToAnchor={() => {}}
            />,
        );

        expect(screen.findByTestId('structured-message-unavailable')).toBeTruthy();
        expect(machinePluginStructuredMessageActionExecuteMock).not.toHaveBeenCalled();
    });

    it('skips rendering when structured message props are referentially stable', async () => {
        const meta = {
            happier: {
                kind: 'participant_message.v1',
                payload: {
                    recipient: {
                        kind: 'agent_team_member',
                        teamId: 'team_1',
                        memberId: 'agent_1',
                        memberLabel: 'Alice',
                    },
                },
            },
        };
        let metaReadCount = 0;
        const message = {
            kind: 'user-text',
            id: 'm1',
            localId: null,
            createdAt: 1,
            text: 'hello there',
            get meta() {
                metaReadCount += 1;
                return meta;
            },
        } as any;
        const onJumpToAnchor = vi.fn();
        const renderBlock = () => (
            <StructuredMessageBlock
                message={message}
                sessionId="s1"
                onJumpToAnchor={onJumpToAnchor}
            />
        );
        const screen = await renderScreen(renderBlock());

        metaReadCount = 0;
        await screen.update(renderBlock());

        expect(metaReadCount).toBe(0);
    });

    it('does not resolve an unpersisted generic plugin envelope during replay', async () => {
        // This is deliberately shaped like the pre-snapshot current registry.
        // Reintroducing the old `pluginUiProjection`-driven branch would make
        // this unknown historical record call the retired resolver.
        const legacyProjection = {
            generation: 7,
            structuredMessagesByKind: {
                'acme.preview/preview-card.v1': {
                    id: 'structuredMessage:acme.preview:preview-card',
                    pluginId: 'acme.preview',
                    contributionKind: 'structuredMessage',
                    descriptorId: 'preview-card',
                    kind: 'acme.preview/preview-card.v1',
                    fallback: { kind: 'summary', template: 'Preview unavailable' },
                },
            },
        };
        const screen = await renderScreen(<StructuredMessageBlock
            message={{
                kind: 'user-text',
                id: 'm_plugin',
                localId: null,
                createdAt: 1,
                text: 'Open preview',
                meta: {
                    happier: {
                        kind: 'acme.preview/preview-card.v1',
                        payload: { previewId: 'preview_1' },
                    },
                },
            } as any}
            sessionId="s1"
            onJumpToAnchor={() => {}}
            {...({ pluginUiProjection: legacyProjection } as any)}
        />);

        expect(screen.findByTestId('structured-message-unavailable')).toBeTruthy();
        expect(machinePluginStructuredMessageActionExecuteMock).not.toHaveBeenCalled();
    });


    it('renders a stable host fallback for unknown structured message kinds', async () => {
        const screen = await renderScreen(<StructuredMessageBlock
            message={{ meta: { happier: { kind: 'unknown.v1', payload: {} } } } as any}
            sessionId="s1"
            onJumpToAnchor={() => {}}
        />);

        expect(screen.findByTestId('structured-message-unavailable')).toBeTruthy();
    });

    it('renders a stable host fallback for malformed structured message payloads', async () => {
        const screen = await renderScreen(<StructuredMessageBlock
            message={{
                meta: {
                    happier: {
                        kind: 'review_comments.v1',
                        payload: { comments: 'not-an-array' },
                    },
                },
            } as any}
            sessionId="s1"
            onJumpToAnchor={() => {}}
        />);

        expect(screen.findByTestId('structured-message-unavailable')).toBeTruthy();
    });

    it('renders review comments card for valid payload', async () => {
        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<StructuredMessageBlock
                    message={{
                        meta: {
                            happier: {
                                kind: 'review_comments.v1',
                                payload: {
                                    sessionId: 's1',
                                    comments: [
                                        {
                                            id: 'c1',
                                            filePath: 'src/a.ts',
                                            source: 'file',
                                            anchor: { kind: 'fileLine', startLine: 1 },
                                            snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                                            body: 'nit',
                                            createdAt: 1,
                                        },
                                    ],
                                },
                            },
                        },
                    } as any}
                    sessionId="s1"
                    onJumpToAnchor={() => {}}
                />)).tree;

        const serialized = JSON.stringify(tree!.toJSON());
        expect(serialized).toContain('Review comments');
        expect(serialized).toContain('src/a.ts');
    });

    it.each([
        { recipient: { kind: 'agent_team_member', teamId: 'team_1', memberId: 'beta' }, label: 'beta' },
        { recipient: { kind: 'agent_team_broadcast', teamId: 'team_1' }, label: 'Broadcast: team_1' },
    ])('shows the original teammate message and its recipient ($label)', async ({ recipient, label }) => {
        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<StructuredMessageBlock
                    message={{
                        kind: 'user-text',
                        id: 'm1',
                        localId: null,
                        createdAt: 1,
                        text: '/clear',
                        meta: {
                            happier: {
                                kind: 'participant_message.v1',
                                payload: {
                                    recipient,
                                },
                            },
                        },
                    } as any}
                    sessionId="s1"
                    onJumpToAnchor={() => {}}
                />)).tree;

        const serialized = JSON.stringify(tree!.toJSON());
        expect(serialized).toContain('To:');
        expect(serialized).toContain(label);
        expect(serialized).toContain('/clear');

        const findTextNode = (text: string) =>
            tree!.findAll((n: any) => n.type === 'Text' && n.props?.children === text)[0]!;
        expect(findTextNode('/clear').props.selectable).toBe(true);
        expect(findTextNode('Claude is asked to forward this message.')).toBeDefined();
    });

    it('renders subagent launch card for valid payload', async () => {
        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<StructuredMessageBlock
                    message={{
                        kind: 'user-text',
                        id: 'm_launch',
                        localId: null,
                        createdAt: 1,
                        text: 'Launch the alpha teammate',
                        meta: {
                            happier: {
                                kind: 'subagent_launch.v1',
                                payload: {
                                    kind: 'agent_team_member_create',
                                    teamId: 'team_1',
                                    memberLabel: 'alpha',
                                    instructions: 'Handle the linting lane',
                                    runInBackground: true,
                                },
                            },
                        },
                    } as any}
                    sessionId="s1"
                    onJumpToAnchor={() => {}}
                />)).tree;

        const serialized = JSON.stringify(tree!.toJSON());
        expect(serialized).toContain('alpha');
        expect(serialized).toContain('Launch the alpha teammate');
    });

    it('renders subagent command card for valid payload', async () => {
        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<StructuredMessageBlock
                    message={{
                        kind: 'user-text',
                        id: 'm_command',
                        localId: null,
                        createdAt: 1,
                        text: 'Shut alpha down',
                        meta: {
                            happier: {
                                kind: 'subagent_command.v1',
                                payload: {
                                    kind: 'agent_team_member_delete',
                                    teamId: 'team_1',
                                    memberId: 'alpha@team_1',
                                    memberLabel: 'alpha',
                                },
                            },
                        },
                    } as any}
                    sessionId="s1"
                    onJumpToAnchor={() => {}}
                />)).tree;

        const serialized = JSON.stringify(tree!.toJSON());
        expect(serialized).toContain('alpha');
        expect(serialized).toContain('Shut alpha down');
    });

    it('renders execution-run completion input as a structured card instead of raw fallback text', async () => {
        const screen = await renderScreen(<StructuredMessageBlock
            message={{
                kind: 'user-text',
                id: 'm_completion',
                localId: null,
                createdAt: 42,
                text: [
                    '<happier_execution_run_notification>',
                    'This is an automated background-run notification from Happier, not a user message.',
                    'Run ID: run_1',
                    'Status: succeeded',
                    '',
                    'Final result:',
                    'Done',
                    '</happier_execution_run_notification>',
                ].join('\n'),
                meta: {
                    happierStructuredInputV1: {
                        v: 1,
                        executionRunCompletion: {
                            v: 1,
                            runId: 'run_1',
                            status: 'succeeded',
                            finishedAtMs: 42,
                            canInspect: true,
                            summary: 'Done',
                        },
                    },
                },
            } as any}
            sessionId="s1"
            onJumpToAnchor={() => {}}
        />);

        expect(screen.findByTestId('worker-update:run_1')).toBeTruthy();
        expect(screen.findAllByTestId('worker-update-result')[0]?.props.markdown).toBe('Done');
        expect(screen.getTextContent()).not.toContain('<happier_execution_run_notification>');
    });
});
