import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { PluginMark } from '@/components/settings/plugins/PluginMark';
import {
  useProjectedConnectedServicesRegistry,
  useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import {
  selectConnectedMetadataLabels,
  useConnectedMetadataCatalog,
} from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { storage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { DeploymentPlatformTarget } from './platformTargetLink';

const MORE_PLATFORMS = 'more-platforms';
const COMPARE_PLANS = 'compare-plans';
const PLACES = 'places';
const ACTIONS = 'actions';
const NO_ACCOUNTS = Object.freeze([]);
const NO_GROUPS = Object.freeze([]);
const ACCOUNT_KEYS = { profile: ['id', 'connectedAccountsV4'], profileScope: true } as const;

/**
 * Setup's place card header: the place's mark and name, and the menu that moves the app to another place of Where's
 * shortlist (lab deploy-target-step-1129 dt10 cf-switch): "Where … runs", each place with who it deploys as (the
 * account, as its picker names it, or "Not connected"; the Machine's facts), then More platforms and Compare plans.
 * The accounts are read only while the menu is open.
 */
export function DeploySetupPlaceSwitcher(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    appName: string | null;
    places: readonly DeploymentPlatformTarget[];
    selectedKey: string | null;
    /** The Machine place: its id, title and the line Where's Machine card says. */
    machine: Readonly<{ id: string; title: string; subtitle: string | null }>;
    current: Readonly<{ title: string; pluginId: string | null }>;
    onSelect: (key: string) => void;
    onMorePlatforms: () => void;
    onComparePlans: () => void;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const accountLines = usePlaceAccountLines(props.lifetime, props.places, open);
  const items = React.useMemo(
    (): DropdownMenuItem[] => [
      ...props.places.map((place, index) => ({
        id: place.key,
        title: place.title,
        category: PLACES,
        checked: place.key === props.selectedKey,
        subtitle: accountLines[index] ?? t('newApp.deploy.notConnected'),
        icon: (
          <PluginMark
            title={place.title}
            pluginId={place.pluginId}
            size="glyph"
          />
        ),
      })),
      {
        id: props.machine.id,
        title: props.machine.title,
        category: PLACES,
        checked: props.machine.id === props.selectedKey,
        ...(props.machine.subtitle ? { subtitle: props.machine.subtitle } : {}),
        icon: (
          <Icon
            name="hard-drives"
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
      },
      {
        id: MORE_PLATFORMS,
        title: t('newApp.deploy.morePlatforms'),
        category: ACTIONS,
        icon: (
          <Icon
            name="plus"
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
      },
      ...(props.places.some((place) => (place.plans?.length ?? 0) > 0)
        ? [
            {
              id: COMPARE_PLANS,
              title: t('newApp.deploy.comparePlans'),
              category: ACTIONS,
              icon: (
                <Icon
                  name="info"
                  size={ICON_SIZE.sm}
                  color={theme.colors.text.secondary}
                />
              ),
            },
          ]
        : []),
    ],
    [props.places, props.machine, props.selectedKey, accountLines, theme],
  );
  const categoryTitles = React.useMemo(
    () => ({
      [PLACES]: props.appName
        ? t('newApp.deploy.whereRuns', { name: props.appName })
        : t('newApp.deploy.whereRunsUnnamed'),
    }),
    [props.appName],
  );
  return (
    <DropdownMenu
      testID={props.testID}
      open={open}
      onOpenChange={setOpen}
      items={items}
      selectedId={props.selectedKey ?? undefined}
      matchTriggerWidth={false}
      showCategoryTitles
      categoryTitles={categoryTitles}
      separateCategories
      onSelect={(id) => {
        setOpen(false);
        if (id === MORE_PLATFORMS) props.onMorePlatforms();
        else if (id === COMPARE_PLANS) props.onComparePlans();
        else props.onSelect(id);
      }}
      trigger={({ toggle }) => (
        <HappierPressable
          testID={`${props.testID}.trigger`}
          accessibilityRole="button"
          accessibilityLabel={props.current.title}
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s8,
          }}
        >
          {props.current.pluginId ? (
            <PluginMark
              title={props.current.title}
              pluginId={props.current.pluginId}
              size="glyph"
            />
          ) : (
            <Icon
              name="hard-drives"
              size={ICON_SIZE.sm}
              color={theme.colors.text.primary}
            />
          )}
          <Text
            variant="label"
            emphasis="semiBold"
            style={{ color: theme.colors.text.primary }}
          >
            {props.current.title}
          </Text>
          <Icon
            name="caret-down"
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        </HappierPressable>
      )}
    />
  );
}

/** Each place's account line while the menu is open: the first account of its service, named as its picker names it. */
function usePlaceAccountLines(
  lifetime: ServerAccountScopeLifetime | null,
  places: readonly DeploymentPlatformTarget[],
  open: boolean,
) {
  const accounts = storage(
    (state) =>
      open && lifetime && state.profile.id === lifetime.scope.accountId
        ? (state.profile.connectedAccountsV4 ?? NO_ACCOUNTS)
        : NO_ACCOUNTS,
    ACCOUNT_KEYS,
  );
  const registry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const labelsByKey = useConnectedMetadataCatalog(
    undefined,
    selectConnectedMetadataLabels,
    { enabled: open },
  );
  const { present } = useConnectedAccountIdentityPrivacy();
  return React.useMemo(
    () =>
      places.map((place) => {
        if (!open) return null;
        const key = buildQualifiedPluginContributionKey(place.service);
        const account = accounts.find(
          (entry) =>
            buildQualifiedPluginContributionKey(entry.ref.service) === key,
        );
        if (!account) return null;
        return presentQualifiedConnectedAccountTarget({
          target: { kind: 'account', account: account.ref },
          accounts: [account],
          groups: NO_GROUPS,
          labelsByKey,
          serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(
            registry,
            account.ref.service,
            t,
            localizePluginText,
          ),
          presentIdentity: present,
        }).primaryLabel;
      }),
    [
      places,
      open,
      accounts,
      labelsByKey,
      registry,
      localizePluginText,
      present,
    ],
  );
}
