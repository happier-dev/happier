import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useOptionalInboxModel } from '@/hooks/inbox/useInboxModel';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { sharedCheckProblemText, useSharedCheckConsent } from './useSharedCheckConsent';

const FACE_PX = 28;

/** The questions the Inbox holds about this check: a new one, or one answered elsewhere, reads the list again. */
function useSharedCheckNews(triggerId: string): string {
    const notices = useOptionalInboxModel()?.accountNotices;
    return React.useMemo(() => (notices ?? []).flatMap(({ artifact, header: { source } }) => source.kind === 'host' && source.topic === 'shared_chart_check_consent'
        && source.checkRef.triggerId === triggerId ? [artifact.id] : []).sort().join(' '), [notices, triggerId]);
}

/** "Who else is told" on a check's own page: who asks, who hears of it, and the owner's answer to each. */
export function CheckTellsOthers(props: Readonly<{ checkRef: AutomationTriggerReferenceV1; scope: ServerAccountScope }>) {
    const { checkRef, scope } = props;
    const read = useSharedCheckConsent(checkRef, scope, useSharedCheckNews(checkRef.triggerId));
    const { consent } = read;
    const recipients = consent && consent.kind !== 'viewer' ? consent.recipients : null;
    const accountIds = React.useMemo(() => recipients?.map(({ accountId }) => accountId) ?? [], [recipients]);
    const accounts = useHomeAccountProfiles(scope.serverId, accountIds, scope.accountId);
    return <CheckOthersList {...read} accounts={accounts} />;
}

/** The list itself, on what somebody else read. */
export function CheckOthersList(props: ReturnType<typeof useSharedCheckConsent> & Readonly<{ accounts: ReturnType<typeof useHomeAccountProfiles> }>) {
    const { consent, gone, failed, change, pending, problem, retry, accounts } = props;
    // A check that reads no chart tells nobody else.
    if (gone || consent?.kind === 'viewer') return null;
    const recipients = consent?.recipients ?? null;
    const answers = consent?.kind === 'owner';
    return <ItemGroup title={t('sharedChecks.others')} testID="check-others"
        description={recipients?.length ? [t('sharedChecks.othersLine'), answers ? null : t('sharedChecks.onlyOwnerAnswers')].filter(Boolean).join(' ') : undefined}>
        {recipients === null ? <SurfaceStateCard testID="check-others.state" size="line" kind={failed ? 'error' : 'loading'} title={t(failed ? 'sharedChecks.failed' : 'common.loading')}
            {...(failed ? { action: { testID: 'check-others.retry', label: t('common.retry'), onPress: retry } } : {})} />
            : recipients.length === 0 ? <Item testID="check-others.nobody" mode="info" title={t('sharedChecks.nobody')} titleLines={0} />
            : recipients.map(({ accountId, state, requestId }) => {
                const profile = accounts.get(accountId)?.profile;
                const name = (profile ? formatAccountDisplayName(profile) : null) ?? t('common.unknown');
                const id = `check-others.${accountId}`;
                const button = (press: string, title: string, display: 'default' | 'secondary', mutation: Parameters<typeof change>[1]) =>
                    <RoundButton testID={`${id}.${press}`} size="small" display={display} title={title} accessibilityLabel={`${title}, ${name}`}
                        disabled={pending !== null} loading={pending === `${press}:${accountId}`} onPress={() => { void change(`${press}:${accountId}`, mutation); }} />;
                return <Item key={accountId} testID={id} mode="info" title={name} subtitle={t(state === 'asked' ? 'sharedChecks.asks' : 'sharedChecks.told')}
                    leftElement={<Avatar id={accountId} imageUrl={profile?.avatarUrl ?? null} size={FACE_PX} />} accessoryLayout="adaptive"
                    rightElement={!answers ? undefined : <View style={stylesheet.buttons}>{state === 'asked' ? <>
                        {button('accept', t('sharedChecks.accept'), 'default', { kind: 'answer', requestId, decision: 'accept' })}
                        {button('decline', t('sharedChecks.decline'), 'secondary', { kind: 'answer', requestId, decision: 'decline' })}
                    </> : button('remove', t('sharedChecks.remove'), 'secondary', { kind: 'remove', accountId })}</View>} />;
            })}
        {problem ? <SurfaceStateCard testID="check-others.problem" size="line" kind="error" title={sharedCheckProblemText(problem)} /> : null}
    </ItemGroup>;
}

const stylesheet = StyleSheet.create(theme => ({ buttons: { flexDirection: 'row', gap: theme.space.s8 } }));
