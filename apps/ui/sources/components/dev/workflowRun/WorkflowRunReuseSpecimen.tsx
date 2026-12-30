import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { WorkflowRunComposer, type WorkflowRunReuseReview } from '@/components/workflows/run/WorkflowRunComposer';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

type Audience = Extract<WorkflowRunReuseReview['audience'], { kind: 'accepted' }>;
type Scene = Readonly<{ audience: Audience; privateStart: WorkflowRunReuseReview['privateStart']; repeatAvailable?: false }>;

const NOBODY: Audience = { kind: 'accepted', visibleTeamId: null, teamLabel: null, discussion: undefined, sessionIds: [], sessionLabels: [] };
const TEAM: Audience = { ...NOBODY, visibleTeamId: 'team', teamLabel: 'Shop team' };
const leavingOut = (...names: string[]): Scene['privateStart'] => ({ kind: 'ready', omittedBlockIds: names,
    omittedBlocks: names.map(name => ({ blockId: name, name })) });

const SCENES = {
    team: { audience: TEAM, privateStart: leavingOut('Post it in #marketing', 'Update the budget sheet') },
    chats: { audience: { ...NOBODY, discussion: { discussion: { serverId: 'shop', discussionId: 'numbers' }, messageId: 'monthly-report-request', throughSeq: 1 },
        sessionIds: ['delivery', 'photos'],
        sessionLabels: ['Delivery prices 2026', 'Photos for the spring catalogue'] }, privateStart: leavingOut('Send the summary to Sam') },
    file: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'file_edition_unavailable', blockId: 'read', name: 'ads-november.csv' } },
    reference: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'unavailable_reference', blockId: 'read', name: 'Delivery prices 2026' } },
    child: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'child_workflow', blockId: 'child', name: 'Collect the numbers' } },
    steps: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'invalid_definition' } },
    only: { audience: TEAM, privateStart: leavingOut('Post it in #marketing'), repeatAvailable: false },
} satisfies Readonly<Record<string, Scene>>;

export type WorkflowRunReuseScene = keyof typeof SCENES;
export const isWorkflowRunReuseScene = (scene: string | undefined): scene is WorkflowRunReuseScene => scene !== undefined && scene in SCENES;

/** Dev-only: a finished Run other people saw, used again, with both choices one above the other. No RPC is issued. */
export function WorkflowRunReuseSpecimen(props: Readonly<{ scene: WorkflowRunReuseScene }>) {
    const scene: Scene = SCENES[props.scene];
    return <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        {(scene.repeatAvailable === false ? ['private'] as const : ['private', 'repeat'] as const).map(choice => <Start key={choice} scene={scene} first={choice} />)}
    </ScrollView>;
}

function Start({ scene, first }: Readonly<{ scene: Scene; first: WorkflowRunReuseReview['choice'] }>) {
    const [choice, onChangeChoice] = React.useState(first);
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>({ month: '2025-11' });
    const definition: WorkflowDefinitionV1 = React.useMemo(() => createWorkflowDefinitionFixture({
        inputs: [{ name: 'month', valueType: 'string', required: true }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    }), []);
    const unavailable = choice === 'private' && scene.privateStart.kind === 'unavailable';
    return <View style={styles.card}>
        <WorkflowRunComposer reuseReview={{ choice, onChangeChoice, repeatAvailable: scene.repeatAvailable !== false,
            audience: choice === 'repeat' ? scene.audience : { kind: 'private' }, privateStart: scene.privateStart }}
            inputs={unavailable ? [] : definition.inputs} definition={unavailable ? undefined : definition} values={values} onChangeValues={setValues}
            workflowName="Marketing report" preview="What each channel brought and what it cost" machineId="mac" directory="/Users/nora/shop"
            startPlacement={{ target: { machineId: 'mac', directory: '/Users/nora/shop' }, machineName: 'Nora’s laptop',
                machineHomeDir: '/Users/nora', testID: 'where', testIDPrefix: 'where' }}
            startDisabled={unavailable} onRun={() => {}} onCancel={() => {}} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s24, gap: theme.space.s48, width: '100%', maxWidth: 600, alignSelf: 'center' },
    card: { width: '100%' },
}));
