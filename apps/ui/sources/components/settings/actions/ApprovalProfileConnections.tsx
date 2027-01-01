import * as React from 'react';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { ApiTokenSettingsScope, useApiTokenSettingsScopeController, useOptionalApiTokenSettingsState } from '@/components/settings/apiTokens/collection/ApiTokenSettingsScope';
import { apiTokenRowHref } from '@/components/settings/apiTokens/collection/apiTokensCollection';
import { describeApiTokenProfileState, describeApplyFailure, useApiTokenProfileState } from '@/components/settings/apiTokens/profile/approvalProfileConnectionPresentation';
import { useApiTokenSettingsControllerState } from '@/components/settings/apiTokens/useApiTokenSettingsControllerState';
import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { listApprovalProfileConnections, readApiTokenProfileState, retryApprovalProfileConnections, useApprovalProfileApplyProgress } from '@/sync/engine/settings/approvalProfileConnections';
import { useSessionRowFacts } from '@/sync/store/hooks';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { formatRelativeTime, readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';

const TEST_ID = 'settings-actions:approval-profile-connections';

/**
 * On one Action's page in a profile, a save there can stop keys too: the result shows beside the control that saved it.
 * Only keys left behind need the list, for their names.
 */
export const ApprovalProfileSaveResult = React.memo(function ApprovalProfileSaveResult(props: Readonly<{ profileId: string }>) {
    const { news, dismiss, progress } = useApprovalProfileNews(useActiveServerAccountScope(), props.profileId);
    if (!progress) return null;
    if (progress.running) return <UpdatingBanner />;
    if (progress.failure) return <ApiTokenSettingsScope><ApprovalProfileConnectionsNotice profileId={props.profileId} /></ApiTokenSettingsScope>;
    return news ? <UpdatedBanner count={progress.updatedCount} onDismiss={dismiss} /> : null;
});

/** "Updated" is news about an update that ended while the page was open, never about one from before. */
function useApprovalProfileNews(scope: ServerAccountScope | null, profileId: string) {
    const progress = useApprovalProfileApplyProgress(scope, profileId);
    const [known, setKnown] = React.useState(progress?.running ? null : progress);
    return { progress, news: progress !== known && !progress?.running && !progress?.failure && (progress?.updatedCount ?? 0) > 0,
        dismiss: () => setKnown(progress) };
}

const UpdatingBanner = () => <AttentionBanner testID={TEST_ID} tone="neutral" iconName="arrows-clockwise" announce="status"
    title={t('approvalProfileConnections.updatingConnections')} />;

const UpdatedBanner = (props: Readonly<{ count: number; onDismiss: () => void }>) => (
    <AttentionBanner testID={`${TEST_ID}:updated`} tone="neutral" iconName="check-circle" announce="status"
        title={t('approvalProfileConnections.allUpdated', { count: props.count })} onDismiss={props.onDismiss} />
);

/**
 * What the last save did to the keys on this profile (lab r4 `p-failed`). It says they were updated only when they were;
 * otherwise it names the ones the Home still refuses, with one Retry. A profile someone else can edit stops its keys
 * in a way no update ends, so that is said apart, with the way to another profile.
 */
export const ApprovalProfileConnectionsNotice = React.memo(function ApprovalProfileConnectionsNotice(props: Readonly<{ profileId: string }>) {
    const { profileId } = props;
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const controller = useApiTokenSettingsScopeController();
    const { listError, phase, tokens } = useApiTokenSettingsControllerState(controller);
    const { news, dismiss, progress } = useApprovalProfileNews(scope, profileId);
    // The update the shown list was read after. Until that read ends, the list may be from before it.
    const [listedAfter, setListedAfter] = React.useState(progress?.running ? null : progress);
    React.useEffect(() => {
        if (!scope || !progress || progress.running || progress === listedAfter) return;
        void controller.refreshAfterChange(scope).finally(() => setListedAfter(progress));
    }, [controller, listedAfter, progress, scope]);
    if (progress && (progress.running || progress !== listedAfter)) return <UpdatingBanner />;

    const listed = phase === 'ready' && listError === null;
    const failure = progress?.failure ?? null;
    const retryAction = { label: t('common.retry'), testID: `${TEST_ID}:retry`, display: 'default' as const,
        onPress: () => { if (scope) void retryApprovalProfileConnections(scope, profileId); } };
    const connections = listed ? listApprovalProfileConnections(tokens, profileId) : [];
    const stopped = connections.filter((token) => readApiTokenProfileState(token).status === 'out_of_date');
    const shared = failure === 'not_owner_exclusive';
    const waiting = shared ? [] : stopped;
    const blocked = connections.filter((token) => shared && stopped.includes(token) || readApiTokenProfileState(token).status === 'unavailable');
    const namesOf = (keys: readonly ApiTokenSettingsToken[]) => keys.every((token) => token.label) ? keys.map((token) => token.label).join(', ') : null;
    const [waitingNames, blockedNames] = [namesOf(waiting), namesOf(blocked)];
    const updated = connections.length - blocked.length - waiting.length;
    const waitingNotice = waiting.length > 0 ? (
        <AttentionBanner
            testID={TEST_ID}
            iconName="warning-circle"
            announce="status"
            title={t('approvalProfileConnections.partialTitle', { updated, total: updated + waiting.length })}
            description={[
                // A name this device can't open leaves what it means, which is still true.
                waitingNames ? t('approvalProfileConnections.partialBody', { names: waitingNames }) : t('approvalProfileConnections.unreadBody'),
                failure ? describeApplyFailure(failure) : null,
            ].filter(Boolean).join(' ')}
            action={retryAction}
        />
    ) : null;
    const blockedNotice = blocked.length > 0 || shared && listError !== null ? (
        <AttentionBanner
            testID={`${TEST_ID}:shared`}
            iconName="warning-circle"
            announce="status"
            title={t('approvalProfileConnections.sharedProfileTitle')}
            description={blockedNames ? t('approvalProfileConnections.sharedProfileBody', { names: blockedNames })
                : describeApplyFailure('not_owner_exclusive')}
            action={blocked[0] ? { label: t('approvalProfileConnections.choose'), testID: `${TEST_ID}:choose`,
                onPress: () => router.push(apiTokenRowHref(blocked[0]!)) } : null}
        />
    ) : null;
    if (waitingNotice || blockedNotice) return <>{waitingNotice}{blockedNotice}</>;
    if (failure && listError !== null) {
        return (
            <AttentionBanner testID={TEST_ID} iconName="warning-circle" announce="status"
                title={t('approvalProfileConnections.unreadTitle')}
                description={`${t('approvalProfileConnections.unreadBody')} ${describeApplyFailure(failure)}`}
                action={retryAction} />
        );
    }
    return news && progress ? <UpdatedBanner count={progress.updatedCount} onDismiss={dismiss} /> : null;
});

/** Who a profile decides for: the enclosing collection's keys on it, and my Sessions loaded on this device that chose it. */
export function useApprovalProfileUsers(profileId: string | null) {
    const state = useOptionalApiTokenSettingsState();
    const tokens = state?.tokens;
    const connections = React.useMemo(() => tokens && profileId ? listApprovalProfileConnections(tokens, profileId) : [], [profileId, tokens]);
    const project = React.useCallback((session: Session) => profileId !== null && parseApprovalProfileIdV1(readSessionOwnerMetadataView(session)?.approvalProfileId).profileId === profileId
        ? [session.id, getSessionName(session)] as const : null, [profileId]);
    return { connections, sessions: useSessionRowFacts(project) };
}

/** Used by: each key and assistant the profile decides for, opening its own page, where a stopped one is put right. */
export const ApprovalProfileUsedBy = React.memo(function ApprovalProfileUsedBy(props: Readonly<{ profileId: string }>) {
    const controller = useApiTokenSettingsScopeController();
    const state = useApiTokenSettingsControllerState(controller);
    const { connections, sessions: chosen } = useApprovalProfileUsers(props.profileId);
    const serverId = useActiveServerAccountScope()?.serverId;
    const isVisible = useSessionRecordingVisibility(chosen.length > 0);
    // A Session hidden while the screen is shared is counted, never named.
    const sessionNames = chosen.map(([sessionId, name]) => isVisible({ sessionId, serverId }) ? name : t('settings.session'));
    const loading = state.tokens.length === 0 && (state.phase === 'idle' || state.phase === 'loading');
    const unreadable = state.tokens.length === 0 && state.phase === 'error';
    return (
        <ItemGroup testID="settings-actions:approval-profile-used-by" title={t('approvalProfileConnections.usedByTitle')}
            description={t('approvalProfileConnections.usedByDescription')}>
            {loading || unreadable ? (
                <ItemLoadStateRows testID="settings-actions:approval-profile-used-by:load" rows={1} lines={2}
                    accessibilityLabel={t('approvalProfileConnections.usedByTitle')}
                    state={loading ? { kind: 'loading' } : { kind: 'failed', reason: t('common.requestFailed'), onRetry: controller.refresh }} />
            ) : connections.length === 0 && chosen.length === 0 ? (
                <Item testID="settings-actions:approval-profile-used-by:none" title={t('approvalProfileConnections.usedByNone')} mode="info" showChevron={false} />
            ) : connections.map((token) => <ApprovalProfileConnectionRow key={token.tokenId} token={token} />)}
            {chosen.length > 0 ? (
                <Item testID="settings-actions:approval-profile-used-by:sessions" title={t('approvalProfileConnections.sessions', { count: chosen.length })}
                    subtitle={sessionNames.join(', ')} subtitleLines={1} icon={<Icon name="terminal" />} mode="info" showChevron={false} />
            ) : null}
        </ItemGroup>
    );
});

const ApprovalProfileConnectionRow = React.memo(function ApprovalProfileConnectionRow(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const router = useRouter();
    const { token } = props;
    const { state } = useApiTokenProfileState(token);
    const usedAtMs = token.lastUsedAt ? Date.parse(token.lastUsedAt) : null;
    const nowMs = useSessionListRuntimeDeadlineNowMs(
        React.useCallback((atMs: number) => usedAtMs === null ? null : readRelativeTimeShortRefreshAtMs(usedAtMs, atMs), [usedAtMs]),
        usedAtMs !== null,
    );
    return (
        <Item
            testID={`settings-actions:approval-profile-used-by:${token.tokenId}`}
            title={token.label}
            subtitle={[
                t(token.grant.oauth ? 'approvalProfileConnections.assistant' : 'approvalProfileConnections.apiToken'),
                usedAtMs !== null ? t('settingsApiTokens.detail.lastUsed', { date: formatRelativeTime(usedAtMs, nowMs) }) : t('settingsApiTokens.neverUsed'),
            ].join(' · ')}
            icon={<Icon name={token.grant.oauth ? 'browsers' : 'key'} />}
            detail={describeApiTokenProfileState(state) ?? undefined}
            onPress={() => router.push(apiTokenRowHref(token))}
        />
    );
});
