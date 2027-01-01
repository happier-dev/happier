import React, { useMemo, useState } from 'react';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { useAuth } from '@/auth/context/AuthContext';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { Item } from '@/components/ui/lists/Item';
import { describeKeyHandoffRefusal } from '@/components/artifacts/teamArtifactCustodyCopy';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { presentEncryptionOnNotice } from './presentSharedReadersEncryptionNotice';
import { chooseStandingPermissions } from './standingPermissions/chooseStandingPermissions';
import { describeKeyChangeOutcome } from './standingPermissions/describeKeyChangeOutcome';
import { withAccount } from './standingPermissions/pausedPermissions';
import { readSavedSignIns } from './standingPermissions/savedSignInNames';
import { MACHINE_PRESETS_ROUTE, machinePresetCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { t } from '@/text';
import { useSetting } from '@/sync/domains/state/storage';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { ACCOUNT_SETTINGS } from './accountSettings';
import { Switch } from '@/components/ui/forms/Switch';
import { readHomeCertificateRecoveryGateway } from '@/auth/flows/authenticationFailure';
import { HappyError } from '@/utils/errors/errors';
import { holdsAccountE2eeMaterial, homeAccountCredentialScope, isLegacyAuthCredentials, isTokenOnlyAuthCredentials, withAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { AccountEncryptionCurrentnessReadinessError, fetchAccountEncryptionMode, getAccountEncryptionModeScopeKey } from '@/sync/api/account/apiAccountEncryptionMode';
import { useAccountEncryptionModeRevision } from './useAccountEncryptionMode';
import { useCanChangeAccountEncryptionMode } from './useCanChangeAccountEncryptionMode';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { AccountEncryptionMigrateInvalidParamsReasonSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { retryPendingAccountEncryptionFirstKeyExternalAuth } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveUiClientEncryptionRequirement } from '@/sync/domains/settings/clientEncryptionRequirement';
import { Icon } from '@/components/ui/icons/Icon';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { AccountEncryptionModeConversionFailureSchema, AccountEncryptionModeConversionResultSchema } from '@/sync/ops/account/convertAccountEncryptionMode';
import { AccountHistoricalEncryptionKeyForgetResultV1Schema, AccountEncryptionAutomationTemplatesRecoverResultV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { useUnistyles } from 'react-native-unistyles';
import { useLayoutPresentationSignal, usePluginSurfaceFocusEligibilityStore } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { captureAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';
import { isInterruptedFirstKeySetupInProgress } from '@/sync/runtime/orchestration/connectionManager';
import { cloudComputersBeforeEncryptionRows, confirmEncryptionSwitch, useCloudComputersBeforeEncryption } from './useCloudComputersBeforeEncryption';
import { keepAccountE2eeMaterial } from '@/sync/ops/account/accountE2eeMaterialCustody';

type AccountEncryptionModePresentation = Readonly<{
    scope: string | null;
    mode: 'e2ee' | 'plain' | null;
    recoveryRequired: boolean;
    /** The Home reports plain while this device's keys are still active. */
    downgradeUnverified: boolean;
}>;


/** A refused switch changed nothing, so it is named as a refusal rather than an error. */
function encryptionRefusalTitle(error: unknown, turningOn = false): string {
    if (error instanceof HappyError && (error.code === 'broker_operation_unavailable' || error.code === 'broker_signer_change_undelivered')) {
        return t(turningOn ? 'settingsAccount.encryptionSwitchBlockedTitle' : 'settingsAccount.encryptionStaysOnTitle');
    }
    return error instanceof HappyError && (error.code === 'plugin_webhooks_pending'
        || error.code === 'pets_not_empty' || error.code === 'artifacts_not_empty')
        ? t('settingsAccount.encryptionSwitchBlockedTitle') : t('common.error');
}
function presentConversionNoticeForFocusedAccount(scope: AccountSettingsScope | null, notice: Parameters<typeof presentEncryptionOnNotice>[0]): boolean {
    // Committing credentials temporarily retires the sync scope. The focused
    // Home and its authenticated Account determine who sees the settled notice.
    const focusedAccount = homeAccountCredentialScope(getActiveServerSnapshot().serverId, getCurrentAuth()?.credentials?.token);
    if (!scope || !areAccountSettingsScopesEqual(scope, focusedAccount)) return false;
    presentEncryptionOnNotice(notice);
    return true;
}

export const AccountEncryptionSettingsSection = React.memo(function AccountEncryptionSettingsSection() {
    const auth = useAuth();
    const { theme } = useUnistyles();
    const executeAction = useMemo(() => createFrontDoorActionExecute(), []);
    const cloudComputers = useCloudComputersBeforeEncryption(executeAction);
    const router = useRouter();
    const clientEncryptionRequirement = useSetting('clientEncryptionRequirementV1');
    const clientEncryptionRequirementLocal = useSetting('clientEncryptionRequirementLocalV1');
    const { setSetting } = useSettingActionFeedback();
    const activeServer = useActiveServerSnapshot();
    const accountEncryptionModeRevision = useAccountEncryptionModeRevision(activeServer.serverId);
    // The presentation follows the Account, Home and key material. Reclassifying
    // this device's custody re-reads the mode without blanking its last value.
    const accountEncryptionScope = auth.credentials
        ? getAccountEncryptionModeScopeKey(holdsAccountE2eeMaterial(auth.credentials)
            ? withAccountE2eeCustody(auth.credentials, 'active') : auth.credentials, activeServer)
        : null;

    const [accountEncryptionPresentation, setAccountEncryptionPresentation] =
        useState<AccountEncryptionModePresentation>({
            scope: null,
            mode: null,
            recoveryRequired: false,
            downgradeUnverified: false,
        });
    const [accountEncryptionModeLoading, setAccountEncryptionModeLoading] = useState(false);
    const [accountEncryptionModeSaving, setAccountEncryptionModeSaving] = useState(false);
    // Every withdrawal the mode owner publishes (a conversion, a push, a reconnect)
    // re-runs the read below, so a retired read is always followed by its successor.
    // This section's own operation owns the presentation while it runs: the
    // withdrawals it causes are read once it settles, never against half-adopted custody.
    const [accountEncryptionModeHeldRevision, setAccountEncryptionModeHeldRevision] = useState(accountEncryptionModeRevision);
    if (!accountEncryptionModeSaving && accountEncryptionModeHeldRevision !== accountEncryptionModeRevision) {
        setAccountEncryptionModeHeldRevision(accountEncryptionModeRevision);
    }
    const accountEncryptionModeReadRevision = accountEncryptionModeSaving
        ? accountEncryptionModeHeldRevision : accountEncryptionModeRevision;
    const accountEncryptionPresentationIsCurrent =
        accountEncryptionScope !== null
        && accountEncryptionPresentation.scope === accountEncryptionScope;
    const accountEncryptionMode = accountEncryptionPresentationIsCurrent
        ? accountEncryptionPresentation.mode
        : null;
    const { canChange: canChangeEncryptionMode, accountOptOut } = useCanChangeAccountEncryptionMode(accountEncryptionMode);
    // A switch the person was offered stays until they leave, also when turning it on was the only change it could make.
    const [encryptionModeOffered, setEncryptionModeOffered] = useState(false);
    if (canChangeEncryptionMode && !encryptionModeOffered) setEncryptionModeOffered(true);
    const presentation = useLayoutPresentationSignal();
    const focus = usePluginSurfaceFocusEligibilityStore();
    const navigation = useDestinationNavigation();
    const mounted = React.useRef(false);
    React.useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    // The destination owner can advance before the departing page commits its new focus props.
    const canPresentConversionDialog = React.useCallback(() =>
        mounted.current && (navigation?.isFocused() ?? focus.read()?.effective ?? presentation.get()),
    [focus, navigation, presentation]);
    React.useEffect(() => presentation.subscribe(() => setEncryptionModeOffered(false)), [presentation]);
    const showEncryptionMode = canChangeEncryptionMode || encryptionModeOffered;
    const accountEncryptionRecoveryRequired =
        accountEncryptionPresentationIsCurrent
        && accountEncryptionPresentation.recoveryRequired;
    const accountEncryptionDowngradeUnverified =
        accountEncryptionPresentationIsCurrent
        && accountEncryptionPresentation.downgradeUnverified;
    const effectiveClientEncryptionRequirement = resolveUiClientEncryptionRequirement({
        syncedSettings: { clientEncryptionRequirementV1: clientEncryptionRequirement },
        localSettings: { clientEncryptionRequirementLocalV1: clientEncryptionRequirementLocal },
    });
    const publishAccountEncryptionPresentation = React.useCallback(
        (
            scope: string | null,
            mode: 'e2ee' | 'plain' | null,
            recoveryRequired = false,
            downgradeUnverified = false,
        ) => {
            // A credential adoption may temporarily withdraw the active runtime;
            // settled results still belong to this presentation's captured scope.
            setAccountEncryptionPresentation(previous => previous.scope === scope ? {
                scope,
                mode,
                recoveryRequired,
                downgradeUnverified,
            } : previous);
        },
        [],
    );
    const firstKeyRecoveryAttemptedTokenRef =
        React.useRef<string | null>(null);

    React.useEffect(() => {
        const credentials = auth.credentials;
        const presentationScope = accountEncryptionScope;
        if (!credentials?.token || !presentationScope) return;
        const target = activeServer.serverId && activeServer.serverUrl
            ? {
                serverId: activeServer.serverId,
                serverUrl: activeServer.serverUrl,
                ...(activeServer.runtimeOrigin ? { runtimeOrigin: activeServer.runtimeOrigin } : {}),
            }
            : undefined;

        let cancelled = false;
        const handleAccountEncryptionModeError = async (
            error: unknown,
        ): Promise<void> => {
            if (cancelled) return;
            // The mode owner withdrew this read. Keep its response refused;
            // retirement does not represent a failed user operation.
            if (error instanceof HappyError && error.code === 'account-encryption-mode-read-retired') return;
            if (isAccountModeDowngradeUnverifiedError(error)) {
                publishAccountEncryptionPresentation(presentationScope, null, false, true);
                return;
            }
            if (
                (error instanceof HappyError && error.code === 'account-encryption-recovery-required')
                || (error instanceof AccountEncryptionCurrentnessReadinessError
                    && error.recipientEnvelopeReadiness.reason === 'encryption_setup_required')
            ) {
                publishAccountEncryptionPresentation(
                    presentationScope,
                    null,
                    true,
                );
                return;
            }
            await Modal.alertAsync(
                encryptionRefusalTitle(error),
                error instanceof HappyError
                    ? error.message
                    : t(
                        'settingsAccount.encryptionUpdateFailed',
                    ),
            );
        };
        setAccountEncryptionModeLoading(true);
        // A same-scope re-read keeps its last settled rows until the read republishes them.
        setAccountEncryptionPresentation(previous => previous.scope === presentationScope
            ? previous
            : { scope: presentationScope, mode: null, recoveryRequired: false, downgradeUnverified: false });
        fetchAccountEncryptionMode(credentials)
            .then(async (res) => {
                if (cancelled) return;
                try {
                    // Account mode alone does not retire keys still held for encrypted history.
                    publishAccountEncryptionPresentation(
                        presentationScope,
                        res.mode,
                    );
                    const recoveryAttemptKey =
                        isLegacyAuthCredentials(credentials)
                            ? [
                                credentials.token,
                                credentials.secret,
                            ].join('\u0000')
                            : credentials.token;
                    if (
                        res.mode !== 'e2ee'
                        || isInterruptedFirstKeySetupInProgress(credentials)
                        || firstKeyRecoveryAttemptedTokenRef.current
                            === recoveryAttemptKey
                    ) {
                        return;
                    }
                    firstKeyRecoveryAttemptedTokenRef.current =
                        recoveryAttemptKey;
                    const replayed =
                        await retryPendingAccountEncryptionFirstKeyExternalAuth({
                            currentCredentials: credentials,
                            persistCredentials:
                                auth.loginWithCredentials,
                            ...(target ? { target } : {}),
                            scopeGuard: { isCurrent: () => !cancelled },
                        });
                    if (!replayed) return;
                    if (!cancelled && replayed.sharedReadersAwaitingEncryption && canPresentConversionDialog()) {
                        presentConversionNoticeForFocusedAccount(homeAccountCredentialScope(activeServer.serverId, credentials.token), { sharedReadersAwaitingEncryption: true });
                    }
                    if (cancelled) return;
                    publishAccountEncryptionPresentation(
                        presentationScope,
                        replayed.mode,
                    );
                } catch (error) {
                    await handleAccountEncryptionModeError(error);
                }
            })
            .catch(handleAccountEncryptionModeError)
            .finally(() => {
                if (cancelled) return;
                setAccountEncryptionModeLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [
        auth.credentials,
        accountEncryptionScope,
        accountEncryptionModeReadRevision,
        activeServer.runtimeOrigin,
        activeServer.serverId,
        activeServer.serverUrl,
        canPresentConversionDialog,
        publishAccountEncryptionPresentation,
    ]);

    const recoverOlderAutomationTemplates = async (): Promise<void> => {
        const settingsScope = getActiveServerAccountScope();
        if (!settingsScope || accountEncryptionModeSaving) return;
        setAccountEncryptionModeSaving(true);
        try {
            const result = await executeAction('account.encryption.automationTemplates.recover', {}, {
                surface: 'ui', serverId: settingsScope.serverId, expectedAccountId: settingsScope.accountId,
            });
            if (!result.ok) {
                if (result.errorCode === 'action_account_scope_changed') return;
                await Modal.alertAsync(t('common.error'), resolveActionExecutionErrorMessage(
                    result, t('settingsAccount.encryptionUpdateFailed'),
                ));
                return;
            }
            const outcome = AccountEncryptionAutomationTemplatesRecoverResultV1Schema.parse(result.result);
            await Modal.alertAsync(t('common.success'), t(outcome.templates.every(template => template.status === 'recovered' || template.status === 'already_plain')
                ? 'settingsAccount.recoverAutomationTemplatesComplete' : 'settingsAccount.recoverAutomationTemplatesRetained'));
        } catch (error) {
            await Modal.alertAsync(t('common.error'), error instanceof HappyError ? error.message : t('settingsAccount.encryptionUpdateFailed'));
        } finally {
            setAccountEncryptionModeSaving(false);
        }
    };

    // A local human decision, deliberately not an Agent-invocable Action: a
    // Home's report alone must never move this device's keys to history.
    const keepEncryptionKeyAsHistory = async (): Promise<void> => {
        const settingsScope = getActiveServerAccountScope();
        const credentials = auth.credentials;
        if (!settingsScope || !credentials || accountEncryptionModeSaving) return;
        setAccountEncryptionModeSaving(true);
        const captured = await captureAccountSettingsRequest({ credentials, settingsScope }).catch(() => null);
        try {
            if (!captured) return;
            const kept = await keepAccountE2eeMaterial({
                credentials: captured.credentials, captured, persistCredentials: auth.loginWithCredentials,
            });
            if (!kept) throw new Error('Account encryption key custody was not saved');
        } catch {
            if (captured?.isCurrent()) await Modal.alertAsync(t('common.error'), t('settingsAccount.keepEncryptionKeyFailed'));
        } finally {
            captured?.dispose();
            setAccountEncryptionModeSaving(false);
        }
    };

    const keepEncryptionKeyRow = accountEncryptionDowngradeUnverified ? (
        <Item
            testID="settings-account-encryption-downgrade"
            title={t('settingsAccount.keepEncryptionKeyTitle')}
            subtitle={t('server.homes.accountModeDowngradeUnverifiedDescription')}
            subtitleLeading={<StatusDot size={6} color={theme.colors.state.warning.foreground} />}
            showChevron={false}
            accessoryLayout="stacked"
            rightElement={<RoundButton testID="settings-account-encryption-keep-key"
                title={t('settingsAccount.keepEncryptionKeyAction')} size="small"
                loading={accountEncryptionModeSaving} action={keepEncryptionKeyAsHistory} />}
        />
    ) : null;

    const forgetHistoricalEncryptionKey = async (): Promise<void> => {
        const settingsScope = getActiveServerAccountScope();
        if (!settingsScope || accountEncryptionModeSaving) return;
        setAccountEncryptionModeSaving(true);
        try {
            const result = await executeAction('account.encryption.historicalKey.forget', {}, {
                surface: 'ui', serverId: settingsScope.serverId, expectedAccountId: settingsScope.accountId,
            });
            if (!result.ok) {
                if (result.errorCode === 'action_account_scope_changed') return;
                await Modal.alertAsync(t('common.error'), resolveActionExecutionErrorMessage(
                    result, t('settingsAccount.forgetEncryptionKeyFailed'),
                ));
                return;
            }
            const outcome = AccountHistoricalEncryptionKeyForgetResultV1Schema.parse(result.result);
            if (outcome.status === 'forgotten') await Modal.alertAsync(t('common.success'), t('settingsAccount.forgetEncryptionKeyComplete'));
        } catch (error) {
            await Modal.alertAsync(t('common.error'), error instanceof HappyError ? error.message : t('settingsAccount.forgetEncryptionKeyFailed'));
        } finally {
            setAccountEncryptionModeSaving(false);
        }
    };

    return (<>
                {/* Analytics Section */}
                {showEncryptionMode && (
                    <ItemGroup title={t('terminal.encryption')}>
                        <SettingRow
                            testID="settings-account-encryption-mode"
                            setting={ACCOUNT_SETTINGS.settings.encryptionMode}
                            {...(accountEncryptionMode === 'e2ee' && !canChangeEncryptionMode ? { subtitle: t('settingsAccount.encryptionStaysOnHere') } : {})}
                            // While the mode is read the switch waits disabled; no "Loading…" value.
                            detail={accountEncryptionModeSaving ? t('identityAdministration.saving') : undefined}
                            loading={accountEncryptionModeSaving}
                            accessibilityLiveRegion={accountEncryptionModeSaving || accountEncryptionModeLoading ? 'polite' : undefined}
                            rightElement={
                                <Switch
                                    testID="settings-account-encryption-mode-switch"
                                    value={(accountEncryptionMode ?? 'e2ee') === 'e2ee'}
                                    disabled={
                                        !canChangeEncryptionMode ||
                                        accountEncryptionModeLoading ||
                                        accountEncryptionModeSaving ||
                                        // Requiring encryption here only stands in the way of turning it off.
                                        (effectiveClientEncryptionRequirement === 'require_e2ee' && accountEncryptionMode === 'e2ee') ||
                                        !auth.credentials ||
                                        accountEncryptionMode == null
                                    }
                                    accessibilityState={{
                                        disabled: accountEncryptionModeSaving,
                                        busy: accountEncryptionModeSaving,
                                    }}
                                    onValueChange={async (enabled) => {
                                        if (!auth.credentials) return;
                                        if (accountEncryptionMode == null) return;
                                        const presentationScope =
                                            accountEncryptionScope;
                                        const nextMode = enabled ? 'e2ee' : 'plain';
                                        const settingsScope = getActiveServerAccountScope();
                                        if (!settingsScope) return;
                                        const isCurrent = () => areAccountSettingsScopesEqual(settingsScope, getActiveServerAccountScope());
                                        setAccountEncryptionModeSaving(true);
                                        announceAccessibilityMessage(t('identityAdministration.saving'));
                                        const input = {
                                            anchor: ACCOUNT_SETTINGS.settings.encryptionMode.anchor,
                                            input: { kind: 'account_encryption_mode_convert', toMode: nextMode },
                                        } as const;
                                        const context = { surface: 'ui', serverId: settingsScope.serverId, expectedAccountId: settingsScope.accountId } as const;
                                        let confirmedReview: string | undefined;
                                        let chosen: Readonly<{ list: string; digests: readonly string[] }> | undefined;
                                        const lifetime = captureActiveServerAccountScopeLifetime();
                                        const readSignIns = async () => lifetime ? await withAccount(lifetime, account => readSavedSignIns(account)) : new Map();
                                        const execute = createFrontDoorActionExecute(undefined, {
                                            confirmEncryptionModeConversion: async ({ retained, reason, audience, optOutUnavailable, signal }) => {
                                                if (!isCurrent() || !canPresentConversionDialog()) return false;
                                                const review = JSON.stringify([retained, audience]);
                                                if (reason === 'initial' && confirmedReview === review) return true;
                                                const question = { actionId: 'settings.invoke', input, context: { ...context, signal },
                                                    ...(optOutUnavailable ? { preview: { accountEncryptionNotice: ACCOUNT_ENCRYPTION_OPT_OUT_UNAVAILABLE } } : {}) } as const;
                                                const agreed = enabled ? await cloudComputers.confirmSwitch(question, retained, audience)
                                                    : await confirmEncryptionSwitch(question, [], false, [], retained);
                                                if (agreed) confirmedReview = review;
                                                return agreed && isCurrent();
                                            },
                                            chooseBrokerPermissions: async (permissions) => {
                                                // The same switch can run twice; the person answers the same list once.
                                                const list = permissions.map(({ permissionDigest }) => permissionDigest).join();
                                                if (chosen?.list === list) return chosen.digests;
                                                const signIns = await readSignIns().catch(() => new Map());
                                                if (!isCurrent() || !canPresentConversionDialog()) return null;
                                                const digests = await chooseStandingPermissions({ permissions, signIns, lifetime });
                                                if (!digests || !isCurrent()) return null;
                                                chosen = { list, digests };
                                                return digests;
                                            },
                                        });
                                        const invoke = async () => {
                                            const invocation = await execute.confirmed('settings.invoke', input, context);
                                            if (!invocation.ok) {
                                                if (!isCurrent() || isActionApprovalDeclinedErrorCode(invocation.errorCode)) return null;
                                                requireActionSuccess(invocation);
                                            }
                                            return SettingsDeclarationActionOutputSchemasV1['settings.invoke'].parse(invocation.result);
                                        };
                                        try {
                                            let outcome: Awaited<ReturnType<typeof invoke>>;
                                            try {
                                                outcome = await invoke();
                                                if (outcome?.status === 'unavailable'
                                                    && outcome.reason === AccountEncryptionMigrateInvalidParamsReasonSchema.def.entries.home_computers_present) {
                                                    if (!canPresentConversionDialog()) return;
                                                    const cleared = await cloudComputers.clear();
                                                    if (cleared === 'stopped') return;
                                                    // The person already said yes to the switch and to what had to go first.
                                                    if (cleared === 'gone') outcome = await invoke();
                                                }
                                            } finally {
                                                setAccountEncryptionModeSaving(false);
                                            }
                                            if (!outcome) return;
                                            if (outcome.status === 'cancelled' || outcome.status === 'interaction_opened') return;
                                            const value = outcome.value;
                                            if (outcome.status === 'unavailable') {
                                                const failure = AccountEncryptionModeConversionFailureSchema.safeParse(value);
                                                const detail = failure.success ? failure.data : null;
                                                if (detail?.mode) {
                                                    publishAccountEncryptionPresentation(presentationScope, detail.mode);
                                                }
                                                const message = detail?.mode ? t('settings.writeContextChanged')
                                                    : describeKeyHandoffRefusal(outcome.reason, detail?.details ?? value) ?? detail?.message ?? '';
                                                throw new HappyError(message, false, {
                                                    code: outcome.reason,
                                                    details: detail?.details ?? value,
                                                    requestId: detail?.requestId,
                                                    ...(detail?.status !== undefined ? { status: detail.status } : {}),
                                                });
                                            }
                                            const converted = AccountEncryptionModeConversionResultSchema.safeParse(value);
                                            if (!converted.success) {
                                                throw new Error('Invalid Account conversion Action result');
                                            }
                                            publishAccountEncryptionPresentation(presentationScope, converted.data.mode);
                                            const { sharedReadersAwaitingEncryption } = converted.data;
                                            const keyChange = await describeKeyChangeOutcome(converted.data.brokerSignerChange, readSignIns);
                                            const keyChangeRoute = keyChange?.route;
                                            const presets = enabled ? cloudComputers.cloudRunsPresets.current : [];
                                            if (!sharedReadersAwaitingEncryption && presets.length === 0 && !keyChange
                                                || !canPresentConversionDialog()
                                                || !presentConversionNoticeForFocusedAccount(settingsScope, { sharedReadersAwaitingEncryption,
                                                    ...(keyChange ? { keyChange: { message: keyChange.message, mode: converted.data.mode,
                                                        ...(keyChangeRoute ? { open: () => router.push(keyChangeRoute) } : {}) } } : {}),
                                                    ...(presets.length > 0 ? { cloudRuns: { presets, open: () => router.push(presets.length === 1
                                                        ? machinePresetCollectionHref({ serverId: settingsScope.serverId, presetId: presets[0]!.id }) : MACHINE_PRESETS_ROUTE) } } : {}) })) {
                                                announceAccessibilityMessage(t('common.success'));
                                            }
                                        } catch (e) {
                                            if (!isCurrent()) return;
                                            if (isAccountModeDowngradeUnverifiedError(e)) {
                                                publishAccountEncryptionPresentation(presentationScope, null, false, true);
                                                return;
                                            }
                                            if (!canPresentConversionDialog()) return;
                                            const genericFailure = `${t('settingsAccount.encryptionUpdateFailed')} ${t('errors.tryAgain')}`;
                                            if (e instanceof HappyError) {
                                                const withRequestId = (message: string) => e.requestId
                                                    ? `${message}\n\n${t('browserDiagnostics.host.devtools.fields.requestId')}: ${e.requestId}`
                                                    : message;
                                                const gatewayUrl = e.code === 'first-key-external-auth-unavailable'
                                                    ? readHomeCertificateRecoveryGateway(e.details) : undefined;
                                                if (gatewayUrl) {
                                                    await Modal.alertAsync(encryptionRefusalTitle(e), withRequestId(t('homesJourneys.certificate.gatewayElsewhere', { address: gatewayUrl })));
                                                    return;
                                                }
                                                if (e.code === 'broker_operation_unavailable' || e.code === 'broker_signer_change_undelivered') {
                                                    await Modal.alertAsync(encryptionRefusalTitle(e, enabled), withRequestId(e.message && e.message !== e.code
                                                        ? e.message : t('settingsAccount.encryptionCloudItemsBlock')));
                                                    return;
                                                }
                                                if (nextMode === 'e2ee') {
                                                    if (
                                                        e.code === AccountEncryptionMigrateInvalidParamsReasonSchema.def.entries.restore_required
                                                    ) {
                                                        await Modal.alertAsync(
                                                            t('settingsAccount.restoreRequiredTitle'),
                                                            withRequestId(t('settingsAccount.restoreRequiredBody')),
                                                            [
                                                                {
                                                                    text: t('navigation.restoreWithSecretKey'),
                                                                    onPress: () => router.push('/restore/manual'),
                                                                },
                                                            ],
                                                        );
                                                        return;
                                                    }
                                                    if (e.code === AccountEncryptionMigrateInvalidParamsReasonSchema.def.entries.key_proof_required) {
                                                        await Modal.alertAsync(t('common.error'), withRequestId(t('settingsAccount.secretKeyMissing')));
                                                        return;
                                                    }
                                                }
                                                const fallback = e.message && e.message !== e.code ? e.message : genericFailure;
                                                await Modal.alertAsync(encryptionRefusalTitle(e), withRequestId(resolveActionExecutionErrorMessage(e, fallback)));
                                                return;
                                            }
                                            await Modal.alertAsync(t('common.error'), genericFailure);
                                            announceAccessibilityMessage(t('common.error'));
                                        }
                                    }}
                                />
                            }
                            showChevron={false}
                        />
                        {cloudComputers.state && cloudComputersBeforeEncryptionRows(cloudComputers.state, theme.colors.state.warning.foreground)}
                        {accountOptOut && <SettingRow
                            setting={ACCOUNT_SETTINGS.settings.requireE2ee}
                            rightElement={
                                <Switch
                                    testID="settings-account-client-encryption-requirement-switch"
                                    value={effectiveClientEncryptionRequirement === 'require_e2ee'}
                                    disabled={
                                        accountEncryptionModeLoading
                                        || accountEncryptionModeSaving
                                        || accountEncryptionMode == null
                                    }
                                    onValueChange={async (enabled) => {
                                        if (enabled && accountEncryptionMode !== 'e2ee') {
                                            await Modal.alertAsync(
                                                t('settingsAccount.requireE2eeNeedsEncryptionTitle'),
                                                t('settingsAccount.requireE2eeNeedsEncryptionDescription'),
                                            );
                                            return;
                                        }
                                        await setSetting(ACCOUNT_SETTINGS.settings.requireE2ee, enabled);
                                    }}
                                />
                            }
                            showChevron={false}
                        />}
                        {keepEncryptionKeyRow}
                        {accountEncryptionMode === 'plain' && auth.credentials && !isTokenOnlyAuthCredentials(auth.credentials) && (
                            <>
                                <Item
                                    title={t('settingsAccount.recoverAutomationTemplates')}
                                    subtitle={t('settingsAccount.recoverAutomationTemplatesDescription')}
                                    showChevron={false}
                                    rightElement={<RoundButton testID="settings-account-encryption-recover-templates"
                                        title={t('settingsAccount.recoverAutomationTemplatesAction')} display="secondary" size="small"
                                        disabled={accountEncryptionModeLoading || accountEncryptionModeSaving}
                                        loading={accountEncryptionModeSaving} action={recoverOlderAutomationTemplates} />}
                                />
                                <Item
                                    title={t('settingsAccount.forgetEncryptionKey')}
                                    subtitle={t('settingsAccount.forgetEncryptionKeyDescription')}
                                    showChevron={false}
                                    rightElement={<RoundButton testID="settings-account-encryption-forget-key"
                                        title={t('settingsAccount.forgetEncryptionKeyAction')} display="destructive" size="small"
                                        disabled={accountEncryptionModeLoading || accountEncryptionModeSaving}
                                        loading={accountEncryptionModeSaving} action={forgetHistoricalEncryptionKey} />}
                                />
                            </>
                        )}
                    </ItemGroup>
                )}
                {!showEncryptionMode && keepEncryptionKeyRow && (
                    <ItemGroup title={t('terminal.encryption')}>{keepEncryptionKeyRow}</ItemGroup>
                )}
                {accountEncryptionRecoveryRequired && (
                    <ItemGroup title={t('terminal.encryption')}>
                        <Item
                            testID="settings-account-encryption-recovery"
                            icon={<Icon name="key" />}
                            title={t('navigation.restoreWithSecretKey')}
                            subtitle={t('settingsAccount.restoreRequiredBody')}
                            onPress={() => router.push('/restore/manual')}
                        />
                    </ItemGroup>
                )}

    </>);
});
