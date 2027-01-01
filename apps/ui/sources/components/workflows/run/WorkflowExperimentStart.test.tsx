import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, readSavedExperimentCommandsV1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { createScmCapabilities, ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';
import { renderScreen } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { CustomModal } from '@/modal/components/CustomModal';

import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { storage } from '@/sync/domains/state/storage';
import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';

import { t } from '@/text';

import { WorkflowExperimentStart } from './WorkflowExperimentStart';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

type Props = React.ComponentProps<typeof WorkflowExperimentStart>;

function windowOf(input: Partial<Props>) {
    const props = { inputs: [], values: {}, rawTextValues: {}, onChangeValues: vi.fn(), onChangeRawTextValues: vi.fn(), serverId: 'home', onRun: vi.fn(), ...input };
    return <CustomModal visible onClose={vi.fn()} config={{ id: 'experiment', type: 'custom', component: WorkflowExperimentStart as never, props,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' } } }} />;
}

const open = (input: Partial<Props>) => renderScreen(windowOf(input));

describe('starting an experiment from a place that measured something', () => {
    it('starts the Run with what the place knew and what the person added', async () => {
        const onRun = vi.fn();
        const experimentSettings = { coordinationHelperQuietReport: { afterMinutes: 2 } };
        const screen = await open({ onRun, experimentSettings, values: { objective: 'Product page: load', now: { value: 3.4, unit: 'seconds' } } });
        expect(screen.getTextContent()).toContain('3.4 seconds now');
        await act(async () => { screen.findByTestId('experiment-start-enough')!.props.onChangeText('2'); });
        await act(async () => { screen.findByTestId('experiment-start-measured:script')!.props.onPress(); });
        await act(async () => { screen.findByTestId('experiment-start-script')!.props.onChangeText('./scripts/measure.sh'); });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        expect(onRun).toHaveBeenCalledTimes(1);
        expect(onRun.mock.calls[0]?.[7]).toEqual(experimentSettings);
        expect(onRun.mock.calls[0]![0]).toMatchObject({ objective: 'Product page: load', measurement: './scripts/measure.sh', now: { value: 3.4, unit: 'seconds' },
            goodEnough: { kind: 'measure', comparator: 'lt', target: '2', unit: 'seconds' }, mode: 'keep_trying', maxTries: 12 });
    });

    it('compares only versions of the folder it still names, and keeps every version that a start already named', async () => {
        const versions = ['a', 'b', 'c'].map((letter) => ({ id: letter.repeat(40), name: `Version ${letter}` }));
        const offeredVersions = { machineId: 'studio', directory: '/shop', today: versions[0]!.id, versions };
        const place = (directory: string) => ({ target: { machineId: 'studio', directory }, machineName: 'Studio', machines: [] }) as unknown as Props['startPlacement'];
        const read = async (input: Partial<Props>) => {
            const screen = await open({ offeredVersions, ...input });
            await screen.pressByTestIdAsync('experiment-start-options');
            const way = screen.root.findAll((node) => node.props.testID === 'experiment-start-way' && typeof node.props.onSelect === 'function')[0]!;
            const result = { ways: way.props.items.map((item: { id: string }) => item.id), picker: screen.root.findAll((node) => node.props.testID === 'experiment-start-add-version').length > 0,
                shown: versions.filter(({ id }) => screen.findByTestId(`experiment-start-version:${id}`) !== null).length };
            await screen.unmount();
            return result;
        };
        expect((await read({ startPlacement: place('/shop') })).ways).toContain('compare');
        expect((await read({ startPlacement: place('/elsewhere') })).ways).not.toContain('compare');
        // An agent or a report already chose these: all of them stand there, chosen.
        const named = versions.map(({ id, name }) => ({ revision: id, name }));
        expect(await read({ startPlacement: place('/shop'), values: { mode: 'compare', versions: named } })).toEqual({ ways: ['keep_trying', 'compare', 'try_one_change'], picker: false, shown: 3 });
    });

    it('keeps the chosen comparison while another folder is named, and says why it can\u2019t be done there', async () => {
        const versions = ['a', 'b'].map((letter) => ({ id: letter.repeat(40), name: `Version ${letter}` }));
        const offeredVersions = { machineId: 'studio', directory: '/work/shop', today: versions[0]!.id, versions };
        const place = (directory: string) => ({ target: { machineId: 'studio', directory }, machineName: 'Studio', machines: [] }) as unknown as Props['startPlacement'];
        const screen = await open({ offeredVersions, startPlacement: place('/work/shop') });
        await screen.pressByTestIdAsync('experiment-start-options');
        const way = () => screen.root.findAll((node) => node.props.testID === 'experiment-start-way' && typeof node.props.onSelect === 'function')[0]!;
        await act(async () => way().props.onSelect('compare'));
        const why = t('experiments.compareElsewhere', { folder: 'shop' });
        expect(screen.getTextContent()).not.toContain(why);
        await screen.update(windowOf({ offeredVersions, startPlacement: place('/work/tea') }));
        expect(way().props.selectedId).toBe('compare');
        // Said once, where the versions would stand; under the way itself only while it isn't chosen.
        expect(screen.getTextContent().split(why)).toHaveLength(2);
        await screen.update(windowOf({ offeredVersions, startPlacement: place('/work/shop') }));
        expect(screen.findByTestId(`experiment-start-version:${versions[0]!.id}`)).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(why);
        await screen.update(windowOf({ offeredVersions, startPlacement: place('/work/tea') }));
        await act(async () => way().props.onSelect('keep_trying'));
        expect(screen.getTextContent().split(why)).toHaveLength(2);
        expect(way().props.items.map(({ id }: { id: string }) => id)).not.toContain('compare');
        await screen.unmount();
    });

    it('ends by the time that was chosen, and does not start once that has passed', async () => {
        const goodEnough = { kind: 'measure', id: 'goal', name: 'Load', measure: 'Load', subject: 'Product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' } as const;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 4, 4, 22, 40).getTime());
        try {
            const onRun = vi.fn();
            const screen = await open({ onRun, values: { objective: 'Product page: load', measurement: './scripts/measure.sh', goodEnough, conditions: [goodEnough] } });
            expect(screen.getTextContent()).toMatch(/New tries until 0?7:00/);
            await screen.pressByTestIdAsync('experiment-start-options');
            const ends = () => screen.root.findAll((node) => node.props.testID === 'experiment-start-ends' && typeof node.props.onSelect === 'function')[0]!;
            await act(async () => { ends().props.onSelect(ends().props.items[2].id); });
            clock.mockReturnValue(new Date(2026, 4, 5, 5, 1).getTime());
            await screen.pressByTestIdAsync('experiment-start');
            expect(onRun).not.toHaveBeenCalled();
            expect(screen.findByTestId('experiment-start-problem')).toBeTruthy();
            clock.mockReturnValue(new Date(2026, 4, 5, 1, 0).getTime());
            await act(async () => { ends().props.onSelect(String(new Date(2026, 4, 5, 5).getTime())); });
            await screen.pressByTestIdAsync('experiment-start');
            expect(onRun.mock.calls[0]?.[0]).toMatchObject({ maxElapsedMs: 4 * 3_600_000 });
        } finally {
            clock.mockRestore();
        }
    });

    it('says that only what is committed takes part, and saves the experiment with days instead of starting it', async () => {
        const scope = { serverId: 'home', accountId: 'nora' };
        const project = { machineId: 'studio', directory: '/shop' };
        const goodEnough = { kind: 'measure', id: 'goal', name: 'Load', measure: 'Load', subject: 'Product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' } as const;
        await act(async () => { storage.getState().updateWorkspaceScmSnapshot({ serverId: 'home', machineId: 'studio', rootPath: '/shop' }, ScmWorkingSnapshotSchema.parse({
            projectKey: 'studio:/shop', fetchedAt: 1, repo: { isRepo: true, rootPath: '/shop', backendId: 'git', mode: '.git' }, capabilities: createScmCapabilities({ readStatus: true }),
            branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false }, hasConflicts: false, entries: [], detail: 'summary',
            totals: { includedFiles: 0, pendingFiles: 2, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 4, pendingRemoved: 1 } })); });
        const [onRun, onCancel] = [vi.fn(), vi.fn()];
        const experimentSettings = { coordinationHelperQuietReport: { afterMinutes: 2 } };
        const screen = await open({ onRun, onCancel, experimentSettings, values: { objective: 'Product page: load', measurement: './scripts/measure.sh', goodEnough, conditions: [goodEnough] },
            definition: IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } as unknown as Props['accountLifetime'],
            startPlacement: { target: project, machineName: 'Studio', machines: [] } as unknown as Props['startPlacement'] });
        expect(screen.getTextContent()).toContain('aren’t committed');
        await screen.pressByTestIdAsync('experiment-start-options');
        const when = () => screen.root.findAll((node) => node.props.testID === 'experiment-start-when' && typeof node.props.onSelect === 'function')[0]!;
        await act(async () => { when().props.onSelect('schedule'); });
        await screen.pressByTestIdAsync('experiment-start');
        expect(onRun).not.toHaveBeenCalled();
        expect(onCancel).toHaveBeenCalledTimes(1);
        const { params } = push.mock.lastCall![0] as { params: { definitionDraftSeedId: string } };
        const seed = readWorkflowDefinitionDraftSeed(params.definitionDraftSeedId, scope);
        expect(seed).toMatchObject({ name: 'Product page: load',
            definition: { defaults: { settings: experimentSettings } },
            triggers: { project, inputs: { goodEnough: { target: '2' } }, rows: [{ enabled: false }] } });
        expect(seed?.triggers?.inputs).not.toHaveProperty('measurement');
        expect(seed?.definition && readSavedExperimentCommandsV1(seed.definition)).toEqual({ measurement: './scripts/measure.sh' });
        push.mockClear();
    });

    it('opens a saved Workflow’s inputs and submits them with the current draft edits', async () => {
        const onRun = vi.fn();
        const goodEnough = { kind: 'measure', id: 'speed', name: 'Load', measure: 'Load', subject: 'Product page',
            unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' };
        const definition = createWorkflowDefinitionFixture({ inputs: [
            { name: 'objective', valueType: 'string', required: false, default: 'Saved target' },
            { name: 'goodEnough', valueType: 'json', required: false, default: goodEnough },
            { name: 'measurement', valueType: 'string', required: false, default: './saved-measure' },
            { name: 'repeats', valueType: 'number', required: false, default: 3 },
        ] });
        const screen = await open({ onRun, definition, inputs: definition.inputs ?? [],
            values: { objective: 'Product page: load' } });
        await act(async () => { screen.findByTestId('experiment-start-enough')!.props.onChangeText('1.5'); });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        expect(onRun.mock.calls[0]?.[0]).toMatchObject({ objective: 'Product page: load', measurement: './saved-measure',
            goodEnough: { target: '1.5' }, repeats: 3 });
    });

    it('takes a choice for this experiment under Options, keeps the others, and gives it back', async () => {
        const chip = 'experiment-start-quiet-helper';
        const onRun = vi.fn();
        const definition = createWorkflowDefinitionFixture({ defaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 30 } } } });
        const others = { somethingFromANewerHappier: { on: true } };
        const goodEnough = { kind: 'measure', id: 'goal', name: 'Load', measure: 'Load', subject: 'Product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' } as const;
        const screen = await open({ onRun, definition, experimentSettings: others,
            values: { objective: 'Product page: load', measurement: './scripts/measure.sh', goodEnough, conditions: [goodEnough] } });
        const said = () => screen.findByTestId(chip)!.props.accessibilityLabel as string;
        await screen.pressByTestIdAsync('experiment-start-options');
        expect(said()).toContain('Tell the lead after 30 min');
        await chooseDropdownMenuItem(screen, chip, '5');
        expect(said()).toContain('After 5 minutes');
        await screen.pressByTestIdAsync('experiment-start');
        expect(onRun.mock.lastCall?.[7]).toEqual({ ...others, coordinationHelperQuietReport: { afterMinutes: 5 } });
        await chooseDropdownMenuItem(screen, chip, 'inherited');
        await screen.pressByTestIdAsync('experiment-start');
        expect(onRun.mock.lastCall?.[7]).toEqual(others);
    });

    it('offers no such choice where an agent is asked instead', async () => {
        const screen = await open({ values: { objective: 'Product page: load', now: { value: 3.4, unit: 'seconds' } } });
        await screen.pressByTestIdAsync('experiment-start-options');
        expect(screen.findByTestId('experiment-start-note')).toBeTruthy();
        expect(screen.findByTestId('experiment-start-quiet-helper')).toBeNull();
    });

    it('resubmits the agents and settings from the retained start', async () => {
        const onRun = vi.fn();
        const roleOverrides = [{ roleId: 'builder', engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }];
        const definition = createWorkflowDefinitionFixture({ defaults: { roleId: 'builder' } });
        const settings = { coordinationHelperQuietReport: { afterMinutes: 2 } };
        const screen = await open({ onRun, definition, experimentSettings: { coordinationHelperQuietReport: { afterMinutes: 9 } },
            retainedRequest: { input: { roleOverrides, settings, inputs: {
            objective: 'Product page: load', measurement: './scripts/measure.sh', goodEnough: { kind: 'measure', id: 'goal', name: 'Load', measure: 'Load', subject: 'Product page',
                unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' },
        } } } as unknown as Props['retainedRequest'] });
        await screen.pressByTestIdAsync('experiment-start-options');
        const chip = screen.findByTestId('experiment-start-quiet-helper')!;
        expect(chip.props.accessibilityLabel).toContain('After 2 minutes');
        expect(chip.props.disabled ?? chip.props.accessibilityState?.disabled).toBe(true);
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        expect(onRun.mock.calls[0]?.[1]).toEqual(roleOverrides);
        expect(onRun.mock.calls[0]?.[7]).toEqual(settings);
    });

    it('says why the last start was refused and keeps what was typed', async () => {
        const screen = await open({ values: { objective: 'Product page: load' }, startProblem: { message: 'This computer is offline.' } as Props['startProblem'] });
        const problem = screen.findByTestId('experiment-start-problem');
        expect(problem).toBeTruthy();
        // Beside Start, not at the end of a long form that may stand anywhere.
        for (let at = problem?.parent; at; at = at.parent) expect(at.props.testID).not.toBe('modal-card-body-scroll');
        expect(screen.findByTestId('experiment-start-objective')!.props.value).toBe('Product page: load');
    });

    it('says that no agent could be asked instead of doing nothing', async () => {
        const screen = await open({ values: { objective: 'Product page: load', now: { value: 3.4, unit: 'seconds' } },
            accountLifetime: { scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true } as unknown as Props['accountLifetime'],
            startPlacement: { target: { machineId: '', directory: '/shop' }, machines: [] } as unknown as Props['startPlacement'] });
        await act(async () => { screen.findByTestId('experiment-start-enough')!.props.onChangeText('2'); });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        await vi.waitFor(() => expect(screen.findByTestId('experiment-start-problem')).toBeTruthy());
        expect(push).not.toHaveBeenCalled();
    });

    it('asks an agent on that computer when there is no Project and no own command', async () => {
        const scope = { serverId: 'home', accountId: 'nora' };
        const onCancel = vi.fn();
        await prepareSessionDraftPersistenceStorage();
        const screen = await open({ onCancel, values: { objective: 'Product page: load', now: { value: 3.4, unit: 'seconds' } },
            accountLifetime: { scope, isCurrent: () => true } as unknown as Props['accountLifetime'],
            startPlacement: { target: { machineId: 'studio', directory: { kind: 'managed' } }, machineName: 'Studio', machines: [] } as unknown as Props['startPlacement'] });
        await act(async () => { screen.findByTestId('experiment-start-enough')!.props.onChangeText('2'); });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
        const { params } = push.mock.calls[0]![0] as { params: { draftId: string } };
        expect(readNewSessionDraftFromRepository({ scope, draftId: params.draftId })).toMatchObject({
            input: expect.stringContaining('Product page: load'), selectedMachineId: 'studio', directoryKind: 'managed' });
    });
});
