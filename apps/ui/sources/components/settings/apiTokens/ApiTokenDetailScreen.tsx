import * as React from 'react';
import { Redirect, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';

import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { RecordFacts } from '@/components/ui/lists/RecordFacts';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ApiTokenProfileNotice } from './profile/ApiTokenProfileNotice';
import { useApiTokenProfileState } from './profile/approvalProfileConnectionPresentation';
import { ApiTokenListRetry } from './ApiTokenListRetry';
import { ApiTokenAccessSection } from './record/ApiTokenAccessSection';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { apiTokenDisplayName, buildApiTokenRowPresentation, resolveApiTokenListPresentation, resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';
import type { ApiTokenSettingsToken } from './apiTokenSettingsController';
import { API_TOKENS_COLLECTION_ROOT, API_TOKENS_CONNECT_PATH, apiTokenEmbedDetailPath } from './collection/apiTokensCollection';
import { useApiTokenSettingsNow, useApiTokenSettingsScopeController } from './collection/ApiTokenSettingsScope';
import { useApiTokenOperations } from './useApiTokenOperations';
import { readApiTokenGrantComputerReach } from './grant/apiTokenGrantComputerReach';
import { EncryptedContentRow, readEncryptedContentConsentConnection } from './encryptedContent/EncryptedContentRow';
import { useEncryptedContentConsentWrite } from './encryptedContent/useEncryptedContentConsentWrite';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useSignedInAccountIdentity } from '@/hooks/account/useSignedInAccountIdentity';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatRelativeTime, readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useApiTokenSettingsControllerState } from './useApiTokenSettingsControllerState';

const DAY_MS = 86_400_000;

type RouteParam = string | string[] | undefined;

function formatInstant(at: string): string {
    return formatWithCachedDateTimeFormatter(new Date(at), undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * `/settings/account/api-tokens/[tokenId]`: what one token can do, where, with which models, whether
 * it approves, from which websites, and its content access (plan 01 §6.2). A read view: Edit access
 * opens the grant editor, and Revoke closes the page. An embed-backed token opens Embeds instead.
 */
export const ApiTokenDetailScreen = React.memo(function ApiTokenDetailScreen() {
    const params = useLocalSearchParams<{ tokenId?: RouteParam }>();
    const tokenId = String(Array.isArray(params.tokenId) ? params.tokenId[0] ?? '' : params.tokenId ?? '');
    const controller = useApiTokenSettingsScopeController();
    const state = useApiTokenSettingsControllerState(controller);
    const token = state.tokens.find((candidate) => candidate.tokenId === tokenId) ?? null;
    const router = useRouter();

    if (token?.embedConfig) return <Redirect href={apiTokenEmbedDetailPath(token.tokenId) as never} />;
    if (!token) {
        const presentation = resolveApiTokenListPresentation(state);
        if (presentation === 'skeleton' || state.isRefreshing) {
            return (
                <ItemList>
                    <SettingsPageHeader />
                    <ItemGroup>
                        <ItemLoadStateRows testID="settings-api-token-detail-loading" state={{ kind: 'loading' }} rows={4} lines={2}
                            accessibilityLabel={t('settingsApiTokens.title')} />
                    </ItemGroup>
                </ItemList>
            );
        }
        if (presentation === 'error' || presentation === 'listWithRetry' || presentation === 'emptyWithRetry') {
            return (
                <ItemList>
                    <SettingsPageHeader />
                    <ApiTokenListRetry
                        controller={controller}
                        error={state.listError}
                        testID="settings-api-token-detail-error"
                        retryTestID="settings-api-token-detail-retry"
                        disabled={state.operation !== null}
                    />
                </ItemList>
            );
        }
        return (
            <SurfaceStateCard replacesContent
                testID="settings-api-token-detail-missing"
                kind="unavailable"
                title={t('settingsApiTokens.detail.missingTitle')}
                reason={t('settingsApiTokens.detail.missingBody')}
                action={{
                    label: t('settingsApiTokens.detail.backToTokens'),
                    onPress: () => {
                        const result = runGuardedNavigation(() => router.replace(API_TOKENS_COLLECTION_ROOT as never));
                        if (result !== true) fireAndForget(result, { tag: 'ApiTokenDetailScreen.back' });
                    },
                }}
            />
        );
    }
    return <ApiTokenDetail key={tokenId} token={token} />;
});

const ApiTokenDetail = React.memo(function ApiTokenDetail(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const controller = useApiTokenSettingsScopeController();
    const state = useApiTokenSettingsControllerState(controller);
    const operations = useApiTokenOperations(controller);
    const token = props.token;
    const grant = token.grant;
    const nowMs = useApiTokenSettingsNow();
    const presentation = buildApiTokenRowPresentation({ token, nowMs });
    const busy = state.operation !== null || state.createPending || state.accessEdit?.pending === true;

    const revoke = React.useCallback(async () => {
        if (!(await operations.revoke(token))) return;
        const result = runGuardedNavigation(() => router.replace(API_TOKENS_COLLECTION_ROOT as never));
        if (result !== true) fireAndForget(result, { tag: 'ApiTokenDetail.revoked' });
    }, [operations, router, token]);

    const connection = grant.oauth ?? null;
    const expired = presentation.status === 'expired';
    // The notice above Access then holds the one step that helps: a new approval, or another profile.
    const { state: profileState } = useApiTokenProfileState(token);
    const editable = !expired && profileState.status !== 'unavailable';
    const expiry = token.expiresAt === null ? null : formatInstant(token.expiresAt);
    const serverId = useActiveServerAccountScope()?.serverId ?? '';
    const home = resolveHomeSentenceLabel(serverId ? getServerProfileById(serverId) : null, serverId);
    const account = useSignedInAccountIdentity();
    const usedAtMs = token.lastUsedAt ? Date.parse(token.lastUsedAt) : null;
    const usedNowMs = useSessionListRuntimeDeadlineNowMs(
        React.useCallback((atMs: number) => usedAtMs === null ? null : readRelativeTimeShortRefreshAtMs(usedAtMs, atMs), [usedAtMs]),
        usedAtMs !== null,
    );
    const meta = [
        { key: 'created', text: t(connection ? 'apiTokenRecord.connected' : 'settingsApiTokens.detail.created', { date: formatInstant(token.createdAt) }) },
        // The app's own claim, said beside the name it explains (r5b `m-encrypted`).
        ...(connection && token.labelSource === 'app' ? [{ key: 'name', text: t('mcpOAuthConsent.nameFromApp') }] : []),
        {
            key: 'used',
            text: usedAtMs !== null
                ? t('settingsApiTokens.detail.lastUsed', { date: formatRelativeTime(usedAtMs, usedNowMs) })
                : t('settingsApiTokens.neverUsed'),
        },
    ];

    return (
        <ItemList testID="settings-api-token-detail">
            <SettingsPageHeader
                title={apiTokenDisplayName(token)}
                alwaysShowTitle
                leading={<Icon name={connection ? 'browsers' : 'key'} size={24} color={theme.colors.text.secondary} />}
                meta={meta}
                actions={editable ? (
                    <RoundButton
                        testID="settings-api-token-edit-access"
                        display="secondary"
                        title={t('settingsApiTokens.detail.editAccess')}
                        disabled={busy}
                        onPress={() => operations.editAccess(token)}
                    />
                ) : undefined}
            />

            {expired ? (
                <AttentionBanner
                    testID="settings-api-token-detail-expired"
                    iconName="clock"
                    title={t(connection ? 'apiTokenRecord.expiredTitle' : 'apiTokenRecord.expiredTokenTitle', { date: expiry ?? '' })}
                    description={t(connection ? 'apiTokenRecord.expiredBody' : 'apiTokenRecord.expiredTokenBody', { label: token.label, home })}
                    action={connection ? { label: t('apiTokenRecord.reconnect'), testID: 'settings-api-token-detail-reconnect', display: 'default',
                        onPress: () => router.push(API_TOKENS_CONNECT_PATH) } : null}
                />
            ) : <ApiTokenProfileNotice token={token} controller={controller} onEditAccess={() => operations.editAccess(token)} />}

            <ApiTokenAccessSection token={token} home={home}>
                <ApiTokenEncryptedContent token={token} />
            </ApiTokenAccessSection>

            <ItemGroup surface="none" title={t(connection ? 'apiTokenRecord.connection' : 'apiTokenRecord.token')}>
                <RecordFacts testID="settings-api-token-detail-identity" facts={connection ? [
                    { key: 'account', label: t('apiTokenRecord.signedInAs'), value: account.name, detail: account.hint },
                    { key: 'until', label: t(expired ? 'apiTokenRecord.expired' : 'apiTokenRecord.lastsUntil'), value: expiry ?? t('apiTokenRecord.never'),
                        ...(expiry && !expired ? { detail: t('apiTokenRecord.lastsUntilDetail') } : {}) },
                    { key: 'app', label: t('apiTokenRecord.app'), value: token.label,
                        // Who the name comes from is the Home's record; a key from before it was kept says neither.
                        detail: t(token.labelSource === 'app' ? 'apiTokenRecord.appDetail'
                            : token.labelSource === 'person' ? 'apiTokenRecord.appDetailPerson' : 'apiTokenRecord.appDetailUnknown') },
                    { key: 'how', label: t('apiTokenRecord.how'), value: t('apiTokenRecord.howValue'), detail: t('apiTokenRecord.howDetail') },
                    { key: 'address', label: t('apiTokenRecord.address'), value: connection.resource.replace(/^https:\/\//, ''), code: true },
                ] : [
                    { key: 'account', label: t('apiTokenRecord.createdBy'), value: account.name, detail: account.hint },
                    { key: 'expires', label: t(expired ? 'apiTokenRecord.expired' : 'apiTokenRecord.expires'), value: expiry ?? t('apiTokenRecord.never'),
                        ...(token.expiresAt ? { detail: t('apiTokenRecord.expiresAfter', {
                            count: Math.max(1, Math.round((Date.parse(token.expiresAt) - Date.parse(token.createdAt)) / DAY_MS)) }) } : {}) },
                    { key: 'prefix', label: t('apiTokenRecord.token'), value: presentation.displayPrefix, code: true, detail: t('apiTokenRecord.tokenDetail') },
                    { key: 'websites', label: t('settingsApiTokens.grant.websites.title'),
                        value: grant.origins.length === 0 ? t('settingsApiTokens.detail.noWebsites') : t('settingsApiTokens.summary.websites', { count: grant.origins.length }),
                        names: grant.origins.map((origin) => ({ key: origin, label: origin })) },
                ]} />
                <TechnicalDetailsDisclosure testID="settings-api-token-detail-technical" title={t('apiTokenRecord.developers')}
                    lines={[{ key: 'tokenId', label: t('apiTokenRecord.tokenId'), value: token.tokenId }]} />
            </ItemGroup>

            {token.activeChildCount > 0 ? (
                <ItemGroup title={t('settingsApiTokens.detail.children')} description={t('settingsApiTokens.detail.childrenDescription')}>
                    <Item
                        testID="settings-api-token-detail-children"
                        title={t('settingsApiTokens.detail.childrenCount', { count: token.activeChildCount })}
                        subtitle={t('settingsApiTokens.detail.childrenConsequence')}
                        mode="info"
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}

            <ItemGroup surface="none" title={t('apiTokenRecord.disconnect')} description={t('apiTokenRecord.disconnectDetail', { label: token.label })}>
                <SectionButtonRow testID="settings-api-token-detail-closing">
                    <RoundButton
                        testID="settings-api-token-revoke"
                        size="small"
                        display="destructive"
                        title={t('apiTokenRecord.revokeNamed', { label: token.label })}
                        disabled={busy}
                        loading={state.operation === 'revoke' && state.operationTokenId === token.tokenId}
                        onPress={() => void revoke()}
                    />
                </SectionButtonRow>
            </ItemGroup>
        </ItemList>
    );
});

/** Allow encrypted content, for an assistant connection on an encrypted Account (r5b `m-encrypted`, `m-encrypted-older`). */
function ApiTokenEncryptedContent(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const connection = readEncryptedContentConsentConnection(props.token);
    return connection ? <EligibleApiTokenEncryptedContent token={props.token} resource={connection.resource} /> : null;
}

function EligibleApiTokenEncryptedContent(props: Readonly<{ token: ApiTokenSettingsToken; resource: string }>) {
    const accountMode = useAccountEncryptionMode();
    if (accountMode !== 'e2ee') return null;
    return <ApiTokenEncryptedContentSwitch token={props.token} resource={props.resource} />;
}

function ApiTokenEncryptedContentSwitch(props: Readonly<{ token: ApiTokenSettingsToken; resource: string }>) {
    const controller = useApiTokenSettingsScopeController();
    const scope = useActiveServerAccountScope();
    const consent = useEncryptedContentConsentWrite(controller, props.token, scope);
    const serverId = scope?.serverId ?? '';
    const home = resolveHomeSentenceLabel(serverId ? getServerProfileById(serverId) : null, serverId);
    const oauth = props.token.grant.oauth;
    // A consent without its proof (a connection from before the choice) is refused by the Machine, so it shows off.
    const recorded = oauth?.encryptedContent === 'via_home' && oauth.encryptedContentProof !== undefined;
    return (
        <EncryptedContentRow
            testID="settings-api-token-detail-encrypted-content"
            presentation="manage"
            computerReach={readApiTokenGrantComputerReach(props.token.grant)}
            resource={props.resource}
            home={home}
            value={recorded}
            pending={consent.pending}
            recoveryMessage={oauth?.encryptedContentProof === undefined ? t('apiTokenRecord.saveAccessForComputerCalls') : undefined}
            failureMessage={consent.failure ? t(resolveApiTokenOperationErrorMessageKey(consent.failure.errorCode, 'consent')) : undefined}
            onValueChange={(next) => { void consent.write(next); }}
        />
    );
}
