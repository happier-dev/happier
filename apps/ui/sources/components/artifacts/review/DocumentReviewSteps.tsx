import * as React from 'react';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ReviewReadFailure } from '@/components/reviews/ReviewReadFailure';
import { ReviewRoundStop } from '@/components/reviews/detail/ReviewDetailHost';
import { ReviewedEditionLine, type ReviewedEditionAction } from '@/components/reviews/edition/ReviewedEditionLine';
import { detachedDocumentReviewStartSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import type { PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import type { PageColumn } from '@/components/ui/layout/contentWidthMode';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { reviewViewRoute } from '../artifactViewRoute';
import { readArtifactEditionSessionId } from '../artifactBrowserModel';
import { presentDocumentReviewCorrection, type DocumentCorrectionRequest } from '../presentDocumentReviewCorrection';
import type { DocumentReview } from './useDocumentReview';

/** The findings as one message: each by its own sentence, one about the whole Document by itself. */
export function documentChangeRequestText(title: string, wanted: readonly ReviewCommentV1[]): string {
    if (wanted.length === 0) return '';
    return [t('documentReview.askMessage', { count: wanted.length, title }), ...wanted.map(({ anchor, finding }) =>
        `${anchor.kind === 'doc_passage' ? `“${anchor.passage.quote}”\n` : ''}${finding?.title ?? ''}`)].join('\n\n');
}

/** What the person writes when a version should be different, where it goes, and why it didn't get there. */
type CorrectionEdition = Readonly<{ artifactId: string | undefined; version: number | undefined; lifetime: ServerAccountScopeLifetime | null }>;

type Asking = Readonly<{ edition: CorrectionEdition; request: DocumentCorrectionRequest; text: string; failure: string | null; sending: boolean; settle: (sent: boolean) => void }>;

/** Asks the Session a version came from for a change, once: the findings as they stand, or in the person's own words. */
export function useDocumentChangeRequest(input: Readonly<{ artifact: DecryptedArtifact | null; lifetime: ServerAccountScopeLifetime | null;
    execute: ReturnType<typeof useMountedActionExecution>['execute'] }>) {
    const { artifact, lifetime, execute } = input;
    const edition = React.useMemo((): CorrectionEdition => ({
        artifactId: artifact?.id, version: artifact?.bodyVersion, lifetime,
    }), [artifact?.id, artifact?.bodyVersion, lifetime]);
    const [requestState, setAsking] = React.useState<Asking | null>(null);
    const asking = requestState?.edition === edition ? requestState : null;
    const [preparing, setPreparing] = React.useState<'fix' | 'ask' | null>(null);
    const [asked, setAsked] = React.useState<Readonly<{ edition: CorrectionEdition; session: NonNullable<DocumentCorrectionRequest['session']> }> | null>(null);
    const running = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => running.current?.abort(), [edition]);
    const start = async (kind: 'fix' | 'ask', text: string, review?: Parameters<typeof presentDocumentReviewCorrection>[0]['review']) => {
        const version = artifact?.bodyVersion;
        if (!artifact || !lifetime || version === undefined || running.current) return;
        const controller = new AbortController();
        running.current = controller;
        setPreparing(kind);
        try {
            const result = await presentDocumentReviewCorrection({ artifact, lifetime, execute, review, signal: controller.signal, present: async (request) => {
                let failure: string | null = null;
                // The findings go as they are; only when they didn't get there the message opens, to send again or change.
                if (kind === 'fix') {
                    try { await request.send(text); return true; }
                    catch (error) { if (request.signal.aborted) return false; failure = resolveActionExecutionErrorMessage(error, t('common.error')); }
                }
                return new Promise<boolean>((resolve) => {
                    const settle = (sent: boolean) => {
                        request.signal.removeEventListener('abort', leave);
                        setAsking(current => current?.request === request ? null : current);
                        resolve(sent);
                    };
                    const leave = () => settle(false);
                    if (request.signal.aborted) return resolve(false);
                    request.signal.addEventListener('abort', leave, { once: true });
                    setAsking({ edition, request, text, failure, sending: false, settle });
                });
            } });
            if (result?.session && !controller.signal.aborted) setAsked({ edition, session: result.session });
        } finally {
            running.current = null;
            setPreparing(null);
        }
    };
    const send = async () => {
        if (!asking) return;
        setAsking({ ...asking, sending: true, failure: null });
        try {
            await asking.request.send(asking.text.trim());
            asking.settle(true);
        } catch (error) {
            setAsking(current => current?.request === asking.request
                ? { ...current, sending: false, failure: resolveActionExecutionErrorMessage(error, t('common.error')) } : current);
        }
    };
    return { asking, preparing, asked: asked?.edition === edition ? asked.session : null, start, send,
        write: (text: string) => setAsking(current => current && { ...current, text }) };
}

/**
 * What stands around a saved Document's text (agents-at-work lab, story 6): under it, who read this version and the one
 * step that is left; at the page's foot, what the person asks for. An earlier version asks for nothing.
 */
export function useDocumentReviewSteps(input: Omit<Parameters<typeof useDocumentReviewParts>[0], 'change' | 'approval'>) {
    const execution = useMountedActionExecution(input.lifetime?.scope);
    const change = useDocumentChangeRequest({ artifact: (input.earlier && !input.review.owningTask) || !input.canChange ? null : input.artifact, lifetime: input.lifetime, execute: execution.execute });
    return useDocumentReviewParts({ ...input, change, approval: execution.approval });
}

/** The two steps for a place that already holds a Document's other operations. */
export type DocumentReviewSteps = Readonly<{ ask: React.ReactNode; /** What `ask` does, for a place that lists it. */ onAsk: () => void; fix: React.ReactNode | null;
    /** A reader is still in this version. */ reading: boolean }>;

/** The same parts around a request that is already under way. */
export function useDocumentReviewParts(input: Readonly<{
    change: ReturnType<typeof useDocumentChangeRequest>;
    /** What was asked for waits for an approval first. */
    approval?: ReturnType<typeof useMountedActionExecution>['approval'];
    review: DocumentReview;
    /** The text on screen; `null` for anything that isn't a text Document. */
    artifact: DecryptedArtifact | null;
    scope: ServerAccountScope | null;
    lifetime: ServerAccountScopeLifetime | null;
    /** The start sheet belongs to the Home the app is on. */
    canStart: boolean;
    owningTask?: TaskResourceAddressV1;
    canChange: boolean;
    earlier: boolean;
    /** The page's column; a pane keeps its own. */
    column: PageColumn | null;
    /** The page lists `have` in its menu, so its line stands only for a review there is. */
    startInMenu?: boolean;
}>): Readonly<{ end: React.ReactNode; bar: React.ReactNode; steps: DocumentReviewSteps | null; /** Has the shown version reviewed, while that can be asked for. */ have: ReviewedEditionAction | null; /** One request is under way: `bar` holds it. */ asking: boolean }> {
    const { review, artifact, scope, earlier, change } = input;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const router = useRouter();
    const openStart = useOpenExecutionRunLauncherDraft();
    const [stop, setStop] = React.useState<PageHeaderPrimaryAction | null>(null);
    const version = artifact?.bodyVersion;
    if (!artifact || version === undefined) return { end: null, bar: null, steps: null, have: null, asking: false };

    const { edition, reviewId, roundOrdinal, newRound, wanted } = review;
    const serverId = scope?.serverId;
    const sameTask = input.owningTask === undefined || (input.owningTask.taskId === review.owningTask?.taskId
        && input.owningTask.ownerAccountId === review.owningTask?.ownerAccountId);
    const continueReview = sameTask && newRound.available;
    const have = () => {
        // The same readers go on inside their Review when there is one; else the person chooses who reads.
        if (continueReview) fireAndForget(newRound.open(), { tag: 'documentReview.newRound' });
        else if (scope) fireAndForget(openStart(detachedDocumentReviewStartSeed(scope, { kind: 'document', artifactId: artifact.id, bodyVersion: version }, input.owningTask)), { tag: 'documentReview.start' });
    };
    const brokeOff = edition?.state === 'failed' || edition?.state === 'cancelled';
    const unread = edition === null || edition.version !== version || brokeOff;
    const startable: ReviewedEditionAction | null = (!sameTask || (edition?.state !== 'running' && unread)) && (input.owningTask !== undefined || (!earlier && input.canChange))
        && !review.failure && !review.addressedUnreadable && !(edition === null && review.settling) && (continueReview || input.canStart)
        ? { label: t('documentReview.have'), testID: 'document-review:have', busy: newRound.starting, onPress: have } : null;
    const action: ReviewedEditionAction | null = edition?.state === 'running'
        ? stop && { label: stop.title, testID: 'document-review:stop', quiet: true, disabled: stop.disabled, onPress: () => { void stop.onPress(); } }
        : input.startInMenu ? null : startable;
    const offered = edition !== null || action !== null;
    const { asking } = change;
    const end = (
        <View style={styles.end}>
            {review.failure ? <ReviewReadFailure testID="document-review:failed" size="line" failure={review.failure} onRetry={review.retry} serverId={serverId} />
                : review.addressedUnreadable ? <SurfaceStateCard testID="document-review:unavailable" size="line" kind="warning"
                    title={t('runs.runDetails.savedReviewUnavailable')} accessibilitySemantics="status" />
                : offered ? <ReviewedEditionLine testID="document-review" edition={edition} unsure={review.unsure} shownVersion={version} action={action}
                    onOpen={edition && reviewId ? () => router.push(reviewViewRoute(reviewId, { serverId, roundOrdinal }) as never) : undefined} /> : null}
            {review.alsoReading.map(other => <ReviewedEditionLine key={other.reviewId} testID={`document-review:running:${other.reviewId}`} edition={other.edition} shownVersion={version}
                onOpen={() => router.push(reviewViewRoute(other.reviewId, { serverId, roundOrdinal: other.roundOrdinal }) as never)} />)}
            {review.running && input.lifetime ? <ReviewRoundStop {...review.running} lifetime={input.lifetime} title={t('common.stop')} onAction={setStop} /> : null}
            {newRound.startFailure ? <Text testID="document-review:not-started" variant="label" style={{ color: theme.colors.state.danger.foreground }}>{newRound.startFailure.message}</Text> : null}
            {[input.approval, newRound.approval].map((approval, index) => approval?.approvalPending && approval.approvalId && serverId
                ? <ActionApprovalPendingNotice key={index} testID="document-review:approval" message={t('approvals.title')}
                    onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(approval.approvalId!)}?serverId=${encodeURIComponent(serverId)}` as never)} /> : null)}
            {newRound.startResult}
            {asking ? <View style={styles.ask}>
                <FieldTextInput testID="document-ask:message" multiline minLines={2} growWithText autoFocus autoCapitalize="sentences" value={asking.text} onChangeText={change.write}
                    editable={!asking.sending && !asking.request.held()} accessibilityLabel={t('documentReview.askPlaceholder')} placeholder={t('documentReview.askPlaceholder')} />
                <View testID="document-ask:to" style={styles.to}>
                    <Icon name={asking.request.session ? 'chat-circle' : 'plus'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <Text variant="label" numberOfLines={1} style={styles.quiet}>
                        {asking.request.session ? t('documentReview.askTo', { session: asking.request.session.name }) : t('documentReview.askNew')}
                    </Text>
                </View>
                {asking.failure ? <Text testID="document-ask:failure" variant="label" accessibilityLiveRegion="polite" style={{ color: theme.colors.state.danger.foreground }}>{asking.failure}</Text> : null}
            </View> : null}
        </View>
    );

    // Two steps stand under each other on a phone, the likely one on top; a single one keeps its own width.
    const stacked = phone && wanted.length > 0;
    const full = stacked ? styles.full : null;
    const offersSteps = edition !== null || readArtifactEditionSessionId(artifact) !== undefined;
    const onAsk = () => { void change.start('ask', ''); };
    const ask = <RoundButton testID="document-review:ask" display="secondary" title={t('sessionWork.allResults.askForChange')} loading={change.preparing === 'ask'} disabled={change.preparing !== null}
        style={full} onPress={onAsk} />;
    const fix = wanted.length > 0 ? <RoundButton testID="document-review:fix" title={t('documentReview.fix', { count: wanted.length })} loading={change.preparing === 'fix'} disabled={change.preparing !== null}
        style={full} onPress={() => { void change.start('fix', documentChangeRequestText(artifact.title || t('artifacts.untitled'), wanted),
            review.owningTask && reviewId && roundOrdinal ? { reviewId, roundOrdinal, commentIds: wanted.map(comment => comment.id) } : undefined); }} /> : null;
    const foot = (earlier && !review.owningTask) || !input.canChange ? null : asking ? <>
        <View style={styles.grow} />
        <RoundButton testID="document-ask:cancel" display="inverted" title={t('common.cancel')} disabled={asking.sending} onPress={() => asking.settle(false)} />
        <RoundButton testID="document-ask:send" title={asking.failure ? t('common.retry') : t('documentReview.askSend')} loading={asking.sending}
            disabled={asking.sending || asking.text.trim().length === 0} onPress={() => { void change.send(); }} />
    </> : change.asked ? <>
        <Text testID="document-ask:sent" variant="label" style={[styles.quiet, styles.grow]}>{t('documentReview.asked', { session: change.asked.name })}</Text>
        <RoundButton testID="document-ask:session" display="secondary" title={t('runs.openSession')}
            onPress={() => router.push(buildScopedSessionRouteHref({ sessionId: change.asked!.sessionId, serverId: change.asked!.serverId }) as never)} />
    </> : offersSteps ? <View style={[styles.steps, stacked ? styles.stacked : null]}>{earlier ? null : ask}{fix}</View> : null;
    if (!foot) return { end, bar: null, steps: null, have: startable, asking: false };
    const row = <RoundButtonSizeScope size={phone ? 'large' : 'normal'} presentation="uniform"><View style={styles.foot}>{foot}</View></RoundButtonSizeScope>;
    const requested = asking !== null || change.asked !== null;
    return { end, have: startable, asking: requested, steps: requested ? null : { ask, onAsk, fix, reading: (edition?.state === 'running' && edition.version === version) || review.alsoReading.length > 0 }, bar: input.column
        ? <PagePinnedBar testID="document-review:foot" style={styles.barEdge}>
            <PageFrame column={input.column} content="column" style={styles.barColumn}>{row}</PageFrame>
        </PagePinnedBar>
        : <PagePinnedBar testID="document-review:foot" appearance="embedded" style={styles.paneBar}>{row}</PagePinnedBar> };
}

const styles = StyleSheet.create((theme) => ({
    end: { gap: theme.space.s12, marginTop: theme.space.s24 },
    ask: { gap: theme.space.s8 },
    to: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary, minWidth: 0, flexShrink: 1 },
    grow: { flex: 1 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    steps: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    // The step most people take stands on top, in reach of the thumb and as wide as the screen (lab 390).
    stacked: { flexDirection: 'column-reverse', alignItems: 'stretch' },
    full: { alignSelf: 'stretch' },
    barEdge: { paddingHorizontal: 0 },
    barColumn: { paddingHorizontal: theme.space.s20 },
    paneBar: { padding: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle },
}));
