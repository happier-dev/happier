import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierField, HappierFieldBoxTrigger, HappierPressable, HappierRadioChoiceList, HappierSegmentedChoice, resolveHappierFieldBoxLabel } from '@happier-dev/plugin-ui/presentation';

import {
  RoundButton,
  RoundButtonSizeScope,
} from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { CONNECTED_ACCOUNT_SCOPE_SWITCH_REQUIRES_RECONNECT } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useActiveServerAccountScope, useProfile } from '@/sync/store/hooks';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { readConnectedServiceSettingsErrorDetailsCode, resolveConnectedServiceSettingsErrorMessage } from '../connectedServiceSettingsErrors';
import { connectedAccountPurposeServiceTargets } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveQualifiedConnectedAccountLabel } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { presentConnectedAccountNames } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { t } from '@/text';

import { ConnectedServiceMark } from '../ConnectedServiceMark';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { ConnectedAccountPurposeTargetChooser } from '../account/ConnectedAccountPurposeTargetChooser';
import { isConnectedAccountSignedOut } from '../account/connectedAccountCredentialStatusLabel';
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
  useConnectSheetHeading(props, {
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
        guide={presentation?.guide}
        confirmTypedValueStorage={props.request.confirmTypedValueStorage}
        submitLabel={requested ? t('connectedServicesSettings.keySave') : undefined}
        onResult={props.onResult}
        onCancel={() => props.onResult({ kind: 'dismissed' })}
      />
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
  const { title, purpose } = presentConnectedServiceSetupHeading({
    localizePluginText: localizeOffer,
    selected: selectedEntry,
    targetKind: target.kind,
    chrome: 'sheet',
    machineRequired: model.machineRequired,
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
  // A repair names its account and runs its sign-in; linking offers the accounts already here first, adding only the form.
  const repair = target.kind === 'reconnect';
  const canPick =
    !repair &&
    (purposeRequest
      ? model.savedAccounts.length + purposeChoosers.length > 0
      : target.kind !== 'catalog' && model.offerSaved);
  const [chosenMode, setChosenMode] = React.useState<SheetMode | null>(null);
  const mode: SheetMode = canPick ? (chosenMode ?? model.initialMode) : 'new';
  const [chosenAccountId, setChosenAccountId] = React.useState<string | null>(
    null,
  );
  const selectedAccountId = chosenAccountId ?? model.preselected?.accountId ?? null;

  const serviceTitle =
    selectedEntry?.label ?? t('connectedServices.fallbackName');
  const names = React.useMemo(
    () =>
      presentConnectedAccountNames(
        model.savedAccounts.map((profile) => ({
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
    [model.savedAccounts, labelsByKey, present, serviceTitle],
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
  // One footer element per change of what it shows: a host that re-renders its content on chrome must not loop.
  const chosenId = chosen?.ref.accountId ?? null;
  const chosenSignedOut = chosen ? isConnectedAccountSignedOut(chosen.status) : false;
  const chosenLabel = chosen ? names.get(chosen.ref.accountId)?.primaryLabel ?? serviceTitle : null;
  const onSelectChosen = model.onSelected;
  const setTarget = model.setTarget;
  // The saved list's one primary names its result: use a connected account, or sign a signed-out one in again through
  // the existing reconnect target (owner-approved lab saved-*).
  const usePrimary = React.useCallback(() => {
    const picked = model.savedAccounts.find((profile) => profile.ref.accountId === chosenId);
    if (!picked) return;
    if (isConnectedAccountSignedOut(picked.status)) {
      setTarget({ kind: 'reconnect', serviceKey: buildQualifiedPluginContributionKey(picked.ref.service), accountId: picked.ref.accountId });
    } else onSelectChosen(picked.ref);
  }, [chosenId, model.savedAccounts, onSelectChosen, setTarget]);
  const renderSavedPrimary = () => (
    <RoundButton
      testID={chosenSignedOut ? 'connect-sheet:reconnect' : 'connect-sheet:use'}
      title={!chosenLabel ? t('connectedServicesSetup.accountSaved')
        : chosenSignedOut ? t('connectedServicesSetup.savedReconnect', { name: chosenLabel })
        : t('connectedServicesSetup.keyUse', { name: chosenLabel })}
      // A purpose's choice waits for its catalog, as the purpose chooser does.
      disabled={model.loading || chosenId === null || Boolean(purposeRequest) && purposeSetup.selectionDisabled && !chosenSignedOut}
      loading={model.loading}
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
    <ModalCardFooterActions lead={<ConnectSheetTrustLine />}
      cancel={flowFooter.cancel ? { onPress: flowFooter.cancel, testID: 'connected-account-setup:cancel' } : sheetCancel}>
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
    // Between steps (a catalog, a sign-in still preparing) the sheet can still be left.
  ) : <ModalCardFooterActions lead={<ConnectSheetTrustLine />} cancel={sheetCancel} />;
  }, [savedMode, mode, flowFooter, model.close, model.loading, usePrimary, chosenId, chosenSignedOut, chosenLabel, purposeRequest, purposeSetup.selectionDisabled, theme]);
  const showSavedWhileLoading = savedMode && Boolean(props.request.service);
  useConnectSheetHeading(props, {
    title,
    subtitle: target.kind === 'reconnect' ? repairLine : props.request.reason ?? purpose,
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
    contentReady: !model.loading || showSavedWhileLoading,
  });

  // A named service's Account inventory is already known while its purpose loads. Keep that list's
  // final anatomy in place; only its primary waits for purpose admission.
  if (!model.unavailableReason && model.loading && !showSavedWhileLoading) {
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
          onClose={model.close}
          onConnected={(account, _serviceKey, facts) => model.onConnected(account, facts)}
          targetSelection={targetSelection}
          initialMachineTarget={props.request.initialMachineTarget}
          onMachineRequirementChange={model.onMachineRequirementChange}
          registry={purposeSetup.registry}
          targetLocked={Boolean(purposeRequest)}
          methodOrder={props.request.methodOrder}
        />
        </ConnectedServiceSetupFooterSlot.Provider>
      ) : (
        <>
          <ConnectSheetSavedChoices
            accounts={model.savedAccounts}
            names={names}
            catalog={model.catalog}
            fallbackEntry={selectedEntry}
            serviceTitle={serviceTitle}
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
  names: ReturnType<typeof presentConnectedAccountNames>;
  catalog: ConnectSheetAccountModel['catalog'];
  fallbackEntry: ConnectSheetAccountModel['catalog'][number] | null;
  serviceTitle: string;
  value: string | null;
  onChange: (accountId: string) => void;
  onReconnect: (account: ConnectSheetAccountModel['savedAccounts'][number]['ref']) => void;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const serviceKeys = [...new Set(props.accounts.map((profile) => buildQualifiedPluginContributionKey(profile.ref.service)))];
  const { indexModel } = useConnectedServicesIndex({ agents: 'cached', ...(serviceKeys.length === 1 ? { serviceKey: serviceKeys[0] } : {}) });
  return (
    <HappierRadioChoiceList<string>
      presentation="rows"
      theme={pluginTheme}
      testIDPrefix="connect-sheet:saved"
      accessibilityLabel={t('connectedServicesSetup.accountSaved')}
      options={props.accounts.map((profile) => {
        const name = props.names.get(profile.ref.accountId);
        const signedOut = isConnectedAccountSignedOut(profile.status);
        const entry = props.catalog.find((candidate) => candidate.service.pluginId === profile.ref.service.pluginId
          && candidate.service.localId === profile.ref.service.localId) ?? props.fallbackEntry;
        const serviceKey = buildQualifiedPluginContributionKey(profile.ref.service);
        const usedBy = indexModel.sheets.find((sheet) => sheet.serviceKey === serviceKey)?.usedByByAccountId?.[profile.ref.accountId]?.usedBy;
        const mark = <ConnectedServiceMark legacyServiceId={entry?.legacyServiceId ?? null} service={entry?.service ?? profile.ref.service} size="inline" />;
        const description = describeConnectSheetSavedAccount({
          signedOut, identityLabel: name?.identityLabel, usedByCount: usedBy?.length ?? 0,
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
      })}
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
  const colors = resolveFieldBoxColors(theme);
  const execution = useMountedActionExecution(useActiveServerAccountScope());
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<unknown>(null);
  const chosen = props.selection.scopes.find((scope) => scope.id === props.selection.selectedScopeId);
  const changeTeam = async (teamId: string) => {
    if (busy || teamId === props.selection.selectedScopeId) return;
    setBusy(true);
    setFailure(null);
    try {
      const target = { kind: 'account' as const, account: props.account };
      const description = await execution.executeForPresentation('connectedServices.configuration.get', { target });
      if (!description) return;
      if (!description.ok) throw createActionExecuteFailureError(description);
      const configuration = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get'].parse(description.result);
      const replacement = await execution.executeForPresentation('connectedServices.configuration.replace', {
        target, expectedRevision: configuration.configuration.revision, values: { teamId }, secretValues: {},
      });
      if (!replacement) return;
      if (!replacement.ok) throw createActionExecuteFailureError(replacement);
      // The settled Action publishes the profile; never substitute an optimistic local Team.
      CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.replace'].parse(replacement.result);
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
        <DropdownMenu
          open={open}
          onOpenChange={setOpen}
          popoverAccessibilityLabel={t('connectedServicesSetup.savedTeam')}
          selectedId={props.selection.selectedScopeId}
          items={props.selection.scopes.map(scope => ({ id: scope.id, title: scope.label, subtitle: scope.detail, checked: scope.id === props.selection.selectedScopeId,
            testID: `connect-sheet:saved-team:option:${scope.id}`, icon: props.mark }))}
          onSelect={teamId => { void changeTeam(teamId); }}
          variant="selectable"
          search={false}
          matchTriggerWidth
          connectToTrigger
          trigger={({ toggle }) => <HappierPressable
            testID="connect-sheet:saved-team:select"
            accessibilityRole="button"
            accessibilityLabel={`${t('connectedServicesSetup.savedTeam')}: ${chosen.label}`}
            expanded={open}
            hasPopup="menu"
            onPress={toggle}
            disabled={busy}
            busy={busy}
          ><HappierFieldBoxTrigger
            colors={colors}
            span="row"
            leading={props.mark}
            trailing={<View style={styles.teamTrailing}>
              {chosen.detail ? <Text variant="meta" numberOfLines={1} style={styles.teamDetail}>{chosen.detail}</Text> : null}
              {busy ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                : <Icon name="chevron-down" size={14} color={theme.colors.text.secondary} />}
            </View>}
          >
            <Text testID="connect-sheet:saved-team:value" numberOfLines={1} style={[resolveHappierFieldBoxLabel({ value: chosen.label, placeholder: chosen.label, colors }).style, styles.teamValue]}>
              {chosen.label}
            </Text>
          </HappierFieldBoxTrigger></HappierPressable>}
        />
      </HappierField>
      <ConnectedAccountActionApprovalNotice execution={execution} testID="connect-sheet:saved-team:approval" />
      {failure ? <SurfaceStateCard testID="connect-sheet:saved-team:failure" size="line" kind="error"
        title={resolveConnectedServiceSettingsErrorMessage(failure)} diagnosticCode={failureCode}
        action={failureCode === CONNECTED_ACCOUNT_SCOPE_SWITCH_REQUIRES_RECONNECT ? {
          label: t('connectedServices.detail.actions.reconnect'), testID: 'connect-sheet:saved-team:reconnect', onPress: props.onReconnect,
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
  teamValue: {
    flex: 1,
  },
  teamTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  teamDetail: {
    flexShrink: 0,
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
