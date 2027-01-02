import * as React from 'react';
import { View } from 'react-native';
import { HAPPIER_STATE_LINE_METRICS, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { FillTryItBigView, useTryItBigView } from '@/components/reviews/tryIt/ReviewTryItBigView';
import { CONTROLS_HEIGHT, nudgeTryIt, ReviewTryItPlayer, ReviewTryItTurnedPlayer, useRecordingMedia, type TryItMeasured } from '@/components/reviews/tryIt/ReviewTryItPlayer';
import { readTryItDuration, readTryItIdle } from '@/components/reviews/tryIt/tryItReport';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { Text } from '@/components/ui/text/Text';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { WorkflowTestFilmReading } from './useWorkflowTestFilm';
import { workflowRunStyles as runStyles } from './workflowRunStyles';
import { describeMissingWorkflowTestFilm, type WorkflowTestFilm } from './workflowTestFilm';

/** The film the Run page holds for its open step. */
export type WorkflowTestFilmInput = Readonly<{
    reading: WorkflowTestFilmReading;
    lifetime: ServerAccountScopeLifetime;
    /** Reads a file this Run kept. Asked only once the player is on screen. */
    readFile: (reference: BinaryBlobReferenceV1, signal: AbortSignal) => Promise<Uint8Array>;
    /** The address of the app the test ran against, when the Run names one. */
    address: string | null;
    isActive: boolean;
}>;
type Props = WorkflowTestFilmInput & Readonly<{
    runId: string;
    /** The step the film stands at. */
    title: string;
    testIDPrefix: string;
}>;

/** What there is to watch of an open test: its film in the player a Review report uses, or one quiet line. */
export const WorkflowTestFilmSection = React.memo(function WorkflowTestFilmSection(props: Props) {
    const { film } = props.reading;
    if (film.status === 'kept') return <KeptTestFilmSection {...props} film={film} />;
    const missing = describeMissingWorkflowTestFilm(film);
    return missing === null ? null : <Text testID={`${props.testIDPrefix}-film-missing`} style={[runStyles.provenance, styles.inset]}>{t(missing)}</Text>;
});

type KeptFilm = Extract<WorkflowTestFilm, { status: 'kept' }>;

function KeptTestFilmSection(props: Props & Readonly<{ film: KeptFilm }>) {
    const phone = useDeviceType() === 'phone';
    return <View style={styles.section} testID={`${props.testIDPrefix}-film`}>
        <Text accessibilityRole="header" style={[runStyles.sectionTitle, styles.inset]}>{t('workflowSuites.recording.title')}</Text>
        <View style={phone ? null : styles.inset}><KeptTestFilm key={props.film.download.blobId} {...props} /></View>
    </View>;
}

/** A kept film in the player, with its big view. */
export function KeptTestFilm(props: Omit<Props, 'testIDPrefix'> & Readonly<{
    film: KeptFilm;
    /** The player stands inside a card of its owner's. */
    inCard?: boolean;
    /** The width of the browser it was filmed in, where the Run names one. */
    browserWidth?: string | null;
}>): React.ReactElement {
    const { film, lifetime, readFile, reading, runId } = props;
    const { parts, playback } = reading;
    const { download } = film;
    const source = React.useMemo((): FilePreviewSource => ({
        kind: 'resource', id: JSON.stringify(['workflow-run-film', lifetime.scope.serverId, lifetime.scope.accountId, runId, download.blobId]),
        name: download.blobId, lifetime, readBytes: (signal) => readFile(download, signal),
    }), [download, lifetime, readFile, runId]);
    const media = useRecordingMedia(source, { cacheKey: download.sha256, mimeType: download.mime, sizeBytes: download.sizeBytes }, props.isActive);
    const [measured, setMeasured] = React.useState<TryItMeasured | null>(null);
    const recording = React.useMemo(() => ({ chapters: film.chapters, ...(measured === null ? {} : { durationMs: Math.round(measured.durationMs) }) }), [film.chapters, measured]);
    // The film names no window size; its own picture is the window.
    const target = React.useMemo(() => ({ targetId: 'test', kind: 'browser' as const, label: joinHappierFacts(t('reviewWalkthrough.detail.tryIt.browser'), props.browserWidth ?? undefined),
        ...(measured?.size ? { viewport: measured.size } : {}) }), [measured, props.browserWidth]);
    const idle = React.useMemo(() => readTryItIdle(recording), [recording]);
    React.useEffect(() => playback.setIdle(idle), [idle, playback]);
    const insets = useChromeSafeAreaInsets();
    // Only the controls stand under this picture; it gets the rest of the window.
    const big = useTryItBigView({ title: props.title, playback, underPictureHeight: insets.top + CONTROLS_HEIGHT + CARD_EDGES_HEIGHT });
    const phone = useDeviceType() === 'phone';
    const durationMs = readTryItDuration(recording);
    useKeyboardShortcutHandlers(props.isActive && big.state !== 'closed' ? {
        'media.playPause': playback.toggle,
        'media.previous': () => nudgeTryIt(playback, durationMs, -1),
        'media.next': () => nudgeTryIt(playback, durationMs, 1),
    } : NO_KEYS);
    const player = (view: 'page' | 'big') => <ReviewTryItPlayer recording={recording} target={target} address={props.address} title={props.title} media={media} playback={playback} parts={parts} idle={idle}
            isActive={props.isActive} endedAtMs={null} narrow={phone} onMeasured={setMeasured}
            {...(view === 'page' ? { leads: big.state !== 'open', screenRef: big.from, onExpand: big.open }
                : { leads: big.state === 'open', screenRef: big.to, maxStageHeight: big.maxStageHeight })} />;
    const card = (view: 'page' | 'big') => <SurfaceCard padding="none" tone="surface" style={styles.card}>{player(view)}</SurfaceCard>;
    return <>
        {props.inCard ? player('page') : card('page')}
        {big.state === 'closed' ? null : <FillTryItBigView slot={big.slot}>
            {phone ? <ReviewTryItTurnedPlayer recording={recording} viewport={target.viewport} media={media} playback={playback} parts={parts} isActive={props.isActive}
                leads={big.state === 'open'} title={props.title} caption={props.title} screenRef={big.to} onClose={big.close} /> : card('big')}
        </FillTryItBigView>}
    </>;
}

/** The card's own edge above and below. */
const CARD_EDGES_HEIGHT = 2;
const NO_KEYS = Object.freeze({});

const styles = StyleSheet.create((theme) => ({
    section: { gap: theme.space.s8 },
    /** The column of the failure's own words above. A phone gives the film its whole width. */
    inset: { marginHorizontal: HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx },
    card: { width: 'auto', overflow: 'hidden' },
}));
