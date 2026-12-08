import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolvedAgentCatalogEntry } from '@/agents/backendCatalog/agentCatalogProjection';
import { ConnectedAccountIdentityText } from '@/components/settings/connectedServices/ConnectedAccountIdentityText';
import { USAGE_POOLED_UNUSED_VALUE_UNAVAILABLE } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { UsagePooledValueDetails } from '@/components/settings/usage/widgets/plans/UsagePooledValueDetails';
import { readUsageWidgetSelection } from '@/components/settings/usage/usageWidgetSelectionRead';
import { HAPPIER_MENU_ROW_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
  type ConnectedServiceQuotaAccountPresentation,
  type ConnectedServiceQuotaSummary,
  useConnectedServiceQuotaSummaries,
} from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { presentConnectedAccountNames } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { useSetting } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { SESSION_PROVIDER_LIMITS_SETTINGS } from '@/components/settings/session/sessionProviderLimitsSettings';
import { t } from '@/text';
import {
  buildSessionModelRoutingHint,
  collectSessionModelRoutingHintPools,
  observeSessionModelRoutingHintSelections,
  type SessionModelRoutingHint as RoutingHint,
  type SessionModelRoutingHintSelection,
  type SessionModelRoutingHintCandidate,
  type SessionModelRoutingHintPool,
  type SessionModelRoutingHintTarget,
} from './sessionModelRoutingHintModel';

const EMPTY_SELECTIONS: ReadonlyMap<string, SessionModelRoutingHintSelection> = new Map();

/**
 * Shows the daemon's selected account and preference order for the picker's admitted pools.
 * Mounted only while the picker is open; off means no read at all.
 */
export function SessionModelRoutingHint(
  props: Readonly<{
    entry: ResolvedAgentCatalogEntry;
    connectedServices: ConnectedServiceBindingsV2 | null | undefined;
    machineId: string | null;
    modelId?: string | null;
    serverId?: string;
    accountScope?: ServerAccountScope | null;
    testID?: string;
  }>,
) {
  const enabled = useSetting('usageRoutingHintsEnabled');
  const activeScope = useActiveServerAccountScope(props.serverId, enabled !== false && props.serverId !== undefined);
  const { setSetting } = useSettingActionFeedback();
  if (enabled === false || (props.serverId !== undefined && !activeScope)
    || (props.accountScope && !areServerAccountScopesEqual(props.accountScope, activeScope))) return null;
  return <RoutingHintSelection {...props} onHide={() => { void setSetting(SESSION_PROVIDER_LIMITS_SETTINGS.settings.routingHints, false); }} />;
}

function RoutingHintSelection(
  props: Readonly<{
    entry: ResolvedAgentCatalogEntry;
    connectedServices: ConnectedServiceBindingsV2 | null | undefined;
    machineId: string | null;
    modelId?: string | null;
    testID?: string;
    onHide: () => void;
  }>,
) {
  const declarations = props.entry.connectedAccounts;
  const bindings = props.connectedServices?.bindingsByServiceId;
  const targets = React.useMemo(
    (): readonly SessionModelRoutingHintTarget[] =>
      bindings ? declarations.flatMap<SessionModelRoutingHintTarget>(({ service }) => {
        const binding = bindings[buildQualifiedPluginContributionKey(service)];
        return binding?.source === 'connected' && binding.selection === 'group'
          ? [{ kind: 'group', service, groupId: binding.groupId }]
          : [];
      }) : [],
    [bindings, declarations],
  );
  const pools = React.useMemo(() => collectSessionModelRoutingHintPools(targets), [targets]);
  const poolsKey = React.useMemo(() => JSON.stringify([...pools.keys()].sort()), [pools]);
  const lifetime = useActiveServerAccountScopeLifetime(pools.size > 0);
  const machineId = props.machineId;
  const modelId = props.modelId === 'default' ? null : props.modelId;
  const readScope = React.useMemo(() => ({ lifetime, machineId, modelId, poolsKey }), [lifetime, machineId, modelId, poolsKey]);
  const [loaded, setLoaded] = React.useState<Readonly<{
    scope: typeof readScope;
    selections: ReadonlyMap<string, SessionModelRoutingHintSelection>;
  }>>();
  React.useEffect(() => {
    if (pools.size === 0) return;
    const { lifetime, machineId, modelId } = readScope;
    if (!machineId || !lifetime) {
      setLoaded({
        scope: readScope,
        selections: new Map([...pools.keys()].map((key) => [key, 'failed' as const])),
      });
      return;
    }
    const abort = new AbortController();
    const reads = Array.from(pools, ([key, group]) => [key, readUsageWidgetSelection({
      lifetime,
      signal: abort.signal,
      request: {
        machineId,
        group: { service: group.service, groupId: group.groupId },
        ...(modelId ? { modelId } : {}),
      },
    })] as const);
    observeSessionModelRoutingHintSelections(
      reads,
      () => !abort.signal.aborted && lifetime.isCurrent(),
      (selections) => setLoaded({ scope: readScope, selections }),
    );
    return () => abort.abort();
    // Pool identities, not the array instance, decide what to read.
  }, [readScope]);
  const hint = buildSessionModelRoutingHint({
    enabled: true,
    targets,
    selections: loaded?.scope === readScope && lifetime?.isCurrent() !== false ? loaded.selections : EMPTY_SELECTIONS,
  });
  if (!hint) return null;
  return <RoutingHintWithQuotaLabels hint={hint} testID={props.testID} onHide={props.onHide} />;
}

type RoutingHintPresentationProps = Readonly<{
  hint: RoutingHint;
  testID?: string;
  onHide: () => void;
}>;

function RoutingHintWithQuotaLabels(props: RoutingHintPresentationProps) {
  // Pool plan labels come from the account-scoped quota snapshots already in the cache.
  const { accountIdentities, summaries } = useConnectedServiceQuotaSummaries({ fetchPolicy: 'cache_only' });
  return <RoutingHintBody {...props} accountIdentities={accountIdentities} summaries={summaries} />;
}

function RoutingHintBody(props: RoutingHintPresentationProps & Readonly<{
  accountIdentities: readonly ConnectedServiceQuotaAccountPresentation[];
  summaries: readonly ConnectedServiceQuotaSummary[];
}>) {
  const { hint, accountIdentities, summaries } = props;
  const { present } = useConnectedAccountIdentityPrivacy();
  const names = React.useMemo(
    () =>
      presentConnectedAccountNames(
        accountIdentities.map((summary) => ({
          key: `${summary.service.pluginId}/${summary.service.localId}:${summary.profileId}`,
          serviceTitle: summary.serviceLabel,
          userLabel: summary.profileLabel,
          providerDisplayName: summary.accountLabel,
          email: summary.accountEmail ?? null,
          accountId: summary.profileId,
          presentIdentity: present,
        })),
      ),
    [present, accountIdentities],
  );
  const serviceLabelOf = (pool: SessionModelRoutingHintPool) =>
    accountIdentities.find(
      (summary) =>
        summary.service.pluginId === pool.group.service.pluginId &&
        summary.service.localId === pool.group.service.localId,
    )?.serviceLabel ?? pool.group.service.localId;
  const nameOf = (
    pool: SessionModelRoutingHintPool,
    candidate: SessionModelRoutingHintCandidate,
  ) => {
    const key = `${pool.group.service.pluginId}/${pool.group.service.localId}:${candidate.accountId}`;
    const summary = summaries.find(
      (entry) =>
        `${entry.service.pluginId}/${entry.service.localId}:${entry.profileId}` ===
        key,
    );
    const name = names.get(key);
    return (
      summary?.planLabel ??
      (name ? [name.primaryLabel, name.identityLabel].filter(Boolean).join(' · ') : undefined) ??
      t('connectedServicesCollection.accountLabel', {
        service: serviceLabelOf(pool),
      })
    );
  };
  return (
    <View
      testID={props.testID ?? 'session-model-routing-hint'}
      style={styles.section}
    >
      <Text style={styles.title} accessibilityRole="header">
        {t('usage.board.plans.hintTitle')}
      </Text>
      {hint.pools.map((pool) => (
        <View
          key={pool.key}
          style={styles.pool}
          testID={`session-model-routing-hint.${pool.group.groupId}`}
        >
          <Text style={styles.poolName} numberOfLines={1}>
            {t('usage.board.plans.usedFirstPool', {
              service: serviceLabelOf(pool),
            })}
          </Text>
          {pool.state === 'ready' && pool.selected ? (
            <View style={styles.poolBody}>
              <View style={styles.selectedLine}>
                <ConnectedAccountIdentityText
                  value={nameOf(pool, pool.selected)}
                  style={styles.selected}
                  numberOfLines={1}
                />
                <Text style={styles.quiet} numberOfLines={1}>
                  {[
                    pool.selected.remainingPercent !== null
                      ? t('usage.board.plans.cellLeft', {
                          percent: `${Math.round(pool.selected.remainingPercent)}%`,
                        })
                      : null,
                    pool.selected.sticky
                      ? t('usage.board.plans.hintSticky')
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              {pool.next.length > 0 ? (
                <Text style={styles.quiet} numberOfLines={1}>
                  {t('usage.board.plans.hintThen', {
                    names: pool.next
                      .map((candidate) => nameOf(pool, candidate))
                      .join(', '),
                  })}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={styles.quiet}>
              {pool.state === 'loading'
                ? t('usage.board.plans.hintLoading')
                : pool.state === 'failed'
                  ? t('usage.board.plans.hintReadFailed')
                  : t('usage.board.plans.hintUnavailable')}
            </Text>
          )}
        </View>
      ))}
      <UsagePooledValueDetails value={USAGE_POOLED_UNUSED_VALUE_UNAVAILABLE}
        testID={`${props.testID ?? 'session-model-routing-hint'}.pooledValueDetails`} />
      <View style={styles.footer}>
        <Text style={styles.footerText} numberOfLines={1}>
          {t('usage.board.plans.hintFooter')}
        </Text>
        <HappierPressable
          testID="session-model-routing-hint.hide"
          accessibilityRole="button"
          onPress={props.onHide}
          accessibilityLabel={t('usage.board.plans.hintHide')}
        >
          <Text style={styles.hide}>{t('usage.board.plans.hintHide')}</Text>
        </HappierPressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // A section of the picker's paper on the menu's text edge, not a tile inside the popover (owner 11-16: no grey tiles).
  section: {
    gap: theme.space.s8,
    paddingHorizontal: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx,
    paddingVertical: theme.space.s10,
  },
  title: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
  },
  pool: { gap: theme.space.s2 },
  poolName: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  poolBody: { gap: 1 },
  selectedLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    columnGap: theme.space.s8,
    flexWrap: 'wrap',
  },
  selected: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.primary,
  },
  quiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingTop: theme.space.s2,
  },
  footerText: {
    ...Typography.variant('micro'),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
  },
  hide: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.link,
  },
}));
