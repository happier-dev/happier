import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SavedSecret } from '@happier-dev/protocol/profiles/backendProfileSchema';

import { cancelPendingAccountPqSelfEnrollmentWait } from '@/auth/flows/accountPqSelfEnrollment';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { SavedSecretConnectionTest } from '@/components/settings/secrets/SavedSecretConnectionTest';
import type { SavedSecretCatalogProjection, SavedSecretPersonalCreateInput, SavedSecretPrivateCreationApprovalOptions } from './useSavedSecretCatalog';
import {
    SavedSecretVaultFields,
    SavedSecretVaultFieldChoice,
    SavedSecretVaultItemsField,
    useSavedSecretVaultChoice,
    savedSecretVaultRepairCopy,
    type SavedSecretVaultItemSelection,
} from './vault/SavedSecretVaultFields';
import { SavedSecretVaultStoreContinuationV1Schema, savedSecretVaultFieldName } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { useSavedSecretSources } from './vault/useSavedSecretSources';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { HappierField, HappierSegmentedChoice } from '@happier-dev/plugin-ui/presentation';
import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ConnectedServiceSetupFlowActions, ConnectedServiceSetupFooterSlot } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupFlowBody';
import { FieldInlineIconActions, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createSavedSecretResource, projectSavedSecretResourceOperationError } from '@/sync/ops/settings/savedSecretResourceOperations';
import { presentSavedSecretActionFailure } from './savedSecretFailureAlerts';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { t } from '@/text';
import { showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';

import {
    createEmptySavedSecretGrantDraft,
    savedSecretGrantInputs,
} from '@/components/sharing/secrets/savedSecretGrantDraft';
import { SavedSecretShareSheet } from '@/components/sharing/secrets/SavedSecretShareSheet';

const SECRET_KINDS = ['apiKey', 'token', 'password', 'other'] as const satisfies readonly SavedSecret['kind'][];

type SecretStorage = 'personal' | 'shared';
/** Where the value comes from: typed into Happier, or read from a declared secret source's field. */
const VALUE_ORIGIN = 'value';

/** From a vault that can list its items: link ones it has, save a new value into it, or take one of its fields. */
type VaultMode = 'existing' | 'new' | 'field';

/**
 * The one editor that adds a Saved Secret, shown in the draft row of the Secrets collection.
 *
 * Both choices use the SavedSecret resource owner. The catalog's private-create port gives the
 * resource no recipients; the shared-create port also accepts the chosen grants. A value is entered
 * once and never shown again.
 */
export const SavedSecretCreateEditor = React.memo(function SavedSecretCreateEditor(props: Readonly<{
    /** The admitted Home and Account for resource creation. */
    scope: ServerAccountScope | null;
    /** Links a vault's items (all, or the chosen ones) as personal secrets; absent where vaults cannot be browsed. */
    onLinkVault?: SavedSecretCatalogProjection['linkVaultItems'];
    /** Saved Secrets settings can test a source before linking or storing. */
    enableSourceConnectionTest?: boolean;
    /** The catalog's private-create port; absent where only the grant-aware choice is offered. */
    onCreatePersonal?: (input: SavedSecretPersonalCreateInput, approval?: SavedSecretPrivateCreationApprovalOptions) => Promise<string | null>;
    /** Whether this Home allows shared secrets. Defaults to available when a scope is given. */
    sharedAvailable?: boolean;
    approvalPending: boolean;
    approvalId?: string | null;
    onOpenApproval?: () => void;
    requestApproval: (registration: ActionApprovalRegistration) => void;
    onCancel?: () => void;
    onDirtyChange?: (dirty: boolean) => void;
    /** The newly created resource's canonical reference. */
    onCreated: (ref: string, storage: SecretStorage) => void | Promise<void>;
    /** The name a new secret gets unless the person types another (a Connect sheet's "DeepSeek key"). */
    initialName?: string;
    valueLabel?: string;
    /** One quiet action beside the value's label: where to create it (the Connect sheet's "Create one on … ↗"). */
    valueLabelAction?: React.ReactNode;
    fixedKind?: SavedSecret['kind'];
    /** The primary's words where the sheet names what it saves ("Save key"); "Save secret" by default. */
    submitLabel?: string;
    /** `sheet`: the Connect sheet's card supplies the gutter, so the form adds none of its own. */
    presentation?: 'sheet';
}>) {
    const { theme } = useUnistyles();
    const { binding } = useServerCredentialAccountScopeBinding(props.scope?.serverId);
    const accountMode = useAccountEncryptionMode({
        binding: areServerAccountScopesEqual(binding?.scope, props.scope) ? binding : null,
    });
    const sharedAvailable = props.scope !== null && props.sharedAvailable !== false;
    const personalAvailable = Boolean(props.onCreatePersonal);
    const [chosenStorage, setChosenStorage] = React.useState<SecretStorage>('personal');
    const sources = useSavedSecretSources(props.scope, personalAvailable || sharedAvailable);
    const [chosenOrigin, setChosenOrigin] = React.useState<string>(VALUE_ORIGIN);
    // A source that is no longer installed falls back to a typed value rather than a form that cannot succeed.
    const linkedSource = sources.find(source => source.key === chosenOrigin) ?? null;
    const storage: SecretStorage = !personalAvailable ? 'shared' : !sharedAvailable ? 'personal' : chosenStorage;
    const [name, setName] = React.useState('');
    const [value, setValue] = React.useState('');
    const [storedSource, setStoredSource] = React.useState<ReturnType<typeof SavedSecretVaultStoreContinuationV1Schema.parse>['storedSource'] | null>(null);
    const [revealed, setRevealed] = React.useState(false);
    const footerHost = React.useContext(ConnectedServiceSetupFooterSlot);
    const [linkAccount, setLinkAccount] = React.useState('');
    const [linkReference, setLinkReference] = React.useState('');
    // A source that lists its vault is browsed rather than typed; one that can also store offers a new item.
    // A single-secret editor picks one field. Credentials can link whole items when creating personal secrets.
    const listable = linkedSource?.capabilities?.list === true;
    const browseable = Boolean(storage === 'personal' && listable && props.onLinkVault);
    const storable = storage === 'personal' && listable && linkedSource?.capabilities?.store === true;
    const [chosenVaultMode, setVaultMode] = React.useState<VaultMode>('existing');
    const storing = storable && chosenVaultMode === 'new';
    const vaultChoice = useSavedSecretVaultChoice({ scope: props.scope, source: listable ? linkedSource : null, vaultsOnly: storing,
        onApprovalPending: props.requestApproval });
    const vault = vaultChoice.state.status === 'ready' ? vaultChoice.vault : null;
    const manualReference = vaultChoice.state.status === 'unavailable' || vaultChoice.state.status === 'empty'
        || (vaultChoice.state.status === 'ready' && vaultChoice.fields.length === 0);
    const vaultMode: VaultMode | null = !listable ? null
        : storing ? 'new'
        : !browseable || manualReference ? 'field' : 'existing';
    const target = vaultChoice.target;
    const selectionKey = props.scope && linkedSource && target
        ? JSON.stringify([props.scope.serverId, props.scope.accountId, linkedSource.key, target.account, target.machineId, target.vaultId])
        : null;
    const [chosenItems, setChosenItems] = React.useState<Readonly<{ key: string; selection: SavedSecretVaultItemSelection }> | null>(null);
    const itemSelection = React.useMemo<SavedSecretVaultItemSelection>(() => {
        if (!chosenItems || chosenItems.key !== selectionKey || chosenItems.selection === 'all') return 'all';
        const selected = chosenItems.selection;
        return new Set(vaultChoice.items.map(item => item.id).filter(id => selected.has(id)));
    }, [chosenItems, selectionKey, vaultChoice.items]);
    const chosenItemCount = itemSelection === 'all' ? vaultChoice.items.length : itemSelection.size;
    const pickedField = vaultMode === 'field' && vaultChoice.state.status === 'ready'
        ? vaultChoice.fields.find(field => field.reference === linkReference) ?? null : null;
    // A sign-in may read a field it isn't allowed to list.
    const typesReference = vaultMode === 'field' ? manualReference : linkedSource !== null && vaultMode === null;
    const linkedField = typesReference
        ? { account: (vaultMode ? vaultChoice.account : linkAccount).trim(), reference: linkReference.trim() } : pickedField;
    const material = storedSource ? personalAvailable
        : vaultMode === 'existing' ? vaultChoice.target !== null && chosenItemCount > 0
        : vaultMode === 'new' ? vaultChoice.target !== null && value.length > 0
        : linkedSource ? Boolean(linkedField?.account && linkedField.reference) : value.length > 0;
    // A suggested name makes Name optional: an empty field saves under the suggestion.
    const suggestedName = props.initialName?.trim() || (pickedField ? savedSecretVaultFieldName(pickedField) : '');
    const effectiveName = name.trim() || suggestedName;
    // Linked items take their names from the vault ("GitHub / token"); the other choices are named here.
    const named = storedSource !== null || vaultMode !== 'existing';
    const [chosenKind, setKind] = React.useState<SavedSecret['kind']>('apiKey');
    const kind = props.fixedKind ?? chosenKind;
    const [grants, setGrants] = React.useState(createEmptySavedSecretGrantDraft);
    const [submitting, setSubmitting] = React.useState(false);
    const [failure, setFailureState] = React.useState<Readonly<{ reason: string; cause?: unknown }> | null>(null);
    const setFailure = React.useCallback((reason: string | null, cause?: unknown) =>
        setFailureState(reason === null ? null : { reason, cause }), []);
    const dirty = storedSource !== null || name.length > 0 || value.length > 0 || chosenKind !== 'apiKey'
        || chosenStorage !== 'personal' || grants.length > 0
        || chosenOrigin !== VALUE_ORIGIN || linkAccount.length > 0 || linkReference.length > 0 || vaultChoice.dirty;
    React.useEffect(() => { props.onDirtyChange?.(dirty); }, [dirty, props.onDirtyChange]);
    const operationInFlight = React.useRef(false);
    const createLifetime = React.useRef<AbortController | null>(null);
    const scopeServerId = props.scope?.serverId;
    const scopeAccountId = props.scope?.accountId;
    const scopeKey = props.scope ? `${scopeServerId}:${scopeAccountId}` : 'unscoped';
    const mounted = useMountedRef();
    const currentScopeKey = React.useRef(scopeKey);
    currentScopeKey.current = scopeKey;

    // The draft key is Home + viewer Account (plan 10.09 §14: Home server
    // identity + Team + resource + viewer Account; a new secret has no Team or
    // resource yet). A scope change is therefore a different draft: a value
    // typed for one Home must never be submittable to another, and its
    // recipients are that Home's identities, so the whole draft clears in the
    // same render that shows the new scope.
    const [draftScopeKey, setDraftScopeKey] = React.useState(scopeKey);
    if (draftScopeKey !== scopeKey) {
        setDraftScopeKey(scopeKey);
        setStoredSource(null);
        setName('');
        setValue('');
        setLinkAccount('');
        setLinkReference('');
        setChosenOrigin(VALUE_ORIGIN);
        setKind('apiKey');
        setGrants(createEmptySavedSecretGrantDraft);
    }

    React.useEffect(() => {
        const lifetime = new AbortController();
        createLifetime.current = lifetime;
        operationInFlight.current = false;
        setSubmitting(false);
        setFailure(null);
        return () => {
            if (scopeServerId && scopeAccountId) {
                cancelPendingAccountPqSelfEnrollmentWait({ serverId: scopeServerId, accountId: scopeAccountId }, lifetime);
            }
        };
    }, [scopeServerId, scopeAccountId]);

    const finishCreated = React.useCallback(async (ref: string, requestedScopeKey: string, created: SecretStorage) => {
        if (!mounted.current || currentScopeKey.current !== requestedScopeKey) return;
        setSubmitting(false);
        operationInFlight.current = false;
        await props.onCreated(ref, created);
    }, [mounted, props.onCreated]);

    // An account and a reference belong to the source they were typed for.
    const chooseOrigin = React.useCallback((origin: string) => {
        setChosenOrigin(origin);
        setLinkAccount('');
        setLinkReference('');
        setFailure(null);
    }, [setFailure]);

    const submitPersonal = React.useCallback(async (trimmedName: string) => {
        const create = props.onCreatePersonal;
        const signal = createLifetime.current?.signal;
        if (!create || !signal || signal.aborted) return;
        operationInFlight.current = true;
        setSubmitting(true);
        setFailure(null);
        try {
            // The original promise is settled by the shared Artifact continuation,
            // not by replaying creation after approval.
            const input: SavedSecretPersonalCreateInput = storedSource
                ? { name: trimmedName, source: storedSource }
                : vaultMode === 'new' && vaultChoice.target
                ? { name: trimmedName, value, storeIn: vaultChoice.target }
                : linkedSource && linkedField
                ? { name: trimmedName, source: { kind: 'external', contribution: linkedSource.contribution,
                    account: linkedField.account, reference: linkedField.reference } }
                : { name: trimmedName, value };
            let approvalDeclined = false;
            const createdId = await create(props.fixedKind ? { ...input, kind: props.fixedKind } : input, {
                signal,
                onApprovalPending: props.requestApproval,
                onApprovalDeclined: () => { approvalDeclined = true; },
            });
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            if (createdId) {
                await finishCreated(createdId, scopeKey, 'personal');
                return;
            }
            if (!approvalDeclined) setFailure(t('secrets.catalog.operationFailed'));
        } catch (cause) {
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            const details = cause instanceof HappyError ? cause.details : undefined;
            const continuation = SavedSecretVaultStoreContinuationV1Schema.safeParse(
                typeof details === 'object' && details !== null && 'storedSource' in details ? { storedSource: details.storedSource } : undefined,
            );
            if (continuation.success) {
                setStoredSource(continuation.data.storedSource);
                setValue('');
                setRevealed(false);
            }
            setFailure(resolveActionExecutionErrorMessage(cause, t('secrets.catalog.operationFailed')), cause);
        }
        operationInFlight.current = false;
        setSubmitting(false);
    }, [finishCreated, linkedField, linkedSource, mounted, props.fixedKind, props.onCreatePersonal, props.requestApproval, scopeKey, storedSource, value,
        vaultChoice.target, vaultMode]);

    const submitLink = React.useCallback(async () => {
        const link = props.onLinkVault;
        const target = vaultChoice.target;
        const signal = createLifetime.current?.signal;
        if (!link || !target || !signal || signal.aborted) return;
        operationInFlight.current = true;
        setSubmitting(true);
        setFailure(null);
        try {
            const outcome = await link({ source: target,
                ...(itemSelection === 'all' ? {} : { itemIds: [...itemSelection] }) }, signal);
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            if (outcome.kind === 'succeeded') {
                const first = outcome.value.secrets[0]?.secretRef;
                if (first) { await finishCreated(first, scopeKey, 'personal'); return; }
                // The chosen items left the vault since it was read, so nothing was linked.
                setFailure(t('secretsSettings.vaultLinkFailed'));
            } else {
                setFailure(savedSecretVaultRepairCopy(linkedSource?.title ?? '', outcome.failure, t('secretsSettings.vaultLinkFailed')), homeDomainActionFailureFromDomainFailure('secrets', outcome.failure));
            }
        } catch (cause) {
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            if (isTeamActionApprovalPendingError(cause)) { props.requestApproval(cause.registration); return; }
            setFailure(savedSecretVaultRepairCopy(linkedSource?.title ?? '', cause, t('secretsSettings.vaultLinkFailed')), cause);
        }
        operationInFlight.current = false;
        setSubmitting(false);
    }, [finishCreated, itemSelection, linkedSource?.title, mounted, props.onLinkVault, props.requestApproval, scopeKey, vaultChoice.target]);

    const submitShared = React.useCallback(async (trimmedName: string) => {
        const scope = props.scope;
        const signal = createLifetime.current?.signal;
        if (!scope || !signal || signal.aborted) return;
        const source = linkedSource && linkedField ? { kind: 'external' as const, contribution: linkedSource.contribution,
            account: linkedField.account, reference: linkedField.reference } : undefined;
        operationInFlight.current = true;
        setSubmitting(true);
        setFailure(null);
        try {
            const result = await createSavedSecretResource({
                scope,
                name: trimmedName,
                kind,
                ...(source ? { source } : { value }),
                ...savedSecretGrantInputs(grants),
                signal,
                onApprovalSucceeded: ({ resourceRef }) => finishCreated(resourceRef, scopeKey, 'shared'),
                onApprovalFailed: (code, actionFailure) => {
                    if (!mounted.current || currentScopeKey.current !== scopeKey) return;
                    operationInFlight.current = false;
                    setSubmitting(false);
                    setFailure(resolveActionExecutionErrorMessage(actionFailure ?? { code }, t('secrets.catalog.approvalDeclined')), actionFailure);
                },
            });
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            if (result.ok) await finishCreated(result.resourceRef, scopeKey, 'shared');
            else {
                operationInFlight.current = false;
                setSubmitting(false);
                setFailure(result.reason === 'outcome_unknown'
                    ? t('secrets.catalog.outcomeUnknown')
                    : resolveActionExecutionErrorMessage(result.failure?.actionFailure ?? result.failure, t('secrets.catalog.operationFailed')), result.failure);
            }
        } catch (cause) {
            if (!mounted.current || currentScopeKey.current !== scopeKey) return;
            if (isTeamActionApprovalPendingError(cause)) {
                props.requestApproval(cause.registration);
                return;
            }
            operationInFlight.current = false;
            setSubmitting(false);
            setFailure(resolveActionExecutionErrorMessage(cause, t('secrets.catalog.operationFailed')), cause);
        }
    }, [finishCreated, grants, kind, linkedField, linkedSource, mounted, props.requestApproval, props.scope, scopeKey, value]);

    const submit = React.useCallback(async () => {
        const trimmedName = effectiveName;
        if ((named && !trimmedName) || !material || operationInFlight.current || props.approvalPending) return;
        if (storedSource) await submitPersonal(trimmedName);
        else if (vaultMode === 'existing') await submitLink();
        else if (storage === 'personal') await submitPersonal(trimmedName);
        else await submitShared(trimmedName);
    }, [effectiveName, material, named, props.approvalPending,
        storage, storedSource, submitLink, submitPersonal, submitShared, vaultMode]);

    const actionFailure = failure?.cause ? projectSavedSecretResourceOperationError(failure.cause).failure?.actionFailure : undefined;
    const failureDetails = actionFailure && failure ? presentSavedSecretActionFailure(actionFailure, failure.reason) : null;

    const busy = submitting || props.approvalPending;
    // A vault that lists its items has answered already; only a typed account needs a check of its own.
    const connectionAccount = linkAccount.trim();
    const sourceConnectionTest = props.enableSourceConnectionTest && props.scope && linkedSource?.capabilities?.verify ? (
        <SavedSecretConnectionTest
            scope={props.scope}
            subject={connectionAccount ? { kind: 'source', contribution: linkedSource.contribution, account: connectionAccount } : null}
            source={linkedSource}
            disabled={busy}
            testID="saved-secret-create-test-connection"
        />
    ) : null;
    const valueLabel = props.valueLabel ?? t('secrets.fields.value');
    const valuePlaceholder = props.valueLabel ? undefined : t('secrets.placeholders.valueExample');
    const storageTabs = React.useMemo(() => [
        { id: 'personal' as const, label: t('secretsSettings.keepPersonal') },
        { id: 'shared' as const, label: t('secretsSettings.keepShared') },
    ], []);
    const originTabs = React.useMemo(() => [
        { id: VALUE_ORIGIN, label: t('secretsSettings.originHappier') },
        ...sources.map(source => ({ id: source.key, label: source.title })),
    ], [sources]);
    const vaultModeTabs = React.useMemo(() => [
        { id: 'existing' as const, label: t(browseable ? 'secretsSettings.vaultModeExisting' : 'secretsSettings.vaultModeField') },
        { id: 'new' as const, label: t('secretsSettings.vaultModeNew') },
    ], [browseable]);
    const submitTitle = storedSource ? t('common.retry') : vaultMode === 'existing' && vault
        ? itemSelection === 'all' ? t('secretsSettings.vaultLinkAll', { vault: vault.name })
            : t('secretsSettings.vaultLinkCount', { count: chosenItemCount })
        : vaultMode === 'new' && vault ? t('secretsSettings.vaultSaveTo', { vault: vault.name })
        : (props.submitLabel ?? t('secretsSettings.save'));
    const kindTabs = React.useMemo(() => SECRET_KINDS.map((candidate) => ({
        id: candidate,
        label: t(`secrets.catalog.kinds.${candidate}`),
    })), []);

    const fieldTheme = usePluginUiTheme(theme);
    const segmentColors = useHappierSegmentedChoiceColors(theme);
    /** A few named choices in a field: the shared segmented choice, one option per tab, its id in the test id. */
    const choice = <Id extends string>(label: string, testIDPrefix: string, tabs: readonly Readonly<{ id: Id; label: string }>[],
        active: Id, onSelect: (id: Id) => void) => (
        <HappierSegmentedChoice
            accessibilityLabel={label}
            fill
            colors={segmentColors}
            segments={tabs.map((tab) => ({ key: tab.id, label: tab.label, selected: tab.id === active, disabled: busy,
                testID: `${testIDPrefix}:${tab.id}` }))}
            onSelect={(index) => { const tab = tabs[index]; if (tab && tab.id !== active) onSelect(tab.id); }}
        />
    );
    // A typed value is masked; the person can show it to check a paste, and clear it, without leaving the field.
    const valueActions = (
        <FieldInlineIconActions actions={[
            {
                testID: 'saved-secret-create-value.reveal',
                iconName: revealed ? 'eye-slash' : 'eye',
                accessibilityLabel: t(revealed ? 'connectedServicesSettings.keyHide' : 'connectedServicesSettings.keyReveal'),
                disabled: busy,
                onPress: () => setRevealed((current) => !current),
            },
            value ? {
                testID: 'saved-secret-create-value.clear',
                iconName: 'x',
                accessibilityLabel: t('connectedServicesSettings.keyClear'),
                disabled: busy,
                onPress: () => setValue(''),
            } : null,
        ]} />
    );
    const valueField = (autoFocus: boolean) => (
        <HappierField theme={fieldTheme} label={valueLabel} labelAction={props.valueLabelAction}>
            <FieldTextInput
                testID="saved-secret-create-value"
                value={value}
                onChangeText={setValue}
                placeholder={valuePlaceholder}
                accessibilityLabel={valueLabel}
                editable={!busy}
                secureTextEntry={!revealed}
                monospace
                autoFocus={autoFocus}
                trailing={valueActions}
            />
        </HappierField>
    );
    const referenceField = linkedSource ? (
        <HappierField theme={fieldTheme} label={t('secretsSettings.linkReference')}>
            <FieldTextInput
                testID="saved-secret-create-link-reference"
                value={linkReference}
                onChangeText={setLinkReference}
                placeholder={t('secretsSettings.linkReferencePlaceholder', { provider: linkedSource.title })}
                accessibilityLabel={t('secretsSettings.linkReference')}
                editable={!busy}
                monospace
            />
        </HappierField>
    ) : null;
    const submitDisabled = busy || (named && !effectiveName) || !material;
    // In the Connect sheet the sheet's own footer holds Cancel and the one primary; elsewhere they end the form.
    const actions = footerHost ? (
        <ConnectedServiceSetupFlowActions
            onCancel={props.onCancel}
            cancelTestID="saved-secret-create-cancel"
            primary={{ testID: 'saved-secret-create-submit', label: submitTitle, disabled: submitDisabled, loading: busy,
                onPress: () => { void submit(); } }}
        />
    ) : (
        <RoundButtonSizeScope size="normal" presentation="uniform"><View style={styles.actions}>
            {props.onCancel ? <RoundButton
                testID="saved-secret-create-cancel"
                display="secondary"
                title={t('common.cancel')}
                disabled={busy}
                onPress={props.onCancel}
            /> : null}
            <RoundButton
                testID="saved-secret-create-submit"
                // Without a Cancel of its own this form stands inside another, which holds the one primary button.
                display={props.onCancel ? undefined : 'secondary'}
                title={submitTitle}
                loading={busy}
                disabled={submitDisabled}
                onPress={() => { void submit(); }}
            />
        </View></RoundButtonSizeScope>
    );

    return (
        <View style={props.presentation === 'sheet' ? styles.sheetBody : styles.body} testID="saved-secret-create-editor">
            <View style={styles.fields}>
                {storedSource ? null : linkedSource && vaultMode ? (
                    <>
                        {storable ? (
                            <HappierField theme={fieldTheme} label={t('secretsSettings.vaultModeTitle')}>
                                {choice(t('secretsSettings.vaultModeTitle'), 'saved-secret-create-vault-mode', vaultModeTabs, chosenVaultMode, setVaultMode)}
                            </HappierField>
                        ) : null}
                        <SavedSecretVaultFields choice={vaultChoice} provider={linkedSource.title} disabled={busy}
                            testID="saved-secret-create-vault" />
                        {vaultMode === 'existing' && vault ? (
                            <SavedSecretVaultItemsField
                                vault={vault}
                                items={vaultChoice.items}
                                selection={itemSelection}
                                onChange={(selection) => { if (selectionKey) setChosenItems({ key: selectionKey, selection }); }}
                                disabled={busy}
                                testID="saved-secret-create-vault-items"
                            />
                        ) : null}
                        {vaultMode === 'field' && typesReference ? referenceField : null}
                        {vaultMode === 'field' && !typesReference ? (
                            <SavedSecretVaultFieldChoice
                                fields={vaultChoice.state.status === 'ready' ? vaultChoice.fields : []}
                                reference={linkReference}
                                onChange={setLinkReference}
                                disabled={busy}
                                testID="saved-secret-create-vault-field"
                            />
                        ) : null}
                        {vaultMode === 'new' ? valueField(false) : null}
                    </>
                ) : linkedSource ? (
                    <>
                        <HappierField theme={fieldTheme} label={t('secretsSettings.linkAccount')}>
                            <FieldTextInput
                                testID="saved-secret-create-link-account"
                                value={linkAccount}
                                onChangeText={setLinkAccount}
                                placeholder={t('secretsSettings.linkAccountPlaceholder')}
                                accessibilityLabel={t('secretsSettings.linkAccount')}
                                editable={!busy}
                            />
                        </HappierField>
                        {sourceConnectionTest}
                        {referenceField}
                    </>
                ) : valueField(true)}
                {/* One order on every key sheet: the value, its name, then where it is kept. A suggested name makes the
                    name optional, said quietly after it, with the suggestion as its placeholder. */}
                {named ? (
                    <HappierField theme={fieldTheme} label={t('secrets.fields.name')} aside={suggestedName ? t('common.optional') : undefined}>
                        <FieldTextInput
                            testID="saved-secret-create-name"
                            value={name}
                            onChangeText={setName}
                            placeholder={suggestedName || (props.valueLabel ? undefined : t('secrets.placeholders.nameExample'))}
                            accessibilityLabel={t('secrets.fields.name')}
                            editable={!busy}
                        />
                    </HappierField>
                ) : null}
                {!storedSource && sources.length > 0 ? (
                    <HappierField theme={fieldTheme} label={t('secretsSettings.originTitle')}
                        hint={linkedSource ? t('secretsSettings.originLinkedDescription', { provider: linkedSource.title }) : undefined}>
                        {choice(t('secretsSettings.originTitle'), 'saved-secret-create-origin', originTabs,
                            linkedSource ? linkedSource.key : VALUE_ORIGIN, chooseOrigin)}
                    </HappierField>
                ) : null}
                {!storedSource && personalAvailable && sharedAvailable ? (
                    <HappierField theme={fieldTheme} label={t('secretsSettings.keepTitle')}
                        hint={storage === 'personal' ? t('secretsSettings.keepPersonalDescription') : t('secretsSettings.keepSharedDescription')}>
                        {choice(t('secretsSettings.keepTitle'), 'saved-secret-create-storage', storageTabs, storage, setChosenStorage)}
                    </HappierField>
                ) : null}
                {storage === 'shared' && !props.fixedKind ? (
                    <HappierField theme={fieldTheme} label={t('secrets.catalog.kindTitle')}>
                        {choice(t('secrets.catalog.kindTitle'), 'saved-secret-create-kind', kindTabs, kind, setKind)}
                    </HappierField>
                ) : null}
            </View>
            {storage === 'shared' && props.scope ? (
                <HappierField theme={fieldTheme} label={t('secretsSettings.accessTitle')}>
                    <SavedSecretShareSheet scope={props.scope} draft={grants} onChange={setGrants} disabled={busy}
                        link={linkedSource ? { provider: linkedSource.title, item: linkReference.trim() } : null} />
                </HappierField>
            ) : null}
            {failure ? (
                <SurfaceStateCard testID="saved-secret-create-failure" size="line" kind="error"
                    title={failure.reason} accessibilitySemantics="alert" action={failureDetails ? {
                        label: t('approvals.technicalDetails'),
                        testID: 'saved-secret-create-failure:details',
                        onPress: () => showActionFailureDetails(failureDetails),
                    } : undefined} />
            ) : null}
            {props.approvalId && props.onOpenApproval ? (
                <ActionApprovalPendingNotice testID="saved-secret-create-approval"
                    message={t('secrets.catalog.approvalPending')} onOpenApproval={props.onOpenApproval} />
            ) : null}
            {accountMode === 'plain' ? (
                <Text style={{ color: theme.colors.text.secondary }}>{t('secretsSettings.plainAccountSaveNotice')}</Text>
            ) : null}
            {actions}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    body: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 14 },
    fields: { gap: 12, width: '100%' },
    sheetBody: { gap: 14 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
    notice: { fontSize: 13, lineHeight: 18 },
}));
