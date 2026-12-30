import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionWorkFlow } from '@/components/sessions/work/SessionWorkFlow';
import { SessionWorkMapDetailsView } from '@/components/sessions/work/SessionWorkMapDetailsView';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { WorkSelectionProvider } from '@/components/sessions/work/workSelection';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import type { WorkPieceSource } from '@/components/sessions/work/workPieces';

import { project, screens, type Fixture } from './WorkViewsSpecimen';

type State = 'completed' | 'started' | 'unstarted' | 'ready_for_review';
/** What people wrote about a shop, in its parts (lab `agents-at-work` s=7, Issues): `+` is done, `*` is worked on, `?` came back. */
const PROBLEMS: readonly (readonly [part: string, names: readonly string[]])[] = [
    ['Basket', ['+The basket forgets pieces on a phone', '+A piece can’t be set to none', '*The total jumps after a refresh', '+Two glazes become one line', '*“Save for later” empties it', '+It opens behind the menu', '*Wrong picture beside a bowl']],
    ['Checkout', ['*A voucher in small letters is refused', '*It hangs after the bank’s page', 'One press makes two orders', '*The house number is cut off', '?Austria is missing', '*Asks for the phone number twice', '*Enter sends the order too early', 'The thank-you page stays empty']],
    ['Search', ['+“Tasse” finds no cups', '+The glaze filter forgets the price', '*Sold-out pieces come first', '*ä, ö and ü aren’t found', '*Back loses the filter', '*Search closes the keyboard']],
    ['Account', ['The mail for a new password never comes', 'Signed out every day', 'The old address comes back', 'The wish list is empty after signing in', 'The newsletter tick won’t go away', 'A name with an apostrophe is refused']],
    ['Pictures', ['They load slowly on a phone', 'Zoom shows the wrong piece', 'Vases are cut off at the top', 'A grey box instead of a picture', 'Colours look different in the dark']],
    ['Delivery', ['The tracking link leads nowhere', '*Two pieces cost delivery twice', 'It promises a Sunday', '*The parcel shop can’t be chosen', 'The gift note isn’t printed', '*Pick-up shows yesterday']],
    ['Only an answer', ['Is it safe in the dishwasher?', 'When does the moss glaze come back?', 'Do you send to Norway?', 'How do I send something back?', 'Can I order without an account?', 'Can I get an invoice?', 'Can the planter stay out in frost?', 'Can I still change my address?',
        'Do you wrap presents?', 'How heavy is the teapot?', 'Can I visit the workshop?', 'Do you sell clay?', 'Is the glaze free of lead?', 'Can I order forty mugs?', 'Where do I get the newsletter?', 'Which glaze is in the picture?'].map(name => `+${name}`)],
    ['Can be closed', ['Slow since Tuesday', 'The shop is down', 'Problems with the old tablet app', 'Please add a dark look', 'Test, please ignore', 'Take Bitcoin', 'An issue without words'].map(name => `+${name}`)],
];
const STATES: Readonly<Record<string, State>> = { '+': 'completed', '*': 'started', '?': 'ready_for_review' };
const PIECES = PROBLEMS.flatMap(([part, names]) => names.map(name => {
    const state = STATES[name[0]!];
    return { part, title: state ? name.slice(1) : name, state: state ?? 'unstarted' as const };
}));
const WAITS: Readonly<Record<string, string>> = { 'One press makes two orders': 'It hangs after the bank’s page', 'The thank-you page stays empty': 'It hangs after the bank’s page' };
const address = (title: string) => ({ ownerAccountId: 'nora', taskId: `problem-${PIECES.findIndex(piece => piece.title === title)}` });
const worked = PIECES.filter(({ state }) => state === 'started' || state === 'ready_for_review');

function problems(waits: Readonly<Record<string, string>>, parts: boolean, quiet?: string) {
    const job = project(worked.map(({ title, state }, index): Fixture => [title, index % 4 === 3 ? 'codex' : 'claude', state === 'started' ? 'running' : 'succeeded', 4 + index, state === 'started' ? 'Runs the tests' : undefined]),
        PIECES.map((piece): WorkPieceSource => ({
            ref: { kind: 'task', ...address(piece.title) }, title: piece.title, href: '/dev/work-sections', ...(parts ? { phase: { key: piece.part, title: piece.part } } : {}),
            classification: { state: piece.state, readiness: waits[piece.title] ? { ready: false, reason: 'blocker_not_terminal' } : { ready: true } },
            ...(waits[piece.title] ? { blockedBy: [address(waits[piece.title]!)] } : {}),
            ...(worked.includes(piece) ? { workerKeys: [`session:work-${worked.indexOf(piece)}`] } : {}),
        })));
    return { ...job, sessions: job.sessions.map(item => item.title === quiet ? { ...item, quietSinceMs: Date.now() - 15 * 60_000 } : item) };
}
const lead = { title: 'The 214 open issues', agentId: 'claude' };
/** The same with a job whose parts wait for each other, one where a part's piece holds up others, and one without parts. */
const JOBS = [
    problems(WAITS, true),
    problems({ ...WAITS, 'Signed out every day': 'One press makes two orders', 'It promises a Sunday': 'It hangs after the bank’s page' }, true),
    screens,
    problems(WAITS, false),
    problems(WAITS, true, 'It hangs after the bank’s page'),
];
const noop = () => {};

/** Flow of a job's pieces, one job under the other. */
export function WorkFlowSpecimen(props: Readonly<{ job?: string }>) {
    const phone = useWindowDimensions().width < 700;
    const chosen = props.job === undefined ? JOBS : JOBS.slice(Number(props.job), Number(props.job) + 1);
    return (
        <ScrollView style={styles.root} contentContainerStyle={phone ? styles.phone : styles.page}>
            {chosen.map((job, index) => <View key={index} style={styles.job}><SessionWorkFlow projection={job} lead={lead} onOpenItem={noop} /></View>)}
        </ScrollView>
    );
}

/** The whole width of one job, with somebody who gave no word for 15 minutes. */
export function WideWorkSpecimen() {
    React.useLayoutEffect(() => storage.getState().applySessions([createSessionFixture({ id: 'lead', metadata: { ...createSessionFixture().metadata!, flavor: 'claude', summary: { text: lead.title, updatedAt: 1 } } })]), []);
    const projection = JOBS[4]!;
    // Only the projection is read here.
    const sources = { sessionId: 'lead', serverId: null, projection, agentActivity: { subagents: [] } } as unknown as SessionWorkSources;
    return <View style={styles.root}><SessionWorkSourcesProvider value={sources}><WorkSelectionProvider checksAtRest rowKeys={new Set(projection.pieces.map(({ key }) => key))}>
        <SessionWorkMapDetailsView sessionId="lead" serverId={null} scopeId="lead" />
    </WorkSelectionProvider></SessionWorkSourcesProvider></View>;
}

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    page: { padding: theme.space.s24, gap: 60 },
    phone: { padding: theme.space.s16, gap: 60 },
    job: { width: '100%' },
}));
