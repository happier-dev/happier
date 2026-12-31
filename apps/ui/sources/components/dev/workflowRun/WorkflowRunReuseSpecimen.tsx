import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSeededClientSessions } from '@/components/dev/workNeedsYou/useSeededClientSessions';
import { WorkflowRunComposer, type WorkflowRunRepeatAudience, type WorkflowRunReuseReview } from '@/components/workflows/run/WorkflowRunComposer';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

type Scene = Readonly<{ audience: WorkflowRunRepeatAudience; changedSessionIds?: readonly string[]; privateStart: WorkflowRunReuseReview['privateStart']; repeatAvailable?: false }>;

const SERVER_ID = 'shop';
const ACCEPTED_INPUTS = { month: '2025-11' };
const EFFECTS = [{ sourceKey: '$root', blockId: 'post', name: 'Post it in #marketing' }];
const SESSIONS = [['delivery', 'Delivery prices 2026'], ['photos', 'Photos for the spring catalogue'], ['december', 'December prices']].map(([id, text]) =>
    createSessionFixture({ id, serverId: SERVER_ID, metadata: { path: '/Users/nora/shop', host: 'Nora’s laptop', summary: { text: text!, updatedAt: 1 } } }));
const NOBODY: WorkflowRunRepeatAudience = { visibleTeamId: null, teamLabel: null, discussion: undefined, sessionIds: [] };
const TEAM: WorkflowRunRepeatAudience = { ...NOBODY, visibleTeamId: 'team', teamLabel: 'Shop team' };
const leavingOut = (...names: string[]): Scene['privateStart'] => ({ kind: 'ready', omittedBlockIds: names,
    omittedBlocks: names.map(name => ({ blockId: name, name })) });

const SCENES = {
    team: { audience: TEAM, privateStart: leavingOut('Post it in #marketing', 'Update the budget sheet') },
    chats: { audience: { ...NOBODY, discussion: { discussion: { serverId: SERVER_ID, discussionId: 'numbers' }, messageId: 'monthly-report-request', throughSeq: 1 },
        sessionIds: ['delivery', 'photos'] }, changedSessionIds: ['december'], privateStart: leavingOut('Send the summary to Sam') },
    file: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'file_edition_unavailable', blockId: 'read', name: 'ads-november.csv' } },
    reference: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'unavailable_reference', blockId: 'read', name: 'Delivery prices 2026' } },
    child: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'child_workflow', blockId: 'child', name: 'Collect the numbers' } },
    steps: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'invalid_definition' } },
    only: { audience: TEAM, privateStart: leavingOut('Post it in #marketing'), repeatAvailable: false },
} satisfies Readonly<Record<string, Scene>>;

export type WorkflowRunReuseScene = keyof typeof SCENES;
export const isWorkflowRunReuseScene = (scene: string | undefined): scene is WorkflowRunReuseScene => scene !== undefined && scene in SCENES;

/** Dev-only: a finished Run other people saw, used again, with its choices one above the other. No RPC is issued. */
export function WorkflowRunReuseSpecimen(props: Readonly<{ scene: WorkflowRunReuseScene }>) {
    const scene: Scene = SCENES[props.scene];
    if (!useSeededClientSessions(SERVER_ID, SESSIONS)) return null;
    return <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        {(scene.repeatAvailable === false ? ['private'] as const : ['private', 'repeat', 'changed'] as const).map(choice => <Start key={choice} scene={scene} first={choice} />)}
    </ScrollView>;
}

function Start({ scene, first }: Readonly<{ scene: Scene; first: WorkflowRunReuseReview['choice'] }>) {
    const [choice, onChangeChoice] = React.useState(first);
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>(ACCEPTED_INPUTS);
    const definition: WorkflowDefinitionV1 = React.useMemo(() => createWorkflowDefinitionFixture({
        inputs: [{ name: 'month', valueType: 'string', required: true }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    }), []);
    const unavailable = choice === 'private' && scene.privateStart.kind === 'unavailable';
    return <View style={styles.card}>
        <WorkflowRunComposer reuseReview={{ choice, onChangeChoice, repeatAvailable: scene.repeatAvailable !== false,
            acceptedInputs: ACCEPTED_INPUTS, acceptedAudience: scene.audience, changedSessionIds: () => scene.changedSessionIds ?? scene.audience.sessionIds,
            effects: scene.privateStart.kind === 'ready' ? scene.privateStart.omittedBlocks.map(block => ({ sourceKey: '$root', ...block })) : EFFECTS, privateStart: scene.privateStart }}
            inputs={unavailable ? [] : definition.inputs} definition={unavailable ? undefined : definition} values={values} onChangeValues={setValues}
            workflowName="Marketing report" preview="What each channel brought and what it cost" machineId="mac" directory="/Users/nora/shop"
            serverId={SERVER_ID} startPlacement={{ target: { machineId: 'mac', directory: '/Users/nora/shop' }, machineName: 'Nora’s laptop',
                machineHomeDir: '/Users/nora', testID: 'where', testIDPrefix: 'where' }}
            startDisabled={unavailable} onRun={() => {}} onCancel={() => {}} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s24, gap: theme.space.s48, width: '100%', maxWidth: 600, alignSelf: 'center' },
    card: { width: '100%' },
}));
