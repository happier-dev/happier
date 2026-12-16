import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildWorkflowResultFieldsContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type {
    WorkflowBlock,
    WorkflowCodeLeafV1,
    WorkflowFinishLeafV1,
    WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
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
