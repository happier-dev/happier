import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { workStatusGlyphColor } from '@/components/work/status/workStatusTreatment';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { resolveNativePermissionAnswer } from '@/components/approvals/approvalStatusLabel';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import {
    resolveAccountActorName,
    resolveAccountActorPresentation,
    resolveUnknownAccountActorName,
} from '@/sync/domains/account/accountActorPresentation';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { isNativeHelperStopUnconfirmedResult } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import type { OfferedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import { t } from '@/text';

export function resolveStoppedToolCallLabel(tool: ToolCall): string {
    return isNativeHelperStopUnconfirmedResult(tool.result)
        ? t('toolView.outcome.nativeHelperStopUnconfirmed')
        : t('machineGuard.session.stopped');
}

/**
 * The one terminal-outcome mark of a tool call: a glyph and a word, in the failure rose or, for a
 * refusal or a blocked call, the quiet ink. The row, the collapsed preview row and the group header
 * all render it, so one outcome reads the same word in the same type everywhere.
 */
export const ToolOutcomeStatus = React.memo(function ToolOutcomeStatus(props: Readonly<{
    testID: string;
    label: string;
    /** A request sent for approval or still in progress reads with its own quiet glyph; one answered in the composer points down to it. */
    glyph: 'warning-circle' | 'minus-circle' | 'paper-plane-tilt' | 'clock' | 'check' | 'arrow-down' | 'pencil-simple';
    /** `quiet` for a refusal, an approval wait or unsettled work: the product saying no is not a break. */
    tone: 'danger' | 'quiet';
    /** The label is a call's own reason: it takes the room its row gives it instead of a short word's width. */
    reason?: boolean;
}>) {
    const { theme } = useUnistyles();
    const quiet = props.tone === 'quiet';
    return (
        <View testID={props.testID} accessible={true} accessibilityLabel={props.label} style={[styles.container, props.reason ? styles.containerReason : null]}>
            <Icon
                name={props.glyph}
                size={ICON_SIZE.sm}
                color={quiet ? theme.colors.text.secondary : workStatusGlyphColor(theme.colors, 'danger')}
            />
            <Text style={[styles.text, quiet ? styles.textQuiet : null]} numberOfLines={1}>{props.label}</Text>
        </View>
    );
});

const NO_SCOPE = Object.freeze({ serverId: '', accountId: '' });

type PermissionAnswerProps = Readonly<{
    permission: NonNullable<ToolCall['permission']>;
    serverId?: string;
}>;

/** Who gave a native answer and when, as far as this viewer may know it. */
function usePermissionAnswerByline(props: PermissionAnswerProps) {
    const { resolution, binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const viewerScope = resolution.kind === 'bound' ? resolution.scope : null;
    const actor = props.permission.decisionActor;
    const accountId = actor?.kind === 'accountUser' ? actor.accountId : null;
    const isViewer = accountId !== null && viewerScope?.accountId === accountId;
    const accountIds = React.useMemo(() => (accountId !== null && !isViewer ? [accountId] : []), [accountId, isViewer]);
    // The Session Home says which people this viewer may name; anybody else stays "Another person".
    const people = useDiscussionParticipantProfiles({
        scope: viewerScope ?? NO_SCOPE, roster: null, accountIds, enabled: binding !== null, accountLifetime: binding,
    });
    const person = accountId !== null ? people.accounts.get(accountId) : undefined;
    const who = isViewer ? resolveAccountActorName({ accessibility: 'current', profile: null }, true)
        : person?.profile ? resolveAccountActorPresentation(person, viewerScope).name
            // While the name is being read the line shows the answer and time only, never a wrong "Another person".
            : accountId !== null && (people.status === 'loading' || resolution.kind === 'resolving') ? null
                : accountId !== null || actor?.kind === 'externalHuman' ? resolveUnknownAccountActorName('value') : null;
    const when = typeof props.permission.date === 'number' ? formatAsOfTime(props.permission.date) : null;
    return { isViewer, byline: [who, when].filter((part): part is string => part !== null).join(', ') };
}

/** An answered plan's folded card says in words what became of the plan; the card draws the mark. */
export function PlanAnswerWords({ planAnswer, ...props }: PermissionAnswerProps & Readonly<{ planAnswer: OfferedPlanAnswer }>) {
    const { isViewer, byline } = usePermissionAnswerByline(props);
    const { label, own } = planAnswer;
    return <Text testID="plan-card-answer" style={styles.planAnswer} numberOfLines={1}>{isViewer && own ? own : byline ? `${label} · ${byline}` : label}</Text>;
}

/**
 * A native decision collapsed to one line: the exact offered label that was applied, then who answered and
 * when (lab mb B `mbBoards:out`). Only rows with such an answer mount it, so only they read the viewer scope.
 */
export const PermissionAnswerOutcomeStatus = React.memo(function PermissionAnswerOutcomeStatus(props: PermissionAnswerProps & Readonly<{
    /** What the answer did to an offered plan, which the pressed choice's own words don't say. */
    planAnswer?: OfferedPlanAnswer | null;
}>) {
    const { byline } = usePermissionAnswerByline(props);
    const answer = resolveNativePermissionAnswer(props.permission);
    if (!answer) return null;
    const label = props.planAnswer?.label ?? answer.label;
    return (
        <ToolOutcomeStatus
            testID="tool-timeline-row-native-answer"
            label={byline ? `${label} · ${byline}` : label}
            glyph={props.planAnswer?.glyph ?? (answer.refused ? 'minus-circle' : 'check')}
            tone="quiet"
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s6,
        minWidth: 0,
        maxWidth: 220,
    },
    containerReason: {
        maxWidth: '100%',
    },
    text: {
        color: theme.colors.state.danger.textForeground,
        ...Typography.variant('meta', 'semiBold'),
        flexShrink: 1,
    },
    textQuiet: {
        color: theme.colors.text.secondary,
    },
    planAnswer: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
