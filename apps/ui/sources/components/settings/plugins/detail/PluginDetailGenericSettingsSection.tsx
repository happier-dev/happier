import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { createPluginAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { readManagedServiceEndpointUrl } from '@happier-dev/protocol/plugins/managedServiceEndpointUrl';
import { isFeatureId } from '@happier-dev/protocol/features/catalog';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { resolveRuntimeFeatureDecisionFromSnapshot, useServerFeaturesRuntimeSnapshot, useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';

import type {
    PluginProjectionEntry,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
    resolvePluginProjectionEditableSettingsGroup,
    type ResolvedPluginProjectionEditableSettingField as PluginProjectionEditableSettingField,
    type ResolvedPluginProjectionEditableSettingsGroup as PluginProjectionEditableSettingsGroup,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { SchemaFieldControl, resolveSchemaFieldKind } from '@/components/settings/schemaFields/SchemaFieldControl';
import { SchemaFieldRow, SchemaFieldStatusLine } from '@/components/settings/schemaFields/SchemaFieldRow';
import { RowArrivalReveal } from '@/components/settings/shell/SettingRow';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { Modal } from '@/modal';
import { t } from '@/text';
import { presentPluginSettingSaveFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useMountedPluginSettingsActionAdapter } from '@/components/settings/plugins/model/useMountedPluginSettingsActionAdapter';
import { requiresPluginSettingSetup, type PluginSettingSetupObservation, type PublishPluginSettingSetup } from '../model/pluginSettingSetupObservation';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';
import {
    formatPluginSettingsAdministrationRevision,
    readScopedPluginSettingValue,
    resolveScopedPluginSettingsTarget,
    type ScopedPluginSettingsAccountTarget,
    type ScopedPluginSettingsDaemonTarget,
    type ScopedPluginSettingsMutation,
    type ScopedPluginSettingsScope,
    type ScopedPluginSettingsTarget,
    type ScopedPluginSettingsWriteResult,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import {
    projectScopedPluginSettingsField,
    projectScopedPluginSettingsFields,
    readScopedPluginSettingsDeclaredFieldValue,
    resolveScopedPluginSettingsDeclaredFieldMutation,
    scopedPluginSettingsFieldDeclarationIdentity,
    type ScopedPluginSettingsFieldModel,
    type ScopedPluginSettingsProjectionState,
    useScopedPluginSettingsProjection,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import {
    scopedPluginAccountSecretSettingsAdapter,
    scopedPluginSettingsAdapter,
} from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import {
    evaluatePluginUiPolicy,
    type PluginUiPolicyEvaluationContext,
} from '@/sync/domains/plugins/ui/policy/evaluate';
import { emitPluginSettingChangedEvent } from '@/track/settingsAnalytics/emitPluginSettingChangedEvent';
import { Icon } from '@/components/ui/icons/Icon';
import {
    PluginSettingMultiSelectField,
    PluginSettingSelectField,
    PluginSettingSwitchField,
} from './PluginSettingChoiceFields';

const stylesheet = StyleSheet.create(() => ({
    // The field, its stored-state line, its refusal and its actions, one beneath the other.
    fieldStack: {
        gap: 8,
    },
    saveButton: {
        minWidth: 96,
    },
}));

const ACCOUNT_PLUGIN_SETTINGS_SCOPE: ScopedPluginSettingsScope = Object.freeze({ kind: 'account' });
const DAEMON_PLUGIN_SETTINGS_SCOPE: ScopedPluginSettingsScope = Object.freeze({ kind: 'daemon' });

export function presentAccountPluginSecretCleanupWarning(result: ScopedPluginSettingsWriteResult | null): void {
    if (result?.cleanup === 'incomplete') {
        Modal.alert(t('common.warning'), t('settingsPlugins.accountDataErase.savedSecretKept'));
    }
}

function compareSettingsFields(
    left: PluginProjectionEditableSettingField,
    right: PluginProjectionEditableSettingField,
): number {
    const leftOrder = typeof left.order === 'number' ? left.order : Number.POSITIVE_INFINITY;
    const rightOrder = typeof right.order === 'number' ? right.order : Number.POSITIVE_INFINITY;
    // Fields without an order keep the order their plugin declares them in.
    return leftOrder === rightOrder ? 0 : leftOrder - rightOrder;
}

function compareSettingsGroups(
    left: PluginProjectionEditableSettingsGroup,
    right: PluginProjectionEditableSettingsGroup,
): number {
    return left.id.localeCompare(right.id);
}

function isRedactedField(field: PluginProjectionEditableSettingField): boolean {
    return field.control === 'password' || (field.redaction ?? 'none') !== 'none';
}

function isAccountSavedSecretField(field: PluginProjectionEditableSettingField): boolean {
    return field.secretCustody === 'account';
}

function isDaemonCustodiedSecretField(field: PluginProjectionEditableSettingField): boolean {
    return field.secretCustody === 'daemon';
}

/**
 * A raw secret draft belongs to one current daemon plugin occurrence or one
 * current Account-release declaration. Snapshot and managed-package generations
 * are not physical lifetimes and cannot retire an unchanged plugin's draft.
 */
function settingsSourceLifetimeIdentity(params: Readonly<{
    projection: PluginProjectionEntry | null;
    accountSettingsDeclaration: PluginPortableReleaseManifestV1 | null | undefined;
}>): string {
    const projection = params.projection;
    if (projection) {
        return `daemon-occurrence:${projection.occurrenceId ?? 'unavailable'}`;
    }
    const declaration = params.accountSettingsDeclaration;
    return declaration
        ? `account-declaration:${declaration.id}@${declaration.version}`
        : 'account-declaration:unavailable';
}

function localizedPresentationText(
    value: string | Readonly<{ fallback: string }> | undefined,
): string {
    return typeof value === 'string' ? value : value?.fallback ?? '';
}

/**
 * The author's own reason for a declared `disabledWhen`, and only that. A field
 * disabled because the scope is unavailable or still loading is a host fact
 * with its own presentation; borrowing plugin copy for it would misstate why
 * the control is inert and how the person can recover.
 */
function declaredDisabledReason(
    field: PluginProjectionEditableSettingField,
    policy: Readonly<{ enabled: boolean }>,
): string | null {
    if (policy.enabled) return null;
    const availability = field.availability;
    if (!availability || !('disabledReason' in availability)) return null;
    return localizedPresentationText(availability.disabledReason) || null;
}

export function PluginSettingTextField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    value: string;
    dirty: boolean;
    saving: boolean;
    saveFailed: boolean;
    persistenceDisabled: boolean;
    /**
     * A queued text event may safely update a presentation-local draft after
     * Save has disabled the visible control. Unavailable/loading controls
     * remain fully inert.
     */
    acceptDraftInputWhileBusy?: boolean;
    /** Another mutation is authoritative; preserve the editable local draft but block its submit. */
    commitDisabled?: boolean;
    onChangeText: (value: string) => void;
    onCommit: () => void;
    /** Account SavedSecret deletion is always an explicit user action. */
    onDelete?: () => void;
    /** Removes only the current binding; it preserves the SavedSecret record. */
    onUnbind?: () => void;
    /** Safe presence state only; the SavedSecret value never reaches the control. */
    status?: string | null;
    /** A safe field-local mutation status; never interpolate raw draft bytes. */
    errorMessage?: string | null;
    /**
     * The declared, already-localized `disabledReason` for this field, supplied
     * only when the author's own `disabledWhen` is what disabled it. A host
     * condition such as loading or an unavailable scope never borrows this copy.
     */
    disabledReason?: string | null;
}>) {
    const styles = stylesheet;
    const isSecret = isRedactedField(props.field);
    const multiline = props.field.control === 'textarea'
        || (props.field.control === 'json' && props.field.valueType === 'string');
    const testID = `settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.input`;
    const saveLabel = t(props.saveFailed ? 'common.retry' : 'common.save');
    const placeholder = localizedPresentationText(props.field.presentation?.placeholder) || undefined;
    return (
        <SchemaFieldRow
            testID={`${testID}.row`}
            title={props.field.title}
            hint={props.field.subtitle ?? undefined}
            layout="stacked"
            control={(
                <View style={styles.fieldStack}>
                    {props.disabledReason ? (
                        <SchemaFieldStatusLine
                            testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.disabledReason`}
                        >
                            {props.disabledReason}
                        </SchemaFieldStatusLine>
                    ) : null}
                    <SchemaFieldControl control="text" inputProps={{
                        testID,
                        accessibilityLabel: props.field.title,
                        accessibilityHint: props.disabledReason ?? props.status ?? undefined,
                        placeholder,
                        value: props.value,
                        onChangeText: (value) => {
                            // Native controls ignore input while non-editable, but
                            // keep the same invariant at this presentation boundary
                            // for programmatic and web event paths as well.
                            if (!props.persistenceDisabled || props.acceptDraftInputWhileBusy) {
                                props.onChangeText(value);
                            }
                        },
                        editable: !props.persistenceDisabled,
                        secureTextEntry: isSecret,
                        multiline,
                    }} />
                    {props.status ? (
                        <SchemaFieldStatusLine
                            testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.status`}
                        >
                            {props.status}
                        </SchemaFieldStatusLine>
                    ) : null}
                    {/*
                      * The commit that produced this text finished asynchronously and
                      * moves nothing else on screen, so a reader who is not looking at
                      * this field would never learn it failed: the status line announces it.
                      */}
                    {props.errorMessage ? (
                        <SchemaFieldStatusLine
                            testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.error`}
                            tone="danger"
                        >
                            {props.errorMessage}
                        </SchemaFieldStatusLine>
                    ) : null}
                    <SectionButtonRow
                        trailing={(
                            <>
                            {/*
                              * Delete and Remove sit side by side and destroy different
                              * things: one erases the stored secret, the other only
                              * detaches it from this setting. Each names its own object,
                              * and the hint states what survives the press.
                              */}
                            {props.onDelete ? (
                                <RoundButton
                                    testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.delete`}
                                    size="normal"
                                    display="quietDestructive"
                                    title={t('settingsPlugins.secretFieldActions.delete')}
                                    accessibilityLabel={`${t('settingsPlugins.secretFieldActions.delete')}: ${props.field.title}`}
                                    accessibilityHint={t('settingsPlugins.secretFieldActions.deleteHint')}
                                    disabled={props.saving || props.persistenceDisabled}
                                    onPress={props.onDelete}
                                />
                            ) : null}
                            {props.onUnbind ? (
                                <RoundButton
                                    testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.unbind`}
                                    size="normal"
                                    display="inverted"
                                    title={t('settingsPlugins.secretFieldActions.unbind')}
                                    accessibilityLabel={`${t('settingsPlugins.secretFieldActions.unbind')}: ${props.field.title}`}
                                    accessibilityHint={t('settingsPlugins.secretFieldActions.unbindHint')}
                                    disabled={props.saving || props.persistenceDisabled}
                                    onPress={props.onUnbind}
                                />
                            ) : null}
                            <RoundButton
                                testID={`settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}.save`}
                                size="normal"
                                title={saveLabel}
                                accessibilityLabel={`${saveLabel}: ${props.field.title}`}
                                style={styles.saveButton}
                                disabled={!props.dirty || props.saving || props.persistenceDisabled || props.commitDisabled}
                                loading={props.saving}
                                onPress={props.onCommit}
                            />
                            </>
                        )}
                    >
                        {null}
                    </SectionButtonRow>
                </View>
            )}
        />
    );
}

/**
 * An Account-custodied secret setting: whether a key is linked, and the one control that links one
 * (Add key, or Replace once linked) through the Connect sheet. Delete and Remove keep their meanings;
 * the secret's value never reaches this control.
 */
function PluginSettingSecretBindingField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    configured: boolean;
    saving: boolean;
    persistenceDisabled: boolean;
    /** Receives the press, so the sheet hangs from the button that opened it. */
    onChoose: (event?: unknown) => void;
    onDelete?: () => void;
    onUnbind?: () => void;
    errorMessage?: string | null;
}>) {
    const id = `settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}`;
    const chooseLabel = t(props.configured ? 'settingsProvidersCollection.replace' : 'settingsProvidersCollection.addKey');
    const busy = props.saving || props.persistenceDisabled;
    return (
        <SchemaFieldRow
            testID={`${id}.input.row`}
            title={props.field.title}
            hint={props.field.subtitle ?? undefined}
            layout="stacked"
            control={(
                <View style={stylesheet.fieldStack}>
                    {props.configured ? (
                        <SchemaFieldStatusLine testID={`${id}.status`}>
                            {t('memorySearchSettings.embeddings.secretSet')}
                        </SchemaFieldStatusLine>
                    ) : null}
                    {props.errorMessage ? (
                        <SchemaFieldStatusLine testID={`${id}.error`} tone="danger">
                            {props.errorMessage}
                        </SchemaFieldStatusLine>
                    ) : null}
                    <SectionButtonRow
                        trailing={(
                            <>
                            {props.onDelete ? (
                                <RoundButton
                                    testID={`${id}.delete`}
                                    size="normal"
                                    display="quietDestructive"
                                    title={t('settingsPlugins.secretFieldActions.delete')}
                                    accessibilityLabel={`${t('settingsPlugins.secretFieldActions.delete')}: ${props.field.title}`}
                                    accessibilityHint={t('settingsPlugins.secretFieldActions.deleteHint')}
                                    disabled={busy}
                                    onPress={props.onDelete}
                                />
                            ) : null}
                            {props.onUnbind ? (
                                <RoundButton
                                    testID={`${id}.unbind`}
                                    size="normal"
                                    display="inverted"
                                    title={t('settingsPlugins.secretFieldActions.unbind')}
                                    accessibilityLabel={`${t('settingsPlugins.secretFieldActions.unbind')}: ${props.field.title}`}
                                    accessibilityHint={t('settingsPlugins.secretFieldActions.unbindHint')}
                                    disabled={busy}
                                    onPress={props.onUnbind}
                                />
                            ) : null}
                            <RoundButton
                                testID={`${id}.bind`}
                                size="normal"
                                display={props.configured ? 'inverted' : undefined}
                                title={chooseLabel}
                                accessibilityLabel={`${chooseLabel}: ${props.field.title}`}
                                disabled={busy}
                                loading={props.saving}
                                onPress={props.onChoose}
                            />
                            </>
                        )}
                    >
                        {null}
                    </SectionButtonRow>
                </View>
            )}
        />
    );
}

function useRequiredSettingSetupObservation(
    publish: PublishPluginSettingSetup | undefined,
    field: PluginProjectionEditableSettingField,
    status: PluginSettingSetupObservation['status'],
) {
    React.useLayoutEffect(() => {
        if (!publish || !requiresPluginSettingSetup(field)) return;
        return publish([{ field, status }]);
    }, [publish, field, status]);
}

/**
 * Account-redacted declarative Settings have a different persistence owner
 * than ordinary Account plugin-record fields. This control is deliberately
 * presentation-only: its adapter projects configured/missing state, never a
 * raw SavedSecret value, and owns the Account Settings CAS mutation beneath it.
 */
function PluginSettingAccountSecretField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    target: ScopedPluginSettingsAccountTarget | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    enabled: boolean;
    /** Current generation/declaration boundary for presentation-local bytes. */
    lifetimeIdentity: string;
    onSetupObservation?: PublishPluginSettingSetup;
    observeOnly?: boolean;
}>) {
    const secretField = React.useMemo(() => projectScopedPluginSettingsField(props.field), [props.field]);
    const secretFields = React.useMemo(() => [secretField], [secretField]);
    const adapter = useMountedPluginSettingsActionAdapter({ adapter: scopedPluginAccountSecretSettingsAdapter,
        accountLifetime: props.accountLifetime, target: props.target });
    const secretSettings = useScopedPluginSettingsProjection({
        pluginId: props.pluginId,
        scope: ACCOUNT_PLUGIN_SETTINGS_SCOPE,
        target: props.target,
        accountLifetime: props.accountLifetime,
        fields: secretFields,
        sourceLifetimeIdentity: props.lifetimeIdentity,
        perActiveServerIdentityId: null,
        enabled: props.enabled,
        adapter,
    });
    const revision = secretSettings.state.revision?.kind === 'account-secret'
        ? secretSettings.state.revision
        : null;
    const loading = secretSettings.state.loading;
    const [saving, setSaving] = React.useState(false);
    const [saveFailed, setSaveFailed] = React.useState(false);
    const [saveRefusalCode, setSaveRefusalCode] = React.useState<string | null>(null);
    const [saveOutcomeUnknown, setSaveOutcomeUnknown] = React.useState(false);
    const writePending = secretSettings.state.writePending;
    const mountedRef = React.useRef(true);
    const operationIdRef = React.useRef(0);
    const lifetimeIdentityRef = React.useRef(props.lifetimeIdentity);
    const targetIdentity = props.target?.serverIdentityId ?? '';
    const accountScopeIsCurrent = React.useCallback((): boolean => {
        const lifetime = props.accountLifetime;
        if (!lifetime) return false;
        try {
            return lifetime.isCurrent();
        } catch {
            return false;
        }
    }, [props.accountLifetime]);
    const accountCurrent = accountScopeIsCurrent();
    const configured = accountCurrent && secretSettings.state.secretStates[props.field.key] === 'configured';
    useRequiredSettingSetupObservation(props.onSetupObservation, props.field,
        accountCurrent && props.enabled && secretSettings.state.ready
            ? secretSettings.state.secretStates[props.field.key] ?? 'unknown' : 'unknown');

    React.useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            operationIdRef.current += 1;
        };
    }, []);

    React.useLayoutEffect(() => {
        const lifetime = props.accountLifetime;
        if (!lifetime) return;
        const retirement = lifetime.onRetire(() => {
            // The shared Account record retires its read/watch/write state.
            // Retire the field-local mutation result with the Account lifetime.
            operationIdRef.current += 1;
            setSaving(false);
            setSaveFailed(false);
            setSaveOutcomeUnknown(false);
        });
        return () => retirement.dispose();
    }, [props.accountLifetime]);

    React.useLayoutEffect(() => {
        lifetimeIdentityRef.current = props.lifetimeIdentity;
        const operationId = operationIdRef.current + 1;
        operationIdRef.current = operationId;
        setSaving(false);
        setSaveFailed(false);
        setSaveOutcomeUnknown(false);
    }, [props.accountLifetime, props.field.key, props.lifetimeIdentity, props.pluginId, targetIdentity]);

    const commit = React.useCallback((mutation: ScopedPluginSettingsMutation) => {
        const operationLifetimeIdentity = props.lifetimeIdentity;
        if (
            !mountedRef.current
            || lifetimeIdentityRef.current !== operationLifetimeIdentity
            || !revision
            || loading
            || saving
            || writePending
            || !props.enabled
            || !accountScopeIsCurrent()
        ) return;
        const operationId = operationIdRef.current + 1;
        operationIdRef.current = operationId;
        setSaving(true);
        setSaveFailed(false);
        setSaveOutcomeUnknown(false);
        void secretSettings.commit({
            fieldId: props.field.key,
            mutation,
        }).then((result) => {
            if (
                !mountedRef.current
                || lifetimeIdentityRef.current !== operationLifetimeIdentity
                || operationIdRef.current !== operationId
                || !accountScopeIsCurrent()
            ) return;
            presentAccountPluginSecretCleanupWarning(result);
            if (result?.status === 'declined') {
                setSaving(false);
                return;
            }
            if (result?.status === 'conflict') {
                // A one-shot SavedSecret mutation was rejected. The owner
                // adopts safe content only when available; the draft remains
                // local until the user explicitly chooses to submit again.
                setSaving(false);
                setSaveFailed(true);
                setSaveRefusalCode(null);
                return;
            }
            if (result?.status === 'outcomeUnknown') {
                // A safe snapshot may refresh presentation, but it cannot
                // establish that this SavedSecret mutation authored it.
                setSaving(false);
                setSaveFailed(true);
                setSaveRefusalCode(null);
                setSaveOutcomeUnknown(true);
                return;
            }
            const acknowledgedRevision = result?.status === 'applied'
                ? result.revision
                : result?.status === 'ready' ? result.snapshot.revision : null;
            if (acknowledgedRevision?.kind !== 'account-secret') {
                setSaving(false);
                setSaveFailed(result !== null);
                setSaveRefusalCode(result?.status === 'refused' ? result.errorCode : null);
                return;
            }
            setSaving(false);
            setSaveFailed(false);
            setSaveOutcomeUnknown(false);
        }).catch(() => {
            if (
                !mountedRef.current
                || lifetimeIdentityRef.current !== operationLifetimeIdentity
                || operationIdRef.current !== operationId
                || !accountScopeIsCurrent()
            ) return;
            setSaving(false);
            setSaveFailed(true);
            setSaveRefusalCode(null);
            setSaveOutcomeUnknown(false);
        });
    }, [accountScopeIsCurrent, loading, props.enabled, props.field.key, props.lifetimeIdentity, revision, saving, secretSettings, writePending]);

    const deleteSecret = React.useCallback(() => {
        commit({ kind: 'delete' });
    }, [commit]);

    const unbindSecret = React.useCallback(() => {
        commit({ kind: 'unbind' });
    }, [commit]);

    const bindExistingSecret = React.useCallback(() => {
        if (!revision || loading || saving || writePending || !props.enabled || !accountScopeIsCurrent()) return;
        void presentConnectSheet({ intent: 'link', service: { kind: 'key', suggestedName: props.field.title }, scope: props.accountLifetime?.scope ?? null, bindingTarget: { kind: 'plugin', pluginId: props.pluginId, localId: props.field.key } }).then(result => {
            if (result.kind !== 'dismissed') commit({ kind: 'bind', savedSecretId: result.secretRef });
        });
    }, [accountScopeIsCurrent, commit, loading, props.accountLifetime, props.enabled, props.field.key, props.field.title, props.pluginId, revision, saving, writePending]);

    if (props.observeOnly) return null;
    // The value is never typed here: Add key / Replace opens the Connect sheet (a new key or a saved one).
    return (
        <PluginSettingSecretBindingField
            pluginId={props.pluginId}
            group={props.group}
            field={props.field}
            configured={configured}
            saving={saving}
            persistenceDisabled={!props.enabled || !accountScopeIsCurrent() || loading || writePending || revision === null}
            onChoose={bindExistingSecret}
            onDelete={configured ? deleteSecret : undefined}
            onUnbind={configured ? unbindSecret : undefined}
            errorMessage={saveOutcomeUnknown
                ? t('settingsProviders.errors.mutationOutcomeUnknownDescription')
                : saveFailed ? presentPluginSettingSaveFailure(saveRefusalCode) : null}
        />
    );
}

/**
 * Read the user-selected endpoint through the existing Account field binding,
 * then use the shared URL policy to derive its credential identity. This is
 * presentation metadata only: the URL is never copied beside secret custody.
 */
function readManagedServiceSecretCanonicalOrigin(params: Readonly<{
    contribution: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    values: Readonly<Record<string, unknown>>;
    perActiveServerIdentityId: string | null;
}>): string | null {
    const endpointSettingId = params.field.managedServiceOrigin?.endpointSettingId;
    if (!endpointSettingId) return null;
    const endpointField = params.contribution.fields.find((field) => field.key === endpointSettingId);
    if (!endpointField) return null;
    const endpoint = readManagedServiceEndpointUrl(readScopedPluginSettingsDeclaredFieldValue({
        values: params.values,
        field: endpointField,
        serverIdentityId: params.perActiveServerIdentityId,
    }), {
        hostPolicy: 'userDeclaredAttach',
        allowSearch: true,
        allowHash: true,
    });
    if (!endpoint.ok) return null;
    return new URL(endpoint.endpoint.baseUrl).origin;
}

type ManagedServiceSecretPresentationState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{
        kind: 'ready';
        state: 'configured' | 'missing' | 'denied' | 'unavailable';
        revision: string;
    }>
    | Readonly<{ kind: 'unavailable' }>;

/**
 * Origin-bound daemon custody has no daemon Settings record. The Account
 * field remains the UI-only endpoint relation; status/set/delete travel to
 * the one declaration-aware daemon secret owner with that exact origin.
 */
export function PluginSettingDaemonSecretField(props: Readonly<{
    pluginId: string;
    group?: PluginProjectionEditableSettingsGroup;
    contribution?: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    values?: Readonly<Record<string, unknown>>;
    perActiveServerIdentityId?: string | null;
    target: ScopedPluginSettingsDaemonTarget | null;
    enabled: boolean;
    /** The Account endpoint owner is refreshing; retained values are inert. */
    endpointSettingsLoading?: boolean;
    /** Owns currentness for the Account endpoint relation behind this secret. */
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    isDaemonTargetCurrent?: (target: ScopedPluginSettingsDaemonTarget) => boolean;
    /** Current generation/declaration boundary for presentation-local bytes. */
    lifetimeIdentity: string;
    onSetupObservation?: PublishPluginSettingSetup;
    observeOnly?: boolean;
    renderField?: (state: Readonly<{
        value: string;
        dirty: boolean;
        saving: boolean;
        configured: boolean;
        disabled: boolean;
        /** The presented reason for a failed save (the owner's typed refusal, an unknown outcome, or the generic sentence). */
        saveErrorMessage: string | null;
        onChangeText: (value: string) => void;
        onCommit: () => void;
        onDelete?: () => void;
    }>) => React.ReactNode;
}>) {
    const hasManagedServiceOrigin = Boolean(props.field.managedServiceOrigin);
    const canonicalOrigin = React.useMemo(() => hasManagedServiceOrigin && props.contribution
        ? readManagedServiceSecretCanonicalOrigin({
            contribution: props.contribution,
            field: props.field,
            values: props.values ?? {},
            perActiveServerIdentityId: props.perActiveServerIdentityId ?? null,
        })
        : null, [hasManagedServiceOrigin, props.field, props.contribution, props.perActiveServerIdentityId, props.values]);
    const originIsReady = !hasManagedServiceOrigin || canonicalOrigin !== null;
    const endpointSettingsLoading = hasManagedServiceOrigin && props.endpointSettingsLoading === true;
    const targetKey = props.target
        ? `${props.target.serverIdentityId}:${props.target.machineId}:${props.target.serverId}`
        : '';
    const requestIdentity = `${targetKey}:${hasManagedServiceOrigin ? canonicalOrigin ?? 'invalid-origin' : 'unscoped-secret'}`;
    const [status, setStatus] = React.useState<ManagedServiceSecretPresentationState>({ kind: 'unavailable' });
    const [draft, setDraft] = React.useState('');
    const [dirty, setDirty] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [saveFailed, setSaveFailed] = React.useState(false);
    const [saveRefusalCode, setSaveRefusalCode] = React.useState<string | null>(null);
    const [saveOutcomeUnknown, setSaveOutcomeUnknown] = React.useState(false);
    const mountedRef = React.useRef(true);
    const operationIdRef = React.useRef(0);
    const draftVersionRef = React.useRef(0);
    const lifetimeIdentityRef = React.useRef(props.lifetimeIdentity);
    const writeAbortRef = React.useRef<AbortController | null>(null);
    const mountedAdapter = useMountedPluginSettingsActionAdapter({ adapter: scopedPluginSettingsAdapter,
        accountLifetime: props.accountLifetime, target: props.target });
    const daemonSecretAdapter = mountedAdapter.daemonSecret;

    const targetIsCurrent = React.useCallback((target: ScopedPluginSettingsDaemonTarget | null): boolean => {
        if (!target) return false;
        try {
            return props.isDaemonTargetCurrent?.(target) !== false;
        } catch {
            return false;
        }
    }, [props.isDaemonTargetCurrent]);
    const accountScopeIsCurrent = React.useCallback((): boolean => {
        const lifetime = props.accountLifetime;
        if (!lifetime) return false;
        try {
            return lifetime.isCurrent();
        } catch {
            return false;
        }
    }, [props.accountLifetime]);

    React.useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            operationIdRef.current += 1;
            writeAbortRef.current?.abort();
            writeAbortRef.current = null;
        };
    }, []);

    React.useLayoutEffect(() => {
        const lifetime = props.accountLifetime;
        if (!lifetime) return;
        const retirement = lifetime.onRetire(() => {
            // Account lifetime owns every mounted plugin Settings control,
            // including an exact daemon target. Retire local secret bytes and
            // requests before the next Account can mount the same target.
            operationIdRef.current += 1;
            writeAbortRef.current?.abort();
            writeAbortRef.current = null;
            draftVersionRef.current += 1;
            setDraft('');
            setDirty(false);
            setSaving(false);
            setSaveFailed(false);
            setSaveOutcomeUnknown(false);
            setStatus({ kind: 'unavailable' });
        });
        return () => retirement.dispose();
    }, [props.accountLifetime]);

    React.useLayoutEffect(() => {
        lifetimeIdentityRef.current = props.lifetimeIdentity;
        operationIdRef.current += 1;
        writeAbortRef.current?.abort();
        writeAbortRef.current = null;
        draftVersionRef.current += 1;
        setDraft('');
        setDirty(false);
        setSaving(false);
        setSaveFailed(false);
        setSaveOutcomeUnknown(false);
        setStatus({ kind: 'unavailable' });
    }, [props.accountLifetime, props.field.key, props.lifetimeIdentity, props.pluginId, requestIdentity]);

    React.useEffect(() => {
        const target = props.target;
        if (
            !props.enabled
            || endpointSettingsLoading
            || !originIsReady
            || !target
            || !daemonSecretAdapter
            || !accountScopeIsCurrent()
            || !targetIsCurrent(target)
        ) {
            return;
        }
        const controller = new AbortController();
        let active = true;
        setStatus({ kind: 'loading' });
        void daemonSecretAdapter.read({
            pluginId: props.pluginId,
            target,
            secretId: props.field.key,
            ...(canonicalOrigin ? { canonicalOrigin } : {}),
            signal: controller.signal,
        }).then((result) => {
            if (
                !active
                || !mountedRef.current
                || lifetimeIdentityRef.current !== props.lifetimeIdentity
                || !accountScopeIsCurrent()
                || !targetIsCurrent(target)
            ) return;
            if (result.status !== 'ready') {
                setStatus({ kind: 'unavailable' });
                return;
            }
            setStatus({
                kind: 'ready',
                state: result.snapshot.state,
                revision: result.snapshot.revision,
            });
        });
        return () => {
            active = false;
            controller.abort();
        };
    }, [accountScopeIsCurrent, canonicalOrigin, daemonSecretAdapter, endpointSettingsLoading, originIsReady, props.enabled, props.field.key, props.lifetimeIdentity, props.pluginId, props.target, requestIdentity, targetIsCurrent]);

    const commit = React.useCallback((kind: 'set' | 'delete') => {
        const target = props.target;
        const operationLifetimeIdentity = props.lifetimeIdentity;
        const readyStatus = status.kind === 'ready' ? status : null;
        const acceptedState = readyStatus?.state === 'configured' || readyStatus?.state === 'missing';
        if (
            !mountedRef.current
            || !props.enabled
            || endpointSettingsLoading
            || !originIsReady
            || !target
            || !daemonSecretAdapter
            || !accountScopeIsCurrent()
            || !targetIsCurrent(target)
            || !readyStatus
            || !acceptedState
            || saving
        ) return;
        const operationId = operationIdRef.current + 1;
        operationIdRef.current = operationId;
        const draftVersion = draftVersionRef.current;
        const controller = new AbortController();
        writeAbortRef.current?.abort();
        writeAbortRef.current = controller;
        setSaving(true);
        setSaveFailed(false);
        setSaveOutcomeUnknown(false);
        const input = {
            target,
            pluginId: props.pluginId,
            secretId: props.field.key,
            ...(canonicalOrigin ? { canonicalOrigin } : {}),
            expectedRevision: readyStatus.revision,
            signal: controller.signal,
        };
        const mutation = daemonSecretAdapter.write({
            ...input,
            mutation: kind === 'set'
                ? { kind: 'set', value: draft }
                : { kind: 'delete' },
        });
        void mutation.then((result) => {
            if (
                !mountedRef.current
                || lifetimeIdentityRef.current !== operationLifetimeIdentity
                || operationIdRef.current !== operationId
                || !accountScopeIsCurrent()
                || !targetIsCurrent(target)
            ) return;
            if (writeAbortRef.current === controller) writeAbortRef.current = null;
            if (result.status === 'declined') {
                setSaving(false);
                return;
            }
            const draftIsCurrent = draftVersionRef.current === draftVersion;
            if (result.status === 'outcomeUnknown') {
                // The adapter already performed one safe status readback for
                // this exact target/origin. Keep the draft and preserve the
                // ambiguity rather than replaying a possible mutation.
                setSaving(false);
                if (!draftIsCurrent) return;
                if (result.snapshot) {
                    setStatus({
                        kind: 'ready',
                        state: result.snapshot.state,
                        revision: result.snapshot.revision,
                    });
                }
                setSaveFailed(true);
                setSaveRefusalCode(null);
                setSaveOutcomeUnknown(true);
                return;
            }
            if (result.status !== 'ready') {
                setSaving(false);
                if (!draftIsCurrent) return;
                setSaveFailed(true);
                setSaveRefusalCode(result.status === 'refused' ? result.errorCode : null);
                return;
            }
            setSaving(false);
            if (!draftIsCurrent) return;
            setStatus({
                kind: 'ready',
                state: result.snapshot.state,
                revision: result.snapshot.revision,
            });
            if (kind === 'set') {
                setDraft('');
                setDirty(false);
            } else if (kind === 'delete') {
                setDraft('');
                setDirty(false);
            }
            setSaveFailed(false);
            setSaveOutcomeUnknown(false);
        }).catch(() => {
            if (
                !mountedRef.current
                || lifetimeIdentityRef.current !== operationLifetimeIdentity
                || operationIdRef.current !== operationId
                || !accountScopeIsCurrent()
                || !targetIsCurrent(target)
            ) return;
            if (writeAbortRef.current === controller) writeAbortRef.current = null;
            setSaving(false);
            if (draftVersionRef.current !== draftVersion) return;
            setSaveFailed(true);
            setSaveRefusalCode(null);
            setSaveOutcomeUnknown(false);
        });
    }, [accountScopeIsCurrent, canonicalOrigin, daemonSecretAdapter, draft, endpointSettingsLoading, originIsReady, props.enabled, props.field.key, props.lifetimeIdentity, props.pluginId, props.target, saving, status, targetIsCurrent]);

    const ready = status.kind === 'ready';
    const secretConfigured = !endpointSettingsLoading && ready && status.state === 'configured';
    const secretUsable = !endpointSettingsLoading && ready && (status.state === 'configured' || status.state === 'missing');
    useRequiredSettingSetupObservation(props.onSetupObservation, props.field,
        props.enabled && !endpointSettingsLoading && ready && accountScopeIsCurrent() && targetIsCurrent(props.target)
            && (status.state === 'configured' || status.state === 'missing') ? status.state : 'unknown');
    const persistenceDisabled = !props.enabled
        || endpointSettingsLoading
        || !originIsReady
        || !props.target
        || !daemonSecretAdapter
        || !accountScopeIsCurrent()
        || !targetIsCurrent(props.target)
        || !secretUsable;

    const onChangeText = (value: string) => {
        draftVersionRef.current += 1;
        setDraft(value);
        setDirty(true);
        setSaveFailed(false);
        setSaveOutcomeUnknown(false);
    };
    if (props.observeOnly) return null;
    const onDelete = secretConfigured ? () => commit('delete') : undefined;
    const saveErrorMessage = saveOutcomeUnknown
        ? t('settingsProviders.errors.mutationOutcomeUnknownDescription')
        : saveFailed ? presentPluginSettingSaveFailure(saveRefusalCode) : null;
    if (props.renderField) {
        return props.renderField({
            value: draft,
            dirty,
            saving,
            configured: secretConfigured,
            disabled: persistenceDisabled,
            saveErrorMessage,
            onChangeText,
            onCommit: () => commit('set'),
            onDelete,
        });
    }
    if (!props.group) return null;
    return (
        <PluginSettingTextField
            pluginId={props.pluginId}
            group={props.group}
            field={props.field}
            value={draft}
            dirty={dirty}
            saving={saving}
            saveFailed={saveFailed}
            persistenceDisabled={persistenceDisabled}
            acceptDraftInputWhileBusy={!persistenceDisabled && !saving}
            status={secretConfigured ? t('memorySearchSettings.embeddings.secretSet') : null}
            errorMessage={saveErrorMessage
                ?? (hasManagedServiceOrigin && !canonicalOrigin && !endpointSettingsLoading
                    ? t('settingsPlugins.genericSettingsUnavailable')
                    : null)}
            onChangeText={onChangeText}
            onCommit={() => commit('set')}
            onDelete={onDelete}
        />
    );
}

export type PluginSettingsAccountContentProjection = Readonly<
    Pick<ScopedPluginSettingsProjectionState, 'values' | 'ready' | 'loading' | 'writePending'>
    & { revision: string | null; error: boolean }
>;

export type PluginSettingReveal = Readonly<{ fieldId: string; requestId: string }>;

type PluginDetailGenericSettingsSectionProps = Readonly<{
    accountSettingsUnavailable?: boolean;
    pluginId: string;
    projection: PluginProjectionEntry | null;
    /** Current Account-release declaration used only while daemon projection is absent. */
    accountSettingsDeclaration?: PluginPortableReleaseManifestV1 | null;
    machineId: string | null;
    serverId: string | null;
    /** Exact Account identity selected by the authenticated server owner. */
    accountServerIdentityId?: string | null;
    /** Exact daemon identity selected by the administration target owner. */
    daemonServerIdentityId?: string | null;
    /** Portable selected-server identity retained while its daemon is offline. */
    perActiveServerIdentityId?: string | null;
    /** Account-owned writes stay unavailable when Administration targets another server Account. */
    accountOperationsAvailable?: boolean;
    daemonOperationsAvailable: boolean;
    /**
     * Optional owner-local freshness fence for a daemon target. Callers that
     * own a mutable execution selection supply this immediately before write.
     */
    isDaemonTargetCurrent?: (target: Extract<ScopedPluginSettingsTarget, { kind: 'daemon' }>) => boolean;
    policyContext?: PluginUiPolicyEvaluationContext;
    /**
     * Where the settings sit on the page. On the plugin's own page they are the content
     * (`sections`, the default). On a page about something else (an Agent) they are expert
     * detail: one titled section of disclosures, one per declared section, each summarised.
     */
    presentation?: Readonly<{ kind: 'sections' | 'setupPresence' }> | Readonly<{ kind: 'disclosures'; title: string }>;
    renderAccountContent?: (projection: PluginSettingsAccountContentProjection) => React.ReactNode;
    /** Publish field presence from this mounted Settings owner without adding reads. Supply a stable callback. */
    onSetupObservation?: PublishPluginSettingSetup;
    settingReveal?: PluginSettingReveal | null;
}>;

function isSameSettingValue(value: unknown, fallback: unknown): boolean {
    const empty = (candidate: unknown) => candidate === undefined || candidate === null || candidate === '';
    if (empty(value)) return true;
    if (empty(fallback)) return false;
    return JSON.stringify(value) === JSON.stringify(fallback);
}

/** How many of a section's settings differ from what the plugin declares as their default. */
function countChangedSettings(
    fields: readonly PluginProjectionEditableSettingField[],
    values: Readonly<Record<string, unknown>>,
    serverIdentityId: string | null,
): number {
    return fields.filter((field) => !isSameSettingValue(
        readScopedPluginSettingValue({ values, field: projectScopedPluginSettingsField(field), serverIdentityId }),
        field.defaultValue ?? field.defaultBooleanValue,
    )).length;
}

/**
 * One declared section as a disclosure row: its title, its description, and a summary of what
 * changed. A section with a save problem opens, so an error is never hidden behind a closed row.
 */
const PluginSettingsSectionDisclosure = React.memo(function PluginSettingsSectionDisclosure(props: Readonly<{
    testID: string;
    title: string;
    description: string | null;
    summary: string;
    forceExpanded: boolean;
    showDivider: boolean;
    renderRows: () => React.ReactNode;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    return (
        <ExpandableItem
            testID={props.testID}
            expanded={expanded || props.forceExpanded}
            onExpandedChange={setExpanded}
            showDivider={props.showDivider}
            header={(state) => (
                <Item
                    {...state.headerProps}
                    title={props.title}
                    subtitle={props.description ?? undefined}
                    subtitleLines={2}
                    detail={props.summary}
                />
            )}
        >
            <PluginSettingsDisclosureBody renderRows={props.renderRows} />
        </ExpandableItem>
    );
});

function PluginSettingsDisclosureBody(props: Readonly<{ renderRows: () => React.ReactNode }>) {
    return props.renderRows();
}

function expressionUsesHostFeature(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    if (record.fact === 'host.feature') return true;
    if (Array.isArray(record.all) && record.all.some(expressionUsesHostFeature)) return true;
    if (Array.isArray(record.any) && record.any.some(expressionUsesHostFeature)) return true;
    if (record.not !== undefined && expressionUsesHostFeature(record.not)) return true;
    return false;
}

function PluginDetailHostFeaturePolicyBridge(props: Readonly<{
    serverId: string | null;
    policyContext?: PluginUiPolicyEvaluationContext;
    children: (policyContext: PluginUiPolicyEvaluationContext | undefined) => React.ReactNode;
}>) {
    const settings = useFeatureLocalPolicySettings();
    const serverId = typeof props.serverId === 'string' ? props.serverId.trim() : '';
    const runtimeSnapshot = useServerFeaturesRuntimeSnapshot({ enabled: serverId.length === 0 });
    const scopedSnapshot = useServerFeaturesSnapshotForServerId(serverId, { enabled: serverId.length > 0 });
    const policyContext = React.useMemo<PluginUiPolicyEvaluationContext>(() => {
        const snapshot = serverId.length > 0 ? scopedSnapshot : runtimeSnapshot;
        const scope = serverId.length > 0
            ? ({ scopeKind: 'spawn', serverId } as const)
            : ({ scopeKind: 'runtime' } as const);
        return {
            ...props.policyContext,
            isFeatureEnabled: (featureId: string) => {
                if (!isFeatureId(featureId)) return undefined;
                const decision = resolveRuntimeFeatureDecisionFromSnapshot({ featureId, settings, snapshot, scope });
                return decision && decision.state !== 'unknown' ? decision.state === 'enabled' : undefined;
            },
        };
    }, [props.policyContext, runtimeSnapshot, scopedSnapshot, serverId, settings]);
    return <>{props.children(policyContext)}</>;
}
export function PluginDetailGenericSettingsSection(props: PluginDetailGenericSettingsSectionProps) {
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const groups = React.useMemo(() => (
        (
            props.projection?.editableSettingsGroups
            ?? projectAccountDeclaredPluginSettingsGroups({
                pluginId: props.pluginId,
                declaration: props.accountSettingsDeclaration,
            })
        ).map((group) => resolvePluginProjectionEditableSettingsGroup(group, localizePluginText))
    ), [localizePluginText, props.accountSettingsDeclaration, props.pluginId, props.projection]);
    const sourceLifetimeIdentity = settingsSourceLifetimeIdentity({
        projection: props.projection,
        accountSettingsDeclaration: props.accountSettingsDeclaration,
    });
    const observeOnly = props.presentation?.kind === 'setupPresence';
    const { accountGroups, daemonGroups } = React.useMemo(() => {
        const accountGroups = props.accountSettingsUnavailable ? [] : groups.filter(group => group.scope.kind === 'account');
        const daemonGroups = groups.filter(group => group.scope.kind === 'daemon');
        const relevant = (scopedGroups: typeof groups) => !observeOnly || scopedGroups.some(group =>
            group.fields.some(field => field.presentation?.hidden !== true && requiresPluginSettingSetup(field)));
        return {
            accountGroups: relevant(accountGroups) ? accountGroups : [],
            daemonGroups: relevant(daemonGroups) ? daemonGroups : [],
        };
    }, [groups, observeOnly, props.accountSettingsUnavailable]);
    // Daemon storage authority stays exact-machine, but its mounted record,
    // LKG, and parked watch are UI Account-lifetime state. Capture the one
    // incumbent lifetime for either Settings scope so Account A cannot leak
    // into Account B when the daemon target remains unchanged.
    const requiresAccountLifetime = groups.length > 0;
    const activeAccountLifetime = useActiveServerAccountScopeLifetime();
    const accountLifetime = requiresAccountLifetime ? activeAccountLifetime : null;
    const accountTarget = React.useMemo(() => resolveScopedPluginSettingsTarget({
        scope: ACCOUNT_PLUGIN_SETTINGS_SCOPE,
        serverIdentityId: props.accountServerIdentityId,
    }), [props.accountServerIdentityId]);
    const daemonTarget = React.useMemo(() => resolveScopedPluginSettingsTarget({
        scope: DAEMON_PLUGIN_SETTINGS_SCOPE,
        machineId: props.machineId,
        serverId: props.serverId,
        serverIdentityId: props.daemonServerIdentityId,
    }), [props.daemonServerIdentityId, props.machineId, props.serverId]);
    const accountSecretTarget = accountTarget?.kind === 'account' ? accountTarget : null;
    const daemonSecretTarget = daemonTarget?.kind === 'daemon' ? daemonTarget : null;

    if (accountGroups.length === 0 && daemonGroups.length === 0) return null;
    const needsHostFeaturePolicy = !props.policyContext?.isFeatureEnabled && groups.some((group) =>
        group.fields.some((field) => expressionUsesHostFeature(field.availability?.when)
            || expressionUsesHostFeature(field.availability?.disabledWhen)),
    );
    const renderSections = (policyContext: PluginUiPolicyEvaluationContext | undefined) => (
        <>
            {accountGroups.length > 0 ? (
                <PluginDetailScopedSettingsSection
                    {...props}
                    policyContext={policyContext}
                    groups={accountGroups}
                    scope={ACCOUNT_PLUGIN_SETTINGS_SCOPE}
                    target={accountTarget}
                    accountSecretTarget={accountSecretTarget}
                    daemonSecretTarget={daemonSecretTarget}
                    accountLifetime={accountLifetime}
                    sourceLifetimeIdentity={sourceLifetimeIdentity}
                />
            ) : null}
            {daemonGroups.length > 0 ? (
                <PluginDetailScopedSettingsSection
                    {...props}
                    policyContext={policyContext}
                    groups={daemonGroups}
                    scope={DAEMON_PLUGIN_SETTINGS_SCOPE}
                    target={daemonTarget}
                    accountSecretTarget={accountSecretTarget}
                    daemonSecretTarget={daemonSecretTarget}
                    accountLifetime={accountLifetime}
                    sourceLifetimeIdentity={sourceLifetimeIdentity}
                />
            ) : null}
        </>
    );
    if (needsHostFeaturePolicy) {
        return (
            <PluginDetailHostFeaturePolicyBridge serverId={props.serverId} policyContext={props.policyContext}>
                {renderSections}
            </PluginDetailHostFeaturePolicyBridge>
        );
    }
    return renderSections(props.policyContext);
}

function PluginDetailScopedSettingsSection(props: PluginDetailGenericSettingsSectionProps & Readonly<{
    groups: readonly PluginProjectionEditableSettingsGroup[];
    scope: ScopedPluginSettingsScope;
    target: ScopedPluginSettingsTarget | null;
    accountSecretTarget: ScopedPluginSettingsAccountTarget | null;
    daemonSecretTarget: ScopedPluginSettingsDaemonTarget | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    /** Current source generation/declaration inherited by secret controls. */
    sourceLifetimeIdentity: string;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const observeOnly = props.presentation?.kind === 'setupPresence';
    const groups = props.groups;
    const sortedGroups = React.useMemo(() => [...groups].sort(compareSettingsGroups), [groups]);
    // Secret raw bytes remain inside their dedicated presentation controls.
    // Every other declared field enters the one canonical scoped projection.
    const ordinaryFields = React.useMemo(() => sortedGroups.flatMap((group) => group.fields.filter((field) => (
        !isAccountSavedSecretField(field)
        && !isDaemonCustodiedSecretField(field)
        && !isRedactedField(field)
    ))), [sortedGroups]);
    const adapterFields = React.useMemo(
        () => projectScopedPluginSettingsFields(ordinaryFields),
        [ordinaryFields],
    );
    const hasAccountSavedSecretFields = sortedGroups
        .some((group) => group.fields.some(isAccountSavedSecretField));
    const accountScopeCurrent = React.useMemo(() => {
        if (props.scope.kind !== 'account') return true;
        if (!props.target || !props.accountLifetime) return false;
        try {
            return props.accountLifetime.isCurrent();
        } catch {
            return false;
        }
    }, [props.accountLifetime, props.scope.kind, props.target]);
    const scopedOperationsAvailable = props.scope.kind === 'account'
        ? accountScopeCurrent && props.accountOperationsAvailable !== false
        : props.daemonOperationsAvailable;
    const scopedOperationsAvailableRef = React.useRef(scopedOperationsAvailable);
    scopedOperationsAvailableRef.current = scopedOperationsAvailable;
    const scopedSettings = useScopedPluginSettingsProjection({
        pluginId: props.pluginId,
        scope: props.scope,
        target: props.target,
        accountLifetime: props.accountLifetime,
        fields: adapterFields,
        declaredFields: ordinaryFields,
        sourceLifetimeIdentity: props.sourceLifetimeIdentity,
        perActiveServerIdentityId: props.perActiveServerIdentityId ?? null,
        // Loss of operation reachability retires in-flight authority while
        // the canonical record store retains its LKG snapshot and drafts for
        // inert presentation until reconnect.
        enabled: scopedOperationsAvailable && props.target !== null,
        adapter: scopedPluginSettingsAdapter,
    });
    const loading = scopedSettings.state.loading;
    // The record's typed mutation result remains available to its field
    // model. Only an unavailable snapshot is a section-level load failure;
    // rendering a rejected save as a load error would misstate recovery and
    // let one field's old result leak into its siblings.
    const loadError = scopedSettings.state.error === 'unavailable'
        ? t('settingsPlugins.genericSettingsLoadError')
        : null;
    const values = scopedSettings.state.values;
    const fieldModelByKey = React.useMemo(
        () => new Map(scopedSettings.fieldModels.map((model) => [model.field.key, model] as const)),
        [scopedSettings.fieldModels],
    );
    const accountContentProjection = React.useMemo<PluginSettingsAccountContentProjection>(() => ({
        values: Object.fromEntries(ordinaryFields.map(field => [field.key, readScopedPluginSettingsDeclaredFieldValue({
            values, field, serverIdentityId: props.perActiveServerIdentityId ?? null,
        })])),
        revision: scopedSettings.state.revision === null ? null : formatPluginSettingsAdministrationRevision(scopedSettings.state.revision),
        ready: scopedSettings.state.ready,
        loading: scopedSettings.state.loading,
        writePending: scopedSettings.state.writePending,
        error: scopedSettings.state.error !== null,
    }), [ordinaryFields, values, props.perActiveServerIdentityId, scopedSettings.state.revision,
        scopedSettings.state.ready, scopedSettings.state.loading, scopedSettings.state.writePending, scopedSettings.state.error]);
    const asDisclosures = props.presentation?.kind === 'disclosures';
    const orderedSections = React.useMemo(() => sortedGroups.flatMap((group) => {
        if (group.presentation.sections.length === 0) {
            return [{ ...group, contribution: group, fields: [...group.fields].sort(compareSettingsFields) }];
        }
        const fieldById = new Map(group.fields.map((field) => [field.key, field] as const));
        return group.presentation.sections.map((section) => ({
            ...group,
            contribution: group,
            id: `${group.id}/${section.id}`,
            title: localizedPresentationText(section.title),
            description: localizedPresentationText(section.description) || null,
            fields: section.fields.flatMap((fieldId) => {
                const field = fieldById.get(fieldId);
                return field ? [field] : [];
            }).sort(compareSettingsFields),
        }));
    }), [sortedGroups]);
    const { visibleGroups, policies, changedByGroup } = React.useMemo(() => {
        const policies = new Map<PluginProjectionEditableSettingField, ReturnType<typeof evaluatePluginUiPolicy>>();
        const changedByGroup = new Map<string, number>();
        const context = { ...props.policyContext, data: values };
        const visibleGroups = orderedSections.map((group) => {
            const fields = group.fields.filter((field) => {
                if (field.presentation?.hidden === true) return false;
                let policy = policies.get(field);
                if (!policy) {
                    policy = evaluatePluginUiPolicy({ availability: field.availability }, context);
                    policies.set(field, policy);
                }
                return policy.visible;
            });
            if (asDisclosures) {
                changedByGroup.set(group.id, countChangedSettings(fields, values, props.perActiveServerIdentityId ?? null));
            }
            return { ...group, fields };
        });
        return { visibleGroups, policies, changedByGroup };
    }, [asDisclosures, orderedSections, props.perActiveServerIdentityId, props.policyContext, values]);
    const hasHydratedCurrentScope = scopedOperationsAvailable && props.target !== null && (
        adapterFields.length === 0 || scopedSettings.state.ready
    );
    const unavailable = !props.target || (props.scope.kind === 'account' && !scopedOperationsAvailable);
    const showsSectionStatus = !observeOnly && !hasAccountSavedSecretFields
        && sortedGroups.some(group => group.fields.length > 0)
        && (unavailable || (!hasHydratedCurrentScope && (loading || loadError !== null)));
    const publishSetupObservation = props.onSetupObservation;
    React.useLayoutEffect(() => {
        if (!publishSetupObservation) return;
        const ready = scopedOperationsAvailable && props.target !== null && accountContentProjection.ready;
        const candidates = ready ? visibleGroups : sortedGroups;
        const ordinaryKeys = new Set(ordinaryFields.map(field => field.key));
        const observations: PluginSettingSetupObservation[] = [];
        for (const group of candidates) {
            for (const field of group.fields) {
                if (field.presentation?.hidden === true || !requiresPluginSettingSetup(field)) continue;
                if (ordinaryKeys.has(field.key)) {
                    const missing = isSameSettingValue(accountContentProjection.values[field.key], undefined);
                    observations.push({ field, status: ready ? (missing ? 'missing' : 'configured') : 'unknown' });
                } else if (isAccountSavedSecretField(field) || isDaemonCustodiedSecretField(field)) {
                    // The editor can show a load status instead of mounting the secret's presence control.
                    // Until ordinary values load, conditional visibility can be unsettled too.
                    if (showsSectionStatus || (!ready && adapterFields.length > 0 && field.availability !== undefined)) {
                        observations.push({ field, status: 'unknown' });
                    }
                }
            }
        }
        if (observations.length > 0) return publishSetupObservation(observations);
    }, [publishSetupObservation, scopedOperationsAvailable, props.target, accountContentProjection, adapterFields.length,
        ordinaryFields, sortedGroups, visibleGroups, showsSectionStatus]);
    const commitOrdinaryField = React.useCallback((params: Readonly<{
        field: PluginProjectionEditableSettingField;
        model: ScopedPluginSettingsFieldModel;
        hasDraft: boolean;
        draft?: unknown;
    }>) => {
        const daemonTarget = props.target?.kind === 'daemon' ? props.target : null;
        const isCurrent = daemonTarget
            ? () => scopedOperationsAvailableRef.current
                && (props.isDaemonTargetCurrent?.(daemonTarget) ?? true)
            : undefined;
        const previousValue = params.model.value;
        void params.model.commit({
            ...(params.hasDraft ? { draft: params.draft } : {}),
            ...(isCurrent ? { isCurrent } : {}),
        }).then((result) => {
            if (result?.status !== 'ready' && result?.status !== 'applied') return;
            emitPluginSettingChangedEvent({
                pluginId: props.pluginId,
                scope: props.scope.kind,
                previousValue,
                nextValue: result.status === 'ready' ? readScopedPluginSettingsDeclaredFieldValue({
                    values: result.snapshot.values,
                    field: params.field,
                    serverIdentityId: props.daemonServerIdentityId ?? null,
                }) : params.hasDraft ? params.draft : params.model.draft,
                field: params.field,
            });
        });
    }, [
        props.daemonServerIdentityId,
        props.isDaemonTargetCurrent,
        props.pluginId,
        props.scope.kind,
        props.target,
    ]);

    if (sortedGroups.length === 0) {
        return null;
    }

    if (showsSectionStatus && unavailable) {
        return (
            <ItemGroup title={t('settingsPlugins.genericSettingsTitle')}>
                <Item
                    testID={`settings.plugins.detail.${props.pluginId}.settings.unavailable`}
                    title={t('settingsPlugins.genericSettingsUnavailable')}
                    icon={<Icon name="cloud-slash" size={29} color={theme.colors.text.secondary} />}
                    showChevron={false}
                    mode="info"
                />
            </ItemGroup>
        );
    }

    if (showsSectionStatus && loading) {
        return (
            <ItemGroup title={t('settingsPlugins.genericSettingsTitle')}>
                <Item
                    testID={`settings.plugins.detail.${props.pluginId}.settings.loading`}
                    title={t('settingsPlugins.genericSettingsLoading')}
                    showChevron={false}
                    mode="info"
                />
            </ItemGroup>
        );
    }

    if (showsSectionStatus && loadError) {
        return (
            <ItemGroup title={t('settingsPlugins.genericSettingsTitle')}>
                <Item
                    testID={`settings.plugins.detail.${props.pluginId}.settings.error`}
                    title={loadError}
                    detail={t('common.retry')}
                    accessibilityHint={t('common.retry')}
                    onPress={() => void scopedSettings.refresh()}
                    icon={<Icon name="warning-circle" size={29} color={theme.colors.state.danger.foreground} />}
                    showChevron
                />
            </ItemGroup>
        );
    }

    // A group with nothing the user can set is not a section: a plugin without editable settings
    // simply has none on its page. A read failure still shows, with its Retry, in the first group.
    const groupsWithFields = visibleGroups.filter((group) => group.fields.length > 0);
    const shownGroups = groupsWithFields.length === 0 && loadError ? visibleGroups.slice(0, 1) : groupsWithFields;
    const disclosureTitle = props.presentation?.kind === 'disclosures' ? props.presentation.title : undefined;
    const loadErrorRow = (
        <Item
            testID={`settings.plugins.detail.${props.pluginId}.settings.error`}
            title={loadError ?? ''}
            detail={t('common.retry')}
            accessibilityHint={t('common.retry')}
            onPress={() => void scopedSettings.refresh()}
            icon={<Icon name="warning-circle" size={29} color={theme.colors.state.danger.foreground} />}
            showChevron
        />
    );
    const sectionElements = shownGroups.map((group, groupIndex) => {
                const fields = group.fields;
                const groupOutcomeUnknown = fields.some(
                    (field) => fieldModelByKey.get(field.key)?.error === 'outcomeUnknown',
                );
                const groupHasSaveError = fields.some((field) => {
                    const error = fieldModelByKey.get(field.key)?.error;
                    return error === 'failed' || error === 'outcomeUnknown';
                });
                const groupRefusalCode = fields.map((field) => fieldModelByKey.get(field.key)?.errorCode ?? null)
                    .find((code) => code !== null) ?? null;
                const groupDescription = groupOutcomeUnknown
                    ? t('settingsProviders.errors.mutationOutcomeUnknownDescription')
                    : groupHasSaveError
                        ? presentPluginSettingSaveFailure(groupRefusalCode)
                        : group.description;
                const scopeDescription = t(group.scope.kind === 'account'
                    ? 'settingsPlugins.genericSettingsAccountFooter'
                    : 'settingsPlugins.genericSettingsFooter');
                // An array, not a fragment: the section counts its rows for corners and dividers.
                const renderRows = () => [
                        !observeOnly && groupIndex === 0 && loadError && !asDisclosures ? (
                            <Item
                                key="load-error"
                                testID={`settings.plugins.detail.${props.pluginId}.settings.error`}
                                title={loadError}
                                detail={t('common.retry')}
                                accessibilityHint={t('common.retry')}
                                onPress={() => void scopedSettings.refresh()}
                                icon={<Icon name="warning-circle" size={29} color={theme.colors.state.danger.foreground} />}
                                showChevron
                            />
                        ) : null,
                        ...fields.map((field) => {
                            const row = renderField(field);
                            if (!row || props.settingReveal === undefined) return row;
                            return (
                                <RowArrivalReveal
                                    key={row.key ?? field.key}
                                    active={props.settingReveal?.fieldId === field.key ? props.settingReveal.requestId : null}
                                    testID={`settings.plugins.detail.${props.pluginId}.settings.${group.id}.${field.key}.reveal`}
                                >
                                    {row}
                                </RowArrivalReveal>
                            );
                        }),
                ];
                function renderField(field: typeof fields[number]) {
                    if (observeOnly && (!requiresPluginSettingSetup(field)
                        || (!isAccountSavedSecretField(field) && !isDaemonCustodiedSecretField(field)))) return null;
                    const policy = policies.get(field)!;
                    const secretLifetimeIdentity = `${props.sourceLifetimeIdentity}:${scopedPluginSettingsFieldDeclarationIdentity(field)}`;
                    if (isAccountSavedSecretField(field)) {
                        return (
                            <PluginSettingAccountSecretField
                                key={`${field.key}:${secretLifetimeIdentity}`}
                                pluginId={props.pluginId}
                                group={group}
                                field={field}
                                target={props.accountSecretTarget}
                                accountLifetime={props.accountLifetime}
                                enabled={policy.enabled}
                                lifetimeIdentity={secretLifetimeIdentity}
                                onSetupObservation={props.onSetupObservation}
                                observeOnly={observeOnly}
                            />
                        );
                    }
                    if (isDaemonCustodiedSecretField(field)) {
                        if (field.managedServiceOrigin) {
                            return (
                                <PluginSettingDaemonSecretField
                                    key={`${field.key}:${secretLifetimeIdentity}`}
                                    pluginId={props.pluginId}
                                    group={group}
                                    contribution={group.contribution}
                                    field={field}
                                    values={values}
                                    perActiveServerIdentityId={props.perActiveServerIdentityId ?? null}
                                    target={props.daemonSecretTarget}
                                    enabled={policy.enabled && props.daemonOperationsAvailable}
                                    endpointSettingsLoading={loading}
                                    accountLifetime={props.accountLifetime}
                                    isDaemonTargetCurrent={props.isDaemonTargetCurrent}
                                    lifetimeIdentity={secretLifetimeIdentity}
                                    onSetupObservation={props.onSetupObservation}
                                    observeOnly={observeOnly}
                                />
                            );
                        }
                        return (
                            <PluginSettingDaemonSecretField
                                key={`${field.key}:${secretLifetimeIdentity}`}
                                pluginId={props.pluginId}
                                group={group}
                                field={field}
                                target={props.daemonSecretTarget}
                                accountLifetime={props.accountLifetime}
                                enabled={policy.enabled && props.daemonOperationsAvailable}
                                isDaemonTargetCurrent={props.isDaemonTargetCurrent}
                                lifetimeIdentity={secretLifetimeIdentity}
                                onSetupObservation={props.onSetupObservation}
                                observeOnly={observeOnly}
                            />
                        );
                    }
                    const model = fieldModelByKey.get(field.key);
                    // A malformed/unsupported declaration never falls
                    // back to a renderer-local storage path.
                    if (!model) return null;
                    const disabled = !policy.enabled
                        || !scopedOperationsAvailable
                        || loading
                        || model.pending;
                    // The plugin projection already owns schema inference; its retained
                    // auto presentation uses the text editor, as before extraction.
                    const control = resolveSchemaFieldKind({ control: field.control === 'auto' ? 'text' : field.control });
                    if (control === 'switch') {
                        return (
                            <PluginSettingSwitchField
                                key={field.key}
                                pluginId={props.pluginId}
                                group={group}
                                field={field}
                                value={model.draft === true}
                                disabled={disabled}
                                disabledReason={declaredDisabledReason(field, policy)}
                                onChangeValue={(_changedField, value) => {
                                    commitOrdinaryField({ field, model, hasDraft: true, draft: value });
                                }}
                            />
                        );
                    }
                    if (control === 'select' || control === 'multiSelect') {
                        return control === 'select' ? (
                            <PluginSettingSelectField
                                key={field.key}
                                pluginId={props.pluginId}
                                group={group}
                                field={field}
                                value={model.draft}
                                disabled={disabled}
                                disabledReason={declaredDisabledReason(field, policy)}
                                onChangeValue={(nextValue) => {
                                    commitOrdinaryField({ field, model, hasDraft: true, draft: nextValue });
                                }}
                            />
                        ) : (
                            <PluginSettingMultiSelectField
                                key={field.key}
                                pluginId={props.pluginId}
                                group={group}
                                field={field}
                                value={model.draft}
                                disabled={disabled}
                                disabledReason={declaredDisabledReason(field, policy)}
                                onChangeValue={(nextValue) => {
                                    commitOrdinaryField({ field, model, hasDraft: true, draft: nextValue });
                                }}
                            />
                        );
                    }
                    return (
                        <PluginSettingTextField
                            key={field.key}
                            pluginId={props.pluginId}
                            group={group}
                            field={field}
                            value={typeof model.draft === 'string' ? model.draft : ''}
                            dirty={model.dirty}
                            saving={model.pending}
                            saveFailed={model.error !== null}
                            persistenceDisabled={!policy.enabled || !scopedOperationsAvailable || loading}
                            commitDisabled={model.pending}
                            disabledReason={declaredDisabledReason(field, policy)}
                            onChangeText={model.setDraft}
                            onCommit={() => commitOrdinaryField({ field, model, hasDraft: false })}
                        />
                    );
                }
                if (observeOnly) return <React.Fragment key={group.id}>{renderRows()}</React.Fragment>;
                if (asDisclosures) {
                    const changed = changedByGroup.get(group.id) ?? 0;
                    return (
                        <PluginSettingsSectionDisclosure
                            key={group.id}
                            testID={`settings.plugins.detail.${props.pluginId}.settings.${group.id}.disclosure`}
                            title={group.title ?? null}
                            description={(groupHasSaveError ? groupDescription : group.description) ?? null}
                            summary={changed > 0
                                ? t('settingsPlugins.genericSettingsChangedCount', { count: changed })
                                : t('settingsPlugins.genericSettingsDefaults')}
                            forceExpanded={groupHasSaveError}
                            showDivider={groupIndex < shownGroups.length - 1}
                            renderRows={renderRows}
                        />
                    );
                }
                return (
                    <ItemGroup
                        key={group.id}
                        title={group.title}
                        description={groupDescription ? `${groupDescription}\n${scopeDescription}` : scopeDescription}
                    >
                        {renderRows()}
                    </ItemGroup>
                );
            });
    if (observeOnly) return <>{sectionElements}</>;
    return (
        <>
            {props.scope.kind === 'account' ? props.renderAccountContent?.(accountContentProjection) : null}
            {asDisclosures && shownGroups.length > 0 ? (
                <ItemGroup
                    title={disclosureTitle}
                    description={t(props.scope.kind === 'account'
                        ? 'settingsPlugins.genericSettingsAccountFooter'
                        : 'settingsPlugins.genericSettingsFooter')}
                >
                    {loadError ? loadErrorRow : null}
                    {sectionElements}
                </ItemGroup>
            ) : sectionElements}
            {/*
              * A subagent item's destination is the declaring contribution's own
              * agent settings screen, resolved by the host route owner. A
              * plugin-target group has no such screen, so its items have no
              * destination and are not presented.
              */}
            {sortedGroups.flatMap((group) => {
                if (group.target.kind !== 'agent') return [];
                // On the Agent's own page (the disclosures presentation) these rows would link to the
                // page they sit on: their settings are already the disclosures above.
                if (asDisclosures) return [];
                const agentSettingsRoute = createPluginAgentSettingsRoute(group.target.agent);
                return group.presentation.subagentSections.map((section) => (
                    <ItemGroup
                        key={`${group.id}/subagents/${section.id}`}
                        title={localizedPresentationText(section.title)}
                        description={localizedPresentationText(section.description) || undefined}
                    >
                        {section.items.map((item) => (
                            <Item
                                key={item.id}
                                title={localizedPresentationText(item.title)}
                                subtitle={localizedPresentationText(item.description) || undefined}
                                // The plugin's own declared mark stays; with none, no generic glyph.
                                icon={item.iconIonName ? (
                                    <Icon
                                        name={item.iconIonName as never}
                                        size={29}
                                        color={theme.colors.text.secondary}
                                    />
                                ) : undefined}
                                onPress={() => router.push(agentSettingsRoute as never)}
                            />
                        ))}
                    </ItemGroup>
                ));
            })}
        </>
    );
}
