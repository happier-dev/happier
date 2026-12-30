import * as React from 'react';

import type { InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { formatUsageLimitAccountLabel } from '@/components/sessions/usageLimitRecovery/useUsageLimitAccountLabel';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { t } from '@/text';

import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxWorkRow } from '../InboxWorkRow';
import { InboxCauseSessions } from './InboxCauseSessions';
import { useAccountCauseRepair } from './useAccountCauseRepair';

/**
 * One signed-out account that stopped several Sessions: one row, one sign-in, and each Session with what it does now.
 * That the account is signed in is said of the account; that work goes on is said of a Session, once its next turn shows.
 */
export function InboxAccountCauseRow(props: Readonly<{
    cause: InboxAccountCause;
    /** The wide page's columns; a phone and the rail popover let the title have the row. */
    wide: boolean;
    showDivider?: boolean;
    navigate: (route: string) => void;
    onOpenItem: (focus: InboxItemFocus) => void;
}>) {
    const { cause, navigate } = props;
    const { account, signedIn, name, presentation, repair, busy, asked } = useAccountCauseRepair(cause);
    const count = cause.affected.length;
    const resumed = cause.affected.filter(session => session.standing === 'resumed').length;
    const testID = `inbox.cause.${cause.profileId}`;
    const button = repair ? (
        <RoundButton testID={`${testID}.repair`} size="small" display="secondary" loading={busy} onPress={repair}
            title={signedIn ? t('common.continue') : presentConnectedAccountSignedOut().action} />
    ) : undefined;
    return (
        <InboxWorkRow
            testID={testID}
            title={t(signedIn ? 'inbox.work.sharedCause.signedIn' : 'inbox.work.sharedCause.signedOut', { name })}
            facts={[
                presentation?.serviceFallback ? null : formatUsageLimitAccountLabel(presentation),
                resumed ? t('inbox.work.sharedCause.resumedOf', { resumed, count }) : t('inbox.work.sharedCause.waitToGoOn', { count }),
            ]}
            time={<InboxRelativeTime timestamp={cause.sinceMs} />}
            narrow={!props.wide}
            showDivider={props.showDivider}
            mark={<ConnectedServiceMark legacyServiceId={null} service={account?.service} size="column" />}
            accessibilityLiveRegion="polite"
            trailingAccessory={props.wide ? button : undefined}
            belowAccessory={<InboxCauseSessions repair={props.wide ? undefined : button} onOpen={props.onOpenItem}
                sessions={cause.affected.map(session => {
                    const answer = asked.get(session.itemKey);
                    if (!session.held || answer?.turnId !== session.turnId) return session;
                    if (answer.refusal !== null) return { ...session, refusal: answer.refusal };
                    // The account was given back to it: until its next turn shows, nothing more is known.
                    return session.standing === 'waiting' ? { ...session, standing: 'unknown' } : session;
                })} />}
            onPress={() => {
                const route = account && buildConnectedAccountSettingsRoute(account.service, { kind: 'account', accountId: account.accountId });
                if (route) navigate(route);
            }}
        />
    );
}
