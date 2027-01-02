import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useSeededClientSessions } from '@/components/dev/workNeedsYou/useSeededClientSessions';
import { useWorkflowRunComposerModal } from '@/components/workflows/run/useWorkflowRunComposerModal';
import type { WorkflowRunRepeatAudience, WorkflowRunReuseReview } from '@/components/workflows/run/WorkflowRunComposer';
import { installDemoDispatchSlots } from '@/sync/runtime/demoDispatchSlots';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage, useAccountSettingsScope } from '@/sync/domains/state/storage';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

type Ready = Extract<WorkflowRunReuseReview['privateStart'], { kind: 'ready' }>;
type Scene = Readonly<{ audience: WorkflowRunRepeatAudience; changedSessionIds?: readonly string[]; privateStart: WorkflowRunReuseReview['privateStart'];
    repeatAvailable?: false; changedSteps?: NonNullable<WorkflowRunReuseReview['changedSteps']>; replacements?: WorkflowRunReuseReview['artifactReplacements'];
    /** Set where leaving a file out is refused. */
    refusal?: WorkflowRunReuseReview['replacementsRefusal'];
    /** The Run gave a result back, so its picture stands in front. */
    result?: true }>;

const SERVER_ID = 'shop';
const RUN_ID = '3f0a8c0e-6a6a-4d51-9b5e-0f6c1f3b7a11';
const RAN_AT = Date.UTC(2026, 11, 5);
const ACCEPTED_INPUTS = { period: { startDate: '2026-11-01', endDate: '2026-11-30' } };
const EFFECTS = [{ sourceKey: '$root', blockId: 'post', name: 'Post it in #marketing' }];
const SESSIONS = [['delivery', 'Delivery prices 2026'], ['photos', 'Photos for the spring catalogue'], ['december', 'December prices']].map(([id, text]) =>
    createSessionFixture({ id, serverId: SERVER_ID, metadata: { path: '/Users/nora/shop', host: 'Nora’s laptop', summary: { text: text!, updatedAt: 1 } } }));
/** What is saved now. An earlier edition of `ads` is kept too; everything of an id that isn't here is gone. */
const FILES: readonly DecryptedArtifact[] = [['ads', 'ads-november.csv', 5, Date.UTC(2026, 11, 14)], ['shop', 'shop-november.csv', 4, Date.UTC(2026, 11, 3)],
    ['newsletter', 'newsletter-november.csv', 4, Date.UTC(2026, 11, 2)], ['ads-december', 'ads-december.csv', 4, Date.UTC(2026, 11, 20)]].map(([id, title, bodyVersion, at]) => ({
    id: String(id), title: String(title), header: { kind: 'table', title: String(title) }, headerVersion: 1, bodyVersion: Number(bodyVersion), seq: 1,
    createdAt: Number(at), updatedAt: Number(at), isDecrypted: true, storageMode: 'plain',
}));
const NOBODY: WorkflowRunRepeatAudience = { visibleTeamId: null, teamLabel: null, discussion: undefined, sessionIds: [] };
const TEAM: WorkflowRunRepeatAudience = { ...NOBODY, visibleTeamId: 'team', teamLabel: 'Shop team' };
const leavingOut = (...names: string[]): Ready => ({ kind: 'ready', omittedBlockIds: names,
    omittedBlocks: names.map(name => ({ blockId: name, name })), acceptedFileEditions: [], liveFiles: [] });
/** Files the first Run read, each the fourth edition. */
const reading = (start: Ready, ...files: (readonly [id: string, name: string])[]): Ready => ({ ...start, acceptedFileEditions: files.map(([artifactId, name]) => ({
    sourceKey: '$root', blockId: artifactId, name, request: { artifactId, revision: { bodyVersion: 4 } } })) });
const live = (start: Ready): Ready => ({ ...start, liveFiles: [{ blockId: 'read', name: 'orders.csv', path: 'shop/orders.csv' }] });
const GONE = reading(live(leavingOut()), ['ads-gone', 'ads-november.csv']);

const steps = (...names: string[]) => createWorkflowDefinitionFixture({ blocks: names.map((name, index) => ({ kind: 'step', id: `step-${index}`, name,
    document: { text: `${name}.`, references: [], attachments: [] }, input: [], result: { kind: 'text' } })) });
const LONG_START = ['Collect the orders', 'Read the ad costs', 'Read the newsletter numbers', 'Compare with October', 'Find what stands out'] as const;
const LONG_END = ['Draw the charts', 'Write the summary', 'Check the figures', 'Translate it', 'Lay out the report', 'Post it in #marketing'] as const;

const SCENES = {
    own: { audience: NOBODY, result: true, privateStart: reading(live(leavingOut('Post it in #marketing')), ['ads', 'ads-november.csv'], ['shop', 'shop-november.csv']) },
    plain: { audience: NOBODY, privateStart: live(leavingOut()) },
    stepsChanged: { audience: NOBODY, result: true, changedSteps: { last: steps('Collect the numbers', 'Check the totals', 'Write the report'),
        first: steps('Collect the numbers', 'Compare the channels', 'Write the report') }, privateStart: reading(live(leavingOut('Post it in #marketing')), ['shop', 'shop-november.csv']) },
    manyStepsChanged: { audience: NOBODY, changedSteps: { last: steps(...LONG_START, 'Ask the shop about returns', ...LONG_END),
        first: steps(...LONG_START, 'Guess the returns', ...LONG_END) }, privateStart: leavingOut('Post it in #marketing') },
    kept: { audience: NOBODY, result: true, privateStart: reading(leavingOut(), ['shop', 'shop-november.csv'], ['newsletter', 'newsletter-november.csv']) },
    fileGone: { audience: NOBODY, result: true, privateStart: GONE },
    fileReplaced: { audience: NOBODY, result: true, privateStart: GONE,
        replacements: { $root: { 'ads-gone': { artifactId: 'ads-december', revision: { headerVersion: 1, bodyVersion: 4 } } } } },
    fileLeftOut: { audience: NOBODY, result: true, privateStart: GONE, replacements: { $root: { 'ads-gone': null } } },
    readerOfFile: { audience: NOBODY, result: true, privateStart: GONE, replacements: { $root: { 'ads-gone': null } },
        refusal: { kind: 'unavailable', reason: 'invalid_definition', blockId: 'compare', name: 'Compare the costs' } },
    team: { audience: TEAM, result: true, privateStart: leavingOut('Post it in #marketing', 'Update the budget sheet') },
    chats: { audience: { ...NOBODY, discussion: { discussion: { serverId: SERVER_ID, discussionId: 'numbers' }, messageId: 'monthly-report-request', throughSeq: 1 },
        sessionIds: ['delivery', 'photos'] }, changedSessionIds: ['december'], privateStart: leavingOut('Send the summary to Sam') },
    file: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'file_edition_unavailable', blockId: 'read', name: 'ads-november.csv' } },
    reference: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'unavailable_reference', blockId: 'read', name: 'Delivery prices 2026' } },
    child: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'child_workflow', blockId: 'child', name: 'Collect the numbers' } },
    reader: { audience: TEAM, privateStart: { kind: 'unavailable', reason: 'invalid_definition', blockId: 'write', name: 'Write the summary' } },
    only: { audience: TEAM, privateStart: leavingOut('Post it in #marketing'), repeatAvailable: false },
} satisfies Readonly<Record<string, Scene>>;

export type WorkflowRunReuseScene = keyof typeof SCENES;
export const isWorkflowRunReuseScene = (scene: string | undefined): scene is WorkflowRunReuseScene => scene !== undefined && scene in SCENES;

const CHOICES: readonly WorkflowRunReuseReview['choice'][] = ['repeat', 'last', 'first', 'changed'];

/** Dev-only: a finished Run used again, in its own window. No RPC is issued. */
export function WorkflowRunReuseSpecimen(props: Readonly<{ scene: WorkflowRunReuseScene; choice?: string }>) {
    const scene: Scene = SCENES[props.scene];
    const homeId = useAccountSettingsScope()?.serverId ?? SERVER_ID;
    const filesReady = useSeededFiles(homeId, scene.result === true);
    if (!useSeededClientSessions(SERVER_ID, SESSIONS) || !filesReady) return null;
    const first = CHOICES.find(choice => choice === props.choice) ?? 'private';
    return <Start key={`${props.scene}:${first}`} scene={scene} first={first} homeId={homeId} />;
}

/** The person's files as the Home answers them: the ones here are kept, any other edition is gone. */
function useSeededFiles(homeId: string, result: boolean): boolean {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        const files = result ? [...FILES, createResult(homeId)] : [...FILES];
        const seed = () => {
            const { artifacts, applyArtifacts } = storage.getState();
            if (files.some(file => !artifacts[file.id])) applyArtifacts(files);
        };
        seed();
        // The Account's own inventory answers after this and holds none of them.
        const unsubscribe = storage.subscribe(seed);
        const stop = installDemoDispatchSlots(async (actionId, _input, _context, options) => {
            if (actionId === 'artifact.access.grants.list') return { ok: true, result: SHARED_SINCE };
            const view = options?.artifactView;
            const file = files.find(row => row.id === view?.artifactId);
            if (!file) return { ok: false, errorCode: 'artifact_revision_unavailable', error: 'artifact_revision_unavailable' };
            view?.capture(file, { latest: file, savedAt: Math.min(file.updatedAt, RAN_AT) });
            return { ok: true, result: {} };
        }, async () => { throw new Error('server_unreachable'); });
        setReady(true);
        return () => {
            unsubscribe();
            stop();
            for (const file of files) storage.getState().deleteArtifact(file.id);
        };
    }, [homeId, result]);
    return ready;
}

/** Nora sent the result to Sam afterwards. */
const SHARED_SINCE = { artifactId: 'marketing-november', ownerAccountId: 'nora', access: 'owner', grants: [{ principal: { kind: 'account', accountId: 'sam' }, accessLevel: 'view',
    createdByAccountId: 'nora', createdAt: RAN_AT, display: { name: 'Sam' } }] };

/** What the first Run gave back. */
function createResult(homeId: string): DecryptedArtifact {
    const header = { kind: 'html', title: 'Marketing in November' };
    return { id: 'marketing-november', title: header.title, header, rawHeader: header, sourceServerId: homeId, access: 'owner',
        provenance: { returned: { v: 1, at: RAN_AT, by: { kind: 'workflow_run', id: RUN_ID }, bodyVersion: 1 } },
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: RAN_AT, updatedAt: RAN_AT, isDecrypted: true, storageMode: 'plain' };
}

const DEFINITION: WorkflowDefinitionV1 = createWorkflowDefinitionFixture({
    inputs: [{ name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' } }],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
});

function Start({ scene, first, homeId }: Readonly<{ scene: Scene; first: WorkflowRunReuseReview['choice']; homeId: string }>) {
    const [choice, onChangeChoice] = React.useState(first);
    const [open, setOpen] = React.useState(true);
    const [artifactReplacements, onReplaceArtifacts] = React.useState<WorkflowRunReuseReview['artifactReplacements']>(scene.replacements ?? {});
    const [values, setValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>(() => first === 'private' ? {} : ACCEPTED_INPUTS);
    const unavailable = choice === 'private' && scene.privateStart.kind === 'unavailable';
    // Any other choice for the file lets it start again.
    const refusal = scene.refusal && Object.values(artifactReplacements?.$root ?? {}).includes(null) ? scene.refusal : null;
    const close = React.useCallback(() => setOpen(false), []);
    const props = React.useMemo(() => ({
        reuseReview: { choice, onChangeChoice, repeatAvailable: scene.repeatAvailable !== false, changedSteps: scene.changedSteps ?? null, runId: RUN_ID, ranAt: RAN_AT, artifactReplacements, onReplaceArtifacts,
            fileInputNames: () => [], replacementsRefusal: refusal,
            omittedBlocks: scene.privateStart.kind === 'ready' ? scene.privateStart.omittedBlocks : [],
            acceptedInputs: ACCEPTED_INPUTS, acceptedAudience: scene.audience, changedSessionIds: () => scene.changedSessionIds ?? scene.audience.sessionIds,
            effects: scene.privateStart.kind === 'ready' ? scene.privateStart.omittedBlocks.map(block => ({ sourceKey: '$root', ...block })) : EFFECTS, privateStart: scene.privateStart },
        inputs: unavailable ? [] : DEFINITION.inputs, definition: unavailable ? undefined : DEFINITION, values, onChangeValues: setValues,
        workflowName: 'Marketing report', preview: 'What each channel brought and what it cost', machineId: 'mac', directory: '/Users/nora/shop', serverId: homeId,
        startPlacement: { target: { machineId: 'mac', directory: '/Users/nora/shop' }, machineName: 'Nora’s laptop', machineHomeDir: '/Users/nora', testID: 'where', testIDPrefix: 'where' },
        startDisabled: unavailable || refusal !== null, onRun: () => {}, onCancel: close,
    }), [artifactReplacements, choice, close, homeId, refusal, scene, unavailable, values]);
    useWorkflowRunComposerModal({ open, props, testID: 'workflow-run-again-inputs-modal', waitForStart: true });
    return <View style={styles.root} />;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
