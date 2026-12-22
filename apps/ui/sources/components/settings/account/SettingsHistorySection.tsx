import React from 'react';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountSettingsHistory } from '@/sync/api/account/apiAccountSettingsHistory';
import { AccountSettingsHistoryRestoreResultSchema } from '@/sync/engine/settings/accountSettingsHistoryRestoreResult';
import { SETTINGS_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/sync-client';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ACCOUNT_SETTINGS } from './accountSettings';
import { formatAccountSettingsHistoryRestoreConflict } from './accountSettingsHistoryRestorePresentation';
import { storage } from '@/sync/domains/state/storageStore';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { Item } from '@/components/ui/lists/Item';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { StyleSheet } from 'react-native-unistyles';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

function formatRecordedAt(value: string): string {
    const date = new Date(value);
    return Number.isFinite(date.getTime())
        ? formatWithCachedDateTimeFormatter(date, undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : value;
}

/**
 * The Account Settings history/restore surface inside the existing Account
 * settings screen. Restore is the one client-side classification-aware owner
 * (`restoreAccountSettingsFromHistorySnapshot`): it opens the recorded
 * envelope in its recorded mode, preserves untransferred current entity
 * sources, excludes opened active destinations, reseals to the current mode,
 * and submits through the ordinary
 * whole-document CAS. This section adds presentation only — no second
 * restore writer, router, or history store.
 */
export const SettingsHistorySection = React.memo(function SettingsHistorySection(params: Readonly<{
    credentials: AuthCredentials | null;
    /** Injected by the enclosing `ItemGroup`: this section is one disclosure row of it. */
    showDivider?: boolean;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    const [snapshots, setSnapshots] = React.useState<Readonly<{ scope: AccountSettingsScope | null }> & (
        | Readonly<{ owner: AuthCredentials | null; status: 'loading' }>
        | Readonly<{ owner: AuthCredentials; status: 'empty' }>
        | Readonly<{ owner: AuthCredentials; status: 'unavailable' }>
        | Readonly<{ owner: AuthCredentials; status: 'ready'; versions: readonly number[]; recordedAtByVersion: ReadonlyMap<number, string> }>
    )>({ owner: null, scope: null, status: 'loading' });
    const [restoringVersion, setRestoringVersion] = React.useState<number | null>(null);
    const settingsScope = useAccountSettingsScope();
    const action = useMountedActionExecution(settingsScope);
    const mountedRef = React.useRef(true);
    const listRequest = React.useRef<AbortController | null>(null);
    const credentialsRef = React.useRef(params.credentials);
    credentialsRef.current = params.credentials;

    const isCurrent = React.useCallback((credentials: AuthCredentials, scope: AccountSettingsScope) => (
        mountedRef.current
        && credentialsRef.current === credentials
        && areAccountSettingsScopesEqual(storage.getState().settingsScope, scope)
    ), []);

    const refresh = React.useCallback(async (credentials: AuthCredentials, scope: AccountSettingsScope, signal?: AbortSignal) => {
        if (signal?.aborted || !isCurrent(credentials, scope)) return;
        const result = await fetchAccountSettingsHistory(credentials, { settingsScope: scope, signal });
        if (signal?.aborted || !isCurrent(credentials, scope)) return;
        if (result.status !== 'ready' || result.snapshots.length === 0) {
            setSnapshots(result.status !== 'ready'
                ? { owner: credentials, scope, status: 'unavailable' }
                : { owner: credentials, scope, status: 'empty' });
            return;
        }
        // Newest first: restore goes back to a previous point in time.
        const ordered = [...result.snapshots].sort((left, right) => right.version - left.version);
        setSnapshots({
            owner: credentials,
            scope,
            status: 'ready',
            versions: ordered.map((snapshot) => snapshot.version),
            recordedAtByVersion: new Map(ordered.map((snapshot) => [snapshot.version, snapshot.createdAt])),
        });
    }, [isCurrent]);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        setRestoringVersion(null);
    }, [params.credentials, settingsScope]);

    React.useEffect(() => {
        const credentials = params.credentials;
        if (!expanded || !credentials || !settingsScope) return;
        const controller = new AbortController();
        listRequest.current = controller;
        setSnapshots({ owner: credentials, scope: settingsScope, status: 'loading' });
        void refresh(credentials, settingsScope, controller.signal);
        return () => {
            listRequest.current = null;
            controller.abort();
        };
    }, [expanded, params.credentials, settingsScope, refresh]);

    if (!params.credentials) return null;
    const visibleSnapshots = snapshots.owner === params.credentials
        && areAccountSettingsScopesEqual(snapshots.scope, settingsScope)
        ? snapshots
        : { owner: params.credentials, status: 'loading' as const };

    const handleRestore = (historyVersion: number): void => {
        void (async () => {
            const credentials = params.credentials;
            const expectedSettingsScope = settingsScope;
            if (!credentials || !expectedSettingsScope) return;
            if (!isCurrent(credentials, expectedSettingsScope)) return;
            // Read at press time: the version being replaced is the current one.
            const expectedSettingsVersion = storage.getState().settingsVersion ?? 0;
            setRestoringVersion(historyVersion);
            let refreshHistory = true;
            try {
                const invocation = await action.execute(SETTINGS_INVOKE_ACTION_ID_V1, {
                    anchor: ACCOUNT_SETTINGS.settings.settingsHistory.anchor,
                    input: { kind: 'account_settings_history_restore', historyVersion, expectedSettingsVersion },
                });
                if (!isCurrent(credentials, expectedSettingsScope)) return;
                if (!invocation.ok) {
                    if (isActionApprovalDeclinedErrorCode(invocation.errorCode)) {
                        refreshHistory = false;
                        return;
                    }
                    await Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(
                        invocation, t('settingsAccount.history.unavailableBody'),
                    ));
                    return;
                }
                const outcome = SettingsDeclarationActionOutputSchemasV1[SETTINGS_INVOKE_ACTION_ID_V1].parse(invocation.result);
                if (outcome.status === 'cancelled') return;
                if (outcome.status === 'unavailable') {
                    const messageKey = outcome.reason === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED
                        ? 'machineDetailPage.recovery.enrollmentRequired'
                        : outcome.reason === 'history_invalid'
                            ? 'settingsAccount.history.invalidBody' : 'settingsAccount.history.unavailableBody';
                    await Modal.alert(t('common.error'), t(messageKey));
                    return;
                }
                const result = AccountSettingsHistoryRestoreResultSchema.parse(outcome.value);
                refreshHistory = result.status !== 'unchanged';
                if (result.status === 'conflict') {
                    await Modal.alert(
                        t('settingsAccount.history.conflictTitle'),
                        formatAccountSettingsHistoryRestoreConflict(result.currentSettingsVersion),
                    );
                    return;
                }
                if (result.status === 'outcomeUnknown') {
                    await Modal.alert(
                        t('common.error'),
                        t('settingsAccount.history.outcomeUnknownBody'),
                    );
                    return;
                }
                await Modal.alert(
                    t('settingsAccount.history.restoredTitle'),
                    t(result.status === 'unchanged'
                        ? 'settingsAccount.history.unchangedBody'
                        : 'settingsAccount.history.restoredBody'),
                );
            } catch {
                if (!isCurrent(credentials, expectedSettingsScope)) return;
                await Modal.alert(t('common.error'), t('settingsAccount.history.unavailableBody'));
            } finally {
                if (isCurrent(credentials, expectedSettingsScope)) {
                    setRestoringVersion(null);
                    const controller = listRequest.current;
                    if (refreshHistory && controller) void refresh(credentials, expectedSettingsScope, controller.signal);
                }
            }
        })();
    };

    const newestVersion = visibleSnapshots.status === 'ready' ? visibleSnapshots.versions[0] : undefined;
    const newestRecordedAt = newestVersion === undefined || visibleSnapshots.status !== 'ready'
        ? undefined
        : visibleSnapshots.recordedAtByVersion.get(newestVersion);
    const summary = visibleSnapshots.status === 'ready'
        ? t('settingsAccount.history.summary', {
            count: visibleSnapshots.versions.length,
            latest: newestRecordedAt ? formatRecordedAt(newestRecordedAt) : String(newestVersion),
        })
        : visibleSnapshots.status === 'empty'
            ? t('settingsAccount.history.empty')
            : visibleSnapshots.status === 'unavailable'
                ? t('settingsAccount.history.unavailable')
                : t('settingsAccount.history.loading');

    return (
        <ExpandableItem
            testID="settings-account-history"
            expanded={expanded}
            onExpandedChange={(open) => {
                if (!open) listRequest.current?.abort();
                setExpanded(open);
            }}
            showDivider={params.showDivider}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    title={t('settingsAccount.history.title')}
                    subtitle={expanded ? summary : undefined}
                />
            )}
        >
            <SectionContentRow>
                <Text style={styles.explanation}>{t('settingsAccount.history.footer')}</Text>
            </SectionContentRow>
            {/* The header's summary already says loading, empty or unavailable: the body only holds the versions' place. */}
            {visibleSnapshots.status === 'loading' ? (
                <ItemLoadStateRows testID="settings-account-history-loading" state={{ kind: 'loading' }} rows={2}
                    accessibilityLabel={t('settingsAccount.history.loading')} />
            ) : null}
            {visibleSnapshots.status === 'ready' ? visibleSnapshots.versions.map((version) => {
                const recordedAt = visibleSnapshots.recordedAtByVersion.get(version);
                return (
                    <Item
                        key={version}
                        title={recordedAt ? formatRecordedAt(recordedAt) : t('settingsAccount.history.entryVersion', { version: String(version) })}
                        subtitle={recordedAt ? t('settingsAccount.history.entryVersion', { version: String(version) }) : undefined}
                        showChevron={false}
                        rightElementOutsidePressable
                        rightElement={(
                            <RoundButton
                                testID={`settings-account-history-restore-${version}`}
                                size="small"
                                display="secondary"
                                title={t('settingsAccount.history.restoreConfirmAction')}
                                loading={restoringVersion === version}
                                disabled={restoringVersion !== null}
                                accessibilityLabel={t('settingsAccount.history.entryTitle', { version: String(version) })}
                                accessibilityHint={t('settingsAccount.history.restoreConfirmBody')}
                                onPress={() => handleRestore(version)}
                            />
                        )}
                    />
                );
            }) : null}
        </ExpandableItem>
    );
});

const styles = StyleSheet.create((theme) => ({
    explanation: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
}));
