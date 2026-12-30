import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';
import { WORKFLOW_CONDITION_UNSET } from '../presentation/workflowConditionRules';
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { useWorkflowReferenceDefinition } = await import('../presentation/useWorkflowReferenceDefinition');
const { useWorkflowRunRolePrefill } = await import('../run/useWorkflowRunRolePrefill');
const { useWorkflowRunVisibility } = await import('../run/useWorkflowRunVisibility');
const { useWorkflowTestRunPresentation } = await import('../editor/useWorkflowTestRunPresentation');
const { useWorkflowRunInvocationHistory } = await import('../run/useWorkflowRunInvocationHistory');
const { useActiveServerAccountScopeLifetime } = await import('@/sync/domains/state/storage');
const { useWorkflowInlineRunInvocations } = await import('../run/useWorkflowInlineRunControls');
const { projectReviewNewRoundWorkflowResult } = await import('@/components/reviews/detail/useReviewNewRound');
const { createWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const route = '/v3/automations/runs/workflow-storage';
let serverId: string;
const sourceArtifactId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Recovery Home', serverUrl: 'https://workflow-recovery.test', accountId: 'recovery-account' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'recovery-account' } });
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
});
afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

function invocationPage(
    index: ReturnType<typeof createWorkflowInvocationIndexFixture>,
    parentRevision: number,
    occurrence: Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'invocationPath'> = {
        blockKind: 'step', invocationPath: { blockId: 'analyze', scope: [] },
    },
) {
    const { runId } = index;
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', ...occurrence,
        attempt: index.attempt, logicalInvocationRecordId: index.id });
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'recovery-account', runId,
            recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
            memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'recovery-account', access: 'owner',
        encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    return { invocations: [index], parentRevision, keyCensus, progressEnvelopesByInvocationId: { [index.id]: envelope } };
}

describe('Workflow sibling read recovery', () => {
    it('keeps an Improve round pending through a live preparation update, then acknowledges completion', async () => {
        const prepare = createWorkflowInvocationIndexFixture({
            id: 'prepare-first-round', runId, parentRecordId: 'improve-invocation',
            sequence: '2', lifecycle: 'running', contentRevision: '1',
        });
        const occurrence = {
            blockKind: 'action',
            invocationPath: { blockId: 'prepare', scope: [{ kind: 'iteration', blockId: 'improve', index: 0 }] },
        } satisfies Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'invocationPath'>;
        const runningPage = invocationPage(prepare, 2, occurrence);
        home.answer(serverId, route, { body: { invocations: [], parentRevision: 1, keyCensus: runningPage.keyCensus,
            progressEnvelopesByInvocationId: {} } });

        const hook = await renderHook(() => {
            const accountLifetime = useActiveServerAccountScopeLifetime();
            return useWorkflowInlineRunInvocations({ runIds: [runId], accountLifetime, enabled: true });
        });
        const invocations = () => hook.getCurrent().byRunId.get(runId) ?? [];
        await waitForHomeGovernance(() => expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]
            ?.history.parentRevision).toBe(1));
        expect(projectReviewNewRoundWorkflowResult(invocations())).toBeNull();

        home.answer(serverId, route, { body: runningPage });
        await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().byInvocationId.get(runId)?.get(prepare.id)?.index.lifecycle).toBe('running'));
        expect(projectReviewNewRoundWorkflowResult(invocations())).toBeNull();

        const completed = createWorkflowInvocationIndexFixture({ ...prepare, lifecycle: 'completed', contentRevision: '2' });
        home.answer(serverId, route, { body: invocationPage(completed, 3, occurrence) });
        await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().byInvocationId.get(runId)?.get(prepare.id)?.index.lifecycle).toBe('completed'));
        expect(projectReviewNewRoundWorkflowResult(invocations())).toEqual({ refusal: null });
    });

    it.each(['editor', 'inline', 'conditional'] as const)('%s reads only changed invocation facts on a wake and preserves complete demanded outputs', async surface => {
        const step = { kind: 'step' as const, id: 'analyze',
            document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
        const definition = createWorkflowDefinitionFixture({ blocks: surface === 'conditional'
            ? [{ kind: 'if', id: 'choice', when: WORKFLOW_CONDITION_UNSET, then: [step],
                otherwise: [{ ...step, id: 'other' }] }] : [step] });
        let indices = Array.from({ length: 24 }, (_, index) => createWorkflowInvocationIndexFixture({ runId,
            id: `invocation-${index}`, sequence: String(index), parentRecordId: index === 0 ? null
                : surface === 'conditional' && index > 1 ? 'invocation-1' : 'invocation-0',
            attempt: String(Math.max(0, index - (surface === 'conditional' ? 2 : 1))),
            lifecycle: index === 0 || surface === 'conditional' && index === 1 || index === 23 ? 'completed' : 'superseded', contentRevision: '1' }));
        const output = 'Complete, untruncated output. '.repeat(800).trim();
        const keyCensus = invocationPage(indices[0]!, 2).keyCensus;
        const reads: { indices: number; bodies: number }[] = [];
        home.answer(serverId, route, { select: raw => {
            const input = raw as { cursor?: string; invocationId?: string; knownContentRevisions?: Record<string, string>; progressEnvelopes?: boolean };
            const matches = indices.filter(index => input.invocationId ? index.id === input.invocationId
                : input.knownContentRevisions?.[index.id] !== index.contentRevision);
            const offset = Number(input.cursor ?? 0);
            const selected = matches.slice(offset, offset + 8);
            reads.push({ indices: selected.length, bodies: input.progressEnvelopes ? selected.length : 0 });
            const bodies = !input.progressEnvelopes ? [] : selected.map(index => {
                const conditional = surface === 'conditional' && index.id === 'invocation-1';
                const root = index.parentRecordId === null;
                const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : conditional ? 'if' : 'step',
                    invocationPath: { blockId: root ? '$root' : conditional ? 'choice' : 'analyze', scope: [] }, attempt: index.attempt,
                    logicalInvocationRecordId: root || conditional ? index.id : surface === 'conditional' ? 'invocation-2' : 'invocation-1', result: output,
                    ...(index.attempt === '0' ? {} : { previousAttemptRecordId: `invocation-${Number(index.sequence) - 1}` }),
                    ...(conditional ? { container: { kind: 'if', selected: 'then', nextBlockOrdinal: '1' } } : {}) });
                return [index.id, serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'invocation_progress', accountId: 'recovery-account', runId,
                        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                        memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }))] as const;
            });
            return { body: { invocations: selected, parentRevision: 2,
                ...(offset + selected.length < matches.length ? { nextCursor: String(offset + selected.length) } : {}),
                ...(input.progressEnvelopes ? { keyCensus,
                    progressEnvelopesByInvocationId: Object.fromEntries(bodies.map(([id, envelope]) => [id, envelope])) } : {}) } };
        } });
        const lifetime = { scope: { serverId, accountId: 'recovery-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        function Reader(props: Readonly<{ opened: boolean }>) {
            const inspectedRunId = surface === 'inline' ? null : runId;
            const history = useWorkflowRunInvocationHistory(inspectedRunId);
            const presentation = useWorkflowTestRunPresentation({ runId: inspectedRunId, definition, editable: true,
                history, lifetime: useActiveServerAccountScopeLifetime() });
            const inline = useWorkflowInlineRunInvocations({ runIds: surface === 'inline' ? [runId] : [], accountLifetime: lifetime, enabled: props.opened });
            return surface !== 'inline' ? <>{props.opened ? presentation.step?.('analyze')?.footer : null}</>
                : <>{inline.byRunId.get(runId)?.at(-1)?.progress.result as string | undefined}</>;
        }
        const screen = await renderScreen(<Reader opened={false} />);
        if (surface !== 'inline') {
            await waitForHomeGovernance(() => expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.history.invocationIds).toHaveLength(indices.length));
            expect(reads.reduce((total, read) => total + read.bodies, 0)).toBe(0);
        } else expect(reads).toEqual([]);
        await act(async () => screen.update(<Reader opened />));
        await waitForHomeGovernance(() => expect(screen.getTextContent().includes(output)).toBe(true));
        expect(reads.reduce((total, read) => total + read.bodies, 0)).toBe(surface === 'inline' ? indices.length : surface === 'conditional' ? 2 : 1);
        const before = reads.length;
        indices = indices.map((index, position) => position === indices.length - 1 ? { ...index, contentRevision: '2' } : index);
        await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
        await waitForHomeGovernance(() => expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]
            ?.factsById[indices.at(-1)!.id]?.opened?.index.contentRevision).toBe('2'));
        expect(reads.slice(before).reduce((total, read) => total + read.bodies, 0)).toBe(1);
        expect(reads.slice(before).filter(read => read.bodies === 0).reduce((total, read) => total + read.indices, 0))
            .toBe(surface === 'inline' ? 0 : 1);
        expect(screen.getTextContent().includes(output)).toBe(true);
        expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.history.invocationIds).toHaveLength(indices.length);
        expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.history.nextCursor).toBeNull();
        const unchanged = reads.length;
        await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
        await waitForHomeGovernance(() => expect(reads.length).toBeGreaterThan(unchanged));
        expect(reads.slice(unchanged).reduce((total, read) => total + read.indices + read.bodies, 0)).toBe(0);
    });

    it('replaces a retired Role-prefill read without waiting for its old response', async () => {
        const retired = createDeferred<void>();
        home.answer(serverId, route, { respondAfter: retired.promise, body: { projection: 'membership', runs: [] } });
        const hook = await renderHook(() => useWorkflowRunRolePrefill(sourceArtifactId));
        expect(hook.getCurrent().status).toBe('loading');
        await waitForHomeGovernance(() => expect(home.requestsFor(route)).toHaveLength(1));
        home.answer(serverId, route, { body: { projection: 'membership', runs: [] } });
        await act(async () => retireActiveServerAccountScopeLifetime());
        await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(hook.getCurrent().overrides).toEqual([]);
        await act(async () => retired.resolve());
        expect(hook.getCurrent().overrides).toEqual([]);
    });

    it('replaces retired grant visibility and saved-reference reads together', async () => {
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }] });
        const saved = await createWorkflowDefinition({ definitionId: sourceArtifactId, definition, metadata: { title: 'Saved' } });
        const hook = await renderHook(() => ({
            reference: useWorkflowReferenceDefinition(sourceArtifactId),
            visibility: useWorkflowRunVisibility(sourceArtifactId),
        }));
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().reference.definition).toEqual(definition);
            expect(hook.getCurrent().visibility.status).toBe('ready');
        });
        const { WorkflowNestedWorkflowBlockEditor } = await import('../editor/WorkflowNestedWorkflowBlockEditor');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions');
        const { createWorkflowAccountRunActionOwner } = await import('@happier-dev/protocol/actions/executor/workflowRunActions');
        const { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } =
            await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { formatWorkflowDefinitionRefV1 } = await import('@happier-dev/protocol/workflows/workflowDefinitionRefV1');
        const { resolveWorkflowDefinitionRefV1 } = await import('@happier-dev/protocol/workflows/workflowDefinitionResolverV1');
        const { resolveAbsolutePath } = await import('@/utils/path/pathUtils');
        const parentId = '00000000-0000-4000-8000-000000000003';
        const call: React.ComponentProps<typeof WorkflowNestedWorkflowBlockEditor>['block'] = {
            kind: 'workflow', id: 'call', workflowRef: sourceArtifactId, input: {},
        };
        const parent = createWorkflowDefinitionFixture({ blocks: [call] });
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: parentId, name: 'Parent', definition: parent });
        let savedBlock = call;
        function ParentEditor() {
            const [block, setBlock] = React.useState(call);
            return <WorkflowNestedWorkflowBlockEditor block={block} draft={draft} ordinal={1} total={1} selected
                actions={[]} onSelect={() => {}} onChangeBlock={next => { savedBlock = next; setBlock(next); }}
                testIDPrefix="parent" heading={false} />;
        }
        const screen = await renderScreen(<ParentEditor />);
        const inputId = 'parent-workflow-call-input-childRequest';
        expect(screen.findHostByTestId(`${inputId}-set`)).toBeNull();
        const updated = createWorkflowDefinitionFixture({ ...definition,
            inputs: [{ name: 'childRequest', valueType: 'string', required: true }] });
        await act(async () => {
            await updateWorkflowDefinition({ definitionId: sourceArtifactId, expectedRevision: saved.revision,
                definition: updated, metadata: { title: 'Saved' } });
            publishHomeAccountChange(serverId, [sourceArtifactId], { workflowDefinitionsAffect: true, changeKinds: ['artifact'] });
        });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${inputId}-set`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${inputId}-set`);
        await act(async () => screen.changeTextByTestId(`${inputId}-input-0-literal`, 'Review staging'));
        const savedParent = await createWorkflowDefinition({ definitionId: parentId,
            definition: { ...parent, blocks: [savedBlock] }, metadata: { title: draft.name } });

        const accountId = 'recovery-account';
        const captured = await captureLazyActionAccountContext(serverId);
        try {
            const definitions = createWorkflowDefinitionActions({ artifactStore: captured.workflowArtifacts,
                encodeListCursor: captured.encodeArtifactListCursor,
                assertDefinitionWriteAllowed: () => { throw new Error('Run start cannot change the saved Workflow'); } });
            const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
            const project = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
            const run = createWorkflowRunSummaryFixture({ id: runId, sourceArtifactId: parentId,
                ownerAccountId: accountId, machineId: project.machineId, state: 'queued', origin: { kind: 'direct' } });
            let acceptedEnvelope: string | undefined;
            const owner = createWorkflowAccountRunActionOwner({ definitions, resolveAccountId: async () => accountId,
                resolveEncryption: async () => ({ kind: 'available', witness }), normalizeAbsolutePath: resolveAbsolutePath,
                randomBytes: () => { throw new Error('A plain Account has no Run keys'); },
                prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project } }),
                resolveMaterializationContext: async () => ({ effects: {
                    resolveTargetAvailability: async () => true,
                    readWorkflowDefinition: async ref => {
                        const sourceKey = formatWorkflowDefinitionRefV1(ref);
                        const source = await resolveWorkflowDefinitionRefV1(sourceKey, {
                            readArtifact: definitionId => definitions.get({ definitionId }),
                        });
                        return source ? { ...source, sourceKey } : null;
                    },
                } }),
                storage: { execute: async operation => {
                    if (operation.operation === 'get') {
                        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
                    }
                    if (operation.operation === 'admit') {
                        acceptedEnvelope = String(operation.acceptedEnvelope);
                        return { kind: 'created', run };
                    }
                    throw new Error(`Unexpected Run storage operation: ${operation.operation}`);
                } },
            });
            await owner.execute({ actionId: 'workflow.run.start',
                input: { runId, source: { kind: 'saved', definitionId: parentId, revision: savedParent.revision } },
                context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
                    externalActionTarget: { kind: 'machine', machineId: project.machineId, project } },
            });
            expect(acceptedEnvelope).toBeDefined();
            const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
                envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope!) });
            expect(opened).toMatchObject({ kind: 'available', content: {
                authoredDefinition: { blocks: [{ id: 'call', input: { childRequest: { kind: 'literal', value: 'Review staging' } } }] },
                frozenChildren: { [sourceArtifactId]: { inputs: updated.inputs } },
            } });
        } finally {
            captured.dispose();
        }
        await act(async () => retireActiveServerAccountScopeLifetime());
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().reference.definition).toEqual(updated);
            expect(hook.getCurrent().visibility.status).toBe('ready');
        });
    });

    it('renews the editor Test-run read and its subsequent Home wake', async () => {
        const invocation = createWorkflowInvocationIndexFixture({ runId, id: '00000000-0000-4000-8000-000000000003', lifecycle: 'running', sequence: '1' });
        const retired = createDeferred<void>();
        home.answer(serverId, route, { respondAfter: retired.promise, body: invocationPage(invocation, 1) });
        await renderHook(() => useWorkflowRunInvocationHistory(runId));
        await waitForHomeGovernance(() => expect(home.requestsFor(route)).toHaveLength(1));
        home.answer(serverId, route, { body: invocationPage(invocation, 1) });
        await act(async () => retireActiveServerAccountScopeLifetime());
        await waitForHomeGovernance(() => expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.factsById[invocation.id]?.lifecycle).toBe('running'));
        const completed = createWorkflowInvocationIndexFixture({ ...invocation, lifecycle: 'completed', sequence: '2', contentRevision: '2' });
        home.answer(serverId, route, { body: invocationPage(completed, 2) });
        await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
        await waitForHomeGovernance(() => expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.factsById[invocation.id]?.lifecycle).toBe('completed'));
        await act(async () => retired.resolve());
        expect(storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId)]?.factsById[invocation.id]?.lifecycle).toBe('completed');
    });

    describe('Test step availability', () => {
        // Transform the editor overlay before exercising the interaction.
        beforeAll(async () => { await import('../editor/stepIo/WorkflowStepIoOverlay'); }, 300_000);

        it('offers Test step only for the executable leaf in a Workflow with a failure handler', async () => {
            const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
            const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
            const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
            const leaf = (id: string) => ({ kind: 'step' as const, id,
                document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
            const definition = { ...createWorkflowDefinitionFixture({ blocks: [{ kind: 'group', id: 'group', body: [leaf('work')] }] }),
                onRunFailure: [{ kind: 'group' as const, id: 'failure', body: [leaf('notify')] }] };
            const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
                draftId: sourceArtifactId, name: 'Files', definition,
            }));
            const onTestStep = vi.fn();
            function Overlay({ blockId }: Readonly<{ blockId: string }>) {
                return <WorkflowStepIoOverlay draftStore={draftStore} blockId={blockId} editable compact initialTab="settings"
                    anchorRef={React.useRef(null)} onChange={() => {}} onClose={() => {}} renderStepTab={null} settings={null} onInsertPromptValue={() => {}}
                    runId={null} runChoices={[]} onSelectRun={() => {}} runDefinition={null} runHistory={useWorkflowRunInvocationHistory(null, null)}
                    runLifetime={null} debugCut={null} canSeedRun={false} pinScope={null} onTestStep={onTestStep} testIDPrefix="editor" />;
            }
            const screen = await renderScreen(<Overlay blockId="group" />);
            expect(screen.findByTestId('editor-step-io-test-step')).toBeNull();
            await screen.update(<Overlay blockId="notify" />);
            expect(screen.findByTestId('editor-step-io-test-step')).toBeNull();
            await screen.update(<Overlay blockId="work" />);
            await screen.pressByTestIdAsync('editor-step-io-test-step');
            expect(onTestStep).toHaveBeenCalledWith({ fromOccurrencePath: { blockId: 'work', scope: [] }, mockOutputs: [] });
        });
    });

    it.each(['failed producer', 'unavailable body', 'later unavailable body', 'absent output', 'pin'] as const)(
      'Test Step chooses the result source (%s)', async scenario => {
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { publishOpenedWorkflowRunDetail } = await import('@/sync/engine/workflows/refreshWorkflowRun');
        const scope = { serverId, accountId: 'recovery-account' };
        const text = (id: string, reads?: string) => ({ kind: 'step' as const, id, name: id, document: { text: id, references: [], attachments: [] },
            input: reads === undefined ? [] : [{ kind: 'result' as const, producer: { blockId: reads, scope: { kind: 'current' as const } }, path: [] }],
            result: { kind: 'text' as const } });
        const ran = createWorkflowDefinitionFixture({ blocks: [text('Check')] });
        const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Files',
            definition: createWorkflowDefinitionFixture({ blocks: [text('Check'), text('Notify', 'Check')] }) }));
        const newerRunId = '00000000-0000-4000-8000-000000000003';
        const fallbackRunId = '00000000-0000-4000-8000-000000000004';
        const laterUnavailable = scenario === 'later unavailable body';
        const invocationPath = { blockId: 'Check', scope: [] };
        const runData = (id: string, failed: boolean, result?: string) => {
            const root = createWorkflowInvocationIndexFixture({ id: 'root', runId: id, sequence: '0',
                lifecycle: failed ? 'failed' : 'completed' });
            const check = createWorkflowInvocationIndexFixture({ id: 'check', runId: id, parentRecordId: root.id, sequence: '1',
                lifecycle: failed ? 'failed' : 'completed' });
            const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId: scope.accountId, runId: id, recordId: check.id,
                    sequence: check.sequence, parentRecordId: check.parentRecordId, memberOrdinal: check.memberOrdinal, attempt: check.attempt },
                progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
                    attempt: check.attempt, logicalInvocationRecordId: check.id, invocationPath,
                    ...(failed ? { reason: { code: 'step_failed' } } : result === undefined ? {} : { result }) }) }));
            return { root, check, envelope };
        };
        const older = runData(runId, false, scenario === 'absent output' || laterUnavailable ? undefined : 'Two issues');
        const newer = runData(newerRunId, scenario === 'failed producer', 'Five issues');
        const fallback = runData(fallbackRunId, false, 'Eight issues');
        const bodyReads: string[] = [];
        const unavailableRunId = laterUnavailable ? newerRunId : runId;
        let unavailable = laterUnavailable || scenario === 'unavailable body' || scenario === 'pin';
        home.answer(serverId, route, { select: raw => {
            const input = raw as { runId: string; invocationId?: string };
            const { root, check, envelope } = input.runId === newerRunId ? newer : input.runId === fallbackRunId ? fallback : older;
            if (input.invocationId !== undefined) {
                bodyReads.push(input.runId);
                if (unavailable && input.runId === unavailableRunId) return { status: 503, body: { error: 'storage_unavailable' } };
            }
            return input.invocationId === undefined ? { body: { invocations: [root, check], parentRevision: 2 } }
                : { body: { invocations: [check], parentRevision: 2, keyCensus: invocationPage(root, 2).keyCensus,
                    progressEnvelopesByInvocationId: { [check.id]: envelope } } };
        } });
        const runDetails = [runId, newerRunId, ...(laterUnavailable ? [fallbackRunId] : [])].map(id => WorkflowRunGetResultV1Schema.parse({
            run: createWorkflowRunSummaryFixture({ id, ownerAccountId: scope.accountId, machineId: 'machine', origin: { kind: 'direct' }, sourceArtifactId }),
            definition: ran, authoredDefinition: ran, callerAccess: { canEdit: true }, checkpoint: null,
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine',
                executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } } },
        }));
        for (const detail of runDetails) publishOpenedWorkflowRunDetail(detail, scope);
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const onTestStep = vi.fn();
        function Overlay({ runs, inspected = null }: Readonly<{ runs: readonly string[]; inspected?: string | null }>) {
            const lifetime = useActiveServerAccountScopeLifetime();
            return <WorkflowStepIoOverlay draftStore={draftStore} blockId="Notify" editable compact initialTab="settings"
                anchorRef={React.useRef(null)} onChange={() => {}} onInsertPromptValue={() => {}} onClose={() => {}} renderStepTab={null} settings={null}
                runId={inspected} runChoices={runs.map(id => ({ id, title: id }))} onSelectRun={() => {}}
                runDefinition={inspected === null ? null : ran} runDetail={runDetails.find(detail => detail.run.id === inspected)}
                runHistory={useWorkflowRunInvocationHistory(inspected, lifetime)} runLifetime={lifetime} debugCut={null} canSeedRun={false}
                pinScope={{ scope, workflowId: sourceArtifactId }} onTestStep={onTestStep} testIDPrefix="editor" />;
        }
        const testButton = 'editor-step-io-test-step';
        const note = 'editor-step-io-test-step-note';
        if (scenario !== 'failed producer') {
            if (scenario === 'pin') pinWorkflowOutput(scope, sourceArtifactId, { occurrencePath: invocationPath, output: 'Pinned output' });
            try {
                const runs = [newerRunId, runId, ...(laterUnavailable ? [fallbackRunId] : [])];
                const screen = await renderScreen(<Overlay runs={runs} inspected={runId} />);
                if (scenario === 'unavailable body' || laterUnavailable) {
                    const retry = 'editor-step-io-test-step-retry';
                    await waitForHomeGovernance(() => {
                        expect(screen.findHostByTestId(retry) !== null || screen.findByTestId(note) !== null).toBe(true);
                    });
                    expect(bodyReads).toEqual(laterUnavailable ? [runId, newerRunId] : [runId]);
                    expect(screen.findHostByTestId(retry)).not.toBeNull();
                    expect(screen.findHostByTestId(testButton)?.props.accessibilityState?.disabled).toBe(true);
                    unavailable = false;
                    await screen.pressByTestIdAsync(retry);
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId(retry)).toBeNull());
                }
                if (scenario !== 'pin') await waitForHomeGovernance(() => expect(screen.findByTestId(note)).not.toBeNull());
                await waitForHomeGovernance(() => {
                    const button = screen.findHostByTestId(testButton);
                    expect(button).not.toBeNull();
                    expect(button?.props.accessibilityState?.disabled).toBeFalsy();
                });
                await screen.pressByTestIdAsync(testButton);
                const output = scenario === 'pin' ? 'Pinned output' : scenario === 'absent output' || laterUnavailable ? 'Five issues' : 'Two issues';
                const mockOutputs = [{ occurrencePath: invocationPath, output }];
                expect(onTestStep).toHaveBeenCalledWith({ fromOccurrencePath: { blockId: 'Notify', scope: [] }, mockOutputs,
                    ...(scenario === 'pin' ? {} : { lastResults: mockOutputs }) });
                expect(bodyReads).toEqual(laterUnavailable ? [runId, newerRunId, newerRunId]
                    : scenario === 'pin' ? [] : [runId, scenario === 'absent output' ? newerRunId : runId]);
                await screen.unmount();
            } finally {
                if (scenario === 'pin') unpinWorkflowOutput(scope, sourceArtifactId, invocationPath);
            }
            return;
        }
        const never = await renderScreen(<Overlay runs={[]} />);
        expect(never.findByTestId('editor-step-io-test-step-note')).toBeNull();
        await never.pressByTestIdAsync('editor-step-io-test-step');
        expect(onTestStep).not.toHaveBeenCalled();
        expect(never.findByTestId('editor-step-io-test-step-note')).not.toBeNull();
        await never.unmount();

        const screen = await renderScreen(<Overlay runs={[runId]} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('editor-step-io-test-step-note')).not.toBeNull());
        await screen.pressByTestIdAsync('editor-step-io-test-step');
        const lastResults = [{ occurrencePath: invocationPath, output: 'Two issues' }];
        expect(onTestStep).toHaveBeenCalledWith({ fromOccurrencePath: { blockId: 'Notify', scope: [] }, mockOutputs: lastResults, lastResults });
        await screen.unmount();

        onTestStep.mockClear();
        const afterFailure = await renderScreen(<Overlay runs={[newerRunId, runId]} />);
        await waitForHomeGovernance(() => {
            const button = afterFailure.findHostByTestId(testButton);
            expect(button).not.toBeNull();
            expect(button?.props.accessibilityState?.disabled).toBeFalsy();
        });
        await afterFailure.pressByTestIdAsync(testButton);
        expect(onTestStep).not.toHaveBeenCalled();
        expect(afterFailure.findByTestId('editor-step-io-test-step-note')).not.toBeNull();
        await afterFailure.unmount();
    });

    it.each(['inspect', 'debug', 'new consumer', 'open loop', 'optional result', 'absent optional result'] as const)('uses the selected loop item from the inspected Run (%s)', async (scenario) => {
        const debug = scenario === 'debug';
        const optional = scenario === 'optional result' || scenario === 'absent optional result';
        const newConsumer = optional || scenario === 'new consumer' || scenario === 'open loop';
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { readWorkflowPinnedOutputs, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const scope = { serverId, accountId: 'recovery-account' };
        const definition = createWorkflowDefinitionFixture({ blocks: [{
            kind: 'loop', id: 'files', repetition: { kind: 'items', items: { kind: 'literal', value: ['Alpha', 'Beta'] },
                execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [{ kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
        }] });
        const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
            draftId: sourceArtifactId, name: 'Files',
            definition: newConsumer ? { ...definition, blocks: [...definition.blocks, {
                kind: 'step', id: 'notify', document: { text: 'Notify', references: [], attachments: [] }, result: { kind: 'text' },
                input: [{ kind: 'result', producer: { blockId: 'analyze', scope: {
                    kind: 'item', loopBlockId: 'files', index: { kind: 'literal', value: 1 },
                } }, path: [], ...(optional ? { optional: true } : {}) }],
            }] } : definition,
        }));
        const root = createWorkflowInvocationIndexFixture({ id: 'root', runId, sequence: '0' });
        const loop = createWorkflowInvocationIndexFixture({ id: 'loop', runId, parentRecordId: root.id, sequence: '1',
            lifecycle: scenario === 'open loop' ? 'running' : 'completed' });
        const occurrences = [0, 1].map(item => {
            const frame = createWorkflowInvocationIndexFixture({ id: `item-${item}`, runId, parentRecordId: loop.id,
                memberOrdinal: String(item), sequence: String(2 + item * 2), lifecycle: 'completed' });
            const index = createWorkflowInvocationIndexFixture({ id: `analyze-${item}`, runId, parentRecordId: frame.id,
                sequence: String(3 + item * 2), lifecycle: 'completed' });
            const invocationPath = { blockId: 'analyze', scope: [{ kind: 'iteration' as const, blockId: 'files', index: item }] };
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
                attempt: index.attempt, logicalInvocationRecordId: index.id, invocationPath,
                ...(item === 1 && scenario === 'absent optional result' ? {} : { result: item === 0 ? 'First item output' : 'Second item output' }) });
            const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId: scope.accountId, runId, recordId: index.id,
                    sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal,
                    attempt: index.attempt }, progress }));
            return { frame, index, envelope, invocationPath };
        });
        const opened: string[] = [];
        home.answer(serverId, route, { select: raw => {
            const input = raw as { invocationId?: string; progressEnvelopes?: boolean };
            if (!input.invocationId) return { body: { invocations: [root, loop, ...occurrences.flatMap(item => [item.frame, item.index])], parentRevision: 2 } };
            const occurrence = occurrences.find(item => item.index.id === input.invocationId);
            if (!occurrence || !input.progressEnvelopes) throw new Error('Expected an exact invocation body read');
            opened.push(occurrence.index.id);
            return { body: { invocations: [occurrence.index], parentRevision: 2, keyCensus: invocationPage(root, 2).keyCensus,
                progressEnvelopesByInvocationId: { [occurrence.index.id]: occurrence.envelope } } };
        } });
        const sourceInputs = { source: 'inspected run' };
        const sourceProject = { machineId: 'original-machine', directory: '/original-project' };
        const runDetail = WorkflowRunGetResultV1Schema.parse({
            run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: scope.accountId, machineId: sourceProject.machineId,
                origin: { kind: 'direct' }, sourceArtifactId }),
            definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: sourceInputs,
                machineId: sourceProject.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
                materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { ...sourceProject, checkoutRootPath: sourceProject.directory } },
            },
        });
        const onTestStep = vi.fn();
        const onSelectDebugOccurrence = vi.fn();
        if (newConsumer) {
            const { publishOpenedWorkflowRunDetail } = await import('@/sync/engine/workflows/refreshWorkflowRun');
            publishOpenedWorkflowRunDetail(runDetail, scope);
        }
        function Overlay() {
            const lifetime = useActiveServerAccountScopeLifetime();
            const history = useWorkflowRunInvocationHistory(runId, lifetime);
            const [cut, setCut] = React.useState<WorkflowDebugOccurrence | null>(debug ? {
                fromOccurrencePath: occurrences[1]!.invocationPath, sourceAttemptId: occurrences[1]!.index.id,
            } : null);
            return <WorkflowStepIoOverlay draftStore={draftStore} blockId={newConsumer ? 'notify' : 'analyze'} editable compact initialTab="settings"
                anchorRef={React.useRef(null)} onChange={() => {}} onInsertPromptValue={() => {}} onClose={() => {}} renderStepTab={null} settings={null}
                runId={runId} runChoices={[]} onSelectRun={() => {}} runDefinition={definition} runDetail={runDetail} runHistory={history} runLifetime={lifetime}
                debugCut={cut} onSelectDebugOccurrence={occurrence => { onSelectDebugOccurrence(occurrence); setCut(occurrence); }}
                canSeedRun pinScope={{ scope, workflowId: sourceArtifactId }} onTestStep={onTestStep} testIDPrefix="editor" />;
        }
        const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
            await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        function Publication() {
            const commands = useCurrentUiContextComposedCommands();
            const enrichment = React.useMemo(() => ({ commands }), [commands]);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        function PublishedOverlay() {
            const lifetime = useActiveServerAccountScopeLifetime();
            return <CurrentUiContextCommandsProvider authority={lifetime}>
                <Publication /><Overlay />
            </CurrentUiContextCommandsProvider>;
        }
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderMountedCurrentUiContext(<PublishedOverlay />, {
            createNodeMock: element => element.type === 'View' ? {
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(24, 40, 160, 32),
            } : null,
        });
        try {
            if (newConsumer) {
                const button = 'editor-step-io-test-step';
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId(button)).not.toBeNull();
                    expect(screen.findHostByTestId(button)?.props.accessibilityState?.disabled).toBeFalsy();
                });
                await screen.pressByTestIdAsync(button);
                if (scenario === 'open loop') {
                    expect(onTestStep).not.toHaveBeenCalled();
                    expect(screen.findByTestId('editor-step-io-test-step-note')).not.toBeNull();
                    expect(opened).toEqual([]);
                    return;
                }
                const item = { occurrencePath: occurrences[1]!.invocationPath, output: 'Second item output' };
                const outputs = scenario === 'absent optional result' ? [] : [item];
                expect(onTestStep).toHaveBeenCalledWith(expect.objectContaining({
                    fromOccurrencePath: { blockId: 'notify', scope: [] }, mockOutputs: outputs,
                }));
                if (scenario === 'absent optional result') expect(screen.findByTestId('editor-step-io-test-step-note')).toBeNull();
                expect(opened).toEqual(['analyze-1']);
                return;
            }
            await screen.pressByTestIdAsync('editor-step-io-tabs:output');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Second item output'));
            // The Run and loop-item choice belongs to Output, beside what it selects (Lab 3 `2 › Step overlay`).
            expect(screen.findByTestId('editor-step-io-output')
                ?.findAll(node => node.props.testID === 'editor-step-io-select-occurrence').length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync('editor-step-io-select-occurrence');
            await flushHookEffects({ frames: 1 });
            await act(async () => { reportPopoverContentLayout(screen, { width: 260, height: 240 }); });
            await flushHookEffects({ cycles: 2, frames: 1 });
            await screen.pressByTestIdAsync('editor-step-io-occurrence-analyze-0');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('First item output'));
            await screen.pressByTestIdAsync('editor-step-io-output-pin');
            await screen.pressByTestIdAsync('editor-step-io-test-step');
            const first = occurrences[0]!;
            const pin = { occurrencePath: first.invocationPath, output: 'First item output' };
            expect(readWorkflowPinnedOutputs(scope, sourceArtifactId)).toEqual([pin]);
            expect(onTestStep).toHaveBeenLastCalledWith({ fromOccurrencePath: first.invocationPath, mockOutputs: [],
                seed: { seededFromRunId: runId, sourceAttemptId: first.index.id }, sourceInputs, sourceProject });
            if (debug) expect(onSelectDebugOccurrence).toHaveBeenCalledWith({ fromOccurrencePath: first.invocationPath, sourceAttemptId: first.index.id });
            expect(opened).toEqual(['analyze-1', 'analyze-0']);
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
            unpinWorkflowOutput(scope, sourceArtifactId, occurrences[0]!.invocationPath);
        }
    });
});
