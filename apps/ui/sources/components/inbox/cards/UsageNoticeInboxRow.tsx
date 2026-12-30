import * as React from 'react';
import type { ConnectedServiceUsageNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatHappierDataShare } from '@happier-dev/plugin-ui/presentation';
import { InboxWorkRow } from '../InboxWorkRow';
import { InboxDismissRowMenu } from '../InboxRowMenu';
import { InboxRelativeTime } from '../InboxRelativeTime';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { alertInboxNoticeDismissalFailure } from '../noticeDismissalFailure';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import {
    resolveConnectedServiceDisplayName,
    resolveQualifiedConnectedServiceRegistryDisplayName,
} from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';

/** "Mon 07:05": when a window resets, a credit expires or a subscription ends, on the viewer's clock. */
function formatNoticeMoment(atMs: number): string {
    return formatWithCachedDateTimeFormatter(new Date(atMs), undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * The notice as a sentence about its service and its one line of evidence (lab p2alerts N4, surf-NOTE): how much of
 * the window is used and when it resets, when a credit expires, when a subscription ends.
 */
export function describeUsageNotice(
    notice: ConnectedServiceUsageNotificationV1,
    service: string,
): Readonly<{ title: string; detail: string; observedAtMs: number }> {
    const title = (() => {
        switch (notice.kind) {
            case 'pace': return t('inbox.work.usageNotice.pace', { service });
            case 'almost_out': return t('inbox.work.usageNotice.almost_out', { service });
            case 'reset': return t('inbox.work.usageNotice.reset', { service });
            case 'ending': return t('inbox.work.usageNotice.ending', { service });
            case 'unused': return t('inbox.work.usageNotice.unused', { service });
            case 'credit_expiry': return t('inbox.work.usageNotice.credit_expiry', { service });
        }
    })();
    const evidence = notice.evidence;
    if ('creditId' in evidence) {
        return { title, detail: t('inbox.work.usageNotice.expires', { time: formatNoticeMoment(evidence.expiresAtMs) }),
            observedAtMs: evidence.observedAtMs };
    }
    if ('subscriptionEndsAtMs' in evidence) {
        return { title, detail: t('inbox.work.usageNotice.ends', { time: formatNoticeMoment(evidence.subscriptionEndsAtMs) }),
            observedAtMs: evidence.observedAtMs };
    }
    const resets = t('inbox.work.usageNotice.resets', { time: formatNoticeMoment(evidence.resetAtMs) });
    return {
        title,
        detail: 'usedFraction' in evidence
            ? `${t('inbox.work.usageNotice.used', { percent: formatHappierDataShare(evidence.usedFraction) })} · ${resets}`
            : resets,
        observedAtMs: evidence.observedAtMs,
    };
}

/**
 * One allowance notice in the Inbox, with the row anatomy of the machine and sign-in notices beside it: the service's
 * mark, a sentence naming it, the evidence and its time (GO 344 RI D11). Dismissing uses the private notice owner.
 */
export const UsageNoticeInboxRow = React.memo(function UsageNoticeInboxRow(props: Readonly<{
    entry: AccountNoticeArtifact;
    onOpen: (entry: AccountNoticeArtifact) => void;
    onDismiss: (entry: AccountNoticeArtifact) => Promise<void>;
    onSetReminder: (entry: AccountNoticeArtifact, remindAt: number | null, signal?: AbortSignal) => Promise<void>;
    /** A phone row gives the title the row's width (see `InboxWorkRow`). */
    narrow?: boolean;
}>) {
    const open = React.useCallback(() => props.onOpen(props.entry), [props.entry, props.onOpen]);
    const registry = useProjectedConnectedServicesRegistry();
    const dismiss = React.useCallback(async () => {
        try { await props.onDismiss(props.entry); }
        catch (error) { alertInboxNoticeDismissalFailure(error); }
    }, [props.entry, props.onDismiss]);
    const accountNotice = props.entry.header.notice;
    const notice = accountNotice?.topic === 'connected_service_usage' ? accountNotice : null;
    const qualified = notice ? parseQualifiedPluginContributionKey(notice.serviceId) : null;
    const described = notice ? describeUsageNotice(notice, qualified
        ? resolveQualifiedConnectedServiceRegistryDisplayName(registry, qualified, t)
        : resolveConnectedServiceDisplayName(notice.serviceId, t)) : null;
    return (
        <InboxWorkRow
            testID={`inbox.usage-notice.${props.entry.artifact.id}`}
            title={described?.title ?? props.entry.header.title}
            {...(described && notice ? {
                facts: [described.detail],
                mark: <ConnectedServiceMark legacyServiceId={qualified ? null : notice.serviceId} service={qualified} size="inline" />,
                time: <InboxRelativeTime timestamp={described.observedAtMs} />,
            } : {})}
            onPress={open}
            narrow={props.narrow}
            trailingAccessory={<InboxDismissRowMenu testID={`inbox.usage-notice.dismiss.${props.entry.artifact.id}`} onDismiss={dismiss}
                reminder={{ entry: props.entry, onSetReminder: (remindAt, signal) => props.onSetReminder(props.entry, remindAt, signal) }} />}
        />
    );
});
