import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionWorkBoard } from '@/components/sessions/work/SessionWorkBoard';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import type { WorkPieceOutcome } from '@/components/sessions/work/useWorkPieceVerbs';
import { WorkPieceOutcomeTray } from '@/components/sessions/work/WorkPieceOutcomeTray';
import type { WorkPiece } from '@/components/sessions/work/workPieces';
import { useWorkSelection, WorkSelectionProvider } from '@/components/sessions/work/workSelection';
import { WorkSelectionBar } from '@/components/sessions/work/WorkSelectionBar';
import { groupWorkByState } from '@/components/sessions/work/workProjection';
import { WorkStopsProvider } from '@/components/sessions/work/workStops';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { HOME_BINDING, screens, useComputerNames } from './WorkViewsSpecimen';

const noop = () => {};
const task = ({ ref }: WorkPiece) => ref.kind === 'task' ? ref : null;
/** What the Home says about each Task, as far as the bar needs it. */
const taskItems = { sessionId: 'lead', scope: HOME_BINDING.scope, items: { linkedRefs: [], complete: true, items: new Map(screens.pieces.flatMap(piece => {
    const ref = task(piece);
    return ref ? [[piece.key, { title: piece.title, task: { address: { ownerAccountId: ref.ownerAccountId, taskId: ref.taskId }, version: 4,
        ...(piece.group === 'ready_for_review' ? { state: 'ready_for_review', returnToAccept: 4 } : piece.group === 'waiting' ? { state: 'unstarted' } : { state: 'started', claim: {} }) } }] as const] : [];
})) } };
const sources = { sessionId: 'lead', serverId: HOME_BINDING.scope.serverId, projection: screens, operationBinding: HOME_BINDING, taskItems } as unknown as SessionWorkSources;
const rows = new Map([...screens.sessions, ...screens.agents].map(item => [item.key, item] as const));
const groups = groupWorkByState(screens);
const returned = screens.pieces.filter(({ group }) => group === 'ready_for_review');
const CHOICES = {
    failed: screens.pieces.filter(({ group }) => group === 'failed'),
    returned: returned.slice(0, 4),
    mixed: [...returned.slice(0, 3), ...screens.pieces.filter(({ group }) => group === 'waiting').slice(0, 2)],
};
const leftOut: WorkPieceOutcome = { verb: 'leave', left: new Map(), rows: CHOICES.failed.map(({ key, title }) => ({ key, title, status: 'ok', word: t('stepIn.pieces.left') })) };
const outcome: WorkPieceOutcome = { verb: 'accept', rows: CHOICES.returned.map(({ key, title }, index) => index === 0
    ? { key, title, status: 'failed', word: t('stepIn.pieces.notAccepted'), why: t('stepIn.pieces.changed') } : { key, title, status: 'ok', word: t('stepIn.pieces.accepted') }) };

/** The lead's chat on a computer that answers, so that a new agent has a place to start. */
function useLead(): void {
    React.useLayoutEffect(() => {
        const { serverId } = HOME_BINDING.scope;
        const mac = createMachineFixture({ id: 'specimen-laptop', active: true, activeAt: Date.now(), metadata: createMachineMetadataFixture({ host: 'specimen-laptop', displayName: 'Nora’s laptop', platform: 'darwin' }) });
        storage.getState().applyMachines([mac], false, { sourceServerId: serverId });
        const lead = createSessionFixture({ id: 'lead', serverId, metadata: { machineId: 'specimen-laptop', path: '/Users/nora/shop', host: 'specimen-laptop' } });
        storage.setState(state => ({ sessions: { ...state.sessions, lead } }));
    }, []);
}

function Choose({ pieces }: Readonly<{ pieces: readonly WorkPiece[] }>) {
    const { select } = useWorkSelection();
    React.useEffect(() => { select(pieces.map(({ key }) => key)); }, [pieces, select]);
    return null;
}

/** Dev-only: several chosen pieces of a job, what can be done with them, and what came of it (lab s=7, `chosen` and `each`). */
export function WorkPieceVerbsSpecimen({ choice }: Readonly<{ choice?: string }>) {
    const phone = useWindowDimensions().width < 700;
    useComputerNames();
    useLead();
    const pieces = CHOICES[choice as keyof typeof CHOICES] as readonly WorkPiece[] | undefined;
    return (
        <SessionWorkSourcesProvider value={sources}><WorkSelectionProvider checksAtRest rowKeys={new Set(screens.pieces.map(({ key }) => key))}>
            <WorkStopsProvider sessionId="lead" binding={HOME_BINDING} rows={rows}>
                <View style={styles.root}>
                    <ScrollView style={styles.page} contentContainerStyle={styles.content}><SessionWorkBoard projection={screens} layout={phone ? 'tabs' : 'columns'} onOpenItem={noop} /></ScrollView>
                    {pieces ? <><Choose pieces={pieces} /><WorkSelectionBar groups={groups} pieces={screens.pieces} /></>
                        : <WorkPieceOutcomeTray outcome={choice === 'left' ? leftOut : outcome} busy={false} onRetry={noop} onUndo={noop} onClose={noop} />}
                </View>
            </WorkStopsProvider>
        </WorkSelectionProvider></SessionWorkSourcesProvider>
    );
}

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    page: { flex: 1 },
    content: { padding: theme.space.s16 },
}));
