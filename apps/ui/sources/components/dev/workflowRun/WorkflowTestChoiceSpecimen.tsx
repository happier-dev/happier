import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectWorkflowRunMembershipV1, WorkflowActionInputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_BROWSER_SIZE_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useWorkflowRunComposerModal } from '@/components/workflows/run/useWorkflowRunComposerModal';
import { WorkflowRunComposer } from '@/components/workflows/run/WorkflowRunComposer';
import type { WorkflowTestChoice } from '@/components/workflows/run/workflowTestChoice';
import { createWorkflowTestChoiceChip } from '@/components/workflows/run/workflowTestChoiceChip';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { installDemoDispatchSlots } from '@/sync/runtime/demoDispatchSlots';

type Tests = Parameters<typeof createWorkflowSuiteRunFixture>[0]['tests'];

const NAMES = ['Sign up', 'Sign in', 'Search', 'Product page', 'Checkout', 'Order history', 'Profile', 'Address book', 'Gift cards'];
const named = (count: number): Tests => Array.from({ length: count }, (_, index) => ({ id: `t${index}`,
    name: count === 9 ? NAMES[index]! : `${NAMES[index % 9]} · ${['desktop', 'phone', 'German', 'dark', 'slow network'][Math.floor(index / 9)]}`,
    outcome: index === 4 ? 'failed' : index === 6 ? 'not_set_up' : 'passed' }));

const SCENES = {
    ordinary: named(9),
    /** One recorded test, started by hand: the size it was recorded at is one of its questions. */
    size: named(1),
    one: named(1),
    nine: named(9),
    /** Every test at each of the suite's sizes. */
    sizes: [
        { id: 'sign-in', name: 'Sign in', outcome: 'passed', rows: [{ outcome: 'passed' }, { outcome: 'passed' }] },
        { id: 'checkout', name: 'Checkout', outcome: 'failed', rows: [{ outcome: 'failed' }, { outcome: 'passed' }] },
    ],
    choosing: named(9),
    forty: named(40),
    /** The suite's own start in its window, and the one of a suite kept as a file of the repository. */
    window: named(9),
    windowFile: named(9),
    rows: [
        { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }, { outcome: 'passed' }] },
        { id: 'long', name: 'A returning customer changes the delivery address of an order that is already being packed and sees the new date', outcome: 'passed' },
        { id: 'checkout', name: 'Checkout', outcome: 'passed' },
        { id: 'checkout-again', name: 'Checkout', outcome: 'not_set_up' },
    ],
} satisfies Readonly<Record<string, Tests>>;

const SIZE_INPUTS: WorkflowDefinitionV1['inputs'] = [
    { name: 'app_url', presentation: { title: 'App address' }, valueType: 'string', required: true, default: 'http://localhost:4173' },
    { name: WORKFLOW_BROWSER_SIZE_INPUT_V1, valueType: 'json', required: false, default: { kind: 'preset', presetId: 'laptop' } },
];

type Scene = keyof typeof SCENES;
export const isWorkflowTestChoiceScene = (scene: string | undefined): scene is Scene => scene !== undefined && scene in SCENES;

const DEFAULTS = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } as const;

const PLACEMENT = { target: { machineId: 'mac', directory: '/Users/sam/shop' }, machineName: 'MacBook Pro',
    machineHomeDir: '/Users/sam', testID: 'where', testIDPrefix: 'where' } as const;
const CHECKOUT = { workflow: 'repo:.happier/workflows/nightly.yaml', branch: 'main', machineId: 'mac', workspaceId: 'shop' } as const;

/** Dev-only: the start of a suite, with which of its tests run, beside an ordinary Workflow's. No RPC is issued. */
export function WorkflowTestChoiceSpecimen(props: Readonly<{ scene: Scene }>) {
    return props.scene === 'window' || props.scene === 'windowFile' ? <StartWindow file={props.scene === 'windowFile'} /> : <StartInPage scene={props.scene} />;
}

const SUITE_ID = '11111111-1111-4111-8111-111111111111';
const LAST_RUN = '00000000-0000-4000-8000-000000000005';
const WINDOW_SUITE = createWorkflowSuiteRunFixture({ id: LAST_RUN, state: 'failed', tests: SCENES.window });

/** What the Home answers about the suite's last Run; everything else has no answer here. */
const answerLastRun: Parameters<typeof installDemoDispatchSlots>[0] = async (actionId, input) => {
    if (actionId === 'workflow.run.list') {
        const { projection } = WorkflowActionInputSchemasV1[actionId].parse(input);
        const last = createWorkflowRunSummaryFixture({ id: LAST_RUN, state: 'failed', finishedAt: '2026-12-29T04:04:00Z', sourceArtifactId: SUITE_ID });
        return { ok: true, result: { metadataByRunId: {}, ...(projection === 'membership' ? { projection, runs: [projectWorkflowRunMembershipV1(last)] } : { runs: [last] }) } };
    }
    if (actionId === 'workflow.run.summaries') return { ok: true, result: { runSummaries: [{ runId: LAST_RUN, purpose: 'suite', at: '2026-12-29T04:04:00Z', memberResults: WINDOW_SUITE.memberResults }] } };
    return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
};

/** The window "Run now" opens, for the account's suite with a last Run and for one kept as a file, which has none yet. */
function StartWindow({ file }: Readonly<{ file: boolean }>) {
    const [open, setOpen] = React.useState(false);
    React.useEffect(() => {
        const stop = installDemoDispatchSlots(answerLastRun, async () => { throw new Error('server_unreachable'); });
        setOpen(true);
        return stop;
    }, []);
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({});
    const props = React.useMemo(() => ({
        inputs: [], values, onChangeValues: setValues, definition: { ...WINDOW_SUITE.definition, defaults: DEFAULTS, purpose: 'suite' as const }, workflowName: 'Nightly',
        machineId: 'mac', directory: '/Users/sam/shop', startPlacement: PLACEMENT, onRun: () => {}, onCancel: () => setOpen(false),
        ...(file ? { repositoryCheckout: CHECKOUT } : { sourceArtifactId: SUITE_ID }),
    }), [file, values]);
    useWorkflowRunComposerModal({ open, props, testID: 'workflow-run-inputs-modal' });
    return <View style={styles.root} />;
}

function StartInPage(props: Readonly<{ scene: Scene }>) {
    const suite = React.useMemo(() => createWorkflowSuiteRunFixture({ id: 'run-last', state: 'failed', tests: SCENES[props.scene],
        ...(props.scene === 'sizes' ? { sizes: [{ name: 'Phone', width: 412, height: 839 }, { name: 'Tablet', width: 712, height: 1138 }] } : {}) }), [props.scene]);
    const [choice, setChoice] = React.useState<WorkflowTestChoice>(undefined);
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({});
    // This scene is the composer's own choice, opened by "Choose tests…", for a suite without an earlier Run.
    const choosing = props.scene === 'choosing';
    const definition: WorkflowDefinitionV1 = React.useMemo(() => ({ ...suite.definition, defaults: DEFAULTS,
        purpose: choosing ? 'suite' : undefined }), [choosing, suite]);
    // The review reads the last Run from the Home; here the fixture answers instead, through the same chip.
    const chips = React.useMemo(() => choosing || props.scene === 'ordinary' || props.scene === 'one' || props.scene === 'size' ? undefined : [createWorkflowTestChoiceChip({
        definition: suite.definition, calledNames: {}, lastRun: { results: suite.memberResults,
            failedRowDefinitions: new Map(suite.memberResults.map(member => [member, suite.definition])) },
        choice, onChange: setChoice, locked: false, testID: 'workflow-run-inputs-tests-chip',
    })], [choice, choosing, props.scene, suite]);
    return (
        <ScrollView style={styles.root} contentContainerStyle={styles.content}>
            <WorkflowRunComposer inputs={props.scene === 'size' ? SIZE_INPUTS : []} values={values} onChangeValues={setValues} definition={definition} workflowName="Nightly"
                preview="Checks the shop before the day starts" machineId="mac" directory="/Users/sam/shop"
                startPlacement={PLACEMENT}
                extraActionChips={chips} choosingTests={choosing} onRun={() => {}} onCancel={() => {}} />
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingTop: theme.space.s32, width: '100%', maxWidth: 760, alignSelf: 'center' },
}));
