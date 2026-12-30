import * as React from 'react';
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { getConnectedMetadataCatalog, subscribeConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useUnistyles } from 'react-native-unistyles';

import type {
  AgentConnectedAccountPurposeTeamResourceDefault} from '@happier-dev/protocol/account/settings/connected-services';
import type {
  PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type {
  PluginLocalizedStringV2} from '@happier-dev/protocol/plugins/contributions/public-types';
import type {
  QualifiedConnectedAccountPurposeBindingTargetV1,
} from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';

import { findSoleEligibleOption } from '@/components/ui/selectionList/findSoleEligibleOption';
import { Item } from '@/components/ui/lists/Item';
import { useListPresentation } from '@/components/ui/lists/listPresentation';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  useAppShellPluginUiProjection,
  useProjectedConnectedServicesRegistry,
  useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot, type ConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { resolveConnectedAccountUiNegotiation } from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import { useServerFeaturesRuntimeSnapshot, useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import type { HomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { getPreferredLanguage, t } from '@/text';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';

import {
  buildConnectedAccountPurposeTargetChoices,
  resolveSelectedConnectedAccountPurposeTargetChoice,
  type ConnectedAccountPurposeTargetChoicesInput,
} from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';

import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type AddressedConnectedAccountInventory = Readonly<{
  lifetime: ServerAccountScopeLifetime | null;
  accounts: Readonly<AccountProfile['connectedAccountsV4']> | undefined;
  groups?: Readonly<AccountProfile['connectedAccountGroupsV4']>;
}>;

const SUMMARY_ACCOUNT_PROFILE_KEYS = ['connectedAccountsV4'] as const;
const SUMMARY_GROUP_PROFILE_KEYS = ['connectedAccountsV4', 'connectedAccountGroupsV4'] as const;
const SUMMARY_NO_PROFILE_KEYS = [] as const;

const EMPTY_ACCOUNTS = Object.freeze([]);
const EMPTY_GROUPS = Object.freeze([]);
const EMPTY_TEAM_RESOURCES: HomeTeamCredentialModelCatalog['resources'] = Object.freeze([]);

type PurposeTargetPickerAddAccount = Readonly<{ label: string; onPress: () => void }>;

const EMPTY_MENU_ITEMS: ReadonlyArray<DropdownMenuItem> = Object.freeze([]);
const TARGETS_CATEGORY = 'targets';
/** Menu operations; choice ids come from the choice owner and never take this prefix. */
const RELOAD_ITEM_ID = 'action:reload';
const ADD_ACCOUNT_ITEM_ID = 'action:add-account';
const ACTIONS_CATEGORY = 'actions';

function usePurposeTargetProfile(
  transport: ConnectedAccountPurposeTargetChoicesInput['sourceNegotiation'] | undefined,
  accountsOnly?: boolean,
  teamResourcesOnly?: boolean,
  addressed?: AddressedConnectedAccountInventory,
) {
  const profileKeys = addressed || transport !== 'advertised-v4' || teamResourcesOnly
    ? SUMMARY_NO_PROFILE_KEYS : accountsOnly ? SUMMARY_ACCOUNT_PROFILE_KEYS : SUMMARY_GROUP_PROFILE_KEYS;
  return useStorage(useShallow(state => ({
    accounts: addressed
      ? transport === 'advertised-v4' && !teamResourcesOnly ? addressed.accounts ?? EMPTY_ACCOUNTS : EMPTY_ACCOUNTS
      : profileKeys.length > 0 ? state.profile.connectedAccountsV4 ?? EMPTY_ACCOUNTS : EMPTY_ACCOUNTS,
    groups: addressed
      ? transport === 'advertised-v4' && !accountsOnly && !teamResourcesOnly ? addressed.groups ?? EMPTY_GROUPS : EMPTY_GROUPS
      : profileKeys === SUMMARY_GROUP_PROFILE_KEYS ? state.profile.connectedAccountGroupsV4 ?? EMPTY_GROUPS : EMPTY_GROUPS,
  })), { profile: profileKeys });
}

function usePurposeTargetAccountTransport(addressed?: AddressedConnectedAccountInventory) {
  const profileId = useStorage(state => addressed ? null : state.profile.id, { profile: addressed ? [] : ['id'] });
  const focusedFeatures = useServerFeaturesRuntimeSnapshot({ enabled: !addressed });
  const addressedFeatures = useServerFeaturesSnapshotForServerId(addressed?.lifetime?.scope.serverId,
    { enabled: Boolean(addressed?.lifetime) });
  const accountTransport = resolveConnectedAccountUiNegotiation(addressed ? addressedFeatures : focusedFeatures);
  const activeAccountScope = useActiveServerAccountScope();
  // The feature bit identifies the transport. The matching profile identifies whose targets it contains.
  const profileHydrated = addressed ? addressed.accounts !== undefined : typeof profileId === 'string'
    && Boolean(activeAccountScope?.accountId)
    && profileId.trim() === activeAccountScope?.accountId;
  return accountTransport === 'advertised-v4' && !profileHydrated ? 'indeterminate' : accountTransport;
}

/** Project a gateway draft's starting choice across its available purposes using the same options as their menus. */
export function useSoleConnectedAccountPurposeTarget(
  declarations: readonly Readonly<{ purpose: string; service: PluginContributionIdentityV1; required?: boolean }>[],
  registry: ConnectedServiceRegistrySnapshot,
  addressed: AddressedConnectedAccountInventory,
) {
  const transport = usePurposeTargetAccountTransport(addressed);
  const profile = usePurposeTargetProfile(transport, false, false, addressed);
  return React.useMemo(() => {
    if (transport !== 'advertised-v4') return undefined;
    const choices = declarations.flatMap(declaration => buildConnectedAccountPurposeTargetChoices({
      ...profile,
      declaration: { ...declaration, required: declaration.required === true },
      selectedTarget: null,
      serviceTitle: '',
      labelsByKey: {},
      acceptsBorrowedAccounts: true,
      sourceNegotiation: transport,
      descriptorsLoading: registry.status === 'loading',
      resolveAuthentication: service => getConnectedAccountAuthentication(service, registry),
    }).map(choice => ({ declaration, choice })));
    const sole = findSoleEligibleOption(choices, ({ choice }) => choice.selectable && choice.target !== null);
    return sole?.choice.target ? { declaration: sole.declaration, target: sole.choice.target } : undefined;
  }, [declarations, profile, registry, transport]);
}

const signsInAgain = (choice: Readonly<{ selectable: boolean; target: QualifiedConnectedAccountPurposeBindingTargetV1 | null;
  presentation: Readonly<{ unavailableReasonCode?: string }> }>): boolean =>
  !choice.selectable && choice.target?.kind === 'account' && choice.presentation.unavailableReasonCode === 'accountReconnect';

export function ConnectedAccountPurposeTargetChooser(props: Readonly<{
  testID: string;
  /** Injected by `ItemGroup` (or the section composing the rows) and drawn by the row. */
  showDivider?: boolean;
  registry?: ConnectedServiceRegistrySnapshot;
  /** A Home-owned form supplies the inventory for its captured Account. */
  addressedAccounts?: AddressedConnectedAccountInventory;
  /** Plugin that authored the localized purpose title. */
  localizedTextPluginId: string;
  declaration: Readonly<{
    purpose: string;
    service: PluginContributionIdentityV1;
    title?: PluginLocalizedStringV2;
    required?: boolean;
  }>;
  value: QualifiedConnectedAccountPurposeBindingTargetV1 | null;
  /** The purpose's current Team resource default, when that is its selection. */
  teamResourceValue?: AgentConnectedAccountPurposeTeamResourceDefault | null;
  /**
   * One choice: a personal target, or (only with `teamCredentialCatalog`) a
   * Team resource as its canonical Team selection; never both.
   */
  onChange: (
    target: QualifiedConnectedAccountPurposeBindingTargetV1 | null,
    teamResource: AgentConnectedAccountPurposeTeamResourceDefault | null,
  ) => void;
  /** Accept the sole eligible choice as the initial value after the inventory settles. */
  onSelectSingleEligible?: (target: QualifiedConnectedAccountPurposeBindingTargetV1 | null,
    teamResource: AgentConnectedAccountPurposeTeamResourceDefault | null) => void;
  disabled?: boolean;
  disabledReason?: string;
  /** The row's label when the surface names what the choice decides ("Sign in with") rather than the purpose. */
  title?: string;
  /** The identity mark of what this purpose draws on (a service), in the row's leading column. */
  icon?: React.ReactNode;
  /** What the current choice means here, said when the row has no state of its own to report. */
  description?: string;
  /**
   * What this purpose can serve here when it is restricted (a gateway family): `summary` ends the row's
   * line 2 ("chat requests only"), `sentence` opens the picker. Words from the declaring owner, never parsed.
   */
  restriction?: Readonly<{ summary: string; sentence: string }>;
  /**
   * What an optional purpose with no target means on this surface (an Agent's own sign-in, an
   * unused gateway slot). Defaults to "Not set"; never a dash.
   */
  noneLabel?: string;
  /** Re-read the owner's targets, together with the followed descriptors. Offered once, inside the menu, not as a page row. */
  onReload?: () => Promise<void> | void;
  /** Start a fresh connection ("Connect another account…"): offered under the choices in the menu. */
  addAccount?: PurposeTargetPickerAddAccount;
  /** The owner's current status (for example the Provider's), said under Refresh in the menu. */
  reloadSubtitle?: string;
  /**
   * The viewer's entitled Team catalog for the active Home. Supplied only by a
   * surface whose consumer materializes the purpose inside a Session, where
   * the Home admits the Team binding; other surfaces offer personal targets.
   */
  teamCredentialCatalog?: Pick<
    HomeTeamCredentialModelCatalog,
    'resources' | 'displayNames' | 'teamNameById' | 'resourceStatusByKey'
  >;
  /** The consumer stores one exact account, never a pool: offer accounts only. */
  accountsOnly?: boolean;
  /** The consumer runs on a pool's shared account too, as a gateway does. */
  acceptsBorrowedAccounts?: boolean;
  /**
   * The choice is made for other people (a Team's defaults for its members), so the
   * viewer's own accounts and pools are not offered: only Team resources, or none.
   */
  teamResourcesOnly?: boolean;
}>) {
  const { present } = useConnectedAccountIdentityPrivacy();
  const locale = getPreferredLanguage();
  const focusedRegistry = useProjectedConnectedServicesRegistry();
  const addressed = props.addressedAccounts;
  const addressedScope = addressed?.lifetime?.scope;
  const addressedRegistry = React.useMemo(() => addressedScope ? getConnectedServiceRegistrySnapshot(addressedScope) : undefined,
    [addressedScope, focusedRegistry]);
  const registry = props.registry ?? addressedRegistry ?? focusedRegistry;
  // Refresh also re-reads the descriptors of the registry this chooser follows; an explicit
  // registry is another scope's snapshot and is never reloaded as a substitute.
  const reloadConnectedAccountProjection = useAppShellPluginUiProjection(value => value.reloadConnectedAccountProjection);
  const reloadDescriptors = props.registry || addressed ? undefined : reloadConnectedAccountProjection;
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const effectiveAccountTransport = usePurposeTargetAccountTransport(addressed);
  const activeServer = useActiveServerSnapshot();
  const focusedMetadataScope = useActiveServerAccountScope(activeServer.serverId);
  const metadataScope = addressed ? addressedScope ?? null : focusedMetadataScope;
  const [open, setOpen] = React.useState(false);
  const [reloading, setReloading] = React.useState(false);
  const reloadingRef = React.useRef(false);
  const teamCatalog = props.teamCredentialCatalog;
  const teamResources = React.useMemo(() => (
    teamCatalog ? teamCatalog.resources : EMPTY_TEAM_RESOURCES
  ), [teamCatalog]);
  const serviceTitle = React.useMemo(() => {
    return resolveQualifiedConnectedServiceRegistryDisplayName(
      registry,
      props.declaration.service,
      t,
      localizePluginText,
    );
  }, [localizePluginText, locale, props.declaration.service, registry.entries]);
  const choiceInput = React.useMemo(() => ({
    declaration: { ...props.declaration, required: props.declaration.required === true },
    selectedTarget: props.value,
    selectedTeamResource: props.teamResourceValue ?? null,
    ...(props.noneLabel ? { noneLabel: props.noneLabel } : {}),
    serviceTitle,
    sourceNegotiation: effectiveAccountTransport,
    descriptorsLoading: registry.status === 'loading',
    acceptsBorrowedAccounts: props.acceptsBorrowedAccounts,
    presentIdentity: present,
    resolveAuthentication: (service: PluginContributionIdentityV1) => getConnectedAccountAuthentication(service, registry),
    teamResources,
    teamResourceStatusByKey: teamCatalog?.resourceStatusByKey,
    teamResourceDisplayNames: teamCatalog?.displayNames,
    ...(teamCatalog ? { teamNameById: teamCatalog.teamNameById } : {}),
  }), [props.declaration, props.value, props.teamResourceValue, props.noneLabel, props.acceptsBorrowedAccounts, serviceTitle, locale,
    effectiveAccountTransport, registry, present, teamResources, teamCatalog]);
  const { onSelectSingleEligible } = props;
  const selectionMade = React.useRef(false);
  const hasSelection = props.value !== null || Boolean(props.teamResourceValue);
  // The same exact-service eligibility drives both paths. An unrelated Machine's
  // descriptor read can be incomplete while this Account's connection is usable.
  const canPreselect = Boolean(onSelectSingleEligible) && !props.disabled && !hasSelection
    && (props.teamResourcesOnly || effectiveAccountTransport !== 'indeterminate');
  const preselectionProfile = usePurposeTargetProfile(canPreselect ? effectiveAccountTransport : undefined,
    props.accountsOnly, props.teamResourcesOnly, addressed);
  React.useEffect(() => {
    if (hasSelection) selectionMade.current = true;
    if (selectionMade.current || !canPreselect || !onSelectSingleEligible) return;
    const choice = findSoleEligibleOption(buildConnectedAccountPurposeTargetChoices({
      ...choiceInput, ...preselectionProfile, labelsByKey: {},
    }), option => option.selectable && option.kind !== 'none');
    if (!choice) return;
    selectionMade.current = true;
    onSelectSingleEligible(choice.target, choice.teamResource);
  }, [canPreselect, choiceInput, hasSelection, onSelectSingleEligible, preselectionProfile]);
  const selectedInventory = !props.teamResourceValue && effectiveAccountTransport === 'advertised-v4'
    ? props.value?.kind ?? null : null;
  const summaryProfileKeys = addressed ? SUMMARY_NO_PROFILE_KEYS : selectedInventory === 'group' ? SUMMARY_GROUP_PROFILE_KEYS
    : selectedInventory === 'account' ? SUMMARY_ACCOUNT_PROFILE_KEYS : SUMMARY_NO_PROFILE_KEYS;
  const subscribeSummary = React.useCallback((listener: () => void) => {
    const unsubscribeProfile = summaryProfileKeys.length
      ? storage.subscribe(listener, { profile: summaryProfileKeys }) : () => {};
    const unsubscribeLabels = selectedInventory ? subscribeConnectedMetadataCatalog(listener) : () => {};
    return () => { unsubscribeProfile(); unsubscribeLabels(); };
  }, [selectedInventory, summaryProfileKeys]);
  const selectSummary = useShallow((state: ReturnType<typeof storage.getState>) => {
    const choice = resolveSelectedConnectedAccountPurposeTargetChoice({
      ...choiceInput,
      accounts: selectedInventory !== null && !props.teamResourcesOnly
        ? (addressed ? addressed.accounts : state.profile.connectedAccountsV4) ?? EMPTY_ACCOUNTS : EMPTY_ACCOUNTS,
      groups: selectedInventory === 'group' && !props.accountsOnly && !props.teamResourcesOnly
        ? (addressed ? addressed.groups : state.profile.connectedAccountGroupsV4) ?? EMPTY_GROUPS : EMPTY_GROUPS,
      labelsByKey: getConnectedMetadataCatalog(metadataScope).labelsByKey,
    });
    // Flat presentation values give the store owner a stable selected summary even
    // when another account changes; no closed row retains the option inventory.
    return choice ? { ...choice.presentation, id: choice.id, kind: choice.kind, selectable: choice.selectable } : null;
  });
  const readSummary = React.useCallback(() => selectSummary(storage.getState()), [selectSummary]);
  const summary = React.useSyncExternalStore(subscribeSummary, readSummary, readSummary);
  const selected = summary ? { id: summary.id, kind: summary.kind, selectable: summary.selectable, presentation: summary } : null;
  const declaredPurposeTitle = props.declaration.title
    ? localizePluginText(props.localizedTextPluginId, props.declaration.title)
    : '';
  const purposeTitle = declaredPurposeTitle || serviceTitle;
  const unreadSelectionReason = props.value === null && !props.teamResourceValue ? props.disabledReason : null;
  const selectedTargetAccessibilityLabel = !unreadSelectionReason && selected?.selectable
    ? selected.presentation.accessibilityLabel
    : null;
  const unresolvedSourceLabel = effectiveAccountTransport === 'indeterminate'
    ? t('common.loading')
    : effectiveAccountTransport === 'legacy'
      ? t('connectedServices.purposeTargets.legacyUnavailable')
      : null;
  const requiredUnsetLabel = props.value === null && !props.teamResourceValue && props.declaration.required === true
    ? (props.accountsOnly ? t('connectedServices.purposeTargets.requiredAccountPrompt') : t('connectedServices.purposeTargets.requiredPrompt'))
    : null;
  const triggerStatus = props.disabledReason
    ?? unresolvedSourceLabel
    ?? selected?.presentation.unavailableReason
    ?? (selectedTargetAccessibilityLabel ? null : requiredUnsetLabel ?? t('common.unavailable'));
  const triggerDetail = unreadSelectionReason
    ?? selected?.presentation.primaryLabel
    ?? unresolvedSourceLabel
    ?? requiredUnsetLabel
    ?? t('common.unavailable');
  const triggerAccessibilityLabel = [
    purposeTitle,
    selected?.presentation.unavailableReason ? selected.presentation.accessibilityLabel : selectedTargetAccessibilityLabel,
    selected?.presentation.unavailableReason ? null : triggerStatus,
  ].filter((label): label is string => label !== null).join(' · ');

  const onReload = props.onReload;
  // Refresh is offered when there is something to re-read: the owner's reload or the followed descriptors.
  const canReload = Boolean(onReload || reloadDescriptors);
  const reload = React.useCallback(async () => {
    if (!canReload || reloadingRef.current) return;
    reloadingRef.current = true;
    setReloading(true);
    try {
      reloadDescriptors?.();
      await onReload?.();
    } finally {
      reloadingRef.current = false;
      setReloading(false);
    }
  }, [canReload, onReload, reloadDescriptors]);
  // Consumers pass inline handlers; the open menu updates only when what it shows changes.
  const onChangeRef = React.useRef(props.onChange);
  onChangeRef.current = props.onChange;
  // Inventory and label demand exist only while the menu is open: a closed row reads its selected summary alone.
  const profile = usePurposeTargetProfile(open ? choiceInput.sourceNegotiation : undefined,
    props.accountsOnly, props.teamResourcesOnly, addressed);
  const labelsByKey = useConnectedMetadataCatalog(metadataScope, selectConnectedMetadataLabels, { enabled: open });
  const choices = React.useMemo(() => open ? buildConnectedAccountPurposeTargetChoices({
    ...choiceInput,
    ...profile,
    labelsByKey,
  }) : null, [open, choiceInput, profile, labelsByKey]);
  const { theme } = useUnistyles();
  const addAccountLabel = props.addAccount?.label;
  const addAccountRef = React.useRef(props.addAccount?.onPress);
  addAccountRef.current = props.addAccount?.onPress;
  const menuItems = React.useMemo((): ReadonlyArray<DropdownMenuItem> => {
    if (!choices) return EMPTY_MENU_ITEMS;
    const items: DropdownMenuItem[] = choices.map((choice): DropdownMenuItem => ({
      id: choice.id,
      testID: `${props.testID}:choice:${choice.id}`,
      title: choice.presentation.primaryLabel,
      ...(choice.presentation.secondaryLabel ? { subtitle: choice.presentation.secondaryLabel } : {}),
      accessibilityLabel: choice.presentation.accessibilityLabel,
      category: TARGETS_CATEGORY,
      ...(choice.target?.kind === 'group'
        ? { icon: <Icon name="stack" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> }
        : choice.target?.kind === 'account'
          ? { icon: <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> }
          : {}),
      checked: choice.current && choice.selectable,
      // A signed-out account is the way to sign it in again, not a disabled dead end (PAGE-ACCEPT-176 R8-D6).
      disabled: !choice.selectable && !signsInAgain(choice),
    }));
    if (addAccountLabel) {
      items.push({
        id: ADD_ACCOUNT_ITEM_ID,
        testID: `${props.testID}:add-account`,
        title: addAccountLabel,
        category: ACTIONS_CATEGORY,
        icon: <Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
      });
    }
    // Refresh is a repair, not a choice: it stands when the owner has a status to say beside it or nothing here can be
    // chosen yet (a just-connected account not listed), never at rest under a working list (DESIGN-ACCEPT-WIZARD-1201 #10).
    if (canReload && (props.reloadSubtitle || !choices.some(choice => choice.selectable))) {
      items.push({
        id: RELOAD_ITEM_ID,
        testID: `${props.testID}:reload`,
        title: t('common.refresh'),
        ...(props.reloadSubtitle ? { subtitle: props.reloadSubtitle } : {}),
        category: ACTIONS_CATEGORY,
        icon: <Icon name="arrows-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
        keepMenuOpen: true,
        loading: reloading,
      });
    }
    return items;
  }, [addAccountLabel, canReload, choices, props.reloadSubtitle, props.testID, reloading, theme.colors.text.secondary]);
  const currentChoiceId = choices?.find(choice => choice.current && choice.selectable)?.id ?? null;
  const select = React.useCallback((target: QualifiedConnectedAccountPurposeBindingTargetV1 | null,
    teamResource: AgentConnectedAccountPurposeTeamResourceDefault | null) => {
    selectionMade.current = true;
    onChangeRef.current(target, teamResource);
  }, []);
  const onSelectItem = React.useCallback((itemId: string) => {
    if (itemId === RELOAD_ITEM_ID) {
      void reload();
      return;
    }
    if (itemId === ADD_ACCOUNT_ITEM_ID) {
      addAccountRef.current?.();
      return;
    }
    const choice = choices?.find(candidate => candidate.id === itemId);
    if (!choice) return;
    if (choice.selectable) {
      select(choice.target, choice.teamResource);
      return;
    }
    if (signsInAgain(choice) && choice.target?.kind === 'account') {
      const target = choice.target;
      // The connect sheet's own sign-in-again (Settings › Connected services uses it); the picker owns no second flow.
      const lifetime = addressed?.lifetime;
      if (addressed && !lifetime?.isCurrent()) return;
      void import('../setup/ConnectedServiceSetupModal').then(({ presentConnectSheet }) => {
        if (lifetime && !lifetime.isCurrent()) return;
        return presentConnectSheet({ intent: 'reconnect', service: target.account.service, account: target.account,
          ...(lifetime ? { scope: lifetime.scope } : {}) });
      }).then(result => {
        if (!result || result.kind === 'dismissed' || (lifetime && !lifetime.isCurrent())) return;
        select({ kind: 'account', account: result.account }, null);
        if (lifetime) void onReload?.();
      });
    }
  }, [addressed, choices, onReload, reload, select]);
  const onOpenChange = React.useCallback((next: boolean) => {
    setOpen(next && !props.disabled);
  }, [props.disabled]);

  // On a configuration page a choice from a list is the shared bordered field select (the same one
  // DropdownMenu draws), holding the value and a pool's mark; grouped surfaces keep the value row.
  const pageField = useListPresentation() === 'page';
  // Only a saved target that no longer exists is a wrong value; a target the user can repair (add or
  // reconnect an account) keeps the ordinary field and says what fixes it in the warning line below.
  const fieldColors = React.useMemo(
    () => (pageField ? resolveFieldBoxColors(theme, selected?.presentation.unavailableReasonCode === 'targetMissing' ? 'invalid' : 'idle') : undefined),
    [pageField, selected?.presentation.unavailableReasonCode, theme],
  );
  const statusSubtitle = triggerStatus ?? selected?.presentation.summaryLabel ?? props.description;
  // The value (a field or the row's detail) already says what the row's status says (the unset prompt, a disabled
  // reason); the row does not repeat it under its title (DESIGN-ACCEPT-OWNED-1202 §3: "Choose an account or group" twice).
  const baseSubtitle = statusSubtitle === triggerDetail ? props.description : statusSubtitle;
  const subtitle = props.restriction
    ? [baseSubtitle, props.restriction.summary].filter(Boolean).join(' · ')
    : baseSubtitle;
  // What repairs a saved target that cannot serve (D14) reads as needing the user.
  const subtitleNeedsYou = Boolean(selected?.presentation.unavailableReason) && baseSubtitle === triggerStatus;
  // A page field's choices hang from the drawn field box at its width, as DropdownMenu's own field select does.
  const fieldBoxRef = React.useRef<View>(null);
  const targetsTitle = props.restriction?.sentence ?? serviceTitle;
  const categoryTitles = React.useMemo(() => ({ [TARGETS_CATEGORY]: targetsTitle }), [targetsTitle]);
  return (
    <DropdownMenu
      testID={`${props.testID}:menu`}
      open={open && !props.disabled}
      onOpenChange={onOpenChange}
      items={menuItems}
      selectedId={currentChoiceId}
      onSelect={onSelectItem}
      showCategoryTitles
      categoryTitles={categoryTitles}
      separateCategories
      // A page field's choices hang from its drawn box at its width, below it on a phone too (DropdownMenu; R3 D2).
      fieldAnchorRef={fieldColors ? fieldBoxRef : undefined}
      popoverAccessibilityLabel={purposeTitle}
      trigger={({ open: menuOpen, toggle }) => (
        <Item
          testID={props.testID}
          showDivider={props.showDivider}
          icon={props.icon}
          title={props.title ?? purposeTitle}
          subtitle={subtitle}
          subtitleLines={props.description || subtitleNeedsYou ? 0 : undefined}
          subtitleStyle={subtitleNeedsYou ? { color: theme.colors.state.warning.textForeground } : undefined}
          detail={fieldColors ? undefined : triggerDetail}
          rightElement={fieldColors ? renderDropdownItemTriggerRightElement({
            detail: triggerDetail,
            open: menuOpen,
            detailColor: theme.colors.text.secondary,
            chevronColor: theme.colors.text.secondary,
            field: fieldColors,
            fieldSpan: 'column',
            boxRef: fieldBoxRef,
            // A connected account carries no avatar: its value leads with the neutral account glyph (lab deploy-target dt12).
            leading: selected?.kind === 'group'
              ? <Icon name="stack" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
              : selected ? <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : undefined,
          }) : undefined}
          accessoryLayout={fieldColors ? 'adaptive' : undefined}
          fieldAccessory={fieldColors ? true : undefined}
          rightElementPassive
          accessibilityLabel={triggerAccessibilityLabel}
          accessibilityExpanded={menuOpen}
          showChevron={!fieldColors}
          disabled={props.disabled}
          onPress={props.disabled ? undefined : toggle}
        />
      )}
    />
  );
}
