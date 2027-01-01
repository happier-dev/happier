import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';

import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useRoleEngineCatalog, useRoleEngineDefaults } from '@/components/roles/catalog/useRoleEnginePresentation';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { presentTaskParticipantSelection } from '@/components/sessions/authoring/presentTaskParticipantSelection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';
import { countRoundsReviewedBy, newReviewStartAttempt, settleReviewStartAttempt, readHandoverPlace, reviewHandoverRecord, startReviewHandover, type ReviewHandover, type ReviewHandoverAttempt } from './reviewHandover';
import type { ReviewHandoverPerson } from './reviewPersonHandover';

/** The few that stand in the window; everybody else is one press away. */
const PICKS = 4;
/** Of each kind, where there are Agents and people to choose from. */
const PICKS_OF_EACH = 2;
const PERSON_MARK_PX = 22;
const personPickId = (accountId: string) => `person:${accountId}`;

export type ReviewHandoverPick = Readonly<{ id: string; name: string; line: string; mark: React.ReactNode }>;

/** Who should go on with it, and what to tell them (lab story 10). */
export function ReviewHandoverDialog(props: Readonly<{
    picks: readonly ReviewHandoverPick[];
    picked: string | null;
    loading?: boolean;
    openCount: number;
    message: string;
    place: string;
    /** Where the work is known by its folder only. */
    placeIsFolder?: boolean;
    busy?: boolean;
    failure?: string | null;
    giveInComposer?: boolean;
    retrying?: boolean;
    openSession?: () => void;
    onPick: (id: string) => void;
    onMessage: (message: string) => void;
    onSomebodyElse?: () => void;
    onGive: () => void;
}> & Pick<CustomModalInjectedProps, 'setChrome' | 'onClose'>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const { setChrome, onClose, onGive, openCount, place, placeIsFolder = false, busy = false, failure = null, giveInComposer = false, retrying = false } = props;
    const name = props.picks.find(pick => pick.id === props.picked)?.name ?? null;
    const options = React.useMemo<HappierRadioChoiceOption[]>(() => props.picks.map(pick =>
        ({ id: pick.id, title: pick.name, description: pick.line, leading: pick.mark })), [props.picks]);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'handover', title: t('reviewImprove.giveTitle'), subtitle: t('reviewImprove.giveSubtitle', { count: openCount }),
            footer: <ModalCardFooterActions phoneCancel cancel={{ onPress: onClose, disabled: busy }} status={failure} statusTone="danger" statusTestID="review-handover.failure"
                lead={failure ? null : <PlaceNote place={place} folder={placeIsFolder} />}>
                <RoundButton testID="review-handover.give"
                    title={retrying ? t('common.retry') : giveInComposer ? t('reviewImprove.handOverInComposer') : name === null ? t('reviewImprove.handOver') : t('reviewImprove.giveTo', { name })}
                    disabled={busy || (name === null && !giveInComposer && !retrying)} loading={busy} onPress={onGive} />
            </ModalCardFooterActions> });
    }, [busy, failure, giveInComposer, retrying, name, onClose, onGive, openCount, place, placeIsFolder, setChrome]);
    return <View style={[styles.form, { paddingHorizontal: gutter }]}>
        <View style={styles.who}>
            {options.length > 0 || props.loading ? <HappierRadioChoiceList<string> presentation="open" theme={pluginTheme} testIDPrefix="review-handover.who"
                accessibilityLabel={t('reviewImprove.giveTitle')} options={options} value={props.picked} disabled={busy || retrying}
                loadingRows={{ count: 2, leading: true, testID: 'review-handover.loading' }} onChange={props.onPick} /> : null}
            {props.onSomebodyElse ? <TextLinkButton testID="review-handover.somebody-else" size="meta" label={t('askSomebody.somebodyElse')} disabled={busy}
                onPress={props.onSomebodyElse} /> : null}
        </View>
        <FieldTextInput testID="review-handover.message" value={props.message} editable={!busy && !retrying} multiline minLines={4} growWithText
            accessibilityLabel={t('reviewImprove.giveMessageLabel')} onChangeText={props.onMessage} />
        {props.openSession ? <TextLinkButton testID="review-handover.open-session" size="meta" label={t('runs.openSession')}
            onPress={props.openSession} disabled={busy} /> : null}
    </View>;
}

function PlaceNote({ place, folder }: Readonly<{ place: string; folder: boolean }>) {
    const { theme } = useUnistyles();
    return <View testID="review-handover.place" style={styles.place}>
        <Icon name={folder ? 'folder' : 'git-branch'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="body" numberOfLines={1} style={styles.quiet}>{place}</Text>
    </View>;
}

type HandoverRequest = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    reviewId: string;
    roundOrdinal: number;
    rounds: ReviewArtifactV1['rounds'];
    /** Who made the change until now, so somebody else stands first. */
    workerAgentId: string | null;
    handover: ReviewHandover;
    canGive: () => boolean;
    attempt: React.MutableRefObject<ReviewHandoverAttempt | null>;
    task?: import('@happier-dev/protocol/todos/taskResourceAddressV1').TaskResourceAddressV1;
    /** Whom the Review already asked: they can open it, so they stand first among the people. */
    askedAccountIds: readonly string[];
    /** Gives it to a person; answers with why it couldn't, or null. */
    givePerson: (person: ReviewHandoverPerson, message: string) => Promise<string | null>;
}>;

const NO_PICKS: readonly ReviewHandoverPick[] = [];

type HandoverPlacementRefusal = 'machine_offline' | 'agent_unavailable';

function associationReadFailureMessage(cause: unknown): string {
    const reason = classifyAccountStorageReadFailure(cause);
    switch (reason) {
        case 'encryption-material-unavailable': return t('automations.detail.runDetail.materialUnavailable');
        case 'account-mode-mismatch': return t('automations.detail.runDetail.modeMismatch');
        case 'invalid-stored-content': return t('automations.detail.runDetail.contentInvalid');
        case 'scope-retired': return t('errors.actionTargetUnavailable');
        case 'unauthorized': return t('server.homes.signInAgainDescription');
        case 'unsupported': return t('welcome.serverIncompatibleTitle');
        case 'unreachable': return resolveActionExecutionErrorMessage({ code: SERVER_UNREACHABLE_ERROR_CODE }, t('common.requestFailed'));
        case 'forbidden':
        case 'cancelled': return resolveActionExecutionErrorMessage({ code: reason }, t('common.requestFailed'));
        case 'failed': return resolveActionExecutionErrorMessage(cause, t('common.requestFailed'));
    }
}

function ReviewHandoverWindow({ lifetime, reviewId, roundOrdinal, rounds, workerAgentId, handover,
    canGive, attempt, task, askedAccountIds, givePerson, setChrome, onClose }: HandoverRequest & CustomModalInjectedProps) {
    const { scope } = lifetime;
    const { serverId } = scope;
    const recordAddress = JSON.stringify([serverId, scope.accountId, reviewId, roundOrdinal]);
    const known = task && attempt.current?.recordAddress === recordAddress ? attempt.current : null;
    const pending = known?.settled ? null : known;
    const router = useRouter();
    const place = React.useMemo(() => readHandoverPlace(handover), [handover]);
    const machine = useMachinePresenceSummary(place?.serverId, place?.machineId, lifetime);
    const catalog = useRoleEngineCatalog(serverId, scope);
    const { entry: preferred, availableAgentTargetKeys } = useRoleEngineDefaults({ ...catalog, machineId: place?.machineId ?? null });
    const [chosen, setChosen] = React.useState<string | null>(null);
    const directory = usePluginUiPeopleDirectory({ scope, enabled: true, query: '' });
    const [chosenPerson, setChosenPerson] = React.useState<ReviewHandoverPerson | null>(null);
    const [message, setMessage] = React.useState(() => pending?.text ?? [
        t('reviewImprove.giveMessage', { count: handover.openTitles.length, titles: joinList(handover.openTitles) }),
        handover.originalRequest,
    ].filter(Boolean).join('\n\n'));
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [startPlacementRefusal, setStartPlacementRefusal] = React.useState<'machine_offline' | null>(null);
    const submitting = React.useRef(false);

    React.useEffect(() => {
        if (machine.reachability === 'reachable') setStartPlacementRefusal(null);
    }, [machine.reachability]);

    const agents = React.useMemo(() => {
        const available = new Set(availableAgentTargetKeys);
        return catalog.entries.flatMap(entry => {
            const agentTarget = available.has(entry.backendTargetKey) || entry.backendTargetKey === chosen
                ? resolveAgentExecutionTargetForBackendTarget({ backendTarget: entry.backendTarget }) : null;
            return agentTarget ? [{ id: entry.backendTargetKey, entry, agentTarget, reviewed: countRoundsReviewedBy(entry.agentId, rounds) }] : [];
        });
    }, [availableAgentTargetKeys, catalog.entries, chosen, rounds]);
    const people = React.useMemo(() => {
        const asked = new Set(askedAccountIds);
        const first = directory.people.filter(person => person.accountId !== scope.accountId)
            .sort((left, right) => Number(asked.has(right.accountId)) - Number(asked.has(left.accountId)))
            .slice(0, PICKS_OF_EACH).map(({ accountId, name }): ReviewHandoverPerson => ({ accountId, name }));
        return chosenPerson && !first.some(person => person.accountId === chosenPerson.accountId) ? [...first, chosenPerson] : first;
    }, [askedAccountIds, chosenPerson, directory.people, scope.accountId]);
    const shown = React.useMemo(() => {
        // Who already read the change stands first, then who a new Session would start with.
        const rank = (agent: typeof agents[number]) => agent.reviewed * 2 + (agent.id === preferred?.backendTargetKey ? 1 : 0);
        const first = agents.filter(agent => workerAgentId === null || !areSameAgentRoutingIdentity(agent.entry.agentId, workerAgentId))
            .sort((left, right) => rank(right) - rank(left)).slice(0, people.length > 0 ? PICKS_OF_EACH : PICKS);
        const added = agents.find(agent => agent.id === chosen);
        return added && !first.includes(added) ? [...first, added] : first;
    }, [agents, chosen, people.length, preferred?.backendTargetKey, workerAgentId]);
    const picks = React.useMemo(() => [...shown.map(({ id, entry, reviewed }): ReviewHandoverPick => ({ id, name: entry.title,
        line: reviewed > 0 ? t('reviewImprove.giveKnows', { count: reviewed }) : t('reviewImprove.giveStarts'),
        mark: <AgentCatalogIdentityIcon entry={entry.agentCatalogEntry} machineId={null} serverId={serverId} current size={ICON_SIZE.md} /> })),
    ...people.map(({ accountId, name }): ReviewHandoverPick => ({ id: personPickId(accountId), name, line: t('reviewImprove.givePersonLine'),
        mark: <Avatar id={accountId} size={PERSON_MARK_PX} /> }))], [people, serverId, shown]);
    // A start for an Agent that is still unanswered is tried again for that Agent.
    const person = pending ? null : people.find(({ accountId }) => personPickId(accountId) === chosen) ?? (shown.length === 0 ? people[0] ?? null : null);
    const pick = person ? null : shown.find(agent => agent.id === chosen) ?? shown[0] ?? null;
    // A person is asked, not started: the folder and its computer are for Agents.
    const placementRefusal: HandoverPlacementRefusal | null = place && !person
        ? startPlacementRefusal ?? (machine.reachability === 'unreachable' && machine.presenceOnline === false
            ? 'machine_offline'
            : catalog.ready && (availableAgentTargetKeys.length === 0 || (pick && !availableAgentTargetKeys.includes(pick.id)))
                ? 'agent_unavailable' : null)
        : null;
    const placementMessage = placementRefusal === 'machine_offline' ? t('reviewImprove.giveOffline')
        : placementRefusal === 'agent_unavailable' ? t('newSession.agentUnavailable') : null;

    const somebodyElse = React.useCallback(() => {
        fireAndForget(presentTaskParticipantSelection(lifetime, { people: [], only: 'agentsAndOthers', includeAccountPeople: true, discussionAccountIds: null }).result.then(result => {
            if (result.kind !== 'taskParticipant') return;
            if (result.choice?.kind === 'person') {
                setChosenPerson({ accountId: result.choice.id, name: result.choice.label });
                setChosen(personPickId(result.choice.id));
                setFailure(null);
                return;
            }
            if (result.choice?.kind !== 'agent') return;
            const target = JSON.stringify(result.choice.agentTarget);
            const entry = catalog.entries.find(candidate =>
                JSON.stringify(resolveAgentExecutionTargetForBackendTarget({ backendTarget: candidate.backendTarget })) === target);
            if (entry) { setChosen(entry.backendTargetKey); setFailure(null); }
        }), { tag: 'reviews.handover.somebodyElse' });
    }, [catalog.entries, lifetime]);

    const give = React.useCallback(async () => {
        if (submitting.current) return;
        if (!canGive()) {
            onClose();
            return;
        }
        submitting.current = true;
        setBusy(true);
        setFailure(null);
        try {
            if (person) {
                const refusal = await givePerson(person, message.trim());
                if (refusal === null) onClose();
                else setFailure(refusal);
                return;
            }
            const text = [message.trim(), handover.seed.prompt].filter(Boolean).join('\n\n');
            const record = reviewHandoverRecord(reviewId, roundOrdinal);
            if (!pending && (!place || placementRefusal || !pick)) {
                const placement = place ? { kind: 'currentTarget' as const, directory: place.directory } : handover.seed.placement;
                const opened = await openSessionAuthoringSeed({
                    seed: { ...handover.seed, placement, prompt: text, agentTarget: pick?.agentTarget },
                    recordAssociation: record, ...(task ? { reviewHandover: { reviewId, roundOrdinal, task } } : {}), scope, accountLifetime: lifetime, isCurrent: canGive,
                });
                if (opened.kind === 'opened') onClose();
                return;
            }
            const work = JSON.stringify([recordAddress, place, pick?.agentTarget, text]);
            const previous = pending ?? (attempt.current?.work === work && !attempt.current.settled ? attempt.current : null);
            const submitted = previous ?? (place && pick ? {
                recordAddress, work, place, agentTarget: pick.agentTarget, text,
                ...newReviewStartAttempt(),
            } : null);
            if (!submitted) return;
            attempt.current = submitted;
            const started = await startReviewHandover({
                lifetime, record, place: submitted.place, agentTarget: submitted.agentTarget, text: submitted.text, creationKey: submitted.creationKey,
                ...(task ? { reviewHandover: { reviewId, roundOrdinal, task } } : {}),
            });
            if (attempt.current === submitted) {
                attempt.current = settleReviewStartAttempt(submitted, previous, started, Boolean(task));
            }
            if (!lifetime.isCurrent()) return;
            switch (started.kind) {
                case 'associationRefused': setFailure(associationReadFailureMessage(started.cause)); return;
                case 'machineOffline':
                    setStartPlacementRefusal(started.code);
                    if (previous && task) setFailure(t('reviewImprove.giveOffline'));
                    return;
                case 'failed': setFailure(started.reason); return;
                case 'dismissed': return;
                case 'given': onClose(); return;
                case 'messageWaits':
                    onClose();
                    Modal.alert(t('newSession.initialInputNotConfirmedTitle'), started.reason);
                    router.push(buildScopedSessionRouteHref({ sessionId: started.sessionId, serverId }) as never);
                    return;
            }
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    }, [attempt, canGive, givePerson, handover.seed, lifetime, message, onClose, person, pick, place, placementRefusal, reviewId, roundOrdinal, router, scope, serverId, task, pending, recordAddress]);

    const startedSessionId = known?.sessionId;
    // Agents and people are read apart; they come into the window together, so nothing moves under the pointer.
    const loading = directory.status === 'loading' || (!catalog.ready && shown.length === 0);
    return <ReviewHandoverDialog picks={loading ? NO_PICKS : picks} picked={person ? personPickId(person.accountId) : pick?.id ?? null} loading={loading} openCount={handover.openTitles.length}
        message={message} busy={busy} failure={failure ?? placementMessage} setChrome={setChrome} onClose={onClose}
        retrying={pending !== null}
        openSession={startedSessionId ? () => router.push(buildScopedSessionRouteHref({ sessionId: startedSessionId, serverId }) as never) : undefined}
        giveInComposer={!pending && !person && (placementRefusal !== null || !place || (!pick && catalog.ready))} placeIsFolder={!handover.branch}
        place={handover.branch ? t('reviewImprove.giveBranch', { branch: handover.branch, round: roundOrdinal })
            : t('reviewImprove.giveFolder', { folder: leafFolderName(handover.seed.placement?.directory), round: roundOrdinal })}
        onPick={id => { setChosen(id); setFailure(null); }} onMessage={setMessage}
        onSomebodyElse={!pending && (agents.length > shown.length || directory.status === 'failed' || directory.people.some(({ accountId }) => accountId !== scope.accountId)) ? somebodyElse : undefined} onGive={give} />;
}

export const REVIEW_HANDOVER_CHROME = { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
    dimensions: { size: 'md', width: 560 }, testID: 'review-handover' } as const;

export function openReviewHandover(request: HandoverRequest): void {
    Modal.show({ component: ReviewHandoverWindow, webPlacement: 'top', chrome: REVIEW_HANDOVER_CHROME, props: request });
}

const styles = StyleSheet.create((theme) => ({
    form: { gap: theme.space.s16 },
    who: { gap: theme.space.s10, alignItems: 'stretch' },
    place: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
