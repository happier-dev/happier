import * as React from 'react';
import { View } from 'react-native';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { ArtifactPassageSelection } from '@/components/artifacts/ArtifactPassageSelection';
import { useDocumentReviewParts } from '@/components/artifacts/review/DocumentReviewSteps';
import { ArtifactActions } from '@/components/artifacts/ArtifactView';
import { presentArtifactActionFailure } from '@/components/artifacts/artifactActionFailure';
import { ResultAccepted } from '@/components/results/ResultChecks';
import { ArtifactVersionChoice } from '@/components/artifacts/ArtifactVersionChoice';
import { ReviewFindingRow } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import type { DocumentReview } from '@/components/artifacts/review/useDocumentReview';
import { useDocumentReviewMargin } from '@/components/artifacts/review/useDocumentReviewMargin';
import type { ReviewedEdition } from '@/components/reviews/edition/ReviewedEditionLine';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { useDeviceType } from '@/utils/platform/responsive';

/** Dev-only: a saved Document that Claude read, drawn by its real mark, margin and finding cards from fixture findings. */
const DOCUMENT_ID = 'dev-document-letter';
const CHANGED = 'We will move everything over for you soon.';
const REWRITTEN = 'We move your bookings and your guest list on the night of 14 March.';
const KEPT = 'Your old login keeps working until the end of the month.';
const GONE = 'If anything goes wrong, just write to us.';

const READ = [
    'Dear hosts,',
    'on Monday 15 March the booking page gets a new home. You will find the same calendar, the same prices and the same guests, in a page that opens faster on a phone.',
    '## What happens to your bookings',
    `Nothing you entered is lost. ${CHANGED} You don’t have to export or copy anything.`,
    '## Signing in',
    `${KEPT} After that you sign in with your email address and a code we send you.`,
    '## What you can do before',
    'Check that the phone number in your profile is still right. Guests see it on their confirmation, and we use it if a booking needs a quick answer.',
    `${GONE}`,
    'With best wishes,\nthe Harbour House team',
].join('\n\n');
const NEWEST = READ.replace(CHANGED, REWRITTEN).replace(`${GONE}\n\n`, '');

const READ_REVISION = { headerVersion: 1, bodyVersion: 2 };
const NEWEST_REVISION = { headerVersion: 1, bodyVersion: 3 };

function finding(id: string, quote: string | null, title: string, summary: string, severity: 'high' | 'medium' | 'low'): ReviewCommentV1 {
    const start = quote === null ? -1 : READ.indexOf(quote);
    return buildReviewCommentFixture({
        id, reviewId: 'dev-document-review', roundOrdinal: 1, engineId: 'claude',
        anchor: quote === null ? { kind: 'finding', runId: 'dev-run', findingId: id } : { kind: 'doc_passage', passage: captureDocPassageV1({ ref: { kind: 'doc', artifactId: DOCUMENT_ID, serverId: 'dev' },
            revision: READ_REVISION, source: READ, range: { start, end: start + quote.length } }) },
        finding: { id, title, summary, severity, category: 'docs' },
    });
}

const FINDINGS = [
    finding('when', CHANGED, 'Say when, and what is moved.', 'A host with guests arriving that weekend needs the night it happens and what is included.', 'high'),
    finding('login', KEPT, 'The end of which month?', 'The letter goes out in February and the move is in March, so this can be read as either.', 'medium'),
    finding('contact', GONE, 'No address to write to.', 'Give an address and say how fast somebody answers.', 'low'),
    finding('order', null, 'What hosts have to do comes last.', 'Most of them have nothing to do. Say that first.', 'low'),
];
const CLAUDE = { name: 'Claude', agentId: 'claude' };
/** Another Review of the same version, started before the one that already ended. */
const STILL_READING: DocumentReview['alsoReading'][number] = { reviewId: 'dev-second-review', roundOrdinal: 1,
    edition: { version: 2, state: 'running', at: Date.now() - 600_000, readers: [{ name: 'Codex', agentId: 'codex' }], findings: null, open: null } };

export const DOCUMENT_REVIEW_SCENES = ['unread', 'read', 'left', 'running', 'twoReviews', 'failed', 'partial', 'ask', 'asked', 'newer', 'again', 'earlier', 'opened', 'openedNewer', 'finding',
    'accepted', 'acceptedByWorkflow', 'acceptedEarlier', 'acceptedViewOnly', 'acceptRefused'] as const;
export type DocumentReviewScene = typeof DOCUMENT_REVIEW_SCENES[number];

export function DocumentReviewSpecimen(props: Readonly<{ scene: DocumentReviewScene }>) {
    return props.scene === 'finding' ? <ReviewFindingsScene /> : <DocumentScene scene={props.scene} />;
}

/** The Review page's findings about a Document, the first one opened. */
function ReviewFindingsScene() {
    const [opened, setOpened] = React.useState<string | null>('when');
    return <ItemList testID="document-review-specimen"><ItemGroup><BareSectionContent>{FINDINGS.map((comment, index) => <ReviewFindingRow key={comment.id}
        rowId={comment.id} finding={comment.finding!} excerptOf={comment} attribution={null} reviewers={[]} original={null} density="page" divided={index > 0}
        decision="undecided" decisionDisabled={false} decisionNote={null} onDecide={noop} followUp={null} threadEntries={[]} pendingQuestion={null}
        expanded={opened === comment.id} onToggleExpanded={id => setOpened(current => current === id ? null : id)} askContext={null} onAsk={async () => false} />)}</BareSectionContent></ItemGroup></ItemList>;
}

function DocumentScene(props: Readonly<{ scene: Exclude<DocumentReviewScene, 'finding'> }>) {
    const { scene } = props;
    const accepting = scene === 'accepted' || scene === 'acceptedByWorkflow' || scene === 'acceptedEarlier' || scene === 'acceptedViewOnly' || scene === 'acceptRefused';
    // The same letter opened as a result: in a side pane, or on a phone its own page. An earlier version always is.
    const opened = scene === 'opened' || scene === 'openedNewer' || scene === 'earlier' || accepting;
    const phone = useDeviceType() === 'phone';
    const shown = scene === 'openedNewer' || scene === 'newer' || scene === 'running' || scene === 'again' || scene === 'asked' || accepting && scene !== 'acceptedEarlier' ? NEWEST_REVISION : READ_REVISION;
    const earlier = scene === 'earlier' || scene === 'acceptedEarlier';
    const source = shown === NEWEST_REVISION ? NEWEST : READ;
    const version = shown.bodyVersion;
    const readVersion = scene === 'running' || scene === 'again' ? 3 : 2;
    const shownRead = readVersion === version && scene !== 'running';
    const found = scene === 'unread' || scene === 'failed' ? NOTHING : scene === 'partial' ? FINDINGS.slice(0, 1) : FINDINGS;
    const [pending, setPending] = React.useState<Readonly<Record<string, ReviewTriageStatus>>>(scene === 'left' || earlier || scene === 'again' ? { login: 'reject' } : {});
    const [written, setWritten] = React.useState('');
    const findings = React.useMemo(() => found.length === 0 ? null : {
        comments: found, versionOf: () => READ_REVISION.bodyVersion, reported: new Set(version === READ_REVISION.bodyVersion ? found.map(({ id }) => id) : []), readerOf: () => CLAUDE, pending, shownRead,
        onLeave: earlier ? null : (comment: ReviewCommentV1) => setPending(current => ({ ...current, [comment.id]: 'reject' })),
        onUndo: earlier ? null : (comment: ReviewCommentV1) => () => setPending(({ [comment.id]: _undone, ...rest }) => rest),
    }, [earlier, found, pending, shownRead, version]);
    const margin = useDocumentReviewMargin({
        threads: undefined, findings, source, revision: shown, onOpenVersion: noop,
    });
    const open = shown === READ_REVISION ? found.filter(({ id }) => pending[id] !== 'reject') : NOTHING;
    const edition: ReviewedEdition | null = scene === 'unread' ? null : {
        version: readVersion, readers: [CLAUDE], at: Date.now() - (scene === 'again' ? 60_000 : 7_200_000),
        state: scene === 'running' ? 'running' : scene === 'failed' ? 'failed' : scene === 'partial' ? 'partial' : 'completed',
        findings: scene === 'again' ? 0 : found.length, open: open.length,
    };
    const session = { sessionId: 'dev-session', serverId: 'dev', name: 'Move to the new booking page' };
    const { end, bar, steps } = useDocumentReviewParts({
        artifact: { id: DOCUMENT_ID, title: 'Letter to the hosts', header: { kind: 'markdown', title: 'Letter to the hosts' }, bodyVersion: version } as DecryptedArtifact,
        review: { settling: false, unsure: false, failure: null, retry: async () => {}, reviewId: edition ? 'dev-document-review' : null, roundOrdinal: 1, edition, alsoReading: scene === 'twoReviews' ? [STILL_READING] : [], findings: null, wanted: open, running: null,
            newRound: { available: true, open: async () => {}, starting: false, startFailure: null, startResult: null, approval: { approvalPending: false, approvalId: null } } } as unknown as DocumentReview,
        change: { asking: scene === 'ask' ? { edition: { artifactId: DOCUMENT_ID, version, lifetime: null }, request: { session, signal: new AbortController().signal, send: async () => {}, held: () => false }, text: written, failure: null, sending: false, settle: noop } : null,
            preparing: null, asked: scene === 'asked' ? session : null, start: async () => {}, send: async () => {}, write: setWritten },
        scope: null, lifetime: null, canStart: true, canChange: true, column: opened ? null : 'reading', earlier,
    });
    const actions = opened ? <><ResultAccepted acceptance={ACCEPTED[scene]} bodyVersion={version} actionsFollow={!phone} /><ArtifactActions artifact={{ ...LETTER, bodyVersion: version }} earlier={earlier ? { latest: { ...LETTER, bodyVersion: 3 }, bodyVersion: 2, onViewLatest: noop } : null}
        presentation="result" pinned={phone ? 'page' : undefined} review={steps} askForChange={null} operations={scene === 'acceptedViewOnly' ? LOOKING : OPERATIONS}
        onAccept={earlier || ACCEPTED[scene] ? null : refuse} collaboration={null}
        threadMenuOpen={false} onThreadMenuOpenChange={noop} bodyActions={null} /></> : null;
    return (
        <View style={opened && !phone ? { flex: 1, maxWidth: 520 } : { flex: 1 }}>
            <ItemList testID="document-review-specimen" pageColumn="reading">
                <PageHeader title="Letter to the hosts" alwaysShowTitle actionsLayout="inline" navigationTrailing={<ArtifactVersionChoice artifactId={DOCUMENT_ID} bodyVersion={version} latestVersion={3} onChoose={noop} />}
                    meta={[
                        { key: 'kind', text: t('artifacts.browser.kindOne.document'), icon: 'file-text' },
                        { key: 'edited', text: t('artifacts.browser.facts.edited', { age: version === 3 ? '4m ago' : '2h ago' }) },
                        { key: 'audience', text: t('artifacts.browser.facts.onlyYou'), icon: 'lock' },
                    ]} />
                <ItemGroup surface="none">
                    <BareSectionContent>
                        <ArtifactPassageSelection artifactId={DOCUMENT_ID} markdown={source} revision={shown} margin={margin} />
                        {phone ? null : actions}
                        {end}
                    </BareSectionContent>
                </ItemGroup>
            </ItemList>
            {opened ? phone ? actions : null : bar}
        </View>
    );
}

const noop = () => {};
const TWO_HOURS_AGO = Date.now() - 7_200_000;
const ACCEPTED: Readonly<Partial<Record<DocumentReviewScene, ArtifactRevisionAcceptanceV1>>> = {
    accepted: { acceptedAt: TWO_HOURS_AGO, acceptedBy: { bodyVersion: 3, displayName: null } },
    acceptedByWorkflow: { acceptedAt: TWO_HOURS_AGO, actor: { kind: 'workflowRun' } },
    acceptedEarlier: { acceptedAt: TWO_HOURS_AGO, acceptedBy: { bodyVersion: 2, displayName: 'Nora' } },
    acceptedViewOnly: { acceptedAt: TWO_HOURS_AGO, acceptedBy: { bodyVersion: 3, displayName: 'Nora' } },
};
/** What the Home answers once the right to change this Document is gone. */
const refuse = () => alertActionFailure(presentArtifactActionFailure({ code: 'artifact_access_forbidden' }, t('common.requestFailed')));
const LETTER = { id: DOCUMENT_ID, title: 'Letter to the hosts', isDecrypted: true, header: { kind: 'markdown', title: 'Letter to the hosts' }, body: READ, headerVersion: 1, bodyVersion: 2,
    seq: 1, createdAt: 1, updatedAt: 1 } as unknown as DecryptedArtifact;
const OPERATIONS = { canEdit: true, canManage: true, canShare: true, accepting: false, deleting: false, remove: async () => {}, history: noop, share: noop } as unknown as React.ComponentProps<typeof ArtifactActions>['operations'];
const LOOKING = { ...OPERATIONS, canEdit: false, canManage: false, canShare: false };
const NOTHING: readonly ReviewCommentV1[] = [];
