import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierChoiceField, HappierField, HappierRadioChoiceList, HappierSegmentedChoice } from '@happier-dev/plugin-ui/presentation';

import {
  RoundButton,
  RoundButtonSizeScope,
} from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { CONNECTED_ACCOUNT_SCOPE_SWITCH_REQUIRES_RECONNECT } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useActiveServerAccountScope, useProfile } from '@/sync/store/hooks';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { readConnectedServiceSettingsErrorDetailsCode, resolveConnectedServiceSettingsErrorMessage } from '../connectedServiceSettingsErrors';
import { connectedAccountPurposeServiceTargets } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveQualifiedConnectedAccountLabel } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { presentConnectedAccountNames } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { t } from '@/text';

import { ConnectedServiceMark } from '../ConnectedServiceMark';
import { ConnectedAccountSignupOffer } from './ConnectedAccountSignupOffer';
import { readServiceSignupUrl } from '@/sync/domains/providerOffers/signupLink';
import { getConnectedAccountAuthentication } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { ConnectedAccountPurposeTargetChooser } from '../account/ConnectedAccountPurposeTargetChooser';
import { isConnectedAccountSignedOut, isConnectedAccountSignInRetired, presentConnectedAccountSignedOut } from '../account/connectedAccountCredentialStatusLabel';
import { ConnectKeySheetBody } from './ConnectKeySheetBody';
import { describeConnectSheetSavedAccount } from './connectSheetSavedAccount';
import { useConnectedServicesIndex } from '../model/useConnectedServicesIndex';
import { ConnectedServiceSetupFooterSlot, type ConnectedServiceSetupFooter } from './ConnectedServiceSetupFlowBody';
import {
  ConnectedServiceSetupPanel,
  presentConnectedServiceSetupHeading,
} from './ConnectedServiceSetupPanel';
import type {
  ConnectSheetAccountRequest,
  ConnectSheetContentProps,
  ConnectSheetKeyRequest,
} from './ConnectedServiceSetupModal';
import { isConnectSheetKeyRequest } from './connectSheetOpening';
import { useConnectAccountSheetModel } from './useConnectAccountSheetModel';
import { useConnectKeySheetModel } from './useConnectKeySheetModel';
import { ConnectNpmRegistrySheetContent } from '../npm/ConnectNpmRegistrySheetContent';
import { useConnectSheetHeading } from './useConnectSheetHeading';
import { resolveConnectSheetKeyPresentation } from './connectSheetKeyPresentation';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { isConnectSheetNpmRegistryRequest } from './connectSheetOpening';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

type SheetMode = 'new' | 'saved';
/** The saved list's choice for the provider's own login on the Machine; never an account id. */
const NATIVE_LOGIN_CHOICE_ID = 'native-login';

/** Add account | Your accounts under its "Account" label (lab saved-*), shown only when there is something saved to pick. */
function SheetModeSwitch(
  props: Readonly<{
    label: string;
    mode: SheetMode;
    newLabel: string;
    savedLabel: string;
    onChange: (mode: SheetMode) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const colors = useHappierSegmentedChoiceColors(theme);
  const modes = [
    { key: 'new' as const, label: props.newLabel },
    { key: 'saved' as const, label: props.savedLabel },
  ];
  return (
    <HappierField label={props.label} theme={pluginTheme}>
    <HappierSegmentedChoice
      accessibilityLabel={props.label}
      fill
      segments={modes.map((mode) => ({
        ...mode,
        selected: mode.key === props.mode,
        disabled: false,
        testID: `connect-sheet:mode:${mode.key}`,
      }))}
      onSelect={(index) => {
        const mode = modes[index];
        if (mode && mode.key !== props.mode) props.onChange(mode.key);
      }}
      colors={colors}
    />
    </HappierField>
  );
}

/**
 * The sheet's footer while a flow shows (lab connect-*): an optional lead line, Cancel, and the flow's one primary on
 * the trailing edge. Both leaves compose it from what their flow publishes through `ConnectedServiceSetupFooterSlot`.
 */
function ConnectSheetFlowFooter(
  props: Readonly<{
    flowFooter: ConnectedServiceSetupFooter;
    sheetCancel: Readonly<{ onPress: () => void; testID: string }>;
    /** The flow's own Cancel: its test id in this sheet, unless the flow names it. */
    flowCancelTestID: string;
    showCancel?: boolean;
    lead?: React.ReactNode;
  }>,
) {
  const { theme } = useUnistyles();
  const { flowFooter } = props;
  return (
    <ModalCardFooterActions lead={props.lead}
      cancel={props.showCancel === false ? undefined : flowFooter.cancel
        ? { onPress: flowFooter.cancel, testID: flowFooter.cancelTestID ?? props.flowCancelTestID } : props.sheetCancel}>
      {flowFooter.primary ? (
        <RoundButton
          testID={flowFooter.primary.testID}
          leading={flowFooter.primary.opensOutside
            ? <Icon name="arrow-up-right" size={14} color={theme.colors.button.primary.tint} /> : undefined}
          title={flowFooter.primary.label}
          disabled={flowFooter.primary.disabled}
          loading={flowFooter.primary.loading}
          onPress={flowFooter.primary.onPress}
        />
      ) : null}
    </ModalCardFooterActions>
  );
}

function ConnectKeySheetLeaf(
  props: ConnectSheetContentProps &
    Readonly<{ request: ConnectSheetKeyRequest }>,
) {
  const { theme } = useUnistyles();
  const model = useConnectKeySheetModel(props.request);
  const suggestedName = props.request.service.suggestedName;
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const presentation = React.useMemo(() => resolveConnectSheetKeyPresentation({
    bindingTarget: props.request.bindingTarget,
    providers: voiceProviderRegistry.list().flatMap(entry => 'declaration' in entry && entry.declaration
      ? [{ pluginId: entry.pluginId, declaration: entry.declaration }] : []),
    localize: (text, pluginId) => localizePluginText(pluginId, text),
  }), [localizePluginText, props.request.bindingTarget]);
  // A key asked for by something (a provider, a field) is "Add a key"; Credentials' own "+" is a new secret.
  const requested = Boolean(
    props.request.bindingTarget ||
      props.request.current !== undefined ||
      props.request.service.keyKind,
  );
  // The body's form and saved list publish Cancel and their one primary into the sheet's footer, as the account flow does.
  const hosted = props.setChrome !== undefined;
  const [flowFooter, setFlowFooter] = React.useState<ConnectedServiceSetupFooter | null>(null);
  const onResult = props.onResult;
  const close = React.useCallback(() => onResult({ kind: 'dismissed' }), [onResult]);
  const keyKind = props.request.service.keyKind;
  const footer = React.useMemo(() => {
    const sheetCancel = { onPress: close, testID: 'connect-key-sheet:cancel' };
    return flowFooter
      ? <ConnectSheetFlowFooter flowFooter={flowFooter} sheetCancel={sheetCancel} flowCancelTestID="connect-key-sheet:cancel" />
      : <ModalCardFooterActions cancel={sheetCancel} />;
  }, [close, flowFooter]);
  useConnectSheetHeading(props, {
    footer: hosted ? footer : undefined,
    title:
      suggestedName ??
      (requested
        ? t('connectedServicesSetup.keyTitle')
        : t('connectedServicesCollection.newSecret')),
    subtitle: presentation?.purpose ?? '',
    leading: presentation
      ? <ConnectedServiceMark legacyServiceId={null} pluginId={presentation.pluginId} size="title" />
      : <Icon name="key" size={18} color={theme.colors.text.secondary} />,
    leadingKey: presentation?.pluginId ?? 'key',
  });
  return (
    <View style={[styles.frame, styles.bounded]}>
      <ConnectedServiceSetupFooterSlot.Provider value={hosted ? setFlowFooter : null}>
        <ConnectKeySheetBody
          catalog={model.catalog}
          linkableEntries={model.linkableEntries}
          initialMode={model.initialMode}
          preselected={model.preselected}
          loading={model.loading}
          scope={props.request.scope ?? null}
          currentRef={props.request.current ?? null}
          sameTargetRefs={model.sameTargetRefs}
          suggestedName={suggestedName}
          valueLabel={keyKind ? t(`secrets.catalog.kinds.${keyKind}`) : undefined}
          guide={presentation?.guide}
          submitLabel={requested ? t('connectedServicesSettings.keySave') : undefined}
          commitBinding={props.request.commitBinding}
          onResult={props.onResult}
          onCancel={close}
        />
      </ConnectedServiceSetupFooterSlot.Provider>
    </View>
  );
}

function ConnectAccountSheetLeaf(
  props: ConnectSheetContentProps &
    Readonly<{ request: ConnectSheetAccountRequest }>,
) {
  const { theme } = useUnistyles();
  const model = useConnectAccountSheetModel(props.request, props.onResult);
  const target = model.target;
  const selectedEntry =
    target.kind === 'catalog'
      ? null
      : (model.catalog.find(
          (entry) => entry.serviceKey === target.serviceKey,
        ) ?? null);
  const localizeOffer = useProjectedPluginLocalizedTextResolver();
  const useKind = model.purposeSetup.declaration?.consumerKind;
  const agentSignIn = useKind === undefined || useKind === 'agent';
  const { title, purpose } = presentConnectedServiceSetupHeading({
    localizePluginText: localizeOffer,
    selected: selectedEntry,
    targetKind: target.kind,
    repair: target.kind === 'reconnect' ? target.repair : undefined,
    chrome: 'sheet',
    machineRequired: model.machineRequired,
    agentSignIn,
  });

  // A purpose request (a configurator's account row) chooses from the same one list of saved accounts; the purpose
  // chooser stays only for what that list cannot hold, a group of accounts, when the purpose's services have one.
  const { purposeSetup } = model;
  const purposeRequest = props.request.purposeRequest;
  const { present } = useConnectedAccountIdentityPrivacy();
  const labelsByKey = useConnectedMetadataCatalog(props.request.scope, selectConnectedMetadataLabels, {
    enabled: model.savedAccounts.length > 0 || purposeSetup.reconnectAccounts.length > 0,
  });
  const purposeGroupServices = useProfile((profile) => purposeRequest && purposeSetup.declaration
    ? purposeSetup.declaration.serviceRefs.filter((service) =>
        connectedAccountPurposeServiceTargets([], profile.connectedAccountGroupsV4 ?? [], service).groups.length > 0)
        .map((service) => `${service.pluginId}/${service.localId}`).join('\u0000')
    : '', ['connectedAccountGroupsV4']);
  const purposeChoosers =
    purposeRequest && purposeSetup.declaration && purposeGroupServices
      ? purposeSetup.selectableServices.filter((service) => purposeGroupServices.split('\u0000')
          .includes(`${service.pluginId}/${service.localId}`)).map((service) => (
          <ConnectedAccountPurposeTargetChooser
            key={`${service.pluginId}/${service.localId}`}
            testID={`connected-account-purpose:${service.pluginId}/${service.localId}`}
            registry={purposeSetup.registry}
            localizedTextPluginId={purposeRequest.purpose.consumer.pluginId}
            declaration={{
              purpose: purposeRequest.purpose.purpose,
              service,
              required: true,
            }}
            value={purposeSetup.selected}
            disabled={purposeSetup.selectionDisabled}
            disabledReason={purposeSetup.selectionDisabledReason}
            onChange={(next) => {
              void purposeSetup.select(next);
            }}
          />
        ))
      : [];
  const nativeTool = purposeRequest && purposeSetup.nativeLoginTool
    ? localizeOffer(purposeRequest.purpose.consumer.pluginId, purposeSetup.nativeLoginTool) : null;
  const storedChoice = purposeSetup.selected;
  // A repair names its account and runs its sign-in; linking offers the accounts already here first, adding only the form.
  const repair = target.kind === 'reconnect';
  const canPick =
    !repair &&
    (purposeRequest
      // A choice whose account is gone can still be taken back.
      ? model.savedAccounts.length + purposeChoosers.length > 0 || Boolean(nativeTool && storedChoice)
      : target.kind !== 'catalog' && model.offerSaved);
  const [chosenMode, setChosenMode] = React.useState<SheetMode | null>(null);
  const mode: SheetMode = canPick ? (chosenMode ?? model.initialMode) : 'new';
  // The profile can publish a newly connected account before the active form reports completion.
  if (chosenMode === null && !model.loading && !model.unavailableReason) {
    setChosenMode(mode);
  }
  const [chosenAccountId, setChosenAccountId] = React.useState<string | null>(
    null,
  );
  // Where the provider's own login is the other choice, the list opens on what is stored, once that is read.
  const openingChoiceId = !nativeTool || props.request.account ? model.preselected?.accountId ?? null
    : purposeSetup.selectionDisabled ? null
    : !storedChoice ? NATIVE_LOGIN_CHOICE_ID
    : storedChoice.kind === 'account' ? storedChoice.account.accountId : null;
  const selectedAccountId = chosenAccountId ?? openingChoiceId;
  const nativeChosen = nativeTool !== null && selectedAccountId === NATIVE_LOGIN_CHOICE_ID;

  const serviceTitle =
    selectedEntry?.label ?? t('connectedServices.fallbackName');
  const names = React.useMemo(
    () =>
      presentConnectedAccountNames(
        model.serviceAccounts.map((profile) => ({
          key: profile.ref.accountId,
          serviceTitle,
          userLabel: resolveQualifiedConnectedAccountLabel({ ...profile.ref, labelsByKey }),
          providerDisplayName: profile.displayName ?? null,
          presentIdentity: present,
          email: profile.providerIdentity?.email ?? null,
          providerAccountId: profile.providerIdentity?.accountId ?? null,
          accountId: profile.ref.accountId,
        })),
      ),
    [model.serviceAccounts, labelsByKey, present, serviceTitle],
  );
  const chosen =
    model.savedAccounts.find(
      (profile) => profile.ref.accountId === selectedAccountId,
    ) ?? null;
  const repairAccount =
    target.kind === 'reconnect'
      ? (model.savedAccounts.find(
          (profile) => profile.ref.accountId === target.accountId,
        ) ?? null)
      : null;
  const repairName = repairAccount
    ? names.get(repairAccount.ref.accountId)
    : null;

  // The machine a sign-in runs on: handed to the sign-in, whose flow names it as a field under its steps (lab
  // connect-cli "Import from"). Read only while the chosen method needs a machine (58c).
  const targetSelection = model.targetSelection;

  // A repair names its account once, as the band's quiet second line under "Sign in to … again" (owner 11-01):
  // who it is, never a card of its own.
  const repairLine = repairAccount
    ? [repairName?.primaryLabel ?? serviceTitle, repairName?.identityLabel].filter(Boolean).join(' · ')
    : '';

  // The sheet's footer (lab connect-*): where what you enter is kept on the leading edge; Cancel, always, and the
  // step's one primary on the trailing edge. The flow hands its actions here.
  const hosted = props.setChrome !== undefined;
  const [flowFooter, setFlowFooter] = React.useState<ConnectedServiceSetupFooter | null>(null);
  const savedMode = mode === 'saved';
  const [catalogBack, setCatalogBack] = React.useState<Readonly<{ onPress: () => void; testID: string }> | undefined>();
  const onCatalogBackChange = React.useCallback((back: (() => void) | null) =>
    setCatalogBack(back ? { onPress: back, testID: 'connect-sheet:back' } : undefined), []);
  const back = mode === 'new' ? catalogBack : undefined;
  // One footer element per change of what it shows: a host that re-renders its content on chrome must not loop.
  const chosenId = chosen?.ref.accountId ?? null;
  const chosenSignedOut = chosen ? isConnectedAccountSignedOut(chosen.status) : false;
  const chosenRetired = chosen !== null && isConnectedAccountSignInRetired(chosen);
  const chosenLabel = chosen ? names.get(chosen.ref.accountId)?.primaryLabel ?? serviceTitle : null;
  const onSelectChosen = model.onSelected;
  const setTarget = model.setTarget;
  // The saved list's one primary names its result: use a connected account, or sign a signed-out one in again through
  // the existing reconnect target (owner-approved lab saved-*).
  const clearChoice = purposeSetup.clear;
  const usePrimary = React.useCallback(() => {
    if (nativeChosen) { void clearChoice(); return; }
    const picked = model.savedAccounts.find((profile) => profile.ref.accountId === chosenId);
    if (!picked) return;
    if (isConnectedAccountSignedOut(picked.status)) {
      setTarget({ kind: 'reconnect', serviceKey: buildQualifiedPluginContributionKey(picked.ref.service), accountId: picked.ref.accountId });
      if (isConnectedAccountSignInRetired(picked)) setChosenMode('new');
    } else onSelectChosen(picked.ref);
  }, [chosenId, nativeChosen, clearChoice, model.savedAccounts, onSelectChosen, setTarget]);
  const renderSavedPrimary = () => (
    <RoundButton
      testID={chosenSignedOut ? 'connect-sheet:reconnect' : 'connect-sheet:use'}
      title={nativeChosen ? t('connectedServicesSetup.keyUse', { name: nativeTool })
        : !chosenLabel ? t('connectedServicesSetup.accountSaved')
        : chosenRetired ? presentConnectedAccountSignedOut(chosen).action
        : chosenSignedOut ? t('connectedServicesSetup.savedReconnect', { name: chosenLabel })
        : t('connectedServicesSetup.keyUse', { name: chosenLabel })}
      // A purpose's choice waits for its catalog, as the purpose chooser does.
      disabled={chosenId === null && !nativeChosen || Boolean(purposeRequest) && purposeSetup.selectionDisabled && !chosenSignedOut}
      onPress={usePrimary}
    />
  );
  const footer = React.useMemo(() => {
  const sheetCancel = { onPress: model.close, testID: 'connect-sheet:cancel' };
  return savedMode ? (
    <ModalCardFooterActions lead={<ConnectSheetTrustLine />} cancel={sheetCancel}>
      {renderSavedPrimary()}
    </ModalCardFooterActions>
  ) : mode === 'new' && flowFooter ? (
    <ConnectSheetFlowFooter flowFooter={flowFooter} sheetCancel={sheetCancel} flowCancelTestID="connected-account-setup:cancel" showCancel={back === undefined}
      lead={<ConnectSheetTrustLine />} />
    // Between steps (a catalog, a sign-in still preparing) the sheet can still be left.
  ) : <ModalCardFooterActions lead={<ConnectSheetTrustLine />} cancel={back ? undefined : sheetCancel} />;
  }, [back, savedMode, mode, flowFooter, model.close, usePrimary, chosenId, chosenSignedOut, chosenRetired, chosenLabel, nativeChosen, nativeTool, purposeRequest, purposeSetup.selectionDisabled, theme]);
  const showingLoading = !model.unavailableReason && model.loading;
  useConnectSheetHeading(props, {
    title,
    subtitle: target.kind === 'reconnect' ? repairLine
      : (model.retiredAccount ? presentConnectedAccountSignedOut(model.retiredAccount).retired?.next : undefined) ?? props.request.reason ?? purpose,
    leading: selectedEntry ? (
      <ConnectedServiceMark
        legacyServiceId={selectedEntry.legacyServiceId}
        service={selectedEntry.service}
        size="title"
      />
    ) : (
      <Icon name="plug" size={18} color={theme.colors.text.secondary} />
    ),
    leadingKey: selectedEntry?.serviceKey ?? 'catalog',
    footer: hosted ? footer : undefined,
    contentReady: !showingLoading,
    back: hosted ? back : undefined,
  });

  if (showingLoading) {
    return (
      <View style={styles.frame}>
        <SurfaceStateCard
          testID="connect-sheet:loading"
          size="line"
          kind="loading"
          title={t('common.loading')}
        />
      </View>
    );
  }
  if (model.unavailableReason) {
    return (
      <View style={styles.frame}>
        <SurfaceStateCard
          testID="connect-sheet:unavailable"
          size="line"
          kind="unavailable"
          title={t(model.unavailableReason === 'purpose_unavailable' ? 'connectedServicesSetup.sheetPurposeUnavailable'
            : model.unavailableReason === 'purpose_requires_selection' ? 'connectedServicesSetup.sheetSelectionRequired'
            : model.unavailableReason === 'profile_account_mismatch' ? 'connectedServicesSetup.sheetProfileUnavailable'
            : 'connectedServicesSetup.sheetUnavailable')}
          diagnosticCode={model.unavailableReason}
        />
      </View>
    );
  }
  return (
    // The sheet draws its own content edge: a state line (a sign-in that could not load) stands on it, its
    // glyph under the band's text edge and its Retry on the sheet's end, like the storage line under it.
    <HappierBodyEdgeContext.Provider value>
    <View style={[styles.frame, styles.body]} testID="connect-sheet:account">
      <ConnectedAccountActionApprovalNotice
        execution={purposeSetup.execution}
        testID="connect-sheet:approval-pending"
      />
      {canPick ? (
        <SheetModeSwitch
          label={t('connectedServicesSetup.accountField')}
          mode={mode}
          newLabel={t('connectedServicesSetup.accountNew')}
          savedLabel={t('connectedServicesSetup.accountSaved')}
          onChange={setChosenMode}
        />
      ) : null}
      {mode === 'new' ? (
        <ConnectedServiceSetupFooterSlot.Provider value={hosted ? setFlowFooter : null}>
        <ConnectedServiceSetupPanel
          testID="connected-service-setup-modal"
          chrome="sheet"
          target={target}
          catalog={model.catalog}
          onTargetChange={model.setTarget}
          onBackChange={hosted ? onCatalogBackChange : undefined}
          onClose={model.close}
          renderServiceFlow={props.request.renderServiceFlow}
          onConnected={(account, _serviceKey, facts) => model.onConnected(account, facts)}
          targetSelection={targetSelection}
          initialMachineTarget={props.request.initialMachineTarget}
          onMachineRequirementChange={model.onMachineRequirementChange}
          registry={purposeSetup.registry ?? props.request.registry}
          targetLocked={Boolean(purposeRequest)}
          methodOrder={props.request.methodOrder}
          credentialKinds={props.request.credentialKinds}
          actionFormPurpose={props.request.actionFormPurpose}
        />
        </ConnectedServiceSetupFooterSlot.Provider>
      ) : null}
      {mode === 'new' && selectedEntry && target.kind !== 'reconnect' ? (
        <ConnectedAccountSignupOffer
          service={selectedEntry.service}
          signupUrl={readServiceSignupUrl(getConnectedAccountAuthentication(selectedEntry.service))}
          serviceName={selectedEntry.entry?.shortName ?? selectedEntry.label}
        />
      ) : null}
      {mode === 'new' ? null : (
        <>
          <ConnectSheetSavedChoices
            accounts={model.savedAccounts}
            accountInventory={props.request.accountInventory}
            names={names}
            catalog={model.catalog}
            fallbackEntry={selectedEntry}
            serviceTitle={serviceTitle}
            agentSignIn={agentSignIn}
            nativeTool={nativeTool}
            value={selectedAccountId}
            onChange={setChosenAccountId}
            onReconnect={(account) => setTarget({ kind: 'reconnect', serviceKey: buildQualifiedPluginContributionKey(account.service), accountId: account.accountId })}
          />
          {purposeChoosers.length > 0 ? <ItemGroup>{purposeChoosers}</ItemGroup> : null}
          {hosted ? null : <RoundButtonSizeScope size="normal" presentation="uniform">
            <View style={styles.actions}>
              <RoundButton
                testID="connect-sheet:cancel"
                display="secondary"
                title={t('common.cancel')}
                onPress={model.close}
              />
              {renderSavedPrimary()}
            </View>
          </RoundButtonSizeScope>}
        </>
      )}
    </View>
    </HappierBodyEdgeContext.Provider>
  );
}

type ConnectSheetAccountModel = ReturnType<typeof useConnectAccountSheetModel>;

/**
 * The saved accounts as one choice list (lab saved-*): each its mark, name, state ("Signed out" in the warning ink) and
 * one line, how many agents use it from the one Connected services index. A leaf, so the index is read only while the
 * list is shown.
 */
function ConnectSheetSavedChoices(props: Readonly<{
  accounts: ConnectSheetAccountModel['savedAccounts'];
  accountInventory?: ConnectSheetAccountRequest['accountInventory'];
  names: ReturnType<typeof presentConnectedAccountNames>;
  catalog: ConnectSheetAccountModel['catalog'];
  fallbackEntry: ConnectSheetAccountModel['catalog'][number] | null;
  serviceTitle: string;
  /** Whether an Agent signs in with the choice, so how many already do is worth saying. */
  agentSignIn: boolean;
  /** The provider's own login on the Machine (its tool's name), offered beside the accounts. */
  nativeTool: string | null;
  value: string | null;
  onChange: (accountId: string) => void;
  onReconnect: (account: ConnectSheetAccountModel['savedAccounts'][number]['ref']) => void;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const serviceKeys = [...new Set(props.accounts.map((profile) => buildQualifiedPluginContributionKey(profile.ref.service)))];
  const { indexModel } = useConnectedServicesIndex({
    agents: 'cached',
    accountInventory: props.accountInventory,
    ...(serviceKeys.length === 1 ? { serviceKey: serviceKeys[0] } : {}),
  });
  return (
    <HappierRadioChoiceList<string>
      presentation="rows"
      theme={pluginTheme}
      testIDPrefix="connect-sheet:saved"
      accessibilityLabel={t('connectedServicesSetup.accountSaved')}
      options={[...props.accounts.map((profile) => {
        const name = props.names.get(profile.ref.accountId);
        const signedOut = isConnectedAccountSignedOut(profile.status);
        const entry = props.catalog.find((candidate) => candidate.service.pluginId === profile.ref.service.pluginId
          && candidate.service.localId === profile.ref.service.localId) ?? props.fallbackEntry;
        const serviceKey = buildQualifiedPluginContributionKey(profile.ref.service);
        const usedBy = indexModel.sheets.find((sheet) => sheet.serviceKey === serviceKey)?.usedByByAccountId?.[profile.ref.accountId]?.usedBy;
        const mark = <ConnectedServiceMark legacyServiceId={entry?.legacyServiceId ?? null} service={entry?.service ?? profile.ref.service} size="inline" />;
        const description = describeConnectSheetSavedAccount({
          signedOut, retired: isConnectedAccountSignInRetired(profile) ? presentConnectedAccountSignedOut(profile).state : undefined, identityLabel: name?.identityLabel, usedByCount: props.agentSignIn ? usedBy?.length ?? 0 : 0,
        });
        return {
          id: profile.ref.accountId,
          title: name?.primaryLabel ?? entry?.label ?? props.serviceTitle,
          leading: mark,
          trailing: signedOut ? t('connectedServicesSettings.signedOut') : t('connectedServicesSetup.savedConnected'),
          ...(signedOut ? { trailingTone: 'warning' as const } : {}),
          ...(description ? { description } : {}),
          ...(profile.scopeSelection && profile.scopeSelection.scopes.length > 1
            ? { detail: <ConnectSheetSavedTeam account={profile.ref} selection={profile.scopeSelection} mark={mark} onReconnect={() => props.onReconnect(profile.ref)} /> } : {}),
        };
      }), ...(props.nativeTool ? [{
        id: NATIVE_LOGIN_CHOICE_ID,
        title: t('connectedServicesSetup.nativeSignIn', { tool: props.nativeTool }),
        description: t('connectedServicesSetup.nativeSignInHint'),
        leading: <Icon name="terminal" size={16} color={theme.colors.text.secondary} />,
      }] : [])]}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

/** The saved account's scope projection is the selection authority; configuration Actions own the change. */
function ConnectSheetSavedTeam(props: Readonly<{
  account: ConnectSheetAccountModel['savedAccounts'][number]['ref'];
  selection: NonNullable<ConnectSheetAccountModel['savedAccounts'][number]['scopeSelection']>;
  mark: React.ReactNode;
  onReconnect: () => void;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const accountScope = useActiveServerAccountScope();
  const execution = useMountedActionExecution(accountScope);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<unknown>(null);
  const chosen = props.selection.scopes.find((scope) => scope.id === props.selection.selectedScopeId);
  const target = { kind: 'account' as const, account: props.account };
  const readConfiguration = async () => {
    const description = await execution.executeForPresentation('connectedServices.configuration.get', { target });
    if (!description) return null;
    if (!description.ok) throw createActionExecuteFailureError(description);
    return CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get'].parse(description.result);
  };
  const refreshConfiguration = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const configuration = await readConfiguration();
      if (configuration && execution.isCurrent()) setFailure(null);
    } catch (error) {
      if (execution.isCurrent()) setFailure(error);
    } finally {
      if (execution.isCurrent()) setBusy(false);
    }
  };
  const changeTeam = async (teamId: string) => {
    if (busy || teamId === props.selection.selectedScopeId) return;
    setBusy(true);
    setFailure(null);
    try {
      const configuration = await readConfiguration();
      if (!configuration) return;
      const replacement = await execution.executeForPresentation('connectedServices.configuration.replace', {
        target, expectedRevision: configuration.configuration.revision, values: { teamId }, secretValues: {},
      });
      if (!replacement) return;
      if (!replacement.ok) throw createActionExecuteFailureError(replacement);
      // The settled Action publishes the profile; never substitute an optimistic local Team.
      CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(replacement.result);
      if (accountScope) {
        // Triggers held by Happier keep a copy of this account's key together with its Team.
        void import('@/sync/domains/workflows/renewTriggersAfterKeyChange').then(({ renewTriggersAfterKeyChange }) =>
          renewTriggersAfterKeyChange(accountScope, { connectedAccount: props.account }));
      }
    } catch (error) {
      if (execution.isCurrent()) setFailure(error);
    } finally {
      if (execution.isCurrent()) setBusy(false);
    }
  };
  if (!chosen) return null;
  const failureCode = readConnectedServiceSettingsErrorDetailsCode(failure);
  return (
    <View testID="connect-sheet:saved-team">
      <HappierField label={t('connectedServicesSetup.savedTeam')} theme={pluginTheme}>
        <HappierChoiceField<string>
          testID="connect-sheet:saved-team:select"
          label={t('connectedServicesSetup.savedTeam')}
          theme={pluginTheme}
          options={props.selection.scopes.map(scope => ({ value: scope.id, label: scope.label, description: scope.detail,
            testID: `connect-sheet:saved-team:option:${scope.id}` }))}
          value={props.selection.selectedScopeId}
          leading={props.mark}
          fact={chosen.detail ? { text: chosen.detail } : undefined}
          busy={busy}
          onChange={teamId => { if (typeof teamId === 'string') void changeTeam(teamId); }}
        />
      </HappierField>
      <ConnectedAccountActionApprovalNotice execution={execution} testID="connect-sheet:saved-team:approval" />
      {failure ? <SurfaceStateCard testID="connect-sheet:saved-team:failure" size="line" kind="error"
        title={resolveConnectedServiceSettingsErrorMessage(failure)} diagnosticCode={failureCode}
        action={failureCode === CONNECTED_ACCOUNT_SCOPE_SWITCH_REQUIRES_RECONNECT ? {
          label: t('connectedServices.detail.actions.reconnect'), testID: 'connect-sheet:saved-team:reconnect', onPress: props.onReconnect,
        } : failureCode === 'connected_account_configuration_changed' ? {
          label: t('common.refresh'), testID: 'connect-sheet:saved-team:refresh', onPress: refreshConfiguration,
        } : undefined} /> : null}
    </View>
  );
}

/** Where what you enter is kept: the footer's quiet leading line while no machine is chosen there. */
function ConnectSheetTrustLine() {
  const { theme } = useUnistyles();
  return (
    <View style={styles.trust}>
      <Icon name="lock" size={14} color={theme.colors.text.secondary} />
      <Text variant="meta" style={styles.trustText}>{t('connectedServicesSettings.setupTrust')}</Text>
    </View>
  );
}

/**
 * The inside of the one Connect sheet (presenter: `presentConnectSheet`). A key request gets New key |
 * Saved key; a service request gets its accounts and its sign-in (the setup panel's flow). The request
 * kind is fixed for the sheet's life, so each kind is its own leaf.
 */
export function ConnectSheetContent(props: ConnectSheetContentProps) {
  const request = props.request;
  if (isConnectSheetNpmRegistryRequest(request))
    return <ConnectNpmRegistrySheetContent {...props} request={request} />;
  if (isConnectSheetKeyRequest(request))
    return <ConnectKeySheetLeaf {...props} request={request} />;
  return <ConnectAccountSheetLeaf {...props} request={request} />;
}

const styles = StyleSheet.create((theme) => ({
  // The flow sheet's body edge: the head and footer stand on the same 24.
  frame: {
    paddingHorizontal: theme.space.s24,
    paddingBottom: theme.space.s8,
  },
  trust: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexShrink: 1,
  },
  trustText: {
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  body: {
    gap: theme.space.s16,
  },
  // The sheet bounds the key body's height; its list scrolls inside, under the pinned mode switch.
  bounded: {
    flexShrink: 1,
    minHeight: 0,
  },
  rows: {
    gap: theme.space.s2,
    marginHorizontal: -theme.space.s8,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.space.s8,
  },
}));
