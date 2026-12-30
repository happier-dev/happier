import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, standardCleanup } from '@/dev/testkit';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { normalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { Modal } from '@/modal';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WorkflowRunComposer, type WorkflowRunComposerProps } from './WorkflowRunComposer';
import { readWorkflowCatalogEntry } from './useWorkflowCatalogStart';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } from '@/text/i18n';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// The test renderer has no window geometry. Drive the real placement picker in a measured frame.
vi.mock('@/components/ui/popover/Popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal<typeof import('@/components/ui/popover/Popover')>);
});
// The native recycler cannot measure a viewport in Test Renderer. Keep the picker rows real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async (importOriginal) => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const actual = await importOriginal<typeof import('@/text')>();
    return {
        ...createTextModuleMock({ translate: (key: string) => key }),
        t: (key: string, params?: unknown) => actual.getPreferredLanguage() === 'de'
            ? Reflect.apply(actual.t, undefined, [key, params]) : key,
        getTranslationValue: actual.getTranslationValue,
    };
});

function mount(values: WorkflowRunComposerProps['values'] = {}) {
    return renderScreen(<WorkflowRunComposer inputs={[{ name: 'release', valueType: 'string', required: true }]}
        values={values} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
}

// The Review picker loads on its first press; loading its modules is not part of what that press proves.
beforeAll(async () => { await import('@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection'); }, 600_000);
describe('workflow composer accessibility', () => {
    it('names the required reviewers on the German built-in launch form', async () => {
        await preloadTranslations('de');
        const priorLanguage = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:review-and-converge')!;
            const { definition } = readWorkflowCatalogEntry(builtin);
            const screen = await renderScreen(<WorkflowRunComposer inputs={definition.inputs}
                values={{ reviewSession: { serverId: 'server-a', sessionId: 'origin-session' } }}
                onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
            try {
                expect(screen.findByTestId('workflow-run-inputs-inputs-chip')?.props.accessibilityLabel)
                    .toContain('Prüfende Agenten fehlt');
                await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
                expect(screen.getTextContent()).toContain('Prüfende Agenten');
                expect(screen.getTextContent()).not.toContain('Reviewers');
            } finally {
                await screen.unmount();
            }
        } finally {
            setPreferredLanguageFromSettings(priorLanguage);
        }
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
    });
    it('opens the existing Where picker with only own Machines after a foreign Machine refusal', async () => {
        const onRun = vi.fn();
        const onChange = vi.fn();
        const refusedPlacement = {
            startProblem: { message: 'errors.pqAccountForeignMachine', startRecovery: 'choose_own_machine' as const },
            startPlacement: {
                target: { machineId: 'foreign-machine', directory: '/shared/project' },
                machineName: 'Shared Machine',
                machines: [
                    createMachineFixture({ id: 'foreign-machine', isShared: true }),
                    createMachineFixture({ id: 'own-machine', isShared: false }),
                ],
                onChange,
                testID: 'workflow-start-where-chip',
                testIDPrefix: 'workflow-start-where',
            },
        };
        const screen = await renderScreen(<WorkflowRunComposer {...refusedPlacement} inputs={[]} values={{}}
            onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />);
        expect(screen.findByTestId('workflow-run-inputs-run')).toBeNull();
        await screen.pressByTestIdAsync('workflow-run-inputs-choose-own-machine');
        await vi.waitFor(() => {
            expect(screen.findByTestId('workflow-start-where-machine-option:own-machine')).not.toBeNull();
        });
        expect(screen.findByTestId('workflow-start-where-machine-option:foreign-machine')).toBeNull();
        // The saved Start case chooses the Machine and starts there.
        expect(onChange).not.toHaveBeenCalled();
        expect(onRun).not.toHaveBeenCalled();
    });
    it('says in German that each model will work in its own worktree while choosing it', async () => {
        await preloadTranslations('de');
        const priorLanguage = getPreferredLanguage();
        setPreferredLanguageFromSettings('de');
        try {
            const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:parallel-implementations')!;
            const { definition } = readWorkflowCatalogEntry(builtin);
            const screen = await renderScreen(<WorkflowRunComposer inputs={definition.inputs} values={{}}
                onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
            try {
                const help = 'Wähle ein Modell. Es arbeitet in einem eigenen Worktree.';
                for (const model of ['first', 'second', 'third']) {
                    const chip = `workflow-run-inputs-${model}-chip`;
                    await screen.pressByTestIdAsync(chip);
                    expect(screen.getTextContent()).toContain('Zum Starten erforderlich');
                    expect(screen.getTextContent()).toContain(help);
                    await screen.pressByTestIdAsync(chip);
                    expect(screen.getTextContent()).not.toContain(help);
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            setPreferredLanguageFromSettings(priorLanguage);
        }
    });

    it('preserves runner, model and Account when composing a repository Hunt through the shared picker', async () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('repository-review')!;
        const input = ReviewStartInputSchema.parse({ target: { kind: 'detached' }, scope: 'repository', cwd: '/tmp/u9-adapters-eval-pmjign5d/fixture',
            instructions: 'Find hidden defects', reviewers: [{ kind: 'engine', engineId: 'clawpatch',
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                modelSelection: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }), providerConnectionId: null, modelId: 'gpt-6.2-sol' },
                connectedServices: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', profileId: 'work' },
                } }) }] });
        // Native modal presentation is the boundary; the workflow and the shared presenter remain real.
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const resolve = config.props?.onResolve;
            if (typeof resolve !== 'function') throw new Error('Expected the composition presenter settlement');
            finishPicker = () => resolve({ kind: 'reviewComposition', input });
            pickerOpened();
            return 'hunt-picker';
        });
        const onRun = vi.fn();
        let finishPicker!: () => void;
        let pickerOpened!: () => void;
        const opened = new Promise<void>(resolve => { pickerOpened = resolve; });
        let rereadDefinition!: () => void;
        let selected!: () => void;
        const selectionApplied = new Promise<void>(resolve => { selected = resolve; });
        function Hunt() {
            const [directory, onChangeDirectory] = React.useState('/authored-repo');
            const [values, onChangeValues] = React.useState<WorkflowRunComposerProps['values']>({ cwd: '/repo', instructions: 'Find hidden defects' });
            const [rawTextValues, onChangeRawTextValues] = React.useState<Readonly<Record<string, string>>>({ cwd: '/authored-repo', instructions: 'An earlier focus' });
            const [current, setCurrent] = React.useState(definition);
            rereadDefinition = () => setCurrent(structuredClone(definition));
            return <WorkflowRunComposer definition={current} inputs={current.inputs}
                machineId="hunt-machine" directory={directory} onChangeDirectory={onChangeDirectory} serverId="server-a"
                startPlacement={{ target: { machineId: 'hunt-machine', directory },
                    machineName: 'Hunt machine', onChange: target => { if (typeof target.directory === 'string') onChangeDirectory(target.directory); },
                    testID: 'hunt-where', testIDPrefix: 'hunt-where' }}
                values={values} onChangeValues={next => { onChangeValues(next); selected(); }}
                rawTextValues={rawTextValues} onChangeRawTextValues={onChangeRawTextValues}
                onRun={onRun} onCancel={() => {}} />;
        }
        const screen = await renderScreen(<Hunt />);
        expect(screen.findByTestId('workflow-run-inputs-review-composition')).not.toBeNull();
        await act(async () => {
            await screen.pressByTestIdAsync('workflow-run-inputs-review-composition');
            await opened;
        });
        // The page reads its saved workflow again while the picker is open: the same workflow, a new object.
        await act(async () => { rereadDefinition(); });
        await act(async () => {
            finishPicker();
            await selectionApplied;
        });
        expect(show).toHaveBeenCalledOnce();
        expect(show.mock.calls[0]?.[0].props).toMatchObject({ projection: 'composition',
            draft: { scope: 'repository', cwd: '/authored-repo', instructions: 'An earlier focus' },
            workspace: { machineId: 'hunt-machine', cwd: '/authored-repo' } });
        expect(screen.getTextContent()).toContain(input.cwd);
        expect(screen.root.findByType(WorkflowRunComposer).props.directory).toBe(input.cwd);
        await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
        expect(screen.findByTestId('workflow-run-inputs-reviewers')).toBeNull();
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ cwd: input.cwd, reviewers: input.reviewers, instructions: input.instructions }), [], undefined, input.cwd);
    });
    it('starts a pull request review with the chosen Session and lets the shared Review picker change it', async () => {
        await loadSyncSingletonForTests();
        const { definition } = resolveBuiltinWorkflowDefinitionV1('review-pull-request')!;
        const pullRequest = 'https://github.com/example/repository/pull/17';
        const session = { serverId: 'server-a', sessionId: 'checkout-session' };
        const onRun = vi.fn();
        const presetName = 'Accessibility reviewer';
        const custom = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'agent',
            choice: { kind: 'preset', presetId: 'builtin:work', presetName },
            placement: { executionTarget: { serverId: session.serverId, machineId: 'review-machine' }, directory: { kind: 'managed' } },
        }], instructions: 'Inspect the change.' });
        const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
            const resolve = config.props?.onResolve;
            if (typeof resolve !== 'function') throw new Error('Expected the Review picker');
            queueMicrotask(() => resolve({ kind: 'reviewComposition', input: custom }));
            return 'pr-review-picker';
        });
        function Start() {
            const [values, onChangeValues] = React.useState<WorkflowRunComposerProps['values']>({ pullRequest, session });
            return <WorkflowRunComposer definition={definition} inputs={definition.inputs} values={values}
                onChangeValues={onChangeValues} machineId="review-machine" directory="/checkout" serverId={session.serverId}
                onRun={onRun} onCancel={() => {}} />;
        }
        try {
            const screen = await renderScreen(<Start />);
            expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(onRun.mock.calls[0]?.[0]).toEqual({ pullRequest, session,
                quickReview: { reviewers: [{ kind: 'session', session }], instructions: expect.any(String) } });
            await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
            expect(screen.findByTestId('workflow-run-inputs-quickReview')).toBeNull();
            await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
            await screen.pressByTestIdAsync('workflow-run-inputs-review-composition');
            await vi.waitFor(() => expect(show.mock.calls[0]?.[0].props).toMatchObject({
                projection: 'composition', sessionId: session.sessionId, serverId: session.serverId,
                workspace: { machineId: 'review-machine', cwd: '/checkout' },
            }));
            await screen.pressByTestIdAsync('workflow-run-inputs-run');
            expect(onRun.mock.calls[1]?.[0]).toEqual({ pullRequest, session, quickReview: custom });
            expect(screen.getTextContent()).toContain(presetName);
        } finally {
            show.mockRestore();
        }
    });
    it('gives a repository Hunt on a Machine Pool the folder of the computer it gets, instead of asking for a path', async () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('repository-review')!;
        const onRun = vi.fn();
        // A Pool has no folder to change before it says which computer the Run gets.
        const screen = await renderScreen(<WorkflowRunComposer definition={definition} inputs={definition.inputs} machineId={null} directory="~"
            startPlacement={{ target: null, machineName: null, pool: { directory: '~', sessionPlacement: { kind: 'pool', homeId: 'home-a',
                poolId: '00000000-0000-4000-8000-0000000000aa' } }, onChange: () => {}, testID: 'hunt-where', testIDPrefix: 'hunt-where' }}
            serverId="server-a" values={{ reviewers: [{ kind: 'engine', engineId: 'clawpatch' }], instructions: 'Find hidden defects' }}
            onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />);
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        expect(onRun.mock.calls[0]?.[0]).toMatchObject({ cwd: '~', instructions: 'Find hidden defects' });
    });
    it('renders a contributed Workflow’s declared input title, placeholder and choice label', async () => {
        const { definition } = normalizePluginWorkflowContributionV1({
            id: 'publish',
            title: 'Publish',
            definition: {
                ...createWorkflowDefinitionFixture({
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                }),
                inputs: [
                    { name: 'message', valueType: 'string', required: true,
                        presentation: { title: 'Release message', placeholder: 'Describe this release' } },
                    { name: 'mode', valueType: 'string', required: true, enum: ['dry-run', 'publish'],
                        presentation: { optionLabels: { 'dry-run': 'Preview only' } } },
                ],
            },
        }, 'com.example.releases');
        const screen = await renderScreen(<WorkflowRunComposer inputs={definition.inputs}
            values={{ mode: 'dry-run' }} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        const input = screen.findByTestId('new-session-composer-input');
        expect(input?.props.accessibilityLabel).toBe('Release message');
        expect(input?.props.placeholder).toBe('Describe this release');
        await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
        expect(screen.getTextContent()).toContain('Preview only');
    });
    it.each([false, true])('focuses a defaulted caller input once when ready (initially blocked: %s)', async (initiallyBlocked) => {
        const focus = vi.fn();
        const props: WorkflowRunComposerProps = {
            inputs: [{ name: 'qa_note', valueType: 'string', required: false, default: 'Ready note' }],
            values: {}, onChangeValues: () => {}, onRun: () => {}, onCancel: () => {},
        };
        // Physical input focus is the platform boundary; AgentInput and the focus registry stay real.
        const screen = await renderScreen(<WorkflowRunComposer {...props} autoFocusComposer startDisabled={initiallyBlocked} />, {
            createNodeMock: element => element.type === 'TextInput' || element.type === 'textarea' || element.type === 'HappierComposerInput'
                ? { focus, blur: vi.fn(), setNativeProps: vi.fn(), setTextAndSelection: vi.fn(), setSelection: vi.fn() } : null,
        });
        expect(screen.findByTestId('new-session-composer-input')?.props.value).toBe('Ready note');
        expect(focus).toHaveBeenCalledTimes(initiallyBlocked ? 0 : 1);
        await screen.update(<WorkflowRunComposer {...props} autoFocusComposer />);
        expect(focus).toHaveBeenCalledTimes(1);
        await screen.update(<WorkflowRunComposer {...props} autoFocusComposer pending />);
        await screen.update(<WorkflowRunComposer {...props} autoFocusComposer values={{ qa_note: 'Edited' }} />);
        expect(focus).toHaveBeenCalledTimes(1);
    });
    it('keeps admission status in the footer while Start stays with the composer', async () => {
        const props: WorkflowRunComposerProps = { inputs: [], values: {}, onChangeValues: () => {}, onRun: () => {}, onCancel: () => {} };
        const screen = await renderScreen(<WorkflowRunComposer {...props} />);
        expect(screen.findByTestId('workflow-run-inputs-status')).not.toBeNull();
        expect(screen.findByTestId('workflow-run-inputs-preview')?.findAllByProps({ testID: 'workflow-run-inputs-run' }).length).toBeGreaterThan(0);
        await screen.update(<WorkflowRunComposer {...props} pending reconciling />);
        expect(screen.findByTestId('workflow-run-inputs-status')?.findAllByProps({ testID: 'workflow-run-inputs-reconciling' }).length).toBeGreaterThan(0);
        expect(screen.findByTestId('workflow-run-inputs-footer')?.findAllByProps({ testID: 'workflow-run-inputs-run' })).toHaveLength(0);
    });
    it('shows a status badge handed to it in the composer\'s own status row', async () => {
        const props: WorkflowRunComposerProps = { inputs: [], values: {}, onChangeValues: () => {}, onRun: () => {}, onCancel: () => {} };
        const screen = await renderScreen(<WorkflowRunComposer {...props}
            statusBadges={[{ key: 'managed-machine-progress', label: 'Installing Happier on mac-vm-2', testID: 'managed-machine-progress-badge',
                accessibilityLabel: 'Installing Happier on mac-vm-2', tone: 'neutral' }]} />);
        expect(screen.findByTestId('managed-machine-progress-badge')).not.toBeNull();
        await screen.update(<WorkflowRunComposer {...props} />);
        expect(screen.findByTestId('managed-machine-progress-badge')).toBeNull();
    });
    it('associates the required repair with the actual main input without an untouched alert', async () => {
        const screen = await mount();
        // 07 §3: untouched fields never show errors. The readiness footnote names
        // what is missing quietly; it is not an alert before any interaction.
        const reason = screen.findByTestId('workflow-run-inputs-reason');
        expect(reason?.props.accessibilityRole).toBeUndefined();
        expect(screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.start.addToStart');
        expect(screen.findByTestId('new-session-composer-input')?.props.accessibilityHint).toBeTruthy();
    });
    it('names a built-in input by its presentation, never by its raw key', async () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('plan-with-a-panel')!;
        const screen = await renderScreen(<WorkflowRunComposer inputs={definition.inputs}
            values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        const input = screen.findByTestId('new-session-composer-input');
        expect(input?.props.placeholder).toBe('What should the panel plan?');
        expect(input?.props.accessibilityLabel).toBe('Request');
    });
    it('names Review changes’ After the review choices by their labels and says a default only where the field cannot show it (M3, P3)', async () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!;
        const then = definition.inputs.find(input => input.name === 'then')!;
        const screen = await renderScreen(<WorkflowRunComposer
            inputs={[then, { name: 'limit', valueType: 'number', required: false, default: 3 }]}
            values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        await screen.pressByTestIdAsync('workflow-run-inputs-inputs-chip');
        const text = screen.getTextContent();
        expect(text).toContain('After the review');
        // The control shows its selected default by its label, never the raw value.
        expect(text).toContain('Report findings');
        expect(text).not.toMatch(/\breport\b/);
        // The choice shows its default selected; only the number field, which can't, says its default.
        expect(text.split('workflows.start.defaultValue').length - 1).toBe(1);
    });
    it('closes through its presenter rather than a separate Cancel row', async () => {
        const screen = await mount();
        expect(screen.findByTestId('workflow-run-inputs-cancel')).toBeNull();
    });
    it('gives a refused Start in the New Session composer its own line, not a place in the status line', async () => {
        const message = 'This Machine belongs to another person. Start on one of your own Machines.';
        const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={() => {}}
            onCancel={() => {}} workflowChip={{ key: 'workflow', render: () => null }} startProblem={{ message }} />);
        const footer = screen.findByTestId('workflow-run-inputs-status')!;
        expect(footer.findAll(node => node.props.testID === 'workflow-run-inputs-reason-text')[0]?.props.children).toBe(message);
        expect(screen.getTextContent().split(message)).toHaveLength(2);
    });
    it('explains a disabled Start on the action itself', async () => {
        const screen = await mount();
        const start = screen.findByTestId('workflow-run-inputs-run');
        expect(start?.props.disabled).toBe(true);
        expect(start?.props.accessibilityHint).toBeTruthy();
    });
    it('removes the refusal from the input and Start once the value is repaired', async () => {
        const screen = await mount({ release: '1.2.0' });
        expect(screen.findByTestId('new-session-composer-input')?.props.accessibilityHint).toBeUndefined();
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.accessibilityHint).toBeUndefined();
        expect(screen.findByTestId('workflow-run-inputs-reason')).toBeNull();
    });
    it('puts what Start needs directly under the composer, before the facts about the Run (FIN-DESIGN-ACCEPT-10 P6)', async () => {
        const screen = await renderScreen(<WorkflowRunComposer inputs={[{ name: 'release', valueType: 'string', required: true }]}
            values={{}} includesUnsavedEdits onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        const order = screen.findByTestId('workflow-run-inputs-status')!.findAll((node) => typeof node.type === 'string'
            && (node.props.testID === 'workflow-run-inputs-reason' || node.props.testID === 'workflow-run-inputs-unsaved'))
            .map((node) => node.props.testID as string);
        expect(order).toEqual(['workflow-run-inputs-reason', 'workflow-run-inputs-unsaved']);
    });
    it('says a missing Request once, in the readiness row, not again on the Inputs chip (FIN-DESIGN-ACCEPT-9 X3)', async () => {
        const screen = await renderScreen(<WorkflowRunComposer inputs={[{ name: 'release', valueType: 'string', required: true },
            { name: 'notes', valueType: 'number', required: false }]}
            values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        expect(screen.findByTestId('workflow-run-inputs-reason-text')?.props.children).toBe('workflows.start.addToStart');
        expect(screen.findByTestId('workflow-run-inputs-inputs-chip')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.start.neededNamed');
    });
    it('keeps a structured input it cannot present off the form, unless Start needs it (FIN-DESIGN-ACCEPT-9 X2)', async () => {
        const onRun = vi.fn();
        const reviewers = [{ kind: 'engine', engineId: 'claude' }];
        const screen = await renderScreen(<WorkflowRunComposer
            inputs={[{ name: 'reviewers', valueType: 'json', required: true, default: reviewers },
                { name: 'steps', valueType: 'json', required: false }]}
            values={{}} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />);
        // Neither is asked; the required one starts with its declared default.
        expect(screen.findByTestId('workflow-run-inputs-inputs-chip')).toBeNull();
        expect(screen.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        expect(onRun.mock.lastCall?.[0]).toEqual({ reviewers });
        // Required with no default: shown, so the form says what Start needs.
        const needed = await renderScreen(<WorkflowRunComposer inputs={[{ name: 'reviewers', valueType: 'json', required: true }]}
            values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}} />);
        expect(needed.findByTestId('workflow-run-inputs-inputs-chip')).not.toBeNull();
        expect(needed.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(true);
    });
});
