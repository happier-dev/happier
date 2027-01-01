import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { readReviewFindingRevisedBodyV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { reviewFindingDecisionLabel } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

import type { DocumentFinding } from './documentFindings';

/** What was found, in one breath: the title, then why, unless the reason only says the title again. */
function saidWords(title: string, reason: string): string {
    const head = title.trim();
    const rest = reason.trim();
    if (!rest || rest === head) return head;
    if (rest.startsWith(head)) return rest;
    return `${head}${/[.!?…。！？]$/.test(head) ? '' : '.'} ${rest}`;
}

/**
 * One finding, hanging at its sentence (agents-at-work lab, story 6 `6-review`, `6-review-new`). In the version that was
 * read: what the reader found, and Leave it. In a later one whose sentence reads differently: what it said before; that it
 * is put right is said only once a reader has been over that version. A sentence that is gone keeps its finding, without a place.
 * One about the whole Document says so and follows the text.
 */
export function DocumentFindingCard(props: Readonly<{
    finding: DocumentFinding;
    /** The version on screen. */
    shownVersion: number;
    /** Somebody has read the version on screen to its end. */
    shownRead: boolean;
    reportedInShownEdition: boolean;
    reader: Readonly<{ name: string; agentId: string | null }>;
    left: boolean;
    focused: boolean;
    /** `null` when this person can't decide here. */
    onLeave: (() => void) | null;
    onUndo: (() => void) | null;
    onFocus: () => void;
    onOpenVersion: (version: number) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { comment, passage, location, version: readVersion } = props.finding;
    const finding = comment.finding!;
    const testID = `document-finding:${comment.id}`;
    const changed = location.state === 'revised';
    const gone = passage !== null && location.state === 'detached';
    const putRight = changed && props.shownRead;
    const quiet = { color: theme.colors.text.secondary };
    const carried = props.shownRead && !props.reportedInShownEdition;
    const action = changed || gone || carried
        ? { id: 'version', title: t('artifacts.browser.history.version', { n: readVersion }), onPress: () => props.onOpenVersion(readVersion) }
        : props.left ? props.onUndo && { id: 'undo', title: t('common.undo'), onPress: props.onUndo }
            : props.onLeave && { id: 'leave', title: reviewFindingDecisionLabel('reject'), onPress: props.onLeave };
    const before = passage && <Text testID={`${testID}.before`} variant="body" style={putRight || gone ? quiet : styles.said}>{t('documentReview.saidBefore', { text: passage.quote })}</Text>;
    return (
        <View testID={testID} accessibilityLabel={`${props.reader.name}: ${finding.title}`} style={styles.slip}>
            <View style={styles.mark}>
                {putRight ? <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.state.success.foreground} />
                    : changed || gone ? <Icon name="clock-counter-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                        : props.reader.agentId && hasAgentIconMark(props.reader.agentId, theme) ? <AgentIcon agentId={props.reader.agentId} size={ICON_SIZE.sm} />
                            : <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            </View>
            {changed || gone ? (
                <View style={styles.words}>
                    {putRight || gone ? <Text testID={`${testID}.settled`} variant="body" emphasis="semiBold" style={styles.said}>
                        {putRight ? t('documentReview.putRight') : t('documentReview.gone', { version: props.shownVersion })}
                    </Text> : null}
                    {before}
                </View>
            ) : props.left ? (
                <View style={styles.words}><Text testID={`${testID}.left`} variant="body" style={quiet}>{t('documentReview.left')}</Text></View>
            ) : (
                <HappierPressable testID={`${testID}.focus`} accessibilityRole="button" expanded={props.focused}
                    onPress={props.onFocus} style={styles.words}>
                    {passage ? null : <Text testID={`${testID}.whole`} variant="body" style={quiet}>{t('documentReview.wholeDocument')}</Text>}
                    <Text testID={`${testID}.said`} variant="body" numberOfLines={props.focused ? undefined : 4} style={styles.said}>
                        {saidWords(finding.title, readReviewFindingRevisedBodyV1(comment) ?? finding.summary)}
                    </Text>
                </HappierPressable>
            )}
            {action ? <View style={styles.action}>
                <RoundButton testID={`${testID}.${action.id}`} size="small" display="inverted" title={action.title} textStyle={quiet} onPress={action.onPress} />
            </View> : null}
            <SurfaceRim role="floating" radius={theme.borderRadius.lg} border="modal" />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    slip: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
        // It hangs over both sides of the text, as a slip laid on the page.
        marginHorizontal: -theme.space.s12,
        paddingVertical: theme.space.s10,
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s16,
        borderRadius: theme.borderRadius.lg,
        backgroundColor: theme.colors.edge.floatingFill,
        ...shadowLevelStyle(theme.colors.shadowLevels[4]),
    },
    mark: { paddingTop: 1 },
    words: { flex: 1, minWidth: 0 },
    said: { color: theme.colors.text.primary },
    // The button's words stand on the first line of what it answers.
    action: { marginVertical: -theme.space.s4 },
}));
