import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema, getActionSpec } from '@happier-dev/protocol/actions';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { Item } from '@/components/ui/lists/Item';
import { HappierInputField } from '@happier-dev/plugin-ui/presentation';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { getStorage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';

import { WorkflowRunComposer } from './WorkflowRunComposer';

afterEach(standardCleanup);

it.each([
    { repeat: false, kind: 'session' as const, backgroundCount: 1, ownCount: 1 },
    { repeat: true, kind: 'session' as const, backgroundCount: 2, ownCount: 2 },
    { repeat: false, kind: 'detached_run' as const, backgroundCount: 1, ownCount: 1 },
    { repeat: true, kind: 'detached_run' as const, backgroundCount: 1, ownCount: 1 },
    { repeat: false, kind: 'session' as const, backgroundCount: 0, ownCount: 0 },
])('reviews the targets that admission accepts (repeat=$repeat, default=$kind, own=$ownCount)', async ({ repeat, kind, backgroundCount, ownCount }) => {
    const fixture = createWorkflowDefinitionFixture({ defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    } });
    const step = fixture.blocks[0]!;
    if (step.kind !== 'step') throw new Error('invalid_step_fixture');
    const definition = createWorkflowDefinitionFixture({ ...fixture, blocks: [step,
        ...Array.from({ length: backgroundCount }, (_, index) => ({ ...step, id: `background-${index}`,
            execution: { executionTarget: { kind: 'detached_run' as const } } })),
        { kind: 'if', id: 'conditional', when: { kind: 'exists', value: { kind: 'literal', value: true } },
            then: [{ ...step, id: 'explicit-session', execution: { executionTarget: { kind: 'session' } } }], otherwise: [] },
    ] });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
    expect(accepted.snapshot.materializedLeaves.map(leaf => leaf.executionTarget.kind))
        .toEqual([kind, ...Array.from({ length: backgroundCount }, () => 'detached_run'), 'session']);
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}}
        onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        definition={repeat ? createWorkflowDefinitionFixture({ ...fixture, blocks: [step] }) : definition}
        executionTarget={{ kind }}
        {...(repeat ? { materializedLeaves: accepted.snapshot.materializedLeaves } : {})} />);
    const review = screen.findAllByType(Item).find(item => item.props.testID === 'workflow-run-inputs-review-target');
    const defaultLabel = kind === 'session' ? t('workflows.page.sections.aSession') : t('workflows.page.sections.aBackgroundRun');
    expect(review?.props.subtitle).toBe(ownCount === 0 ? defaultLabel
        : `${defaultLabel} · ${t('workflows.start.targetsOwn', { count: ownCount })}`);
    await screen.pressByTestIdAsync('workflow-run-inputs-targets-chip');
    if (backgroundCount > 0) expect(screen.getTextContent()).toContain(t('workflows.page.sections.aBackgroundRun'));
    expect(screen.getTextContent()).toContain(t('workflows.page.sections.aSession'));
});

it('says nothing about where steps run when no step runs in a Session', async () => {
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        definition={createWorkflowDefinitionFixture({ purpose: 'suite', blocks: [
            { kind: 'workflow', id: 'sign-in', name: 'Sign in', workflowRef: '00000000-0000-4000-8000-000000000001', input: {} }] })} />);
    expect(screen.getTextContent()).not.toContain(t('workflows.page.sections.eachStepRunsIn'));
});

it('names its steps by what they ask for, as their cards do', async () => {
    const step = createWorkflowDefinitionFixture().blocks[0]!;
    if (step.kind !== 'step') throw new Error('invalid_step_fixture');
    const say = (id: string, text: string) => ({ ...step, id, name: undefined, document: { ...step.document, text } });
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} workflowName="Release again" onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        definition={createWorkflowDefinitionFixture({ blocks: [say('notes', 'Write the notes'), say('publish', 'Publish the release')] })} />);
    expect(screen.getTextContent()).toContain('Write the notes → Publish the release');
    expect(screen.getTextContent()).not.toContain(t('workflows.editor.addStep'));
});

it.each([false, true])('names the end Action in the Targets review (repeat=%s)', async (repeat) => {
    const definition = createWorkflowDefinitionFixture({
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        alwaysAtEnd: [{
            kind: 'action', id: 'list-computers', name: 'List release computers', actionId: 'machines.list', input: {},
            execution: { executionTarget: { kind: 'detached_run' } },
        }],
    });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
            readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} definition={definition}
        onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        {...(repeat ? { materializedLeaves: accepted.snapshot.materializedLeaves } : {})} />);
    await screen.pressByTestIdAsync('workflow-run-inputs-targets-chip');
    expect(screen.getTextContent()).toContain('List release computers');
});

it('names every accepted execution kind in the read-only targets chip', async () => {
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}}
        onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        definition={createWorkflowDefinitionFixture()} materializedLeaves={[
            { sourceKey: '$root', blockId: 'build', kind: 'step', selection: {},
                authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } },
            { sourceKey: 'accepted-child', blockId: 'check', kind: 'step', selection: {},
                authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'detached_run' } },
        ]} />);
    const label = screen.findByTestId('workflow-run-inputs-targets-chip')?.props.accessibilityLabel;
    expect(label).toContain(t('workflows.start.targetsSessions'));
    expect(label).toContain(t('workflows.start.targetsBackground'));
});

it('keeps the admission status readable while Start is pending and cannot be submitted again', async () => {
    const onRun = vi.fn();
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} pending
        onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />);
    expect(screen.findByTestId('workflow-run-inputs-starting')?.props.children).toBe(t('workflows.start.starting'));
    // The pressed Start keeps its own label, width and primary look under its spinner (DESIGN-16 D11);
    // the line beside it says it is starting.
    const start = screen.tree.root.findAll((node) => node.props?.testID === 'workflow-run-inputs-run' && node.props.title !== undefined)[0];
    expect(start?.props.title).toBe(t('workflows.start.start'));
    expect(start?.props.loading).toBe(true);
    expect(start?.props.disabled).toBe(false);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun).not.toHaveBeenCalled();
});

it('says the saved cloud computer in the machine and folder chips, not the own computer beside it', async () => {
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}}
        onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        startPlacement={{ machineName: 'MacBook', machineHomeDir: '/Users/me', testID: 'where', testIDPrefix: 'where',
            target: { machineId: 'laptop', directory: '/Users/me/app',
                sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'cloud' } } }} />);
    const shown = (testID: string) => String(screen.findByTestId(testID)?.props.accessibilityLabel);
    expect(shown('where')).not.toContain('MacBook');
    expect(shown('where')).toContain(t('managedMachines.picker.newMachine'));
    expect(shown('where-folder')).toContain(t('newSession.folder.noFolder'));
});

it.each([
    ['a Dev Container', {}],
    ['a Dev Container preset', { sessionPlacement: { kind: 'preset' as const, homeId: 'srv_home', presetId: 'dev-box', projectFiles: { kind: 'none' as const } } }],
])('names the container project folder of %s in the Run composer', async (_place, placement) => {
    const definition = createWorkflowDefinitionFixture({
        defaults: { conversation: { kind: 'fresh', directory: { kind: 'devcontainerWorkspace' } } },
    });
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}}
        onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
        definition={definition}
        startPlacement={{ machineName: 'Dev Container', testID: 'where', testIDPrefix: 'where',
            target: { machineId: 'container', directory: '~', ...placement } }} />);
    expect(screen.findByTestId('where-folder')?.props.accessibilityLabel).toContain(t('newSession.folder.containerProjectFolder'));
});

it.each([true, false])('names the computer the files are copied from only while it is offline, and still starts (online=%s)', async (online) => {
    const serverId = getActiveServerSnapshot().serverId;
    const source = createAnsweredMachineFixture({ id: 'studio', active: online, activeAt: online ? Date.now() : 1,
        metadata: { host: 'studio', displayName: 'Studio' } as never });
    getStorage().setState({ machines: { studio: source }, machineListByServerId: { [serverId]: [source] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    const onRun = vi.fn();
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}}
        startPlacement={{ machineName: null, testID: 'where', testIDPrefix: 'where', target: { directory: '~',
            sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'cloud', projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId, machineId: 'studio' }, directory: '/source/app' } } } }} />);
    expect(screen.getTextContent().includes(t('workflows.start.copySourceOffline', { machine: 'Studio' }))).toBe(!online);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun).toHaveBeenCalledTimes(1);
});

it.each([
    ['its own offline computer', false, undefined, true],
    ['its own online computer', true, undefined, false],
    ['a new cloud computer', false, { kind: 'preset', homeId: 'srv_home', presetId: 'cloud' } as const, false],
])('says before Start that %s has to be online only when it does', async (_name, online, sessionPlacement, says) => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createAnsweredMachineFixture({ id: 'studio', active: online, activeAt: online ? Date.now() : 1,
        metadata: { host: 'studio', displayName: 'Studio' } as never });
    getStorage().setState({ machines: { studio: machine }, machineListByServerId: { [serverId]: [machine] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    const onRun = vi.fn();
    const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}}
        serverId={serverId} machineId="studio" directory="/app"
        startPlacement={{ machineName: 'Studio', testID: 'where', testIDPrefix: 'where',
            target: { machineId: 'studio', directory: '/app', ...(sessionPlacement ? { sessionPlacement } : {}) } }} />);
    expect(screen.getTextContent().includes(t('workflows.start.computerOffline', { machine: 'Studio' }))).toBe(says);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun).toHaveBeenCalledTimes(1);
});

it.each([
    ['a Restricted computer', 'locked', true],
    ['a shared computer that gives this person Restricted access', 'shared', true],
    ['a computer with Full access', 'open', false],
    ['the computer the folder is on', 'source', false],
    ['a cloud computer that the start chooses', undefined, false],
])('says before Start that Copy once can\'t bring the folder to %s only when it can\'t', async (_name, receiver, refused) => {
    const serverId = getActiveServerSnapshot().serverId;
    const computer = (id: string, overrides: Parameters<typeof createAnsweredMachineFixture>[0]) =>
        createAnsweredMachineFixture({ id, active: true, activeAt: Date.now(), ...overrides });
    const machines = [
        computer('source', { accessClass: receiver === 'source' ? 'restricted' : 'full' }),
        computer('locked', { accessClass: 'restricted' }),
        computer('open', { accessClass: 'full' }),
        computer('shared', { accessClass: 'restricted', access: { custodian: { accountId: 'nora', displayName: 'Nora' }, role: 'use',
            resourceMode: 'plain', accessState: 'ready' } }),
    ];
    getStorage().setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [serverId]: machines }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const files = { projectFiles: { kind: 'copy_once' as const },
        projectFilesSource: { target: { serverId, machineId: 'source' }, directory: '/source/app' } };
    const onRun = vi.fn();
    const composer = (machineId: string | undefined) => <WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}}
        serverId={serverId} machineId={machineId}
        startPlacement={{ machineName: null, testID: 'where', testIDPrefix: 'where', onChange: () => {}, target: machineId
            ? { machineId, directory: '~', sessionPlacement: { kind: 'machine', target: { serverId, machineId }, ...files } }
            : { directory: '~', sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'cloud', ...files } } }} />;
    const screen = await renderScreen(composer(receiver));
    const sentence = t('workflows.start.copyNeedsFullAccess');
    expect(screen.getTextContent().includes(sentence)).toBe(refused);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun).toHaveBeenCalledTimes(refused ? 0 : 1);
    if (!refused) return;
    // The place stays open to change, and a computer with Full access starts.
    expect(screen.findByTestId('where')?.props.disabled).not.toBe(true);
    await screen.update(composer('open'));
    expect(screen.getTextContent()).not.toContain(sentence);
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun).toHaveBeenCalledTimes(1);
});

it('fills in last month for a Workflow started by hand, and takes another month', async () => {
    const definition = createWorkflowDefinitionFixture({ inputs: [{ name: 'period', valueType: 'json', required: true,
        defaultFrom: { kind: 'previous_calendar_month', timeZone: 'UTC' } }] });
    const onRun = vi.fn();
    function Start() {
        const [values, setValues] = React.useState<React.ComponentProps<typeof WorkflowRunComposer>['values']>({});
        return <WorkflowRunComposer inputs={definition.inputs} values={values}
            onChangeValues={setValues} onRun={onRun} onCancel={() => {}} />;
    }
    const screen = await renderScreen(<Start />);
    const lastMonth = previousCalendarMonth(Date.now(), 'UTC')!;
    const before = previousCalendarMonth(Date.parse(lastMonth.startDate), 'UTC')!;
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun.mock.calls[0]?.[0]).toEqual({ period: lastMonth });
    const reading = (month: typeof before) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month.startDate));
    expect(screen.getTextContent()).toContain(reading(lastMonth));
    await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
    const field = () => screen.root.findByType(HappierInputField);
    expect(field().props.options?.[0]?.label).toBe(reading(lastMonth));
    await act(async () => { field().props.onChange(JSON.stringify(before)); });
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
    expect(onRun.mock.calls[1]?.[0]).toEqual({ period: before });
});
