import * as React from 'react';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { TriggerPopover } from './TriggerPopover';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT } from './workflowTriggerDraft';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

afterEach(standardCleanup);

const SUBJECT = { kind: 'session', serverId: 'srv_home', sessionId: 'session-1' } as const;
const PULL_REQUEST = { repository: 'acme/widgets', number: 7 };
/** Saving a pull request trigger without its approval profile keeps the stored one, so the form must show and send it. */
const STORED = 'profile:full-trust';

describe('a saved pull request trigger switched to another kind', () => {
    it.each([
        { path: 'straight to failed checks', kinds: ['ciFailed'] },
        { path: 'to failed checks by way of a schedule', kinds: ['schedule', 'ciFailed'] },
    ] as const)('keeps its approval profile in the trigger popover: $path', async ({ kinds }) => {
        const submit = vi.fn<Extract<React.ComponentProps<typeof TriggerPopover>, { creatingSession?: false }>['onSubmit']>(async () => {});
        const screen = await renderScreen(<TriggerPopover testID="t" anchorRef={React.createRef()} onRequestClose={vi.fn()}
            whenKinds={['schedule', 'prComment', 'ciFailed']} sessionId={SUBJECT.sessionId} serverId={SUBJECT.serverId}
            pullRequestLinks={[PULL_REQUEST]} showThen={false} workflowOptions={[]} onSubmit={submit}
            initial={{ enabled: true, when: { kind: 'prComment', pullRequest: PULL_REQUEST, defaultApprovalProfileId: STORED },
                then: { kind: 'sendPrompt', prompt: 'Answer it' } }} />);
        for (const kind of kinds) await screen.pressByTestIdAsync(`t-when:${kind}`);
        await screen.pressByTestIdAsync('t-submit');
        expect(submit.mock.calls[0]?.[1].trigger).toEqual({ kind: 'ciFailed', enabled: true, pullRequest: PULL_REQUEST,
            defaultApprovalProfileId: STORED });
    });

    it.each([
        { path: 'straight to failed checks', starts: ['session:ciFailed'] },
        { path: 'to failed checks by way of a schedule', starts: ['schedule', 'session:ciFailed'] },
    ])('keeps its approval profile in the Workflow editor, and shows the kind chosen: $path', async ({ starts }) => {
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'set-1', revision: 4, enabled: true, health: 'available',
            scopeSessionId: SUBJECT.sessionId, target: { kind: 'inline', definition: createWorkflowDefinitionFixture() },
            triggers: [{ id: 'trigger-1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'prComment',
                triggerDefinitionEnvelope: 'opened-definition', sourceSessionId: SUBJECT.sessionId, pullRequest: PULL_REQUEST, defaultApprovalProfileId: STORED }] });
        let latest = EMPTY_WORKFLOW_TRIGGER_DRAFT;
        function Editor() {
            const [draft, setDraft] = React.useState(latest);
            latest = draft;
            return <WorkflowTriggerSection testIDPrefix="e" set={set} draft={draft} onChangeDraft={setDraft} status="ready" onRetry={() => {}}
                stepsUnsaved={false} whereTarget={null} whereSummary={null} inputs={[]}
                startContext={{ session: { subject: SUBJECT, pullRequestLinks: [PULL_REQUEST] } }} />;
        }
        const screen = await renderScreen(<Editor />);
        const menu = () => screen.findAllByType(DropdownMenu).find(node => String(node.props.testID).endsWith('trigger-1-starts'))!;
        for (const start of starts) await act(async () => { menu().props.onSelect(start); });
        expect(Object.values(latest.updates).map(update => update.trigger)).toEqual([{ kind: 'ciFailed', pullRequest: PULL_REQUEST,
            defaultApprovalProfileId: STORED }]);
        expect(menu().props.selectedId).toBe('session:ciFailed');
    });
});
