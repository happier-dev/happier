import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolvedAgentCatalogEntry } from '@/agents/backendCatalog/agentCatalogProjection';
import { useAuth } from '@/auth/context/AuthContext';
import { ConnectedAccountIdentityText } from '@/components/settings/connectedServices/ConnectedAccountIdentityText';
import { USAGE_POOLED_UNUSED_VALUE_UNAVAILABLE } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { UsagePooledValueDetails } from '@/components/settings/usage/widgets/plans/UsagePooledValueDetails';
import { formatPoolQuotaEvidence } from '@/components/settings/usage/widgets/plans/formatPoolQuotaEvidence';
import { capacityMeterTone } from '@/components/settings/usage/widgets/plans/usagePlansModel';
import { MeterBar, type MeterTone } from '@/components/ui/lists/MeterBar';
import { resolveQuotaTone } from '@/sync/domains/connectedServices/resolveQuotaTone';
import { HAPPIER_MENU_ROW_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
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
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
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
// The pool-order meter's track (UsagePoolOrder): a list of accounts, lighter than a Limits hero cell.
const ROUTING_METER_HEIGHT = 4;

/** The used-first account speaks in the Limits tone; the selector chose it, so its pool is not blocked. */
function selectedMeterTone(selected: SessionModelRoutingHintCandidate): MeterTone {
  const remaining = selected.remainingPercent;
  return remaining === null ? 'neutral'
    : capacityMeterTone({ tone: resolveQuotaTone(remaining), remainingFraction: remaining / 100 }, false);
}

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
  const { credentials } = useAuth();
  const machineId = props.machineId;
  const modelId = props.modelId === 'default' ? null : props.modelId;
  const readScope = React.useMemo(() => ({ lifetime, credentials, machineId, modelId, poolsKey }),
    [lifetime, credentials, machineId, modelId, poolsKey]);
  const [loaded, setLoaded] = React.useState<Readonly<{
    scope: typeof readScope;
    selections: ReadonlyMap<string, SessionModelRoutingHintSelection>;
  }>>();
  React.useEffect(() => {
    if (pools.size === 0) return;
    const { lifetime, credentials, machineId, modelId } = readScope;
    const unavailable = () => setLoaded({
      scope: readScope,
      selections: new Map([...pools.keys()].map((key) => [key, 'failed' as const])),
    });
    if (!machineId || !lifetime || !credentials) {
      unavailable();
      return;
    }
    let active = true;
    let unsubscribe: (() => void) | undefined;
    const isCurrent = () => active && lifetime.isCurrent();
    void import('@/sync/api/account/usageQueryResource').then((resource) => {
      if (!isCurrent()) return;
      const context = resource.captureUiUsageQueryAccountContext(credentials);
      if (!context) { unavailable(); return; }
      const store = resource.getUsageQueryResourceStore(context);
      const entries = Array.from(pools, ([key, group]) => [key, store.getEntry({
        hostRead: 'connectedServices.pools.selection.get',
        input: { machineId, group: { service: group.service, groupId: group.groupId }, ...(modelId ? { modelId } : {}) },
      }).select(resource.usagePoolSelectionResourceProjection,
        (snapshot): SessionModelRoutingHintSelection => snapshot.error ?? snapshot.value ?? 'loading')] as const);
      unsubscribe = observeSessionModelRoutingHintSelections(entries, isCurrent,
        (selections) => setLoaded({ scope: readScope, selections }));
    }, () => { if (isCurrent()) unavailable(); });
    return () => {
      active = false;
      unsubscribe?.();
    };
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
  const accountRefs = React.useMemo(() => props.hint.pools.flatMap(pool => {
    if (pool.state !== 'ready') return [];
    return [...(pool.selected ? [pool.selected] : []), ...pool.next].map(candidate => ({
      service: pool.group.service,
      accountId: candidate.accountId,
    }));
  }), [props.hint.pools]);
  const { accountIdentities, summaries } = useConnectedServiceQuotaSummaries({ fetchPolicy: 'cache_only', accountRefs });
  return <RoutingHintBody {...props} accountIdentities={accountIdentities} summaries={summaries} />;
}

function RoutingHintStatus({ pool }: Readonly<{ pool: SessionModelRoutingHintPool }>) {
  if (pool.state === 'loading') return <Text style={styles.quiet}>{t('usage.board.plans.hintLoading')}</Text>;
  if (pool.state === 'ready') return <Text style={styles.quiet}>{t('usage.board.plans.hintUnavailable')}</Text>;
  const fallback = t('usage.board.plans.hintReadFailed');
  if (!pool.failure) return <Text style={styles.quiet}>{fallback}</Text>;
  const failure = presentActionExecutionFailure(pool.failure, fallback);
  return (
    <>
      <Text style={styles.quiet}>{failure.reason}</Text>
      <TechnicalDetailsDisclosure title={t('approvals.technicalDetails')}
        testID={`session-model-routing-hint.${pool.group.groupId}.technicalDetails`} lines={failure.technicalDetails} />
    </>
  );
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
                <Text style={[styles.quiet, styles.selectedEvidence, selectedMeterTone(pool.selected) === 'warning' ? styles.warning : null]}>
                  {[
                    formatPoolQuotaEvidence(pool.selected.quotaEvidenceStatus, pool.selected.remainingPercent),
                    pool.selected.sticky
                      ? t('usage.board.plans.hintSticky')
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              {pool.selected.remainingPercent === null ? null : (
                <MeterBar testID={`session-model-routing-hint.${pool.group.groupId}.meter`} height={ROUTING_METER_HEIGHT}
                  tone={selectedMeterTone(pool.selected)} fillFraction={pool.selected.remainingPercent / 100} style={styles.meter} />
              )}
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
          ) : <RoutingHintStatus pool={pool} />}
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
  selectedEvidence: { maxWidth: '100%' },
  warning: { color: theme.colors.state.warning.textForeground },
  meter: { marginVertical: theme.space.s2 },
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
