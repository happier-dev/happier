import * as React from 'react';

import type { InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import { formatUsageLimitAccountLabel } from '@/components/sessions/usageLimitRecovery/useUsageLimitAccountLabel';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import { InboxRelativeTime } from '../InboxRelativeTime';
import { InboxWorkRow } from '../InboxWorkRow';
import { useAccountCauseRepair } from './useAccountCauseRepair';

type RepairState = ReturnType<typeof useAccountCauseRepair>;

/**
 * One signed-out account that stopped several Sessions, as one Inbox row with its one sign-in; its detail names each of them.
 * That the account is signed in is said of the account; that work goes on is said of a Session, once its next turn shows.
 */
export function InboxAccountCauseRow(props: Readonly<{
    cause: InboxAccountCause;
    /** The wide page's columns; a phone and the rail popover let the title have the row. */
    wide: boolean;
    showDivider?: boolean;
    selected?: boolean;
    onOpen: () => void;
}>) {
    const { cause } = props;
    const state = useAccountCauseRepair(cause);
    const testID = `inbox.cause.${cause.profileId}`;
    const button = state.repair ? <AccountCauseRepairButton state={state} testID={`${testID}.repair`} /> : undefined;
    return (
        <InboxWorkRow
            testID={testID}
            title={accountCauseTitle(state)}
            facts={accountCauseFacts(cause, state)}
            time={cause.sinceMs === null ? undefined : <InboxRelativeTime timestamp={cause.sinceMs} />}
            narrow={!props.wide}
            showDivider={props.showDivider}
            selected={props.selected}
            mark={<ConnectedServiceMark legacyServiceId={null} service={state.account?.service} size="column" />}
            accessibilityLiveRegion="polite"
            trailingAccessory={props.wide ? button : undefined}
            belowAccessory={props.wide ? undefined : button}
            onPress={props.onOpen}
        />
    );
}

/** Signs the account in and lets everybody it stopped go on; once it is signed in, it only does the second part again. */
export function AccountCauseRepairButton({ state, testID }: Readonly<{ state: RepairState; testID: string }>) {
    return state.repair ? <RoundButton testID={testID} size="small" display="secondary" loading={state.busy} onPress={state.repair}
        title={state.signedIn ? t('common.continue') : presentConnectedAccountSignedOut(state.signedOut).action} /> : null;
}

export function accountCauseTitle({ signedIn, name }: RepairState): string {
    return t(signedIn ? 'inbox.work.sharedCause.signedIn' : 'inbox.work.sharedCause.signedOut', { name });
}

export function accountCauseFacts(cause: InboxAccountCause, { presentation }: RepairState): readonly (string | null)[] {
    const count = cause.affected.length;
    const resumed = cause.affected.filter(session => session.standing === 'resumed').length;
    return [
        presentation?.serviceFallback ? null : formatUsageLimitAccountLabel(presentation),
        count === 0 ? null : resumed ? t('inbox.work.sharedCause.resumedOf', { resumed, count }) : t('inbox.work.sharedCause.waitToGoOn', { count }),
    ];
}
