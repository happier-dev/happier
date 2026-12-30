import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { WorkflowRunReuseChoice, WorkflowRunReuseReview } from './WorkflowRunComposer';

/**
 * A finished Run other people saw, used again: fresh and only for this person, or exactly as it was
 * (lab agents-at-work, story 4, "Repeat it exactly"). It says who gets it and what does or doesn't happen a second time.
 */
export function WorkflowRunReuseChoiceView(props: Readonly<{ review: WorkflowRunReuseReview; disabled: boolean }>) {
    const { review } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const fresh = { id: 'private', testID: 'workflow-run-reuse-private', title: t('repeatResult.reuse.fresh'), description: t('repeatResult.reuse.freshBody'),
        detail: review.choice === 'private' ? <FreshStart start={review.privateStart} /> : undefined } satisfies HappierRadioChoiceOption<WorkflowRunReuseChoice>;
    // With one way left there is nothing to choose: it says what it is and what it leaves out.
    if (!review.repeatAvailable) return <View testID="workflow-run-reuse-private" style={styles.only}>
        <View>
            <Text variant="heading">{fresh.title}</Text>
            <Text variant="body" style={styles.quiet}>{fresh.description}</Text>
        </View>
        {fresh.detail}
    </View>;
    return <CorePluginUiPresentationScope>
        <HappierRadioChoiceList<WorkflowRunReuseChoice> presentation="rows" theme={pluginTheme} accessibilityLabel={t('repeatResult.again')}
            value={review.choice} disabled={props.disabled} onChange={review.onChangeChoice} options={[fresh, {
                id: 'repeat', testID: 'workflow-run-reuse-repeat', title: t('repeatResult.reuse.exact'), description: t('repeatResult.reuse.exactBody'),
                detail: review.choice === 'repeat' ? <ExactRepeat review={review} /> : undefined,
            }]} />
    </CorePluginUiPresentationScope>;
}

function ExactRepeat({ review }: Readonly<{ review: WorkflowRunReuseReview }>) {
    const { audience, privateStart } = review;
    // The steps a fresh start leaves out are the ones that reach other people or things: here they happen a second time.
    const again = privateStart.kind === 'ready' ? privateStart.omittedBlocks : [];
    return <View testID="workflow-run-reuse-again" style={styles.detail}>
        {audience.kind === 'accepted' ? <Group title={t('repeatResult.reuse.goesTo')}>
            {audience.visibleTeamId ? <Fact icon="users" title={audience.teamLabel ?? t('repeatResult.reuse.team')} body={t('repeatResult.reuse.teamBody')} /> : null}
            {audience.discussion ? <Fact icon="chats-circle" title={t('session.participants.talk.discussion')} body={t('repeatResult.reuse.discussionBody')} /> : null}
            {audience.sessionIds.map((id, index) => <Fact key={id} icon="chat-circle" title={audience.sessionLabels[index]!} body={t('repeatResult.reuse.sessionBody')} />)}
        </Group> : null}
        <Group title={t('repeatResult.reuse.happensAgain')}>
            {again.map(block => <Fact key={block.blockId} icon="arrow-clockwise" title={block.name} />)}
            <Text variant="body" style={styles.quiet}>{t('workflows.recovery.repeatedEffectWarning')}</Text>
        </Group>
    </View>;
}

function FreshStart({ start }: Readonly<{ start: WorkflowRunReuseReview['privateStart'] }>) {
    const { theme } = useUnistyles();
    if (start.kind === 'unavailable') return <View testID="workflow-run-reuse-unavailable" style={styles.fact} accessibilityLiveRegion="polite">
        <View style={styles.mark}><Icon name="warning-circle" size={18} color={theme.colors.state.warning.foreground} /></View>
        <View style={styles.words}>
            <Text variant="label">{describeUnavailable(start)}</Text>
            <Text variant="body" style={styles.quiet}>{start.reason === 'file_edition_unavailable' ? t('repeatResult.reuse.startWithFile') : t('repeatResult.reuse.startItself')}</Text>
        </View>
    </View>;
    const { omittedBlocks } = start;
    return omittedBlocks.length === 0 ? null : <View testID="workflow-run-reuse-left-out">
        <Group title={t('repeatResult.reuse.notAgain')}>
            {omittedBlocks.map(block => <Fact key={block.blockId} icon="minus-circle" title={block.name} quiet />)}
            <Text variant="body" style={styles.quiet}>{t('repeatResult.reuse.notAgainBody', { count: omittedBlocks.length })}</Text>
        </Group>
    </View>;
}

function describeUnavailable({ name, reason }: Extract<WorkflowRunReuseReview['privateStart'], { kind: 'unavailable' }>): string {
    if (!name || reason === 'invalid_definition') return t('repeatResult.reuse.cannotStart');
    if (reason === 'file_edition_unavailable') return t('repeatResult.reuse.fileGone', { name });
    return reason === 'child_workflow' ? t('repeatResult.reuse.startsAnother', { name }) : t('repeatResult.reuse.belongsToFirst', { name });
}

function Group(props: React.PropsWithChildren<Readonly<{ title: string }>>) {
    return <View style={styles.group}>
        <Text variant="label">{props.title}</Text>
        {props.children}
    </View>;
}

function Fact(props: Readonly<{ icon: React.ComponentProps<typeof Icon>['name']; title: string; body?: string; quiet?: boolean }>) {
    const { theme } = useUnistyles();
    return <View style={styles.fact}>
        <View style={styles.mark}><Icon name={props.icon} size={18} color={theme.colors.text.secondary} /></View>
        <View style={styles.words}>
            <Text variant="body" style={props.quiet ? styles.quiet : null}>{props.title}</Text>
            {props.body ? <Text variant="body" style={styles.quiet}>{props.body}</Text> : null}
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    only: { gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    detail: { gap: theme.space.s16 },
    group: { gap: theme.space.s6 },
    fact: { flexDirection: 'row', gap: theme.space.s10 },
    mark: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
}));
