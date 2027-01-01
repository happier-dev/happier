import * as React from 'react';
import type { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { useUnistyles } from 'react-native-unistyles';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

import { CustomProviderAdvancedFields } from '@/components/settings/providers/CustomProviderAdvancedFields';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { AddDialogEditorPage, AddDialogHostContext } from '@/components/capabilities/add/AddDialogEditorPage';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { customProviderDraftOffersClaudeSignIn, readCustomProviderDefaultModelsPath, updateCustomProviderDraftAdvanced, type CustomProviderDraft } from '@/providers/authoring/state';
import { ProviderIcon } from '@/providers/connection/ProviderIcon';
import { t } from '@/text';
import { ProviderErrorItems } from '../ProviderErrorItems';
import { ProviderFieldRow, ProviderOptionalTag } from './ProviderFieldRow';
import { ProviderReasoningEffortChips } from '../ProviderReasoningEffortField';
import { ProviderKeyEntryItem } from './ProviderKeyEntryItem';
import { ProviderProbeResult } from '../ProviderPageParts';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';

export type CustomProviderAuthoringViewModel = Readonly<{
    machineId: string | null;
    currentMachineName: string;
    draft: CustomProviderDraft;
    presets: readonly DropdownMenuItem[];
    presetOpen: boolean;
    invalidField: 'name' | 'baseUrl' | 'apiKey' | null;
    baseUrlInvalid?: boolean;
    invalidEndpointProtocols?: ReadonlySet<string>;
    localEndpoint: string | null;
    enableAfterSaving: boolean;
    secretSelected: boolean;
    selectedSecretName?: string | null;
    savedSecretSelectionEnabled: boolean;
    manualModelsError: string | null;
    contextWindowError: string | null;
    draftHasProbe: boolean;
    /**
     * Editing a saved custom connection (F08) rather than adding one: the same fields, while its key,
     * models, on/off switch and test stay on the provider's own page.
     */
    editing?: boolean;
    probeState: 'idle' | 'probing' | 'success' | 'notSupported';
    savePending: boolean;
    savedEndpointEnableFailed?: boolean;
    savedEndpointEnablePending?: boolean;
    /** Save is waiting for its approval: say so and offer the approval, instead of a spinner. */
    pendingApproval?: Readonly<{ onOpen: () => void }> | null;
    error: ProviderErrorV1 | string | null;
    errorRetry?: () => void | Promise<void>;
    probeError: ProviderErrorV1 | null;
    secondaryTextColor: string;
    nameFieldRef: React.RefObject<React.ComponentRef<typeof FieldTextInput> | null>;
    baseUrlFieldRef: React.RefObject<React.ComponentRef<typeof FieldTextInput> | null>;
    manualModelsFieldRef: React.RefObject<React.ComponentRef<typeof FieldTextInput> | null>;
    contextWindowFieldRef: React.RefObject<React.ComponentRef<typeof FieldTextInput> | null>;
    apiKeyControlRef: React.RefObject<{ focus?: () => void } | null>;
}>;

export type CustomProviderAuthoringViewActions = Readonly<{
    onPresetOpenChange: (open: boolean) => void;
    onPresetSelect: (preset: string) => void;
    onDraftChange: React.Dispatch<React.SetStateAction<CustomProviderDraft>>;
    onNameChange: (name: string) => void;
    onBaseUrlChange: (baseUrl: string) => void;
    onManualModelsChange: (text: string) => void;
    onContextWindowChange: (text: string) => void;
    onEnableAfterSavingChange: (enabled: boolean) => void;
    onPickSecret: (event?: unknown) => void;
    onReviewConnection: () => void;
    onReviewCurrentState?: () => void;
    onTest: () => void;
    onSave: () => void;
    onDiscard: () => void;
}>;

/**
 * A custom provider being added in the Providers collection: your own OpenAI- or Anthropic-compatible
 * endpoint. The page is the draft's editor; saving turns it into a connection.
 */
export function CustomProviderAuthoringView(props: Readonly<{
    /** The managed machine the provider is added on (its chip). */
    contextBar?: React.ReactNode;
    model: CustomProviderAuthoringViewModel;
    actions: CustomProviderAuthoringViewActions;
}>): React.ReactElement {
    const { model, actions } = props;
    const { draft } = model;
    const advancedRequired = draft.advanced && updateCustomProviderDraftAdvanced(draft, false) === draft;
    const hosted = React.useContext(AddDialogHostContext);
    const { theme } = useUnistyles();
    const saveBlocked = model.savedEndpointEnableFailed
        || !model.editing && draft.requiresApiKey && !model.savedSecretSelectionEnabled;
    // The Account answered for the chosen Machine: nothing failed, this address is simply tested there.
    // A Machine that could not be reached carries the cause of that failure instead.
    const testNeedsMachine = model.probeError?.code === 'provider_machine_unavailable' && !model.probeError.failureCause;
    const failedTest = testNeedsMachine ? null : model.probeError;
    // A failed test shows once, with its recovery, in the problem section below the header.
    const probeResult = failedTest || model.editing
        ? null
        : testNeedsMachine
            ? t('settingsProviders.detail.testOnSelectedMachine')
        : model.probeState === 'success'
            ? t('settingsProviders.detail.testSucceeded')
            : model.probeState === 'notSupported'
                ? t('settingsProviders.detail.testNotSupported')
                : !model.draftHasProbe
                    ? t('settingsProviders.detail.testOnFirstSession')
                    : null;
    const testButton = model.draftHasProbe && !model.editing ? (
        <RoundButton
            testID="settings-provider-authoring-test"
            display="secondary"
            title={t('settingsProvidersCollection.test')}
            accessibilityLabel={t('settingsProviders.detail.testConnection')}
            loading={model.probeState === 'probing'}
            disabled={saveBlocked || model.machineId === null}
            onPress={actions.onTest}
        />
    ) : undefined;
    const localAddress = model.localEndpoint ? (
        <Item
            mode="info"
            title={t('settingsProviders.authoring.localAddressTitle')}
            subtitle={model.machineId
                ? t('settingsProviders.authoring.localAddressDescription', { machine: model.currentMachineName, endpoint: model.localEndpoint })
                : t('settingsProvidersCollection.localNoComputer')}
            subtitleLines={0}
        />
    ) : null;
    return (
        // In Add a provider → Custom endpoint the dialog is the header: Test and Save move to its footer.
        <AddDialogEditorPage
            testID="settings-provider-authoring"
            keyboardShouldPersistTaps="handled"
            before={props.contextBar}
            hostedActions={testButton}
            footerTestID="settings-provider-authoring-footer"
            header={{
                testID: 'settings-provider-authoring-header',
                alwaysShowTitle: true,
                title: draft.name.trim() || t('settingsProvidersCollection.newTitle'),
                description: model.editing ? t('settingsProvidersCollection.editDescription') : t('settingsProviders.customFooter'),
                leading: (
                    <PageHeaderMarkSlot>
                        <ProviderIcon icon={null} size={24} color={theme.colors.text.secondary} />
                    </PageHeaderMarkSlot>
                ),
                // What stopped Save stands beside it: in the dialog's footer, or under the page's header.
                details: model.error ? (
                    <ProviderErrorItems
                        presentation="line"
                        error={model.error}
                        subject={model.savedEndpointEnableFailed ? t('settingsProviders.authoring.endpointSaved') : undefined}
                        retry={model.errorRetry}
                        reviewConnection={actions.onReviewConnection}
                        reviewCurrentState={actions.onReviewCurrentState}
                        configureSecret={model.savedSecretSelectionEnabled ? actions.onPickSecret : undefined}
                    />
                ) : probeResult ? (
                    <ProviderProbeResult testID="settings-provider-authoring-probe-result" text={probeResult} failed={false} />
                ) : undefined,
                primaryAction: {
                    testID: 'settings-provider-authoring-save',
                    title: t('common.save'),
                    loading: model.savePending && !model.pendingApproval,
                    disabled: saveBlocked || Boolean(model.pendingApproval) || model.baseUrlInvalid === true || (model.invalidEndpointProtocols?.size ?? 0) > 0,
                    onPress: actions.onSave,
                },
                cancelAction: {
                    testID: 'settings-provider-authoring-cancel',
                    title: t('common.cancel'),
                    disabled: model.savePending,
                    onPress: actions.onDiscard,
                },
                actions: testButton,
            }}
        >

            {model.pendingApproval ? (
                <ActionApprovalPendingNotice presentation="banner" testID="settings-provider-authoring-approval"
                    message={t('settingsProvidersCollection.approvalPendingTitle')}
                    description={t('settingsProvidersCollection.approvalPendingDescription', { provider: draft.name.trim() || t('settingsProvidersCollection.newTitle') })}
                    openLabel={t('settingsProvidersCollection.openApproval')}
                    onOpenApproval={model.pendingApproval.onOpen}
                />
            ) : null}

            {model.savedEndpointEnableFailed || model.savedEndpointEnablePending ? null : renderForm()}
        </AddDialogEditorPage>
    );

    function renderForm(): React.ReactElement {
        return (<>
            {failedTest ? (
                <ItemGroup>
                    {/* The Test's answer is a status row in the form, beside what it tested, not a page-sized card. */}
                    <ProviderErrorItems
                        layout="inline"
                        error={failedTest}
                        retry={async () => { actions.onTest(); }}
                        reviewConnection={actions.onReviewConnection}
                        configureSecret={model.savedSecretSelectionEnabled ? actions.onPickSecret : undefined}
                    />
                </ItemGroup>
            ) : null}

            <ItemGroup
                title={t('settingsProviders.authoring.detailsTitle')}
                description={t('settingsProviders.authoring.compatibilityFooter')}
            >
                <ProviderFieldRow
                    ref={model.nameFieldRef}
                    testID="settings-provider-authoring-name"
                    stacked={hosted}
                    title={t('settingsProviders.authoring.name')}
                    value={draft.name}
                    placeholder={t('settingsProviders.authoring.namePlaceholder')}
                    autoCapitalize="words"
                    error={model.invalidField === 'name' ? t('settingsProviders.errors.connectionInvalidDescription') : undefined}
                    onChangeText={actions.onNameChange}
                />
                {!draft.advanced ? (
                    <DropdownMenu
                        testID="settings-provider-authoring-protocol"
                        open={model.presetOpen}
                        onOpenChange={actions.onPresetOpenChange}
                        variant="selectable"
                        search={false}
                        selectedId={draft.protocol}
                        showCategoryTitles={false}
                        rowKind="item"
                        itemTrigger={{
                            title: t('settingsProviders.authoring.protocolTitle'),
                            itemProps: hosted ? { accessoryLayout: 'stacked' } : undefined,
                            showSelectedDetail: true,
                            showSelectedSubtitle: false,
                        }}
                        items={model.presets}
                        onSelect={actions.onPresetSelect}
                    />
                ) : null}
                {!draft.advanced ? (
                    <ProviderFieldRow
                        ref={model.baseUrlFieldRef}
                        testID="settings-provider-authoring-base-url"
                        title={t('settingsProviders.authoring.baseUrl')}
                        value={draft.baseUrl}
                        placeholder={t('settingsProviders.authoring.baseUrlPlaceholder')}
                        keyboardType="url"
                        monospace
                        error={model.baseUrlInvalid || model.invalidField === 'baseUrl' ? t('settingsProviders.authoring.baseUrlInvalid') : undefined}
                        onChangeText={actions.onBaseUrlChange}
                    />
                ) : null}
                <Item
                    title={t('settingsProviders.authoring.requiresApiKey')}
                    subtitle={draft.requiresApiKey ? t('settingsProviders.authoring.requiresApiKeyYes')
                        : customProviderDraftOffersClaudeSignIn(draft)
                            ? t('settingsProviders.authoring.claudeSignInWithAddress')
                            : t('settingsProviders.authoring.requiresApiKeyNo')}
                    showChevron={false}
                    rightElement={<Switch testID="settings-provider-authoring-requires-api-key" accessibilityLabel={t('settingsProviders.authoring.requiresApiKey')} value={draft.requiresApiKey} onValueChange={(requiresApiKey) => actions.onDraftChange((current) => ({ ...current, requiresApiKey }))} />}
                    rightElementOutsidePressable
                />
                {draft.requiresApiKey && !model.editing ? <CustomProviderKeyEntry model={model} actions={actions} /> : null}
                <Item
                    title={t('settingsProviders.authoring.advancedSetup')}
                    subtitle={advancedRequired ? t('settingsProviders.authoring.advancedSetupRequired')
                        : draft.advanced ? t('settingsProviders.authoring.advancedSetupEnabled')
                            : t('settingsProviders.authoring.advancedSetupDisabled')}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={(
                        <Switch
                            testID="settings-provider-authoring-advanced"
                            accessibilityLabel={t('settingsProviders.authoring.advancedSetup')}
                            value={draft.advanced}
                            disabled={advancedRequired}
                            onValueChange={(advanced) => actions.onDraftChange((current) => updateCustomProviderDraftAdvanced(current, advanced))}
                        />
                    )}
                    rightElementOutsidePressable
                />
            </ItemGroup>
            {draft.advanced ? <CustomProviderAdvancedFields draft={draft} baseUrlFieldRef={model.baseUrlFieldRef}
                invalidEndpointProtocols={model.invalidEndpointProtocols} onChange={actions.onDraftChange} /> : null}

            <ItemGroup title={t('settingsProviders.authoring.catalogTitle')} description={t('settingsProviders.authoring.catalogFooter')}>
                {!draft.advanced && draft.protocol !== 'anthropic' ? (
                    <Item
                        title={t('settingsProviders.authoring.fetchModels')}
                        subtitle={draft.catalog === 'probe' ? t('settingsProviders.authoring.fetchModelsYes') : t('settingsProviders.authoring.fetchModelsNo')}
                        showChevron={false}
                        rightElement={<Switch testID="settings-provider-authoring-fetch-models" accessibilityLabel={t('settingsProviders.authoring.fetchModels')} value={draft.catalog === 'probe'} onValueChange={(enabled) => actions.onDraftChange((current) => ({
                            ...current,
                            catalog: enabled ? 'probe' : 'manual',
                        }))} />}
                        rightElementOutsidePressable
                    />
                ) : null}
                {!draft.advanced && draft.catalog === 'probe' ? (
                    <ProviderFieldRow
                        testID="settings-provider-authoring-models-path"
                        title={t('settingsProviders.authoring.modelsPath')}
                        optional
                        value={draft.modelsPath}
                        placeholder={readCustomProviderDefaultModelsPath(draft.protocol, draft.baseUrl) || t('settingsProviders.authoring.modelsPathPlaceholder')}
                        monospace
                        onChangeText={(modelsPath) => actions.onDraftChange((current) => ({ ...current, modelsPath }))}
                    />
                ) : null}
                {!model.editing ? (
                    <ProviderFieldRow
                        ref={model.manualModelsFieldRef}
                        testID="provider-manual-model-ids"
                        title={t('settingsProviders.models.addFieldLabel')}
                        description={t('settingsProviders.models.addHelp')}
                        value={draft.manualModelsText}
                        placeholder={t('settingsProviders.models.addPlaceholder')}
                        multiline
                        monospace
                        error={model.manualModelsError}
                        onChangeText={actions.onManualModelsChange}
                    />
                ) : null}
                {!model.editing ? (
                    <Item
                        title={t('settingsProviders.models.reasoningEffort')}
                        titleAccessory={<ProviderOptionalTag />}
                        subtitle={t('settingsProviders.models.reasoningEffortDescription')}
                        subtitleLines={0}
                        accessoryLayout="stacked"
                        showChevron={false}
                        rightElement={(
                            <ProviderReasoningEffortChips
                                testID="provider-manual-model-effort"
                                levels={draft.manualReasoningEffortLevels}
                                onChange={(manualReasoningEffortLevels) => actions.onDraftChange((current) => ({ ...current, manualReasoningEffortLevels }))}
                            />
                        )}
                    />
                ) : null}
                {!model.editing ? (
                    <ProviderFieldRow
                        ref={model.contextWindowFieldRef}
                        testID="provider-manual-model-context-window"
                        title={t('settingsProviders.models.contextWindow')}
                        optional
                        description={t('settingsProviders.models.contextWindowDescription')}
                        placeholder={t('settingsProviders.models.outputAllowancePlaceholder')}
                        keyboardType="number-pad"
                        value={draft.manualContextWindowText}
                        editable={!model.savePending}
                        error={model.contextWindowError}
                        onChangeText={actions.onContextWindowChange}
                    />
                ) : null}
            </ItemGroup>

            {model.editing && props.contextBar && localAddress ? <ItemGroup>{localAddress}</ItemGroup> : null}
            {!model.editing ? (
                <ItemGroup title={t('settingsProvidersCollection.afterSavingTitle')}>
                    {localAddress}
                    <Item
                        title={t('settingsProviders.authoring.enableAfterSaving')}
                        subtitle={t('settingsProviders.authoring.enableAccountWide')}
                        subtitleLines={0}
                        showChevron={false}
                        rightElement={<Switch testID="settings-provider-authoring-enable-after-save" accessibilityLabel={t('settingsProviders.authoring.enableAfterSaving')} value={model.enableAfterSaving} onValueChange={actions.onEnableAfterSavingChange} />}
                        rightElementOutsidePressable
                    />
                </ItemGroup>
            ) : null}
        </>);
    }
}

/** The custom endpoint's key, typed where it is asked for, as on a catalog provider (PA1). */
function CustomProviderKeyEntry(props: Readonly<{
    model: CustomProviderAuthoringViewModel;
    actions: CustomProviderAuthoringViewActions;
}>) {
    const { model, actions } = props;
    return (
        <ProviderKeyEntryItem
            description={t('settingsProviders.detail.apiKeyFooter')}
            secretSelected={model.secretSelected}
            selectedSecretName={model.selectedSecretName}
            savedSecretSelectionEnabled={model.savedSecretSelectionEnabled}
            onPickSecret={actions.onPickSecret}
            controlRef={(control) => { model.apiKeyControlRef.current = control; }}
            error={model.invalidField === 'apiKey' ? t('settingsProviders.errors.secretMissingTitle') : undefined}
        />
    );
}
