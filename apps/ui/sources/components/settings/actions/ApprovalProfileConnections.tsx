import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { ApiTokenSettingsScope, useApiTokenSettingsScopeController } from '@/components/settings/apiTokens/collection/ApiTokenSettingsScope';
import { apiTokenRowHref } from '@/components/settings/apiTokens/collection/apiTokensCollection';
import { describeApiTokenProfileState, describeApplyFailure, readApplyFailure, useApiTokenProfileState } from '@/components/settings/apiTokens/profile/approvalProfileConnectionPresentation';
import { useApiTokenSettingsControllerState } from '@/components/settings/apiTokens/useApiTokenSettingsControllerState';
import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { applyApprovalProfileToApiTokens, listApprovalProfileConnections, readApiTokenProfileState, useApprovalProfileApplyProgress } from '@/sync/engine/settings/approvalProfileConnections';
import { useSessionRowFacts } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { getSessionName } from '@/utils/sessions/sessionUtils';

const TEST_ID = 'settings-actions:approval-profile-connections';

/**
 * On one Action's page in a profile, a save there can stop keys too: the result shows beside the control that saved it.
 * The save supplies its key rows, so opening the page costs no request.
 */
export const ApprovalProfileSaveResult = React.memo(function ApprovalProfileSaveResult(props: Readonly<{ profileId: string }>) {
    const progress = useApprovalProfileApplyProgress(useActiveServerAccountScope(), props.profileId);
    // Progress from before the page opened stays the same record; only a save run since then is news here.
    const [progressAtOpen] = React.useState(progress);
    if (!progress || !progress.connectionsUnread && Object.keys(progress.connections).length === 0) return null;
    if (progress.running) {
        return <AttentionBanner testID={TEST_ID} tone="neutral" iconName="arrows-clockwise" announce="status"
            title={t('approvalProfileConnections.updatingConnections')} />;
    }
    return <ApiTokenSettingsScope readOnMount={false}><ApprovalProfileConnectionsNotice profileId={props.profileId}
        afterSave={progress === progressAtOpen ? undefined : true} /></ApiTokenSettingsScope>;
});

/**
 * What the last save did to the keys on this profile (lab r4 `p-failed`). It says they were updated only when every one
 * was; otherwise it names the ones the Home still refuses, with one Retry. A profile someone else can edit stops its keys
 * in a way no update ends, so that is said apart, with the way to another profile.
 */
export const ApprovalProfileConnectionsNotice = React.memo(function ApprovalProfileConnectionsNotice(props: Readonly<{ profileId: string; afterSave?: true }>) {
    const { profileId, afterSave } = props;
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const controller = useApiTokenSettingsScopeController();
    const { isRefreshing, listError, phase, tokens } = useApiTokenSettingsControllerState(controller);
    const progress = useApprovalProfileApplyProgress(scope, profileId);
    const running = progress?.running === true;
    // "Updated" is news about a save made while the page was open, never about one from before.
    const [watched, setWatched] = React.useState(running || afterSave === true);
    const [readSinceRun, setReadSinceRun] = React.useState(!running && !afterSave);
    const [retrying, setRetrying] = React.useState(false);
    const updating = running || retrying;
    const wasUpdating = React.useRef(updating || afterSave === true);
    const readAgain = useEventCallback(async () => {
        if (scope && await controller.refreshAfterChange(scope)) setReadSinceRun(true);
    });
    const acceptRun = useEventCallback(async () => {
        if (!scope || !progress) return;
        const gone = Object.keys(progress.connections).filter(tokenId => progress.connections[tokenId] === 'connection_gone');
        const adopted = await controller.adoptUpdatedTokens(scope, Object.values(progress.tokens), gone);
        if (progress.uncertain.length > 0) {
            if (await controller.refreshAfterChange(scope)) setReadSinceRun(true);
        }
        else if (adopted && !progress.connectionsUnread) setReadSinceRun(true);
    });
    React.useEffect(() => {
        if (updating) { setWatched(true); setReadSinceRun(false); }
        else if (wasUpdating.current) void acceptRun();
        wasUpdating.current = updating;
    }, [acceptRun, updating]);

    // Once the list was read after the last update, the Home's grants decide. Until then, what each update reported does:
    // the list may be missing (the same lost connection) or from before that update.
    const listed = readSinceRun && phase === 'ready' && !isRefreshing && listError === null;
    const recorded = progress?.connections ?? {};
    const connections = listApprovalProfileConnections(tokens, profileId);
    const connectionById = new Map(connections.map((token) => [token.tokenId, token]));
    const labelOf = new Map(tokens.map((token) => [token.tokenId, token.label]));
    const tokenIds = [...new Set([...connections.map(({ tokenId }) => tokenId), ...(listed ? [] : Object.keys(recorded))])];
    const updated: string[] = [];
    const waiting: string[] = [];
    const blocked: string[] = [];
    for (const tokenId of tokenIds) {
        const token = connectionById.get(tokenId);
        const status = token ? readApiTokenProfileState(token, progress).status : null;
        const failure = readApplyFailure(progress, tokenId);
        if (!listed && recorded[tokenId] === 'updated') updated.push(tokenId);
        else if (!listed && failure === 'connection_gone') continue;
        else if (status === 'unavailable' || failure === 'not_owner_exclusive' && (!listed || status === 'out_of_date')) blocked.push(tokenId);
        else if (status === 'out_of_date' || !listed && failure !== null) waiting.push(tokenId);
        else updated.push(tokenId);
    }
    const namesOf = (ids: readonly string[]) => ids.flatMap((tokenId) => labelOf.get(tokenId) ?? []).join(', ');

    const retry = useEventCallback(async () => {
        if (!scope || retrying) return;
        setRetrying(true);
        try {
            // Retry only brings keys still on this profile up to date; one moved to another profile is left alone.
            await applyApprovalProfileToApiTokens({ scope, tokenIds: waiting, profileId, retry: true });
        } finally {
            setRetrying(false);
        }
    });

    const touched = Object.values(recorded);
    if (updating) {
        return touched.length === 0 ? null : <AttentionBanner testID={TEST_ID} tone="neutral" iconName="arrows-clockwise" announce="status"
            title={t('approvalProfileConnections.updatingConnections')} />;
    }
    const retryAction = (onPress: () => void) => ({ label: t('common.retry'), testID: `${TEST_ID}:retry`, display: 'default' as const, onPress });
    const reason = waiting.map((tokenId) => readApplyFailure(progress, tokenId)).find((failure) => failure !== null) ?? null;
    const waitingNotice = waiting.length > 0 ? (
        <AttentionBanner
            testID={TEST_ID}
            iconName="warning-circle"
            announce="status"
            title={t('approvalProfileConnections.partialTitle', { updated: updated.length, total: updated.length + waiting.length })}
            description={[
                // Without the list there are no names; what it means for them is still true.
                waiting.every((tokenId) => labelOf.has(tokenId)) ? t('approvalProfileConnections.partialBody', { names: namesOf(waiting) })
                    : t('approvalProfileConnections.unreadBody'),
                reason ? describeApplyFailure(reason) : null,
            ].filter(Boolean).join(' ')}
            action={retryAction(() => { void retry(); })}
        />
    ) : null;
    const blockedIds = new Set(blocked);
    const blockedToken = blockedIds.size > 0 ? tokens.find((token) => blockedIds.has(token.tokenId)) : undefined;
    const blockedNotice = blocked.length > 0 ? (
        <AttentionBanner
            testID={`${TEST_ID}:shared`}
            iconName="warning-circle"
            announce="status"
            title={t('approvalProfileConnections.sharedProfileTitle')}
            description={blocked.every((tokenId) => labelOf.has(tokenId)) ? t('approvalProfileConnections.sharedProfileBody', { names: namesOf(blocked) })
                : describeApplyFailure('not_owner_exclusive')}
            action={blockedToken ? { label: t('approvalProfileConnections.choose'), testID: `${TEST_ID}:choose`,
                onPress: () => router.push(apiTokenRowHref(blockedToken)) } : null}
        />
    ) : null;
    if (waitingNotice || blockedNotice) return <>{waitingNotice}{blockedNotice}</>;
    if (progress?.connectionsUnread && !listed) {
        return (
            <AttentionBanner testID={TEST_ID} iconName="warning-circle" announce="status"
                title={t('approvalProfileConnections.unreadTitle')} description={t('approvalProfileConnections.unreadBody')}
                // Once the list reads, each key left behind names itself above.
                action={retryAction(() => { void readAgain(); })} />
        );
    }
    if (!watched || touched.length === 0 || !touched.every((entry) => entry === 'updated')) return null;
    return <AttentionBanner testID={`${TEST_ID}:updated`} tone="neutral" iconName="check-circle" announce="status"
        title={t('approvalProfileConnections.allUpdated', { count: touched.length })} onDismiss={() => setWatched(false)} />;
});

/** Used by: each key and assistant the profile decides for, opening its own page, where a stopped one is put right. */
export const ApprovalProfileUsedBy = React.memo(function ApprovalProfileUsedBy(props: Readonly<{ profileId: string }>) {
    const controller = useApiTokenSettingsScopeController();
    const state = useApiTokenSettingsControllerState(controller);
    const connections = React.useMemo(() => listApprovalProfileConnections(state.tokens, props.profileId), [props.profileId, state.tokens]);
    const { profileId } = props;
    const serverId = useActiveServerAccountScope()?.serverId;
    const project = React.useCallback((session: Session) => session.metadata?.approvalProfileId === profileId
        ? [session.id, getSessionName(session)] as const : null, [profileId]);
    const chosen = useSessionRowFacts(project);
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
    return (
        <Item
            testID={`settings-actions:approval-profile-used-by:${token.tokenId}`}
            title={token.label}
            subtitle={[
                t(token.grant.oauth ? 'approvalProfileConnections.assistant' : 'approvalProfileConnections.apiToken'),
                token.lastUsedAt ? t('settingsApiTokens.detail.lastUsed', {
                    date: formatWithCachedDateTimeFormatter(new Date(token.lastUsedAt), undefined, { day: 'numeric', month: 'short' }),
                }) : t('settingsApiTokens.neverUsed'),
            ].join(' · ')}
            icon={<Icon name={token.grant.oauth ? 'browsers' : 'key'} />}
            detail={describeApiTokenProfileState(state) ?? undefined}
            onPress={() => router.push(apiTokenRowHref(token))}
        />
    );
});
