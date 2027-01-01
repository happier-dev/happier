import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { buildWorkflowResultFieldsContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type {
    WorkflowBlock,
    WorkflowCodeLeafV1,
    WorkflowFinishLeafV1,
    WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { WorkflowBlockOptions } from './WorkflowBlockOptions';
import { WorkflowStepIoOutputPane } from './stepIo/WorkflowStepIoOutputPane';
import { createWorkflowEditorReadable } from './workflowEditorDraftStore';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/components/ui/icons/Icon', () => ({
    ICON_SIZE: { xs: 12, sm: 14, md: 16, lg: 20 },
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
}));

afterEach(() => {
    standardCleanup();
});

const stepBlock = (id: string): WorkflowStep => ({
    kind: 'step',
    id,
    name: id,
    document: { text: id, references: [], attachments: [] },
    input: [],
    result: { kind: 'text' },
});

describe('WorkflowBlockOptions & StepIoOutputPane Plan D/D.1 parity (group, code, finish)', () => {
    it('gives a Wait a date to answer by, keeps the last whole date while one is typed, and takes it away again', async () => {
        const wait = {
            kind: 'wait', id: 'reply', result: { kind: 'text' },
            document: { text: 'Reply', references: [], attachments: [] },
        } satisfies Extract<WorkflowBlock, { kind: 'wait' }>;
        const initial = createWorkflowEditorDraft({ draftId: 'wait-date', name: 'Release', blocks: [wait] });
        let saved = initial;
        function Options() {
            const [draft, setDraft] = React.useState(initial);
            return <WorkflowBlockOptions draft={draft} block={draft.blocks[0]!}
                subject={{ kind: 'block', blockId: wait.id }} presentation="pane"
                onChange={(next) => { saved = next; setDraft(next); }} testIDPrefix="opts" />;
        }
        const screen = await renderScreen(<Options />);
        expect(screen.findByTestId('opts-wait-date-date-input')).toBeNull();
        await screen.pressByTestIdAsync('opts-wait-until:date');
        await React.act(async () => screen.changeTextByTestId('opts-wait-date-date-input', '2035-02-04'));
        await React.act(async () => screen.changeTextByTestId('opts-wait-date-time-input', '12:'));
        await React.act(async () => screen.changeTextByTestId('opts-wait-date-time-input', '12:30'));
        const waitEndsAt = new Date(2035, 1, 4, 12, 30).toISOString();
        expect(saved.blocks[0]).toEqual({ ...wait, waitEndsAt });
        expect(validateWorkflowEditorDraft(saved).normalizedDefinition?.blocks[0]).toMatchObject({ waitEndsAt });
        await screen.pressByTestIdAsync('opts-wait-until:any');
        expect(saved.blocks[0]).toEqual(wait);
    });

    it('keeps One at a time when the edited step is saved and reopened', async () => {
        const step = stepBlock('measure');
        const original = createWorkflowEditorDraft({ draftId: 'serial', name: 'Release', blocks: [{
            kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [{ id: 'one', blocks: [step] }],
        }] });
        let saved = original;
        function Options({ initial }: { initial: typeof original }) {
            const [draft, setDraft] = React.useState(initial);
            const group = draft.blocks[0];
            if (group?.kind !== 'parallel') throw new Error('Expected a parallel group');
            return <WorkflowBlockOptions draft={draft} block={group.branches[0]!.blocks[0]!}
                subject={{ kind: 'block', blockId: step.id }} presentation="pane"
                onChange={(next) => { saved = next; setDraft(next); }} testIDPrefix="opts" />;
        }
        const screen = await renderScreen(<Options initial={original} />);
        const control = 'opts-one-at-a-time';
        expect(screen.findByTestId(control)?.props.value).toBe(false);
        await act(async () => screen.findByTestId(control)!.props.onValueChange(true));
        const normalized = validateWorkflowEditorDraft(saved).normalizedDefinition;
        expect(normalized?.blocks[0]).toMatchObject({ branches: [{ blocks: [{ id: step.id, oneAtATime: true }] }] });
        await screen.unmount();
        const reopened = await renderScreen(<Options initial={createWorkflowEditorDraft({
            draftId: 'serial-reopened', name: 'Release', blocks: normalized!.blocks,
        })} />);
        expect(reopened.findByTestId(control)?.props.value).toBe(true);
    });

    it('offers One at a time only where something else can run at the same time', async () => {
        const shows = async (blocks: WorkflowBlock[], block: WorkflowBlock) => {
            const draft = createWorkflowEditorDraft({ draftId: 'serial-place', name: 'Release', blocks });
            const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={block}
                subject={{ kind: 'block', blockId: block.id }} presentation="pane" onChange={() => {}} testIDPrefix="opts" />);
            const shown = screen.findByTestId('opts-one-at-a-time') !== null;
            await screen.unmount();
            return shown;
        };
        const each = (execution: 'parallel' | 'sequential', body: WorkflowBlock[]): Extract<WorkflowBlock, { kind: 'loop' }> => ({
            kind: 'loop', id: 'each', body,
            repetition: { kind: 'items', execution, failurePolicy: 'fail_stop', items: { kind: 'literal', value: [1, 2] } },
        });
        const step = stepBlock('measure');
        const command = { kind: 'action', id: 'command', actionId: 'machines.command.run', input: {} } satisfies Extract<WorkflowBlock, { kind: 'action' }>;
        const workflow = { kind: 'workflow', id: 'child', workflowRef: { kind: 'builtin', id: 'builtin:keep-going' }, input: {} } as unknown as Extract<WorkflowBlock, { kind: 'workflow' }>;
        for (const block of [step, workflow]) {
            expect(await shows([block], block)).toBe(false);
            expect(await shows([each('sequential', [block])], block)).toBe(false);
            expect(await shows([each('parallel', [{ kind: 'group', id: 'inner', body: [block] }])], block)).toBe(true);
        }
        expect(await shows([command], command)).toBe(false);
        // Where it is on and does nothing, it can still be switched off.
        const on: WorkflowStep = { ...step, oneAtATime: true };
        expect(await shows([on], on)).toBe(true);
    });

    it('says that a step reports a reading where it says what it returns', async () => {
        const command = { kind: 'action', id: 'measure', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'true' } } } satisfies Extract<WorkflowBlock, { kind: 'action' }>;
        const returns = async (block: WorkflowBlock) => {
            const draft = createWorkflowEditorDraft({ draftId: 'reading', name: 'Release', blocks: [block] });
            const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={draft.blocks[0]!}
                subject={{ kind: 'block', blockId: 'measure' }} presentation="pane" onChange={() => {}} testIDPrefix="opts" />);
            return screen.getTextContent();
        };
        expect(await returns({ ...command, report: { kind: 'reading' } })).toContain(' · Reading');
        expect(await returns(command)).not.toContain('Reading');
    });

    it('changes the date of a Wait only its date ends, and never offers it without one', async () => {
        const wait = { kind: 'wait', id: 'pause', dateOnly: true, waitEndsAt: new Date(2035, 1, 4, 9).toISOString(),
            document: { text: 'Read again', references: [], attachments: [] } } satisfies Extract<WorkflowBlock, { kind: 'wait' }>;
        const draft = createWorkflowEditorDraft({ draftId: 'wait-only', name: 'Release', blocks: [wait] });
        const onChange = vi.fn();
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={draft.blocks[0]!}
            subject={{ kind: 'block', blockId: wait.id }} presentation="pane" onChange={onChange} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-wait-until:any')).toBeNull();
        expect(screen.findByTestId('opts-result')).toBeNull();
        await React.act(async () => screen.changeTextByTestId('opts-wait-date-date-input', '2035-02-05'));
        expect(onChange.mock.calls.at(-1)?.[0].blocks[0]).toEqual({ ...wait, waitEndsAt: new Date(2035, 1, 5, 9).toISOString() });
    });

    // Owner 12-14: a direct Action step has the Agent steps' Approval profile control, and the way back to the workflow's.
    it('sets an Action step\'s approval profile with the shared control and gives it back to the workflow', async () => {
        const action: Extract<WorkflowBlock, { kind: 'action' }> = {
            kind: 'action', id: 'tell', actionId: 'notifications.notify_me', input: {},
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-action', name: 'Tell me', blocks: [action] });
        const onChange = vi.fn<(next: typeof draft) => void>();
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={action}
            subject={{ kind: 'block', blockId: action.id }} presentation="pane" onChange={onChange} testIDPrefix="opts" />);
        const control = screen.findByTestId('opts-control-approvalProfileId');
        expect(control).not.toBeNull();
        await screen.unmount();

        const own = createWorkflowEditorDraft({ draftId: 'd-action-own', name: 'Tell me',
            blocks: [{ ...action, execution: { approvalProfileId: null } }] });
        const ownScreen = await renderScreen(<WorkflowBlockOptions draft={own} block={own.blocks[0]!}
            subject={{ kind: 'block', blockId: action.id }} presentation="pane" onChange={onChange} testIDPrefix="opts" />);
        await ownScreen.pressByTestIdAsync('opts-control-approvalProfileId-reset');
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0]![0].blocks).toEqual([action]);
        await ownScreen.unmount();
    });

    it.each([{ kind: 'existing_session', sessionId: 'existing', machineId: 'machine' }, { kind: 'origin_session' }] as const)(
        'shows Sessions as the execution target while bound to $kind', async (conversation) => {
            const agent = stepBlock('review');
            const initial = createWorkflowEditorDraft({ draftId: 'session-target', name: 'Release', blocks: [agent],
                defaults: { conversation } });
            let draft = initial;
            function Options() {
                const [current, setCurrent] = React.useState(initial);
                return <WorkflowBlockOptions draft={current} block={current.blocks[0]!}
                    subject={{ kind: 'block', blockId: agent.id }} presentation="pane"
                    groupDisclosure={new Map([['block:' + agent.id + ':where', true]])}
                    executionTarget="detached_run" runAsTargets={[{ kind: 'session', available: true }, { kind: 'detached_run', available: true }]}
                    onChange={next => { draft = next; setCurrent(next); }} testIDPrefix="opts" />;
            }
            const screen = await renderScreen(<Options />);
            const selected = (target: string) => screen.findHostByTestId(`opts-runs-in:${target}`)?.props.accessibilityState?.checked;
            expect(selected('session')).toBe(true);
            expect(screen.findHostByTestId('opts-runs-in:detached_run')).toBeNull();
            await screen.pressByTestIdAsync('opts-continuity-conversation:fresh');
            expect(selected('detached_run')).toBe(true);
            const pinned = draft.blocks[0];
            expect(pinned).toMatchObject({ execution: { conversation: { kind: 'fresh' } } });
            await screen.pressByTestIdAsync('opts-runs-in:detached_run');
            expect(draft.blocks[0]).toMatchObject({ execution: { executionTarget: { kind: 'detached_run' } } });
        },
    );

    it('offers “Collect messages” only while the step works in a Session, and keeps the value it stored', async () => {
        const settings = { coordinationHelperQuietReport: { afterMinutes: 10 }, sessionMessageCollect: { afterMinutes: 5 } };
        const agent = { ...stepBlock('review'), execution: { executionTarget: { kind: 'detached_run' as const }, settings } };
        const initial = createWorkflowEditorDraft({ draftId: 'collect', name: 'Release', blocks: [agent] });
        let draft = initial;
        function Options() {
            const [current, setCurrent] = React.useState(initial);
            return <WorkflowBlockOptions draft={current} block={current.blocks[0]!} subject={{ kind: 'block', blockId: agent.id }}
                groupDisclosure={new Map([['block:' + agent.id + ':where', true]])}
                runAsTargets={[{ kind: 'session', available: true }, { kind: 'detached_run', available: true }]}
                presentation="popover" onChange={next => { draft = next; setCurrent(next); }} testIDPrefix="opts" />;
        }
        const screen = await renderScreen(<Options />);
        expect(screen.findByTestId('opts-control-quiet-helper')).not.toBeNull();
        expect(screen.findByTestId('opts-control-collect-messages')).toBeNull();
        await screen.pressByTestIdAsync('opts-runs-in:session');
        expect(screen.findByTestId('opts-control-collect-messages')).not.toBeNull();
        expect(draft.blocks[0]).toMatchObject({ execution: { executionTarget: { kind: 'session' }, settings } });
    });

    it('inserts a guarded Notify Action immediately after the Agent in the same list', async () => {
        const agent = stepBlock('review');
        const following = stepBlock('publish');
        const group: Extract<WorkflowBlock, { kind: 'group' }> = {
            kind: 'group', id: 'release', body: [agent, following],
        };
        const draft = createWorkflowEditorDraft({
            draftId: 'd-notify', name: 'Release', blocks: [group],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        });
        expect(validateWorkflowEditorDraft(draft).issues).not.toContainEqual(expect.objectContaining({ severity: 'error' }));
        const onChange = vi.fn<(next: typeof draft) => void>();
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={agent}
            subject={{ kind: 'block', blockId: agent.id }} presentation="pane"
            onChange={onChange} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-notify-switch')?.props.value).toBe(false);
        await act(async () => { screen.findByTestId('opts-notify-switch')?.props.onValueChange(true); });

        expect(onChange).toHaveBeenCalledTimes(1);
        const next = onChange.mock.calls[0]![0];
        const report = { kind: 'result', producer: { blockId: agent.id, scope: { kind: 'current' } }, path: [] };
        expect(next.blocks).toEqual([{ ...group, body: [agent, expect.objectContaining({
            kind: 'action',
            actionId: 'notifications.notify_me',
            input: { message: report },
            onlyWhen: { kind: 'compare', operator: 'neq', left: report, right: { kind: 'literal', value: '' } },
        }), following] }]);
        expect(validateWorkflowEditorDraft(next).issues).not.toContainEqual(expect.objectContaining({ severity: 'error' }));
        await screen.update(<WorkflowBlockOptions draft={next} block={agent}
            subject={{ kind: 'block', blockId: agent.id }} presentation="pane"
            onChange={onChange} testIDPrefix="opts" />);
        // The switch takes the same Action away again, and leaves the steps around it alone.
        expect(screen.findByTestId('opts-notify-switch')?.props.value).toBe(true);
        await act(async () => { screen.findByTestId('opts-notify-switch')?.props.onValueChange(false); });
        expect(onChange.mock.lastCall?.[0].blocks).toEqual([group]);
    });

    it('keeps a direct metric guard and omits the Notify report switch', async () => {
        const agent = stepBlock('review');
        const series: WorkflowCodeLeafV1 = {
            kind: 'code', id: 'series', input: [],
            code: 'return { periods: [{ period: { from: 0, to: 1 }, value: 60 }], provenance: { queryRef: "series", completeness: { complete: true } } };',
        };
        const notice: Extract<WorkflowBlock, { kind: 'action' }> = {
            kind: 'action', id: 'notify', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
            input: { message: { kind: 'result', producer: { blockId: agent.id, scope: { kind: 'current' } }, path: [] } },
            onlyWhen: {
                kind: 'threshold', direction: 'above', threshold: 50, seasonality: 'none', cooldownMs: 0,
                series: { kind: 'result', producer: { blockId: series.id, scope: { kind: 'current' } }, path: [] },
            },
        };
        const draft = createWorkflowEditorDraft({
            draftId: 'd-metric-notify', name: 'Report on a metric', blocks: [series, agent, notice],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        });
        expect(validateWorkflowEditorDraft(draft)).toMatchObject({
            valid: true,
            normalizedDefinition: { blocks: [expect.anything(), expect.anything(), expect.objectContaining({ onlyWhen: notice.onlyWhen })] },
        });
        const onChange = vi.fn<(next: typeof draft) => void>();
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={notice}
            subject={{ kind: 'block', blockId: notice.id }} presentation="pane"
            onChange={onChange} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-only-when')).not.toBeNull();
        expect(screen.findByTestId('opts-only-reported')).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('offers a condition while there is none and opens its editor', async () => {
        const agent = stepBlock('review');
        const draft = createWorkflowEditorDraft({ draftId: 'd-when', name: 'Release', blocks: [agent] });
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={agent}
            subject={{ kind: 'block', blockId: agent.id }} presentation="pane" onChange={() => {}} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-only-when')?.props.accessibilityLabel)
            .toBe('workflows.run.stepIo.onlyWhen: workflows.condition.addCondition');
        await screen.pressByTestIdAsync('opts-only-when');
        expect(screen.findByTestId('opts-condition-row')).not.toBeNull();
    });

    it('omits the Notify shortcut when an Agent returns a structured decision', async () => {
        const agent: WorkflowStep = { ...stepBlock('review'), decisionMode: { kind: 'yesno' } };
        const draft = createWorkflowEditorDraft({ draftId: 'd-decision', name: 'Release', blocks: [agent] });
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={agent}
            subject={{ kind: 'block', blockId: agent.id }} presentation="pane"
            onChange={() => {}} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-notify-switch')).toBeNull();
    });

    it('shows the validator warning in Settings for a cleanup step that reads a body result', async () => {
        const cleanup: WorkflowStep = {
            ...stepBlock('release'),
            input: [{ kind: 'result', producer: { blockId: 'prepare', scope: { kind: 'current' } }, path: [] }],
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-cleanup', name: 'Cleanup', blocks: [{
            kind: 'group', id: 'temporary', body: [stepBlock('prepare')], always: [cleanup],
        }] });
        const validation = validateWorkflowEditorDraft(draft);
        expect(validation.issues).toContainEqual(expect.objectContaining({
            blockId: cleanup.id, code: 'referenced_step_did_not_run', severity: 'warning',
        }));
        const screen = await renderScreen(<WorkflowBlockOptions draft={draft} block={cleanup} validation={validation}
            subject={{ kind: 'block', blockId: cleanup.id }} presentation="pane" onChange={() => {}} testIDPrefix="opts" />);
        expect(screen.findByTestId('opts-unrun-reference-warning')?.props.children)
            .toBe('workflows.issue.referenced_step_did_not_run');
    });

    it('renders non-blank settings for group blocks including Only run when', async () => {
        const group: Extract<WorkflowBlock, { kind: 'group' }> = {
            kind: 'group',
            id: 'grp',
            name: 'Setup group',
            body: [stepBlock('inner')],
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-group', name: 'G', blocks: [group] });
        const screen = await renderScreen(
            <WorkflowBlockOptions
                draft={draft}
                block={group}
                subject={{ kind: 'block', blockId: group.id }}
                presentation="pane"
                onChange={() => {}}
                testIDPrefix="opts"
            />,
        );
        expect(screen.findByTestId('opts-only-when')).not.toBeNull();
        await screen.unmount();
    });

    it('renders non-blank settings for code blocks including onFailure, Only run when, Result, and Advanced', async () => {
        const code: WorkflowCodeLeafV1 = {
            kind: 'code',
            id: 'check',
            name: 'Check API',
            code: 'return { outcome: "no_work" };',
            input: [],
            output: buildWorkflowResultFieldsContract([{ name: 'outcome', type: 'text', required: true }]),
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-code', name: 'C', blocks: [code] });
        const screen = await renderScreen(
            <WorkflowBlockOptions
                draft={draft}
                block={code}
                subject={{ kind: 'block', blockId: code.id }}
                presentation="pane"
                onChange={() => {}}
                testIDPrefix="opts"
            />,
        );
        expect(screen.findByTestId('opts-only-when')).not.toBeNull();
        expect(screen.findByTestId('opts-on-failure:stop')).not.toBeNull();
        expect(screen.findByTestId('opts-retry-allow')).not.toBeNull();
        expect(screen.findByTestId('opts-result')).not.toBeNull();
        expect(screen.findByTestId('opts-group-advanced')).not.toBeNull();
        await screen.unmount();
    });

    it.each([
        { kind: 'code', id: 'added', code: 'return input;', input: [] },
        { kind: 'wait', id: 'added', result: { kind: 'text' }, document: { text: 'Ready?', references: [], attachments: [] } },
        { kind: 'action', id: 'added', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'pwd' } } },
    ] as const)('offers a $kind step that is new in a running Run no steps of its own for a failure', async (block) => {
        const draft = createWorkflowEditorDraft({ draftId: 'added', name: 'Release', blocks: [block as WorkflowBlock] });
        const options = (withoutErrorBranch?: true) => <WorkflowBlockOptions draft={draft} block={draft.blocks[0]!} withoutErrorBranch={withoutErrorBranch}
            subject={{ kind: 'block', blockId: 'added' }} presentation="pane" onChange={() => {}} testIDPrefix="opts" />;
        const ordinary = await renderScreen(options());
        const offered = ordinary.findByTestId('opts-add-failure-step') !== null;
        await ordinary.unmount();
        expect(offered).toBe(true);
        expect((await renderScreen(options(true))).findByTestId('opts-add-failure-step')).toBeNull();
    });

    it('renders non-blank settings for finish blocks including outcome selector and Only run when', async () => {
        const finish: WorkflowFinishLeafV1 = {
            kind: 'finish',
            id: 'done',
            name: 'Stop quietly',
            outcome: 'no_work',
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-finish', name: 'F', blocks: [finish] });
        const screen = await renderScreen(
            <WorkflowBlockOptions
                draft={draft}
                block={finish}
                subject={{ kind: 'block', blockId: finish.id }}
                presentation="pane"
                onChange={() => {}}
                testIDPrefix="opts"
            />,
        );
        expect(screen.findByTestId('opts-only-when')).not.toBeNull();
        expect(screen.findByTestId('opts-finish-outcome')).not.toBeNull();
        await screen.unmount();
    });

    it('renders WorkflowResultFieldsEditor in WorkflowStepIoOutputPane for code blocks', async () => {
        const code: WorkflowCodeLeafV1 = {
            kind: 'code',
            id: 'check',
            name: 'Check API',
            code: 'return { outcome: "no_work" };',
            input: [],
            output: buildWorkflowResultFieldsContract([{ name: 'outcome', type: 'text', required: true }]),
        };
        const draft = createWorkflowEditorDraft({ draftId: 'd-io', name: 'IO', blocks: [code] });
        const draftStore = createWorkflowEditorReadable(draft);
        const screen = await renderScreen(
            <WorkflowStepIoOutputPane
                format="result" onSelectFormat={() => {}}
                draftStore={draftStore}
                blockId="check"
                editable
                onChange={() => {}}
                runId={null}
                runDefinition={null}
                runHistory={{ attempt: 0, pending: false, failure: null, retry: () => {}, reportFailure: () => {} }}
                runLifetime={null}
                occurrencePath={{ blockId: 'check', scope: [] }}
                pinScope={null}
                pins={[]}
                testIDPrefix="io"
            />,
        );
        expect(screen.findByTestId('io-output-result-kind:fields')).not.toBeNull();
        await screen.unmount();
    });
});
