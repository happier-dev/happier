import * as React from 'react';
import { isHomeMonitorEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { MachineManagedInventorySection } from '@/components/machines/page/MachineManagedInventorySection';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { ManagedInventoryCoverage } from '@/components/store/inventory/ManagedInventoryCoverage';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { isPluginEventAutomationTrigger } from '@/sync/domains/automations/automationTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { readServiceCheckRouteParams, type ServiceCheckAddress } from './deploymentNavigation';
import { ServiceCheckDetail, useServiceCheckMeta } from './ServiceCheckDetail';
import { SharedServiceCheckDetail, sharedServiceCheckMeta } from './SharedServiceCheckDetail';
import { SharedServiceCheckState } from './SharedServiceCheckState';
import { serviceCheckRowForCheck, useSharedServiceChecks, type SharedServiceCheckRow } from './sharedServiceChecks';
import { serviceCheckListFacts } from './serviceCheckPresentation';

const CHECK_KINDS = ['configuredCheck'] as const;
const NO_OPEN = () => {};

/**
 * A Check's own page. A link that names an Environment opens a colleague's check through it; when that Environment lists
 * no such check for this person, it is their own, which the Account's inventory holds.
 */
export function ServiceCheckPage() {
  const address = readServiceCheckRouteParams(useLocalSearchParams<Record<string, string | string[] | undefined>>());
  const active = useActiveServerAccountScopeLifetime(address?.serverId === undefined);
  const credential = useServerCredentialAccountScopeBinding(address?.serverId ?? null);
  const { binding, resolution } = credential;
  const lifetime = address?.serverId === undefined ? active : binding;
  if (address?.serverId !== undefined && !lifetime) {
    return (
      <ItemList testID="services.check.page">
        <MainScreenHeader testID="services.check.page.header" title={t('projects.deployments.services.checkPageTitle')} alwaysShowTitle />
        {resolution.kind === 'resolving' ? (
          <ItemGroup surface="none" testID="services.check.page.loading"><SkeletonRows rows={4} /></ItemGroup>
        ) : <CheckPageUnavailable />}
      </ItemList>
    );
  }
  const page = address?.environmentId === undefined ? <SavedServiceCheckPage address={address} lifetime={lifetime} />
    : <SharedServiceCheckPage address={address} environmentId={address.environmentId} lifetime={lifetime} />;
  return binding ? <ServerCredentialAccountScopeBindingProvider serverId={binding.scope.serverId} state={credential}>
    {page}
  </ServerCredentialAccountScopeBindingProvider> : page;
}

function SharedServiceCheckPage(props: Readonly<{
  address: ServiceCheckAddress; environmentId: string; lifetime: ServerAccountScopeLifetime | null;
}>) {
  const { address, environmentId, lifetime } = props;
  const presented = useLayoutPresentationActive();
  const shared = useSharedServiceChecks(lifetime, environmentId, presented);
  const source = shared.rows.find((row) => row.automationId === address.automationId && row.triggerId === address.triggerId);
  const row = source && address.checkId !== undefined ? serviceCheckRowForCheck(source, address.checkId) : source ?? null;
  const reading = !lifetime || shared.pending;
  if (!row && !reading && shared.issues.length === 0) return <SavedServiceCheckPage address={address} lifetime={lifetime} />;
  return (
    <ItemList testID="services.check.page">
      {row ? <SharedServiceCheckPageBody key={row.key} row={row} /> : (
        <MainScreenHeader testID="services.check.page.header" title={t('projects.deployments.services.checkPageTitle')} alwaysShowTitle />
      )}
      {row ? null : <SharedServiceCheckState testID="services.check.page.shared" checks={shared} rows={reading ? 4 : 0} />}
    </ItemList>
  );
}

/** A colleague's check as its page shows it: the saved Check page's header, without actions, over the same body. */
export function SharedServiceCheckPageBody(props: Readonly<{ row: SharedServiceCheckRow }>) {
  const meta = sharedServiceCheckMeta(props.row);
  return (
    <>
      <MainScreenHeader testID="services.check.page.header" title={serviceCheckListFacts(props.row).title} alwaysShowTitle
        leading={<PageHeaderMarkIcon name="pulse" />} {...(meta ? { description: meta } : {})} />
      <SharedServiceCheckDetail row={props.row} />
    </>
  );
}

/**
 * One saved Check as its own Services page (pfc-redesign rdDet-chk / chkp): the same detail body the details pane
 * shows, under the Check's name, found in the Account's managed inventory (the Checks list's own read).
 */
function SavedServiceCheckPage(props: Readonly<{
  address: ServiceCheckAddress | null; lifetime: ServerAccountScopeLifetime | null;
}>) {
  const { address, lifetime } = props;
  const presented = useLayoutPresentationActive();
  const scope = lifetime?.scope ?? null;
  const automationId = address?.automationId;
  const triggerId = address?.triggerId;
  const checkId = address?.checkId;
  const query = React.useMemo(
    () => ({
      scope,
      machine: null,
      projectKey: null,
      presented,
      kinds: CHECK_KINDS,
      ...(automationId && triggerId ? { configuredCheck: { automationId, triggerId } } : {}),
    }),
    [presented, scope, automationId, triggerId],
  );
  return (
    <MachineManagedInventorySection
      query={query}
      groupBy="kind"
      openKey={null}
      onOpenChange={NO_OPEN}
    >
      {(state) => {
        const row = address
          ? (state.rows.find(
              (candidate): candidate is ManagedConfiguredCheckRow =>
                candidate.kind === 'configuredCheck' &&
                candidate.automationId === address.automationId &&
                candidate.triggerId === address.triggerId,
            ) ?? null)
          : null;
        const family = state.families.find(
          (candidate) => candidate.kind === 'configuredCheck',
        );
        const selection = selectServiceCheckPageRow(row, checkId);
        const reading = selection.kind === 'loading' || (
          !row && address !== null && family?.result.coverage === 'loading'
        );
        const unavailable = family && typeof family.result.coverage === 'object'
          && 'unavailable' in family.result.coverage;
        return (
          <ItemList testID="services.check.page">
            {selection.kind === 'found' ? (
              <ServiceCheckPageBody key={JSON.stringify([selection.row.key, checkId])} row={selection.row} accountLifetime={lifetime} {...(selection.checkId === undefined ? {} : { checkId: selection.checkId })} />
            ) : (
              <MainScreenHeader
                testID="services.check.page.header"
                title={t('projects.deployments.services.checkPageTitle')}
                alwaysShowTitle
              />
            )}
            {unavailable ? (
              <ManagedInventoryCoverage families={[family]} testIDPrefix="services.check.page" />
            ) : selection.kind === 'found' ? null : reading ? (
              <ItemGroup surface="none" testID="services.check.page.loading">
                <SkeletonRows rows={4} />
              </ItemGroup>
            ) : selection.kind === 'unavailable' ? (
              <CheckPageUnavailable />
            ) : (
              <EmptyState
                testID="services.check.page.missing"
                layout="page"
                scene="noMatch"
                title={t('projects.deployments.services.checkMissingTitle')}
                subtitle={t('projects.deployments.services.checkMissingBody')}
              />
            )}
          </ItemList>
        );
      }}
    </MachineManagedInventorySection>
  );
}

function CheckPageUnavailable() {
  return <EmptyState testID="services.check.page.unavailable" layout="page" scene="noMatch"
    title={t('projects.deployments.services.checkPageTitle')}
    subtitle={t('projects.deployments.services.checkEditSourceUnreachable')} />;
}

/** Settings addresses one check, while older links and source list rows can still open the whole source. */
function selectServiceCheckPageRow(row: ManagedConfiguredCheckRow | null, checkId: string | undefined):
  | Readonly<{ kind: 'found'; row: ManagedConfiguredCheckRow; checkId?: string }>
  | Readonly<{ kind: 'loading' | 'unavailable' | 'notFound' }> {
  if (!row) return { kind: 'notFound' };
  if (checkId === undefined) return { kind: 'found', row };
  const { definitionFacts, lastResults } = row;
  if (definitionFacts.kind !== 'available') return { kind: definitionFacts.kind };
  const exact = definitionFacts.checks.find(check => check.checkId === checkId);
  const [soleCheck] = definitionFacts.checks;
  // Older Home records retain the trigger identity alone. That trigger still identifies one check.
  const legacyHome = !exact && definitionFacts.checks.length === 1 && soleCheck?.checkId === row.triggerId
    && row.native.triggers.some(trigger => trigger.id === row.triggerId
      && isPluginEventAutomationTrigger(trigger) && isHomeMonitorEventSourceV1(trigger));
  const definition = exact ?? (legacyHome ? soleCheck : undefined);
  if (!definition) return { kind: 'notFound' };
  return { kind: 'found', checkId: definition.checkId, row: {
    ...row,
    definitionFacts: { ...definitionFacts, checks: [definition] },
    lastResults: lastResults.kind === 'available'
      ? { ...lastResults, checks: lastResults.checks.filter(check => check.checkId === definition.checkId) }
      : lastResults,
  } };
}

/**
 * The Check page header (lab A3): named by what it checks, as the row the person pressed is, with what it is (kind,
 * cadence, Machine) as its description, right under the name.
 */
/** A found Check as its page shows it: its header (name and what it is), then the one detail body. */
export function ServiceCheckPageBody(props: Readonly<{ row: ManagedConfiguredCheckRow; checkId?: string; accountLifetime?: ServerAccountScopeLifetime | null }>) {
  return (
    <>
      {/* The detail owns the check's actions; it hands them to the header's end (lab A3: Check now and ⋯). */}
      <ServiceCheckDetail row={props.row} accountLifetime={props.accountLifetime} {...(props.checkId === undefined ? {} : { checkId: props.checkId })} metaInHeader
        renderHeader={(actions) => <CheckPageHeader row={props.row} actions={actions} />} />
    </>
  );
}

function CheckPageHeader(props: Readonly<{ row: ManagedConfiguredCheckRow; actions: React.ReactNode }>) {
  const meta = useServiceCheckMeta(props.row);
  const title = props.row.definitionFacts.kind === 'loading'
    ? t('projects.deployments.services.checkPageTitle')
    : serviceCheckListFacts(props.row).title;
  return (
    <MainScreenHeader
      testID="services.check.page.header"
      title={title}
      alwaysShowTitle
      // The check's own mark, as its row in Monitoring draws it.
      leading={<PageHeaderMarkIcon name="pulse" />}
      {...(meta ? { description: meta } : {})}
      actions={props.actions}
    />
  );
}
