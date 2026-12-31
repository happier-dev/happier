import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionWorkEventV1 } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';

import { readCompletedQuestionAnswer } from '@happier-dev/session-core/pending';
import { useKnownAccountActor } from '@/components/account/useKnownAccountActor';
import { useWorkStops } from '@/components/sessions/work/workStops';
import { isRecord } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { readSessionPresentationCompletedRequests } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { describeSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { useSessionSelector } from '@/sync/store/hooks';
import { getPreferredLanguage } from '@/text';
import { stepInTranslations } from '@/text/translations/stepInTranslations';
import { joinList } from '@/utils/text/joinList';

type Completion = Parameters<typeof readCompletedQuestionAnswer>[0];

const ICONS: Readonly<Partial<Record<SessionWorkEventV1['kind'], IconName>>> = { stopped_all: 'stop', stopped: 'stop', paused: 'pause', saved_as_tasks: 'check-square' };
/** Stands for one name while the sentence is put together, so that each name can be its own link. */
const NAME_MARK = 0xe000;

/**
 * The answer's words, read from the helper's own Session: whoever can't open that one sees only that it was answered.
 * One answer is said in the line; several stay behind the link.
 */
function useRecordedAnswer(event: SessionWorkEventV1, serverId: string | null): string | null {
    const requestId = event.kind === 'answered' ? event.requestId : undefined;
    const helperId = requestId ? event.helpers[0]?.sessionId ?? '' : '';
    const completion = useSessionSelector(helperId, serverId, session => session && requestId
        ? readSessionPresentationCompletedRequests(session)?.[requestId] : undefined);
    // The hydration owner reads only a helper that isn't here yet, or only from a list.
    useHydrateSession(completion === undefined ? helperId : '', 'session-work-event.answer', { serverId: serverId ?? undefined, hydrateMessages: false, includeTurnsProjection: false });
    return React.useMemo(() => {
        if (!isRecord(completion)) return null;
        const answers = Object.values(readCompletedQuestionAnswer(completion as Completion).described ?? {}).filter(Boolean);
        return answers.length === 1 ? answers[0]!.replace(/\s+/gu, ' ').trim() : null;
    }, [completion]);
}

/** What a person did with the helpers, in the chat with their lead. */
export function SessionWorkEventRow(props: Readonly<{ event: SessionWorkEventV1; serverId?: string | null; at: number }>) {
    const { event, at } = props;
    const { theme } = useUnistyles();
    const serverId = props.serverId ?? null;
    const navigate = useOptionalSessionTranscriptSource()?.navigate;
    const { actor, viewerScope } = useKnownAccountActor(serverId, event.accountId);
    const who = viewerScope?.accountId === event.accountId ? null
        : actor ? resolveAccountActorPresentation(actor, viewerScope).name : resolveUnknownAccountActorName('value');
    const answer = useRecordedAnswer(event, serverId);
    const { standstill } = useWorkStops();
    const silent = event.kind === 'stopped_all' && standstill && at >= standstill.stoppedAtMs ? standstill.silent : [];
    const words = stepInTranslations[getPreferredLanguage()].event;
    const names: { name: string; sessionId?: string }[] = [];
    const mark = (helper: typeof names[number]) => ({ ...helper, name: String.fromCharCode(NAME_MARK + names.push(helper) - 1) });
    let line = describeSessionWorkEvent({ kind: event.kind, helpers: event.helpers.map(mark), atMs: at, answer }, who, words);
    if (silent.length > 0) line = words.notConfirmed({ line, count: silent.length, names: joinList(silent.map(({ name, sessionId }) => mark({ name, sessionId }).name)) });
    const parts = line.split(/([\ue000-\uf8ff])/u).filter(Boolean).map((part, index) => {
        const helper = names[part.charCodeAt(0) - NAME_MARK];
        if (!helper) return part;
        const href = helper.sessionId ? buildScopedSessionRouteHref({ sessionId: helper.sessionId, serverId }) : null;
        const open = href && navigate ? () => navigate(href) : undefined;
        return <TranscriptWorkName key={index} testID={open ? `transcript-event-work-helper:${helper.sessionId}` : undefined} onPress={open}>{helper.name}</TranscriptWorkName>;
    });
    const icon = ICONS[event.kind] ?? 'check-circle';
    return <TranscriptWorkLine testID="transcript-event-work" glyph={silent.length > 0 ? <View testID="transcript-event-work-unconfirmed" style={styles.dot} />
        : <Icon name={icon} size={icon === 'check-circle' ? 16 : 14} color={theme.colors.text.secondary} />}>{parts}</TranscriptWorkLine>;
}

/** One line about the work in a Session's own chat; what it names may be opened. */
export function TranscriptWorkLine(props: React.PropsWithChildren<Readonly<{ testID: string; glyph: React.ReactNode }>>) {
    return <View testID={props.testID} style={styles.row}>
        <View style={styles.glyph}>{props.glyph}</View>
        <Text style={styles.text}>{props.children}</Text>
    </View>;
}

export function TranscriptWorkName(props: React.PropsWithChildren<Readonly<{ testID?: string; onPress?: () => void }>>) {
    return <Text testID={props.testID} style={props.onPress ? [styles.name, styles.link] : styles.name} onPress={props.onPress}
        accessibilityRole={props.onPress ? 'link' : undefined}>{props.children}</Text>;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, minWidth: 0, marginHorizontal: theme.space.s16, paddingBottom: 22, alignSelf: 'stretch' },
    glyph: { width: 16, height: Typography.variant('label').lineHeight, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: theme.colors.status.actionRequired },
    text: { flex: 1, minWidth: 0, color: theme.colors.text.secondary, ...Typography.variant('label') },
    name: { color: theme.colors.text.primary, ...Typography.variant('label', 'semiBold') },
    link: { textDecorationLine: 'underline', textDecorationColor: theme.colors.border.default },
}));
