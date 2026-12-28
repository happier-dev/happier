import type { ProviderGatewayFamilyDeclaration, ProviderGatewayFamilyFacts, ProviderGatewayModelRole } from '@/providers/connection/gatewayConfiguration';
import * as React from 'react';
import { RowArrivalReveal, SettingAnchor } from '@/components/settings/shell/SettingRow';
import { PROVIDER_GATEWAY_SETTINGS } from '../providersSettings';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type {
  ProviderRoleModelsV1,
  ProviderConnectionPurposeBindingDefaultsV1,
  ProviderGatewayPlacementV1,
} from '@happier-dev/protocol/providers/connections/v1';
import type { DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import {
  useProjectedConnectedServicesRegistry,
  useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ConnectedAccountPurposeTargetChooser, useSoleConnectedAccountPurposeTarget, type AddressedConnectedAccountInventory } from '@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser';
import { ConnectedServiceMark, formatAgentNames } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { getConnectedServiceRegistrySnapshot, getQualifiedConnectedServiceRegistryEntry, readConnectedAccountStatusConsent, type ConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

type PurposeDeclaration = ProviderGatewayFamilyDeclaration;
type HelperRole = keyof ProviderRoleModelsV1;
type PlacementMode = ProviderGatewayPlacementV1['kind'];

/** The menu id for "no pin": the helper follows the session's model. */
const SAME_AS_SESSION = 'happier:same-as-session';

export type ProviderGatewayMachine = Readonly<{
  machineId: string;
  displayName: string;
  online: boolean;
}>;

/**
 * Whether sessions on the user's other computers can reach the chosen one. Only a real peer
 * observation may say so; until one is projected to the app the row says it has not been checked.
 */
export type ProviderGatewayHubReachability = NonNullable<DaemonProviderConnectionViewV1['runtime']['gateway']>['reachability'];

/** The chosen computer as the gateway's page states it; `null` while each session uses its own. */
export function resolveProviderGatewayChosenMachine(
  placement: ProviderGatewayPlacementV1 | undefined,
  machines: readonly ProviderGatewayMachine[],
): Readonly<{
  machineId: string;
  machine: ProviderGatewayMachine | null;
}> | null {
  if (placement?.kind !== 'machine') return null;
  return {
    machineId: placement.machineId,
    machine:
      machines.find((machine) => machine.machineId === placement.machineId) ??
      null,
  };
}

export type ProviderGatewaySectionsProps = Readonly<{
  accountBinding: ServerCredentialAccountScopeBinding | null;
  /** Plugin that authored the localized vendor-slot titles. */
  localizedTextPluginId: string;
  declarations: readonly PurposeDeclaration[];
  /** The saved slot map: one account or pool per vendor. */
  slots: ProviderConnectionPurposeBindingDefaultsV1;
  onChangeSlot: (
    purpose: string,
    target: QualifiedConnectedAccountPurposeBindingTargetV1 | null,
  ) => void;
  onConnectService: (serviceKey: string, anchor?: PopoverAnchor) => void;
  placement: ProviderGatewayPlacementV1 | undefined;
  machines: readonly ProviderGatewayMachine[];
  computerMenu?: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>;
  reachability: ProviderGatewayHubReachability;
  /** `null` returns the gateway to each session's computer. */
  onChangePlacement: (placement: ProviderGatewayPlacementV1 | null) => void;
  helperModels: ProviderRoleModelsV1 | undefined;
  modelRoles: readonly ProviderGatewayModelRole[];
  /** Null until the catalog has answered; an empty array is an observed empty catalog. */
  models: readonly ProviderModelDescriptorV1[] | null;
  modelsLoading?: boolean;
  onHelperMenuOpenChange?: (open: boolean) => void;
  modelsError?: ProviderErrorV1 | null;
  /** `null` clears every pin. */
  onChangeHelperModels: (
    helperModels: ProviderRoleModelsV1 | null,
  ) => void;
  /** The captured Account catalog is not writable or the selected target belongs to another Account. */
  disabled: boolean;
  disabledReason?: string;
  /** "Show in model picker" and the Models link, owned by the page; a draft has none and shows no section. */
  pickerRows: React.ReactNode;
  /** The Name field, owned by the page. */
  nameRow: React.ReactNode;
  /** A saved gateway's Used by section, owned by the page; a draft has none. */
  usedBy?: React.ReactNode;
  /** What each family (by purpose) can serve here, from the gateway's family rows (seam 04-A/B). */
  familyFacts?: Readonly<Record<string, ProviderGatewayFamilyFacts>>;
  /**
   * A draft's starting choice (lab C1): with one usable connected family and no slot yet, its sole account or pool is
   * chosen for the person. A saved gateway passes none, so its slots change only by hand.
   */
  onPreselectSlot?: ProviderGatewaySectionsProps['onChangeSlot'];
}>;

export type { ProviderGatewayFamilyFacts } from '@/providers/connection/gatewayConfiguration';

const NO_FAMILY_FACTS: Readonly<Record<string, ProviderGatewayFamilyFacts>> = Object.freeze({});
const NO_PURPOSES: ReadonlySet<string> = new Set();

const NO_PRESENTATION_TARGETS = Object.freeze([]);

type GatewayFamilyKey = Readonly<{ purpose: string; service: Parameters<typeof buildQualifiedPluginContributionKey>[0];
  status?: 'available' | 'unavailable' }>;

/**
 * Whether a family serves this gateway: the runtime binds only a saved slot (`resolveManagedPurposeBindingIntentsV1`), and
 * never an unavailable family, so a connected account with no chosen slot serves nothing. The Providers home reads the
 * same saved slots. Create and the folding below both read this one fact.
 */
function providerGatewayFamilyServes(declaration: GatewayFamilyKey, slots: Readonly<Record<string, unknown>>): boolean {
  return declaration.status !== 'unavailable' && (slots[declaration.purpose] ?? null) !== null;
}

/** Whether any family serves the gateway yet; Create waits on it (R12). */
export function providerGatewayHasSource(
  declarations: readonly GatewayFamilyKey[],
  slots: Readonly<Record<string, unknown>>,
): boolean {
  return declarations.some((declaration) => providerGatewayFamilyServes(declaration, slots));
}

/**
 * Which families show as slots and which fold into "Add more" (lab `muse-accounts` C1). While no family serves, every
 * family shows, each with its Connect or account choice. Once one serves, the families with an account or a saved slot
 * stay (an unusable one with its reason) and the rest fold.
 */
export function partitionProviderGatewayFamilies<Declaration extends GatewayFamilyKey>(
  declarations: readonly Declaration[],
  slots: Readonly<Record<string, unknown>>,
  connectedServiceKeys: ReadonlySet<string>,
): Readonly<{ shown: readonly Declaration[]; folded: readonly Declaration[] }> {
  if (!providerGatewayHasSource(declarations, slots)) return { shown: declarations, folded: [] };
  const open = (declaration: Declaration) => !connectedServiceKeys.has(buildQualifiedPluginContributionKey(declaration.service))
    && (slots[declaration.purpose] ?? null) === null;
  return { shown: declarations.filter((declaration) => !open(declaration)), folded: declarations.filter(open) };
}

/**
 * A gateway's configuration (lab `rgateway` GW1/GW2): which subscription each vendor draws on, where
 * the gateway runs, how it shows in the model picker, and Claude Code's helper models. Every control
 * delegates to the caller's authoring buffer or the connection's one update writer; this component holds no saved state.
 */
export const ProviderGatewaySections = React.memo(
  function ProviderGatewaySections(props: ProviderGatewaySectionsProps) {
    const { theme } = useUnistyles();
    const chosen = resolveProviderGatewayChosenMachine(
      props.placement,
      props.machines,
    );
    // "A chosen computer" is only saved once a computer is picked; until then the choice is the page's.
    const [choosing, setChoosing] = React.useState(false);
    const mode: PlacementMode =
      chosen || choosing ? 'machine' : 'sessionMachine';
    const [localComputerMenuOpen, setLocalComputerMenuOpen] = React.useState(false);
    const computerMenuOpen = props.computerMenu?.open ?? localComputerMenuOpen;
    const changeComputerMenuOpen = props.computerMenu?.onOpenChange ?? setLocalComputerMenuOpen;
    const [helperMenuOpen, setHelperMenuOpen] =
      React.useState<HelperRole | null>(null);
    const [knowOpen, setKnowOpen] = React.useState(false);
    const { accountBinding } = props;
    const { accounts, groups, resolved, refresh } = useQualifiedConnectedAccountTargetPresentations({
      binding: accountBinding, targets: NO_PRESENTATION_TARGETS, readAccounts: true,
    });
    const addressedAccounts = React.useMemo<AddressedConnectedAccountInventory>(() => ({
      lifetime: accountBinding, accounts: resolved ? accounts : undefined, groups,
    }), [accountBinding, accounts, groups, resolved]);
    const focusedRegistry = useProjectedConnectedServicesRegistry();
    const registry = React.useMemo(() => accountBinding ? getConnectedServiceRegistrySnapshot(accountBinding.scope) : focusedRegistry,
      [accountBinding, focusedRegistry]);
    const connectedServiceKeys = React.useMemo(() => new Set([
      ...accounts.map(account => buildQualifiedPluginContributionKey(account.ref.service)),
      ...groups.map(group => buildQualifiedPluginContributionKey(group.ref.service)),
    ]), [accounts, groups]);
    const families = React.useMemo(
      () => partitionProviderGatewayFamilies(props.declarations, props.slots, connectedServiceKeys),
      [connectedServiceKeys, props.declarations, props.slots],
    );
    const familyFacts = props.familyFacts ?? NO_FAMILY_FACTS;
    const slotChosen = React.useRef(false);
    const onChangeSlot = React.useCallback<ProviderGatewaySectionsProps['onChangeSlot']>((purpose, target) => {
      slotChosen.current = true;
      props.onChangeSlot(purpose, target);
    }, [props.onChangeSlot]);
    const onPreselectSlot = React.useCallback<ProviderGatewaySectionsProps['onChangeSlot']>((purpose, target) => {
      if (slotChosen.current) return;
      slotChosen.current = true;
      props.onPreselectSlot?.(purpose, target);
    }, [props.onPreselectSlot]);
    // A family connected from Add more moves into the slots and takes the reveal pulse once.
    const foldedKey = families.folded.map((declaration) => declaration.purpose).join('\n');
    const previousFoldedRef = React.useRef<ReadonlySet<string> | null>(null);
    const [arrived, setArrived] = React.useState<ReadonlySet<string>>(NO_PURPOSES);
    React.useEffect(() => {
      const previous = previousFoldedRef.current;
      previousFoldedRef.current = new Set(foldedKey ? foldedKey.split('\n') : []);
      if (!previous) return;
      const moved = families.shown.filter((declaration) => previous.has(declaration.purpose));
      if (moved.length > 0) setArrived(new Set(moved.map((declaration) => declaration.purpose)));
      // `families.shown` changes with `foldedKey`; the key alone decides an arrival.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [foldedKey]);

    const selectMode = (next: PlacementMode) => {
      if (next === mode) return;
      if (next === 'machine') {
        setChoosing(true);
        return;
      }
      setChoosing(false);
      if (computerMenuOpen) changeComputerMenuOpen(false);
      if (chosen) props.onChangePlacement(null);
    };

    const placementTabs = React.useMemo(
      () => [
        {
          id: 'sessionMachine' as const,
          label: t('settingsProvidersCollection.gateway.runsOnSession'),
        },
        {
          id: 'machine' as const,
          label: t('settingsProvidersCollection.gateway.runsOnChosen'),
        },
      ],
      [],
    );
    const computerItems = React.useMemo(
      () =>
        props.machines.map((machine) => ({
          id: machine.machineId,
          testID: `provider-gateway-computer:${machine.machineId}`,
          title: machine.displayName,
          subtitle: machine.online
            ? undefined
            : t('settingsProvidersCollection.gateway.computerOffline'),
          icon: (
            <Icon
              name="desktop"
              size={16}
              color={theme.colors.text.secondary}
            />
          ),
        })),
      [props.machines, theme.colors.text.secondary],
    );
    const computerStatus = !chosen
      ? t('settingsProvidersCollection.gateway.computerChooseDescription')
      : !chosen.machine
        ? t('settingsProvidersCollection.gateway.computerGone')
        : !chosen.machine.online
          ? t('settingsProvidersCollection.gateway.computerOffline')
          : props.reachability === 'reachable'
            ? t('settingsProvidersCollection.gateway.computerOnlineReachable')
            : props.reachability === 'unreachable'
              ? t(
                  'settingsProvidersCollection.gateway.computerOnlineUnreachable',
                )
              : t('settingsProvidersCollection.gateway.computerOnline');
    const computerTrouble = chosen !== null && chosen.machine?.online !== true;

    const helperCatalogPending = props.models === null && props.modelsLoading === true;
    // The list's state is one fact for every role: said once above the roles, never on each of them.
    const helperCatalogStatus = props.modelsError
      ? t(presentProviderError(props.modelsError).descriptionKey)
      : helperCatalogPending ? t('common.loading')
        : props.models === null ? t('settingsProvidersCollection.gateway.helperCatalogUnread') : undefined;
    const helperCatalogStatusKind = props.modelsError ? 'error' as const : helperCatalogPending ? 'loading' as const : 'empty' as const;
    const sessionHelperItem = React.useMemo(() => ({ id: SAME_AS_SESSION,
      title: t('settingsProvidersCollection.gateway.helperSameAsSession') }), []);
    const helperItems = React.useMemo(() => helperMenuOpen === null ? [sessionHelperItem] : [
      sessionHelperItem,
      ...(props.models ?? []).map(model => ({ id: model.id, title: model.name })),
    ], [helperMenuOpen, props.models, sessionHelperItem]);
    const setHelper = (role: HelperRole, modelId: string) => {
      const next: ProviderRoleModelsV1 = {
        ...props.helperModels,
      };
      if (modelId === SAME_AS_SESSION) delete next[role];
      else next[role] = modelId;
      props.onChangeHelperModels(Object.keys(next).length > 0 ? next : null);
    };

    return (
      <>
        <ItemGroup
          title={t('settingsProvidersCollection.gateway.modelsFromTitle')}
          description={t(
            'settingsProvidersCollection.gateway.modelsFromDescription',
          )}
        >
          {/* The anchor holds every row, so ItemGroup sees one child: the rows take their dividers here. */}
          {props.onPreselectSlot && !props.disabled && !slotChosen.current && !providerGatewayHasSource(props.declarations, props.slots)
            ? <GatewayDraftStartingChoice declarations={props.declarations} registry={registry} addressedAccounts={addressedAccounts} onChoose={onPreselectSlot} />
            : null}
          <SettingAnchor setting={PROVIDER_GATEWAY_SETTINGS.settings.slots}><>{families.shown.map((declaration, index) => (
            <RowArrivalReveal
              key={`${buildQualifiedPluginContributionKey(declaration.service)}/${declaration.purpose}`}
              showDivider={index < families.shown.length - 1 || families.folded.length > 0}
              active={arrived.has(declaration.purpose)}
              testID={`provider-gateway-slot:${declaration.purpose}:arrived`}
            >
              <GatewaySlotRow
                declaration={declaration}
                registry={registry}
                addressedAccounts={addressedAccounts}
                onReload={accountBinding ? refresh : undefined}
                localizedTextPluginId={props.localizedTextPluginId}
                value={props.slots[declaration.purpose] ?? null}
                hasAccount={connectedServiceKeys.has(buildQualifiedPluginContributionKey(declaration.service))}
                facts={familyFacts[declaration.purpose]}
                disabled={props.disabled}
                disabledReason={props.disabledReason}
                onChange={onChangeSlot}
                onConnect={props.onConnectService}
              />
            </RowArrivalReveal>
          ))}
          {families.folded.length > 0 ? (
            <GatewayAddMoreRow
              declarations={families.folded}
              registry={registry}
              addressedAccounts={addressedAccounts}
              localizedTextPluginId={props.localizedTextPluginId}
              familyFacts={familyFacts}
              disabled={props.disabled}
              disabledReason={props.disabledReason}
              onChange={props.onChangeSlot}
              onConnect={props.onConnectService}
            />
          ) : null}</></SettingAnchor>
        </ItemGroup>

        <ItemGroup
          title={t('settingsProvidersCollection.gateway.runsOnTitle')}
          description={t(
            'settingsProvidersCollection.gateway.runsOnDescription',
          )}
        >
          <SettingAnchor setting={PROVIDER_GATEWAY_SETTINGS.settings.placement}><SectionContentRow testID="provider-gateway-placement">
            <View style={styles.placement}>
              <SegmentedTabBar<PlacementMode>
                tabs={placementTabs}
                activeTabId={mode}
                onSelectTab={selectMode}
                segmentSizing="equal"
                disabled={props.disabled}
                accessibilityLabel={t(
                  'settingsProvidersCollection.gateway.runsOnTitle',
                )}
                role="radiogroup"
                testIDPrefix="provider-gateway-placement"
              />
              <Text style={styles.consequence}>
                {mode === 'machine'
                  ? t(
                      'settingsProvidersCollection.gateway.runsOnChosenDescription',
                    )
                  : t(
                      'settingsProvidersCollection.gateway.runsOnSessionDescription',
                    )}
              </Text>
            </View>
          </SectionContentRow></SettingAnchor>
          {mode === 'machine' ? (
            <DropdownMenu
              open={computerMenuOpen}
              onOpenChange={changeComputerMenuOpen}
              variant="selectable"
              search={false}
              selectedId={chosen?.machineId ?? null}
              showCategoryTitles={false}
              matchTriggerWidth={true}
              connectToTrigger={true}
              rowKind="item"
              popoverPortalWebTarget="body"
              itemTrigger={{
                title: t('settingsProvidersCollection.gateway.computerTitle'),
                subtitle: computerStatus,
                subtitleFormatter: () => (
                  <Text
                    style={[
                      styles.status,
                      computerTrouble
                        ? { color: theme.colors.state.warning.textForeground }
                        : null,
                    ]}
                  >
                    {computerStatus}
                  </Text>
                ),
                placeholder: t(
                  'settingsProvidersCollection.gateway.computerChoose',
                ),
                field: {
                  leading: (
                    <Icon
                      name="desktop"
                      size={16}
                      color={theme.colors.text.secondary}
                    />
                  ),
                  invalid: chosen !== null && chosen.machine === null,
                },
                itemProps: {
                  disabled: props.disabled,
                  testID: 'provider-gateway-computer',
                },
              }}
              items={computerItems}
              onSelect={(machineId) => {
                changeComputerMenuOpen(false);
                setChoosing(false);
                if (machineId !== chosen?.machineId)
                  props.onChangePlacement({ kind: 'machine', machineId });
              }}
            />
          ) : null}
        </ItemGroup>

        {props.usedBy ?? null}

        {props.pickerRows ? (
          <ItemGroup
            title={t('settingsProvidersCollection.gateway.modelPickerTitle')}
          >
            {props.pickerRows}
          </ItemGroup>
        ) : null}

        <ItemGroup
          title={t('settingsProvidersCollection.gateway.helperTitle')}
          description={t(
            'settingsProvidersCollection.gateway.helperDescription',
          )}
        >
          {helperCatalogStatus && props.modelRoles.length > 0 ? (
            <SurfaceStateCard testID="provider-gateway-helpers:catalog" size="line"
              kind={helperCatalogStatusKind} title={helperCatalogStatus} />
          ) : null}
          <SettingAnchor setting={PROVIDER_GATEWAY_SETTINGS.settings.helpers}><>{props.modelRoles.map(({ id: role, title }) => {
            const pinned = props.helperModels?.[role] ?? SAME_AS_SESSION;
            const selectedModel = helperMenuOpen !== role && pinned !== SAME_AS_SESSION
              ? props.models?.find(model => model.id === pinned) : undefined;
            const items = selectedModel
              ? [sessionHelperItem, { id: selectedModel.id, title: selectedModel.name }]
              : helperMenuOpen === role ? helperItems : [sessionHelperItem];
            return (
              <DropdownMenu
                key={role}
                open={helperMenuOpen === role}
                onOpenChange={(open) => { setHelperMenuOpen(open ? role : null); props.onHelperMenuOpenChange?.(open); }}
                variant="selectable"
                search={helperItems.length > 8}
                selectedId={pinned}
                showCategoryTitles={false}
                matchTriggerWidth={true}
                connectToTrigger={true}
                rowKind="item"
                popoverPortalWebTarget="body"
                emptyLabel={helperCatalogStatus}
                itemTrigger={{
                  title,
                  // A pin whose model left the gateway still says which model it names.
                  detailFormatter: (selected) => selected?.title ?? pinned,
                  field: { quietValue: pinned === SAME_AS_SESSION },
                  itemProps: {
                    disabled: props.disabled || helperCatalogPending,
                    loading: helperCatalogPending,
                    testID: `provider-gateway-helper:${role}`,
                  },
                }}
                items={items}
                onSelect={(modelId) => {
                  setHelperMenuOpen(null);
                  props.onHelperMenuOpenChange?.(false);
                  if (modelId !== pinned) setHelper(role, modelId);
                }}
              />
            );
          })}</></SettingAnchor>
        </ItemGroup>

        <ItemGroup
          title={t('settingsProvidersCollection.gateway.detailsTitle')}
        >
          {props.nameRow}
          <ExpandableItem
            testID="provider-gateway-what-to-know"
            expanded={knowOpen}
            onExpandedChange={setKnowOpen}
            header={(state) => (
              <Item
                testID="provider-gateway-what-to-know:header"
                {...state.headerProps}
                title={t('settingsProvidersCollection.gateway.whatToKnow')}
                detail={t('settingsProviders.compatibility.experimental')}
              />
            )}
          >
            <Item
              testID="provider-gateway-what-to-know:policy"
              mode="info"
              title={t('settingsProvidersCollection.gateway.whatToKnowTitle')}
              subtitle={t(
                'settingsProvidersCollection.gateway.whatToKnowDescription',
              )}
              subtitleLines={0}
              showChevron={false}
            />
          </ExpandableItem>
        </ItemGroup>
      </>
    );
  },
);

function GatewayDraftStartingChoice(props: Readonly<{
  declarations: readonly PurposeDeclaration[];
  registry: ConnectedServiceRegistrySnapshot;
  addressedAccounts: AddressedConnectedAccountInventory;
  onChoose: ProviderGatewaySectionsProps['onChangeSlot'];
}>) {
  const { registry } = props;
  const available = React.useMemo(
    () => props.declarations.filter(declaration => !('status' in declaration) || declaration.status === 'available'),
    [props.declarations],
  );
  const choice = useSoleConnectedAccountPurposeTarget(available, registry, props.addressedAccounts);
  const { onChoose } = props;
  React.useEffect(() => {
    if (choice && readConnectedAccountStatusConsent(choice.declaration.service, registry) === null) {
      onChoose(choice.declaration.purpose, choice.target);
    }
  }, [choice, onChoose, registry]);
  return null;
}

/**
 * One vendor's slot. With no account of that vendor the row is the way to connect one; otherwise it
 * is the shared account-or-pool chooser, which already offers "None" for a vendor left unused.
 */
const GatewaySlotRow = React.memo(function GatewaySlotRow(
  props: Readonly<{
    declaration: PurposeDeclaration;
    registry: ConnectedServiceRegistrySnapshot;
    addressedAccounts: AddressedConnectedAccountInventory;
    onReload?: () => void;
    localizedTextPluginId: string;
    value: QualifiedConnectedAccountPurposeBindingTargetV1 | null;
    hasAccount: boolean;
    facts?: ProviderGatewayFamilyFacts;
    disabled: boolean;
    disabledReason?: string;
    onChange: ProviderGatewaySectionsProps['onChangeSlot'];
    onConnect: ProviderGatewaySectionsProps['onConnectService'];
    showDivider?: boolean;
  }>,
) {
  const { declaration, registry } = props;
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const serviceKey = buildQualifiedPluginContributionKey(declaration.service);
  // The row names the service (lab GW1 "ChatGPT", "Claude"); the section already says each one
  // takes an account or a pool, so the declaration's "… account or pool" title would say it twice.
  const title = resolveQualifiedConnectedServiceRegistryDisplayName(
    registry,
    declaration.service,
    t,
    localizePluginText,
  );
  const hasAccount = props.hasAccount;
  const restriction = props.facts?.restriction;
  const mark = <GatewayFamilyMark service={declaration.service} />;
  // Same name on the chooser row and its popover: the service, not the purpose title.
  const serviceDeclaration = React.useMemo(
    () => {
      if ('status' in declaration) {
        if (declaration.status === 'unavailable') return null;
        const { status: _status, ...purpose } = declaration;
        return { ...purpose, title: undefined };
      }
      return { ...declaration, title: undefined };
    },
    [declaration],
  );
  const testID = `provider-gateway-slot:${declaration.purpose}`;
  const purpose = declaration.purpose;
  const onChange = props.onChange;
  const change = React.useCallback(
    (target: QualifiedConnectedAccountPurposeBindingTargetV1 | null) => {
      onChange(purpose, target);
    },
    [onChange, purpose],
  );

  if (!serviceDeclaration || (!hasAccount && props.value === null)) {
    return (
      <Item
        testID={testID}
        showDivider={props.showDivider}
        icon={mark}
        title={title}
        // Why its account can't serve here, then what a restricted family serves; Connect says the rest.
        subtitle={[props.facts?.unavailableReason ?? null, restriction?.summary ?? null].filter(Boolean).join(' · ') || undefined}
        subtitleLines={0}
        showChevron={false}
        rightElement={
          <RoundButton
            testID={`${testID}:connect`}
            size="small"
            disabled={props.disabled || serviceDeclaration === null}
            display="secondary"
            title={t('settingsProvidersCollection.gateway.connect')}
            accessibilityLabel={t(
              'settingsProvidersCollection.gateway.slotConnect',
              { service: title },
            )}
            onPress={(event) => props.onConnect(serviceKey, resolvePressTriggerAnchor(event))}
          />
        }
        rightElementOutsidePressable
      />
    );
  }
  return (
    <ConnectedAccountPurposeTargetChooser
      testID={testID}
      showDivider={props.showDivider}
      localizedTextPluginId={props.localizedTextPluginId}
      declaration={serviceDeclaration}
      registry={registry}
      addressedAccounts={props.addressedAccounts}
      onReload={props.onReload}
      acceptsBorrowedAccounts
      value={props.value}
      icon={mark}
      restriction={restriction}
      disabled={props.disabled}
      disabledReason={props.disabledReason}
      onChange={change}
    />
  );
});

/** A family's mark: its built-in mark, or the brand its plugin declares. */
const GatewayFamilyMark = React.memo(function GatewayFamilyMark(props: Readonly<{ service: PurposeDeclaration['service'] }>) {
  return (
    <ConnectedServiceMark
      legacyServiceId={getQualifiedConnectedServiceRegistryEntry(props.service)?.legacyServiceId ?? null}
      service={props.service}
      size="inline"
    />
  );
});

/**
 * The families with no account, folded into one row (lab `muse-accounts` C1): their marks and names,
 * opening in place onto each family's Connect. Closed, its rows are not mounted, so it reads nothing.
 */
const GatewayAddMoreRow = React.memo(function GatewayAddMoreRow(
  props: Readonly<{
    declarations: readonly PurposeDeclaration[];
    registry: ConnectedServiceRegistrySnapshot;
    addressedAccounts: AddressedConnectedAccountInventory;
    localizedTextPluginId: string;
    familyFacts: Readonly<Record<string, ProviderGatewayFamilyFacts>>;
    disabled: boolean;
    disabledReason?: string;
    onChange: ProviderGatewaySectionsProps['onChangeSlot'];
    onConnect: ProviderGatewaySectionsProps['onConnectService'];
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const { registry } = props;
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const names = formatAgentNames(props.declarations.map((declaration) =>
    resolveQualifiedConnectedServiceRegistryDisplayName(registry, declaration.service, t, localizePluginText)));
  return (
    <ExpandableItem
      testID="provider-gateway-add-more"
      expanded={open}
      onExpandedChange={setOpen}
      header={(state) => (
        <Item
          testID="provider-gateway-add-more:header"
          {...state.headerProps}
          icon={<Icon name="plus" size={17} color={theme.colors.text.secondary} />}
          title={t('settingsProvidersCollection.gateway.addMoreFamilies')}
          subtitle={names}
          subtitleLeading={(
            <View style={styles.marks}>
              {props.declarations.map((declaration) => (
                <GatewayFamilyMark key={`${buildQualifiedPluginContributionKey(declaration.service)}/${declaration.purpose}`} service={declaration.service} />
              ))}
            </View>
          )}
        />
      )}
    >
      {props.declarations.map((declaration) => (
        <GatewaySlotRow
          key={`${buildQualifiedPluginContributionKey(declaration.service)}/${declaration.purpose}`}
          declaration={declaration}
          registry={registry}
          addressedAccounts={props.addressedAccounts}
          localizedTextPluginId={props.localizedTextPluginId}
          value={null}
          hasAccount={false}
          facts={props.familyFacts[declaration.purpose]}
          disabled={props.disabled}
          disabledReason={props.disabledReason}
          onChange={props.onChange}
          onConnect={props.onConnect}
        />
      ))}
    </ExpandableItem>
  );
});

const styles = StyleSheet.create((theme) => ({
  placement: {
    gap: theme.space.s10,
  },
  consequence: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
  status: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
  marks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
}));
