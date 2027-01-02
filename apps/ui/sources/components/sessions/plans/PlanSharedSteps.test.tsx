import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { WorkflowBlock, WorkflowDefinitionV1, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import { changeTextTestInstance, renderScreen, standardCleanup } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storageStore';
import { applyPromptLibraryCatalogSnapshot, resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

import { PlanCard } from './PlanCard';
import type { PlanCardModel } from './planCardModel';
import { editPlanSharedWorkflow, projectPlanSharedWorkflow, type PlanSharedWorkflowEdit } from './planSharedWorkflow';

vi.mock('@/components/ui/popover/Popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

// The Home's answer is the boundary; the role catalog itself stays real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => async (actionId: string) => {
        if (actionId !== 'roles.list') throw new Error(`Unexpected Action: ${actionId}`);
        return { ok: true, result: { items: [{ roleId: 'checker', role: { ...BUILT_IN_ROLES_V1.scout, name: 'Checker' }, revision: { headerVersion: 1, bodyVersion: 1 }, shared: false, viewOnly: false, migratedFromV0_2: false }] } };
    },
}));

const scope = { serverId: 'home-a', accountId: 'alice' };
const before = { state: storage.getState(), snapshot: getAppliedActiveServerSnapshot(), available: isAppliedActiveServerRuntimeAvailable() };
// The picker asks the app's one sync owner for what it names.
beforeAll(async () => { await loadSyncSingletonForTests(); });
beforeEach(() => {
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://home-a.test', generation: 0 });
    storage.setState({ profileScope: scope, settingsScope: scope });
    applyPromptLibraryCatalogSnapshot(scope, {
        catalog: { status: 'ready', rows: [{ record: { key: 'role-overrides', value: { v: 1, overrides: {} } }, revision: 1 }], tombstones: [], diagnostics: [] },
        rawSettings: {}, sourceSettingsVersion: 0,
    }, true);
});
afterEach(() => {
    standardCleanup();
    resetPromptLibraryCatalogSnapshotsForTests();
    storage.setState(before.state, true);
    publishAppliedActiveServerSnapshot(before.snapshot, before.available);
});

const step = (id: string, name: string): WorkflowStep => ({
    kind: 'step', id, name, document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' },
});
const pieces = [{ id: 'page', title: 'Sale page' }, { id: 'email', title: 'Email' }, { id: 'pictures', title: 'Pictures' }];
const offered: WorkflowDefinitionV1 = {
    version: 1, defaults: {}, inputs: [{ name: 'pieces', valueType: 'json', required: false, default: pieces }],
    blocks: [{
        kind: 'loop', id: 'each', repetition: { kind: 'items', items: { kind: 'input', name: 'pieces' }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [step('write', 'Write'), step('check', 'Check'), step('look', 'Second look')],
    }],
};
const SHARED = 'plan-card-shared';
const WINDOW = `${SHARED}-window`;

/** The card beside its real edits: what a press changes is what the plan then says. */
async function mount(options: Readonly<{ workflow?: WorkflowDefinitionV1; required?: string; readOnly?: boolean; onOpenAsWorkflow?: () => void; onUseAgain?: () => void }> = {}) {
    let latest = options.workflow ?? offered;
    function Card() {
        const [definition, setDefinition] = React.useState(latest);
        latest = definition;
        const projected = projectPlanSharedWorkflow(definition, offered);
        const model: PlanCardModel = {
            lead: null, options: [], primary: 'start', state: { kind: 'waiting' }, onStart: options.readOnly ? undefined : () => {},
            content: { text: '', steps: [{ id: 'page', title: 'Sale page' }], groups: [], watchOut: [], checks: [] },
            sharedWorkflow: {
                ...projected,
                rows: projected.rows.map(row => row.id === options.required ? { ...row, required: { reason: 'The project asks for it' } } : row),
                home: { scope, sessionId: 'lead' },
                onEdit: options.readOnly ? undefined : (command: PlanSharedWorkflowEdit) => setDefinition(current => editPlanSharedWorkflow(current, command)),
                onOpenAsWorkflow: options.onOpenAsWorkflow, onUseAgain: options.onUseAgain,
            },
        };
        return <PlanCard model={model} />;
    }
    const screen = await renderScreen(<Card />);
    return {
        ...screen,
        steps: () => projectPlanSharedWorkflow(latest, offered).rows,
        names: () => projectPlanSharedWorkflow(latest, offered).rows.map(({ name }) => name),
        hasRow: () => screen.findByTestId(`${SHARED}-status`) !== null,
    };
}

it('shows each step with its place and for how many parts they count', async () => {
    const screen = await mount({ readOnly: true });
    expect(screen.getTextContent()).toContain(t('session.planOutput.sharedSteps.title', { count: 3 }));
    expect(screen.findByTestId(`${SHARED}-step-check`)?.props.accessibilityLabel).toContain('Step 2: Check');
    expect(screen.findByTestId(`${SHARED}-add-write`)).toBeNull();
    expect(screen.findByTestId(`${SHARED}-open-workflow`)).toBeNull();
});

it('shows root blocks before and after the repeat as steps that run once, with no step or gap controls', async () => {
    const screen = await mount({ workflow: { ...offered, blocks: [
        step('brief', 'Read the brief'), ...offered.blocks,
        { kind: 'group', id: 'publish', body: [step('send', 'Send the report')] },
    ] } });
    expect(screen.findByTestId(`${SHARED}-step-brief`)?.props.accessibilityLabel).toContain('Step 1: Read the brief');
    expect(screen.findByTestId(`${SHARED}-step-write`)?.props.accessibilityLabel).toContain('Step 2: Write');
    expect(screen.findByTestId(`${SHARED}-step-publish`)?.props.accessibilityLabel).toContain(`Step 5: ${t('workflows.editor.addGroup')}`);
    expect(screen.findByTestId(`${SHARED}-step-brief`)?.props.accessibilityLabel).toContain(t('session.planOutput.sharedSteps.onceAtStart'));
    expect(screen.findByTestId(`${SHARED}-step-publish`)?.props.accessibilityLabel).toContain(t('session.planOutput.sharedSteps.onceAtEnd'));
    expect(screen.findByTestId(`${SHARED}-add-look`)).not.toBeNull();
    for (const id of ['brief', 'publish']) {
        expect(screen.findByTestId(`${SHARED}-step-${id}`)?.props.onPress).toBeUndefined();
        expect(screen.findByTestId(`${SHARED}-add-${id}`)).toBeNull();
    }
});

it('says whose turn it is where only a face shows it', async () => {
    const screen = await mount({ workflow: { ...offered, blocks: [...offered.blocks,
        { kind: 'wait', id: 'you', name: 'You decide', document: { text: 'Look at it', references: [], attachments: [] } },
    ] } });
    expect(screen.findByTestId(`${SHARED}-step-you`)?.props.accessibilityLabel)
        .toContain(`Step 4: You decide, ${t('session.planOutput.sharedSteps.onceAtEnd')}, ${t('sessionsList.library.starter.you')}`);
});

it('does not address a read-only viewer as the person who will answer', async () => {
    const screen = await mount({ readOnly: true, workflow: { ...offered, blocks: [...offered.blocks,
        { kind: 'wait', id: 'approve', name: 'Approve changes', document: { text: 'Look at it', references: [], attachments: [] } },
    ] } });
    expect(screen.findByTestId(`${SHARED}-step-approve`)?.props.accessibilityLabel)
        .not.toContain(t('sessionsList.library.starter.you'));
});

it('refers to the Workflow for guarded and repeated end steps', async () => {
    const screen = await mount({ workflow: { ...offered, blocks: [
        { ...step('brief', 'Read the brief'), onlyWhen: {
            kind: 'exists', value: { kind: 'input', name: 'pieces' },
        } }, ...offered.blocks,
        { kind: 'loop', id: 'again', name: 'Also repeat', repetition: {
            kind: 'items', items: { kind: 'input', name: 'pieces' }, execution: 'sequential', failurePolicy: 'fail_stop',
        }, body: [step('send', 'Send the report')] },
    ] } });
    for (const id of ['brief', 'again']) {
        expect(screen.findByTestId(`${SHARED}-step-${id}`)?.props.accessibilityLabel)
            .toContain(t('session.planOutput.sharedSteps.setInWorkflow'));
    }
});

it('promises nothing for each part when only steps that run once are left', async () => {
    const [each] = offered.blocks;
    const screen = await mount({ workflow: { ...offered, blocks: [step('brief', 'Read the brief'), { ...each, body: [] } as WorkflowBlock] } });
    expect(screen.findByTestId(`${SHARED}-step-brief`)).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('session.planOutput.sharedSteps.title', { count: 0 }));
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.sharedSteps.title', { count: 3 }));
});

it('draws nothing for a plan without shared steps', async () => {
    const screen = await mount({ workflow: { ...offered, blocks: [] } });
    expect(screen.hasRow()).toBe(false);
    expect(screen.getTextContent()).toContain('Sale page');
});

it('renames a step while the person types, and keeps its name while the field is empty', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-step-check`);
    await act(async () => changeTextTestInstance(screen.findByTestId(`${WINDOW}-name`)!, 'Compare the prices'));
    expect(screen.names()).toEqual(['Write', 'Compare the prices', 'Second look']);
    await act(async () => changeTextTestInstance(screen.findByTestId(`${WINDOW}-name`)!, ''));
    expect(screen.names()).toEqual(['Write', 'Compare the prices', 'Second look']);
});

it('gives a step to a role, and the row says so', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-step-check`);
    await screen.pressByTestIdAsync(`${WINDOW}-who`);
    await screen.pressByTestIdAsync(`${WINDOW}-role-checker`);
    expect(screen.steps()[1]?.who).toEqual({ roleId: 'checker' });
    expect(screen.findByTestId(`${SHARED}-step-check`)?.props.accessibilityLabel).toContain('Checker');
    expect(screen.findByTestId(`${WINDOW}-role-checker`)).toBeNull();
});

it('lets a step count for chosen parts only, at least one, or for all again', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-step-look`);
    await screen.pressByTestIdAsync(`${WINDOW}-when`);
    await screen.pressByTestIdAsync(`${WINDOW}-when-pieces`);
    await screen.pressByTestIdAsync(`${WINDOW}-piece-pictures`);
    expect(screen.steps()[2]?.when).toEqual({ kind: 'pieces', pieces: [pieces[0], pieces[2]] });
    expect(screen.findByTestId(`${SHARED}-step-look`)?.props.accessibilityLabel).toContain(t('session.planOutput.sharedSteps.pieces', { count: 2 }));
    await screen.pressByTestIdAsync(`${WINDOW}-piece-page`);
    await screen.pressByTestIdAsync(`${WINDOW}-piece-pictures`);
    expect(screen.steps()[2]?.when).toEqual({ kind: 'pieces', pieces: [pieces[2]] });
    await screen.pressByTestIdAsync(`${WINDOW}-when-always`);
    expect(screen.steps()[2]?.when).toEqual({ kind: 'always' });
});

it('moves a step with its buttons and with Alt and an arrow, and says where it is', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-step-look`);
    await screen.pressByTestIdAsync(`${WINDOW}-earlier`);
    expect(screen.names()).toEqual(['Write', 'Second look', 'Check']);
    expect(screen.getTextContent()).toContain(t('session.planOutput.sharedSteps.moved', { name: 'Second look', position: 2, count: 3 }));
    const write = screen.findAllByType(HappierPressable).find(({ props }) => props.testID === `${SHARED}-step-write`)!;
    await act(async () => { write.props.onKeyDown('ArrowRight', { altKey: false }); });
    expect(screen.names()).toEqual(['Write', 'Second look', 'Check']);
    await act(async () => { write.props.onKeyDown('ArrowRight', { altKey: true }); });
    expect(screen.names()).toEqual(['Second look', 'Write', 'Check']);
});

it('leaves a step out and brings it back at the plus the person presses', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-step-write`);
    await screen.pressByTestIdAsync(`${WINDOW}-leave-out`);
    expect(screen.names()).toEqual(['Check', 'Second look']);
    expect(screen.findByTestId(WINDOW)).toBeNull();
    expect(screen.getTextContent()).toContain(t('session.planOutput.sharedSteps.leftOutComesBack', { name: 'Write' }));
    await screen.pressByTestIdAsync(`${SHARED}-add-check`);
    await screen.pressByTestIdAsync(`${SHARED}-new-back-write`);
    expect(screen.names()).toEqual(['Check', 'Write', 'Second look']);
    expect(screen.steps()[1]?.id).toBe('write');
});

it('adds a step in the person’s own words after the one before the plus', async () => {
    const screen = await mount();
    await screen.pressByTestIdAsync(`${SHARED}-add-write`);
    await act(async () => changeTextTestInstance(screen.findByTestId(`${SHARED}-new-text`)!, ' Read it out loud '));
    await screen.pressByTestIdAsync(`${SHARED}-new-add`);
    expect(screen.names()).toEqual(['Write', 'Read it out loud', 'Check', 'Second look']);
    expect(screen.findByTestId(`${SHARED}-new`)).toBeNull();
});

it('keeps a required step in the row and says why', async () => {
    const screen = await mount({ required: 'check' });
    await screen.pressByTestIdAsync(`${SHARED}-step-check`);
    expect(screen.getTextContent()).toContain('The project asks for it');
    expect(screen.findByTestId(`${WINDOW}-leave-out`)).toBeNull();
    expect(screen.findByTestId(`${WINDOW}-when`)).toBeNull();
});

it('opens the steps as a Workflow and uses them again', async () => {
    const onOpenAsWorkflow = vi.fn();
    const onUseAgain = vi.fn();
    const screen = await mount({ onOpenAsWorkflow, onUseAgain });
    await screen.pressByTestIdAsync(`${SHARED}-open-workflow`);
    await screen.pressByTestIdAsync(`${SHARED}-use-again`);
    expect(onOpenAsWorkflow).toHaveBeenCalledOnce();
    expect(onUseAgain).toHaveBeenCalledOnce();
});
