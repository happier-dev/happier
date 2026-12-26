import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const CERT_EXPIRY_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ day: 'numeric', month: 'short' });
import * as React from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Status, useHappierCollection, type CollectionAnatomy, type HappierCollectionGrouping } from '@happier-dev/plugin-ui';
import {
  hasSettledDeploymentDomainObservationV1,
  isDeploymentReadDemandActiveV1,
  projectDeploymentDomainDnsReadinessV1,
  projectDeploymentDomainFactsV1,
  type DeploymentReadDemandV1,
} from '@happier-dev/deployments';
import type { ActionOperationGetV1Response } from '@happier-dev/protocol/actions/operations/v1';
import type { DeploymentDomainDnsComparisonV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { readDeploymentDomainTemporaryMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DeploymentDomainCloudflareRecoveryV1Schema, type DeploymentDomainCloudflareRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentDomainFailureV1';

import { ApprovalTechnicalDetails } from '@/components/approvals/ActionApprovalFieldsCard';
import { presentActionFailureTechnicalDetails } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { HAPPIER_ICON_BUTTON_SIZE, HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { StatusWord, type StatusPillVariant } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { actionOperationStore, isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationAddressKey } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActionOperation } from '@/sync/ops/actionOperations';
import { t } from '@/text';
import { deploymentDomainAttention, type DomainCredentialRole, type DomainItem } from './deploymentDomainAttention';
import { ServicesPageList } from './DeploymentEnvironmentRows';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FailureInvestigationActions } from '@/components/inbox/detail/FailureInvestigationActions';
import { DomainDnsComparisonFacts, domainDnsComparisonTitle } from './DomainDnsComparison';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { temporaryAddressAudienceLabel, temporaryAddressStoppedSubtitle } from '@/sync/domains/local/services/publicPreview/presentation';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { DeploymentLiveAddressActions } from './deploymentLiveAddress';

export type { DomainCredentialRole, DomainItem } from './deploymentDomainAttention';

type DomainRowItem = DomainItem & Readonly<{ attached: boolean }>;

/** What a page can do to its addresses; absent where it cannot write (the rows stay read-only). */
export type DeploymentDomainRowActions = Readonly<{
  verify?: (item: DomainItem) => void | Promise<{ revision: number; comparison: DeploymentDomainDnsComparisonV1 } | undefined>;
  checkAgain?: (item: DomainItem) => void;
  remove?: (item: DomainItem, address: string) => void;
  configureChecks?: (item: DomainItem, anchorRef: React.RefObject<View | null>) => void;
  /** Credentials this address's content asks for that no binding supplies; absent where the page cannot bind. */
  missingCredentials?: (item: DomainItem) => readonly DomainCredentialRole[];
  chooseCredential?: (item: DomainItem, role: DomainCredentialRole) => void;
  /** Opens the provider-owned zone picker for an address whose provider records still wait (Cloudflare DNS). */
  addDnsRecords?: (item: DomainItem) => void;
  /** Reviews resuming Add with the exact tunnel retained by its failed preparation. */
  adopt?: (item: DomainItem, recovery: DeploymentDomainCloudflareRecoveryV1) => void;
}>;

type DomainRowContext = Readonly<{
  accountId: string;
  serverId: string;
  disabled: boolean;
  /** The Machine the page already names; a route that leads only there doesn't repeat it. */
  ownMachineId: string | null;
  /** The Machine's name, for the DNS instruction a waiting address carries. */
  machineName: string | null;
  actions: DeploymentDomainRowActions | null;
  /** Exact operation reads that answered not_found, by read key. */
  notFound: ReadonlyMap<string, ActionOperationGetV1Response>;
  /** Each address's last explicit DNS check, by Domain id. */
  dnsEvidence: StoreApi<DomainDnsEvidence>;
  /** The row's comparison opens beneath the row, the row's whole width (the list's Collection `peek`). */
  toggleComparison: (key: string) => void;
  useComparisonOpen: (key: string) => boolean;
}>;
type DomainDnsEvidence = Readonly<Record<string, Readonly<{ revision: number; comparison: DeploymentDomainDnsComparisonV1 }>>>;

const NO_ROLES: readonly DomainCredentialRole[] = Object.freeze([]);
const NO_NOT_FOUND: ReadonlyMap<string, ActionOperationGetV1Response> = new Map();
const NO_DNS_EVIDENCE: DomainDnsEvidence = Object.freeze({});
const NO_DNS_EVIDENCE_STORE = createStore<DomainDnsEvidence>(() => NO_DNS_EVIDENCE);
const noop = () => {};
const keyOf = (row: DomainItem | BuiltInAddressRow) => isBuiltInAddress(row) ? `builtIn:${row.url}` : row.domain.id;

/**
 * A platform's own stable address (`*.vercel.app`, `*.workers.dev`): the provider gives it, so it leads the list,
 * read-only, with no checks, routing or ⋯ of ours.
 */
type BuiltInAddressRow = Readonly<{ builtIn: true; url: string; hostname: string }>;
const NO_BUILT_IN: readonly BuiltInAddressRow[] = Object.freeze([]);

function isBuiltInAddress(row: DomainItem | BuiltInAddressRow): row is BuiltInAddressRow {
  return 'builtIn' in row;
}

export function projectDeploymentBuiltInAddresses(items: readonly DomainItem[], urls?: readonly string[]): readonly BuiltInAddressRow[] {
  if (!urls?.length) return NO_BUILT_IN;
  const managedHostnames = new Set(items.filter(item => item.content.target.kind === 'provider').map(item => item.content.hostname));
  return urls.flatMap(url => {
    try {
      const hostname = new URL(url).host;
      return managedHostnames.has(hostname) ? [] : [{ builtIn: true as const, url, hostname }];
    }
    catch { return []; }
  });
}

/**
 * The domain list (lab `envDom` / `svcDom`, siaR3 Q9): one row per address with its host, then a line that says where
 * it stands: "Serving", or DNS, route and HTTPS as three marks while it is not yet reachable, with the line that
 * matters (the record to add, a redirect, password protection). Reaches and Certificate columns follow, and the row
 * ends in what its readiness offers (Check again, or Copy and Open once it serves) and its ⋯. The shared Collection
 * list draws the columns on a wide page and folds them on a phone, where the host keeps only its ⋯. The Environment's Domains tab and Services → Domains both draw it; the Account-wide view adds its
 * Project bands (`groups`) and an Environment column (`environmentTitle`).
 */
export function DeploymentDomainsList<Item extends DomainRowItem>(props: Readonly<{
  items: readonly Item[];
  groups?: HappierCollectionGrouping<Item>;
  /** Where each address belongs, for a list that spans Environments; the Environment's own tab names it already. */
  environmentTitle?: (item: Item) => string;
  accountId: string;
  serverId: string;
  demand: DeploymentReadDemandV1;
  disabled: boolean;
  ownMachineId?: string | null;
  machineName?: string | null;
  actions?: DeploymentDomainRowActions | null;
  /** The platform's own stable addresses (the selected runtime's serving receipt), listed first and read-only. */
  builtInAddresses?: readonly BuiltInAddressRow[];
  testID: string;
}>) {
  const { theme } = useUnistyles();
  const notFound = useDomainOperationReads(props.items, props.accountId, props.demand);
  const builtIn = props.builtInAddresses ?? NO_BUILT_IN;
  const rows = React.useMemo<readonly (Item | BuiltInAddressRow)[]>(() =>
    builtIn.length > 0 ? [...builtIn, ...props.items] : props.items, [builtIn, props.items]);
  const sourceGroups = props.groups;
  // A built-in address belongs to the Environment's own list; a banded list (Services → Domains) carries none, and
  // one would join the first band.
  const groups = React.useMemo<HappierCollectionGrouping<Item | BuiltInAddressRow> | undefined>(() => sourceGroups ? {
    ...sourceGroups,
    groupOf: (row) => isBuiltInAddress(row) ? sourceGroups.axis[0]?.key ?? '' : sourceGroups.groupOf(row),
  } : undefined, [sourceGroups]);
  const model = useHappierCollection<Item | BuiltInAddressRow>({ items: rows, keyOf, ...(groups ? { groups } : {}),
    openKey: null, onOpenChange: noop });
  const { environmentTitle } = props;
  const [dnsEvidence] = React.useState(() => createStore<DomainDnsEvidence>(() => NO_DNS_EVIDENCE));
  const toggleComparison = model.actions.toggleExpanded;
  const useComparisonOpen = model.useExpanded;
  const context = React.useMemo<DomainRowContext>(() => ({
    accountId: props.accountId, serverId: props.serverId, disabled: props.disabled, ownMachineId: props.ownMachineId ?? null,
    machineName: props.machineName ?? null, actions: props.actions ?? null, notFound, dnsEvidence, toggleComparison, useComparisonOpen,
  }), [dnsEvidence, notFound, props.accountId, props.actions, props.disabled, props.machineName, props.ownMachineId, props.serverId,
    toggleComparison, useComparisonOpen]);
  // A platform's addresses have no service route or certificate of ours: without a routed address the two columns
  // would stay empty and squeeze the host and its DNS record, so they are drawn only when some address routes here.
  const routed = props.items.some(item => item.content.target.kind !== 'provider');
  const anatomy = React.useMemo<CollectionAnatomy<Item | BuiltInAddressRow>>(() => ({
    glyph: () => <Icon name="globe" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
    // The host is an identifier (lab envDom): one mono line ending in an ellipsis; the label keeps it whole. An address
    // the provider has yet to assign is a sentence, not a host, so it keeps the body face.
    title: (item) => isBuiltInAddress(item) ? item.hostname : item.content.hostname ?? t('projects.deployments.providerDomainPending'),
    titleIdentifier: (item) => isBuiltInAddress(item) || item.content.hostname !== null,
    byline: (item, layout) => isBuiltInAddress(item) ? <BuiltInAddressByline columns={layout?.fieldColumns === true} />
      : domainBylineShown(item, context, layout?.fieldColumns === true)
        ? <DomainByline item={item} context={context} columns={layout?.fieldColumns === true} environment={environmentTitle?.(item) ?? null} />
        : null,
    // The recovery an address needs stands beside it, not only in ⋯ (DEPLOY-REACCEPT-1113): it ends the byline.
    titleControls: (item) => isBuiltInAddress(item) || (item as DomainRowWithControls).domainRowControls === false ? null
      : <DomainRowControls item={item} context={context} />,
    // What the name answers against what Happier expects opens beneath the row, the row's whole width (lab Q9a): three
    // columns on a wide page, stacked on a phone, never squeezed into the controls beside the host.
    peek: (item) => isBuiltInAddress(item) || !domainRowFacts(item, context).comparisonShown ? null
      : <DomainRowComparison item={item} context={context} />,
    // A phone folds the columns: the host keeps line 1 beside only its ⋯, and the state leads line 2, which wraps
    // whole so a record to copy is never cut (Phones recompose).
    titleMeta: (item) => isBuiltInAddress(item) ? <BuiltInAddressMenuSlot context={context} /> : <DomainRowMenu item={item} context={context} />,
    titleMetaAlign: 'row',
    // The facts keep tight columns so the host keeps most of the row (lab envDom: Domain about 45%).
    fields: [
      ...(routed ? [{ key: 'reaches', title: t('projects.deployments.editors.domainColumnReaches'), minWidth: 104, priority: 3,
        listColumn: true, render: (item: Item | BuiltInAddressRow) => isBuiltInAddress(item) ? null : <DomainReaches item={item} /> }] : []),
      ...(environmentTitle ? [{ key: 'environment', title: t('projects.deployments.editors.domainColumnEnvironment'), minWidth: 112,
        priority: 1, listColumn: true, render: (item: Item | BuiltInAddressRow) => isBuiltInAddress(item) ? null
          : <EnvironmentNameCell title={environmentTitle(item)} /> }] : []),
      ...(routed ? [{ key: 'certificate', title: t('projects.deployments.editors.domainColumnCertificate'), minWidth: 120, priority: 2,
        listColumn: true, render: (item: Item | BuiltInAddressRow) => isBuiltInAddress(item) ? null : <DomainCertificate item={item} /> }] : []),
      // The row ends in what its readiness offers and its ⋯; where it stands is its second line, which wraps whole
      // instead of a column that cut it ("Needs a loo…", BAG Q9).
      { key: 'actions', title: '', minWidth: 152, priority: 4, listColumn: true,
        align: 'end', control: true, render: (item) => isBuiltInAddress(item) ? <BuiltInAddressEnd row={item} context={context} />
          : <DomainRowEnd item={item} context={context} /> },
    ],
    accessibilityLabel: (item) => isBuiltInAddress(item) ? `${item.hostname}, ${t('projects.deployments.editors.domainBuiltIn')}`
      : [item.content.hostname ?? t('projects.deployments.providerDomainPending'), domainRoute(item.content)].filter(Boolean).join(', '),
    testID: (item) => isBuiltInAddress(item) ? `project-deployments.environment.domains.builtIn.${item.hostname}`
      : `project-deployments.environment.domains.${item.domain.id}`,
    columnTitles: {
      title: t('projects.deployments.editors.domainColumnDomain'),
    },
  }), [context, environmentTitle, routed, theme.colors.text.secondary]);
  return (
    // The Services page's one list shell (Apps, Databases, Checks, Watched): the same bands, column bar and phone rows.
    <DomainRowContextScope.Provider value={context}>
      <ServicesPageList<Item | BuiltInAddressRow> testID={props.testID} model={model} anatomy={anatomy}
        accessibilityLabel={t('projects.deployments.tabDomains')} useRowItem={useDomainRowItem} />
    </DomainRowContextScope.Provider>
  );
}

/**
 * One exact cold read per presented address still awaiting an observation, then the pushed operation store.
 * Only a typed not_found is kept here: it is what makes an unresolved removal retryable.
 */
function useDomainOperationReads(items: readonly DomainItem[], accountId: string, demand: DeploymentReadDemandV1) {
  const presented = isDeploymentReadDemandActiveV1(demand);
  const addresses = JSON.stringify(items.flatMap(item => {
    if (hasSettledDeploymentDomainObservationV1(item.domain)) return [];
    const address = item.domain.operationAddress;
    return address ? [[resolveServerProfileScopeIdForIdentifier(address.serverId), address.machineId, address.operationId]] : [];
  }));
  const [notFound, setNotFound] = React.useState(NO_NOT_FOUND);
  React.useEffect(() => {
    if (!presented) return;
    const abort = new AbortController();
    const settle = (readKey: string, result: ActionOperationGetV1Response | null) => setNotFound(current => {
      if (result ? current.get(readKey) === result : !current.has(readKey)) return current;
      const next = new Map(current);
      if (result) next.set(readKey, result);
      else next.delete(readKey);
      return next;
    });
    const operationsByKey = actionOperationStore.getSnapshot().operationsByKey;
    for (const [serverId, machineId, operationId] of JSON.parse(addresses) as [string, string, string][]) {
      const readKey = domainReadKey(serverId, accountId, machineId, operationId);
      const cached = operationsByKey.get(actionOperationAddressKey({ serverId, operationId }));
      if (cached && cached.snapshotComplete === true && isActionOperationTerminal(cached.snapshot.state)
        && cached.snapshot.scope.accountId === accountId && cached.snapshot.scope.machineId === machineId) {
        settle(readKey, null);
        continue;
      }
      void getActionOperation({ serverId, accountId, machineId, operationId, requireCurrentDomainFacts: true, signal: abort.signal })
        .then(result => {
          if (abort.signal.aborted) return;
          if (result.kind === 'not_found') {
            settle(readKey, result);
            return;
          }
          settle(readKey, null);
          if (result.operation.operationId !== operationId
            || result.operation.scope.accountId !== accountId || result.operation.scope.machineId !== machineId) return;
          actionOperationStore.mergeSnapshots({ serverId, snapshots: [result.operation], snapshotComplete: true });
        }, () => {
          // An unavailable read cannot turn an unresolved native removal into a retryable failure.
        });
    }
    return () => abort.abort();
  }, [accountId, addresses, presented]);
  return notFound;
}

function domainReadKey(serverId: string, accountId: string, machineId: string, operationId: string) {
  return JSON.stringify([serverId, accountId, machineId, operationId]);
}

type DomainRowFacts = ReturnType<typeof readDomainRowFacts>;

/** The row's exact operation record from the pushed store (none for a row without an operation address). */
function useDomainRowOperation(item: DomainRowItem | null) {
  const address = item?.domain.operationAddress ?? null;
  const serverId = address ? resolveServerProfileScopeIdForIdentifier(address.serverId) : null;
  return useActionOperation(address ? { serverId, operationId: address.operationId } : null);
}

function readDomainRowFacts(item: DomainRowItem, context: DomainRowContext, record: ReturnType<typeof useActionOperation>,
  evidence: DomainDnsEvidence[string] | undefined) {
  const address = item.domain.operationAddress ?? null;
  const serverId = address ? resolveServerProfileScopeIdForIdentifier(address.serverId) : null;
  const missingRead = address && serverId !== null
    ? context.notFound.get(domainReadKey(serverId, context.accountId, address.machineId, address.operationId)) ?? null : null;
  const observation = !address ? null : missingRead ?? (record ? { kind: 'found' as const, operation: record.snapshot } : null);
  const facts = projectDeploymentDomainFactsV1(item.domain, context.accountId, observation);
  const missing = context.actions?.missingCredentials?.(item) ?? NO_ROLES;
  // The last check's answer stands for the revision it checked; a changed address waits for its own check.
  const comparison = evidence?.revision === item.domain.revision ? evidence.comparison : undefined;
  const mismatch = projectDeploymentDomainDnsReadinessV1(item.domain.dnsHealth).reason === 'dns_mismatch';
  // One state per row, from the Domain attention owner the live address reads too.
  return { ...facts, missing, attention: deploymentDomainAttention(item, facts.state, item.attached, missing),
    comparison, mismatch, comparisonShown: mismatch || comparison?.expectedIpv4 === null };
}

/** Reads the row's hoisted facts from `useDomainRowItem` (1N subscriptions instead of 5N). */
function domainRowFacts(item: DomainRowItem, context: DomainRowContext): DomainRowFacts {
  return (item as DomainRowWithControls).domainRowFacts
    ?? readDomainRowFacts(item, context, null, context.dnsEvidence.getState()[item.domain.id]);
}

/**
 * Whether a row has controls to draw beside its host (DomainRowControls' one predicate): titleControls asks it at the
 * row boundary, so a row with none passes no controls slot and stays one line, unruled (PRIMITIVES-DESIGN ruling
 * 2026-11-19 03:14Z: no Collection change, the facts go through `useRowItem`).
 */
function domainRowControlsShown(item: DomainRowItem, facts: DomainRowFacts, context: DomainRowContext): boolean {
  const { attention, state, failure } = facts;
  if (failure || attention?.variant === 'danger') return true;
  const observation = item.content.providerObservation;
  const addRecords = Boolean(context.actions?.addDnsRecords) && state !== 'removing' && observation?.state === 'pending'
    && observation.dns.length > 0;
  return addRecords || Boolean(observation?.failureCause) || facts.comparisonShown;
}

/** The list's row context, for the module-level row hook. */
const DomainRowContextScope = React.createContext<DomainRowContext | null>(null);
type DomainRowWithControls = Readonly<{ domainRowControls?: boolean; domainRowFacts?: DomainRowFacts }>;

/** Collection `useRowItem`: the row's facts at its boundary, carried as its facts and whether its controls slot has anything. */
function useDomainRowItem<Row extends DomainRowItem | BuiltInAddressRow>(row: Row): Row {
  const context = React.useContext(DomainRowContextScope);
  const candidate: DomainRowItem | BuiltInAddressRow = row;
  const domain = context && !isBuiltInAddress(candidate) ? candidate : null;
  const record = useDomainRowOperation(domain);
  const evidence = useStore(context?.dnsEvidence ?? NO_DNS_EVIDENCE_STORE, (all) => domain ? all[domain.domain.id] : undefined);
  const facts = React.useMemo(
    () => (domain && context ? readDomainRowFacts(domain, context, record, evidence) : undefined),
    [context, domain, evidence, record],
  );
  const shown = domain && context && facts ? domainRowControlsShown(domain, facts, context) : false;
  return React.useMemo(
    () => (domain ? { ...row, domainRowControls: shown, domainRowFacts: facts } : row),
    [domain, facts, row, shown],
  );
}

/** A built-in address says what it is; the platform keeps it, so there is nothing to check, change or remove. */
function BuiltInAddressByline(props: Readonly<{ columns: boolean }>) {
  const { theme } = useUnistyles();
  const builtIn = t('projects.deployments.editors.domainBuiltIn');
  return <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.secondary }}>
    {props.columns ? builtIn : <>
      <StatusWord variant="neutral" label={t('projects.deployments.editors.domainServing')} />{` · ${builtIn}`}</>}
  </Text>;
}

/** No ⋯ on a built-in address, but its place is kept so every row's end lines up. */
function BuiltInAddressMenuSlot(props: Readonly<{ context: DomainRowContext }>) {
  return rowMenusShown(props.context) ? <View style={styles.menuSlot} /> : null;
}

/** Serving, quietly, like a settled address of ours; then the row's ⋯ place, so the state column lines up. */
function BuiltInAddressEnd(props: Readonly<{ row: BuiltInAddressRow; context: DomainRowContext }>) {
  return <View style={styles.rowEnd}>
    <Status tone="secondary" label={t('projects.deployments.editors.domainServing')} presentation="inline" indicator={false}
      testID={`project-deployments.environment.domains.builtIn.${props.row.hostname}.state`} />
    <BuiltInAddressMenuSlot context={props.context} />
  </View>;
}

/** Whether the list's rows carry a ⋯: a row without one keeps its place so every state ends on one edge. */
function rowMenusShown(context: DomainRowContext): boolean {
  return Boolean(context.actions) && !context.disabled;
}

/**
 * The row's end follows its readiness (lab siaR3 Q9): Check again while it needs a look, Copy and Open once it
 * serves (the live address's own actions), then its ⋯. A phone keeps only the ⋯, which carries Check again.
 */
function DomainRowEnd(props: Readonly<{ item: DomainRowItem; context: DomainRowContext }>) {
  const { item, context } = props;
  const { attention, state } = domainRowFacts(item, context);
  const id = `project-deployments.environment.domains.${item.domain.id}`;
  const hostname = item.content.hostname;
  const serving = !attention && state === 'active' && hostname;
  const checkAgain = readDomainCheckAgain(item, context);
  const showCheckAgain = !serving && attention && attention.checkAgain !== false && checkAgain && state !== 'removing';
  return <View style={styles.rowEnd}>
    {serving ? <DeploymentLiveAddressActions url={`https://${hostname}`} serverId={context.serverId} accountId={context.accountId}
      testIDPrefix={`${id}.address`} openEmphasis="secondary" />
      : showCheckAgain ? <RoundButton testID={`${id}.checkAgain`} size="small" display="secondary" title={t('projects.deployments.domainCheckAgain')}
        disabled={context.disabled} onPress={checkAgain} /> : null}
    <DomainRowMenu item={item} context={context} />
  </View>;
}

type DomainReadinessMark = Readonly<{ key: 'dns' | 'route' | 'https'; label: string; status: WorkStatusPresentation }>;

/**
 * DNS, route and HTTPS as three marks (lab siaR3 Q9) for an address of ours that does not serve yet or needs a look;
 * null for one that serves, a provider's own address, a temporary address (its provider owns the name) and one being
 * removed, which say where they stand in a word. Each mark reads its own owner's fact: the DNS readiness, the Domain's
 * route lifecycle, the outside certificate check.
 */
function domainReadinessMarks(item: DomainRowItem, facts: DomainRowFacts): readonly DomainReadinessMark[] | null {
  const { content } = item;
  if (!item.attached || content.target.kind === 'provider' || content.target.kind === 'telemetry' || !content.hostname
    || content.temporaryProviderObservation || readDeploymentDomainTemporaryMachineIdV1(content)) return null;
  const { state, attention } = facts;
  if (state !== 'pending' && state !== 'applying' && state !== 'active' && state !== 'warning' && state !== 'failed') return null;
  if (state === 'active' && !attention) return null;
  const dns = projectDeploymentDomainDnsReadinessV1(item.domain.dnsHealth).state;
  const dnsStep = dns === 'ready' ? 'succeeded' : dns === 'missing' || dns === 'not_this_machine' ? 'outcome_unknown' : 'pending';
  const routeStep = state === 'active' || state === 'warning' ? 'succeeded' : state === 'failed' ? 'failed'
    : state === 'applying' ? 'running' : 'pending';
  const certificate = item.health?.certificate.state;
  const httpsStep = certificate === 'valid' ? 'succeeded' : certificate === 'expiresSoon' ? 'outcome_unknown'
    : certificate === 'invalid' || certificate === 'expired' ? 'failed'
    : dnsStep === 'succeeded' && routeStep === 'succeeded' ? 'running' : 'pending';
  // The deploy step strip's glyph grammar (check, spinner, waiting, failed); a step that needs the person is a warning,
  // never the needs-you shape's conversation mark, since there is nothing to answer, only something to fix.
  const mark = (key: DomainReadinessMark['key'], label: string, step: 'succeeded' | 'outcome_unknown' | 'failed' | 'running' | 'pending') => {
    const status = resolveWorkStatusTone({ kind: 'deployment', facts: { state: step, word: label } });
    return { key, label, status: step === 'outcome_unknown' ? { ...status, glyph: 'warning' as const } : status };
  };
  return [mark('dns', 'DNS', dnsStep), mark('route', t('projects.deployments.editors.domainReadinessRoute'), routeStep),
    mark('https', 'HTTPS', httpsStep)];
}

function DomainReadinessMarks(props: Readonly<{ id: string; marks: readonly DomainReadinessMark[] }>) {
  const { theme } = useUnistyles();
  return <View style={styles.marks}>
    {props.marks.map(mark => <View key={mark.key} style={styles.mark} testID={`${props.id}.readiness.${mark.key}`}>
      <WorkStatusGlyph status={mark.status} testIDSuffix={`${props.id}.readiness.${mark.key}`} />
      <Text variant="meta" style={{ color: mark.status.tone === 'attention' ? theme.colors.state.attention.textForeground
        : mark.status.tone === 'danger' ? theme.colors.state.danger.foreground : mark.status.bucket === 'working'
          ? theme.colors.text.primary : theme.colors.text.secondary }}>{mark.label}</Text>
    </View>)}
  </View>;
}

/** Reaches: the service and port it routes to, with its path beneath when it is not every path. */
function DomainReaches(props: Readonly<{ item: DomainItem }>) {
  const { theme } = useUnistyles();
  const { target } = props.item.content;
  if (target.kind === 'provider' || target.kind === 'telemetry') return null;
  // A redirect reaches no service: the row's own line names where it leads.
  if (target.redirectTo) return null;
  const path = target.path && target.path !== '/' ? `\n${target.path}` : '';
  return <Text variant="meta" numberOfLines={path ? 2 : 1} style={[Typography.mono(), { color: theme.colors.text.secondary }]}>
    {`${target.service}:${target.containerPort}${path}`}</Text>;
}

/** An Environment's name in a list column (Domains, Databases): a quiet name, never an identifier's mono. */
export function EnvironmentNameCell(props: Readonly<{ title: string }>) {
  const { theme } = useUnistyles();
  return <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.secondary }}>{props.title}</Text>;
}

/** Certificate: whose it is, and when it expires once the outside check has read it. */
function DomainCertificate(props: Readonly<{ item: DomainItem }>) {
  const { theme } = useUnistyles();
  const { content, health } = props.item;
  if (content.target.kind === 'provider' || readDeploymentDomainTemporaryMachineIdV1(content)) return null;
  const kind = content.tls?.kind === 'custom'
    ? t('projects.deployments.domainTagOwnCertificate') : t('projects.deployments.editors.certificateAutomatic');
  const certificate = health?.certificate;
  const expires = certificate?.expiresAt && (certificate.state === 'valid' || certificate.state === 'expiresSoon')
    ? t('projects.deployments.editors.domainCertificateExpires', {
      date: formatWithCachedDateTimeFormatter(certificate.expiresAt, undefined, CERT_EXPIRY_DATE_OPTIONS),
    }) : null;
  return <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.secondary }}>
    {expires ? `${kind} · ${expires}` : kind}
  </Text>;
}

/** What sets an address apart on its second line (the record to add, a wrong answer, a redirect, a password), or null. */
function domainBylineLead(item: DomainItem, context: DomainRowContext): Readonly<{ records: readonly string[]; lead: string | null }> {
  const { content } = item;
  const temporary = content.temporaryProviderObservation;
  if (temporary) {
    const audience = temporaryAddressAudienceLabel(temporary);
    const stopped = temporary.stoppedReason === 'origin_stopped' ? t('projects.deployments.domainTemporaryOriginStopped')
      : temporary.stoppedReason === 'address_taken' ? t('projects.deployments.domainTemporaryAddressTaken')
      : temporary.stoppedReason ? temporaryAddressStoppedSubtitle(temporary.stoppedReason) : null;
    return { records: [], lead: stopped ? `${audience} · ${stopped}` : audience };
  }
  const dns = projectDeploymentDomainDnsReadinessV1(item.domain.dnsHealth);
  const records = content.providerObservation?.dns.map(record =>
    t('projects.deployments.editors.domainAddRecord', { type: record.type, name: record.name, value: record.value })) ?? [];
  const lead = records.length > 0 ? records.join(' · ')
    : dns.state === 'missing' && context.machineName ? t('projects.deployments.domainDnsMissingBody', { machine: context.machineName })
    : dns.state === 'not_this_machine' && dns.reason !== 'dns_mismatch' && context.machineName
      ? t('projects.deployments.domainDnsElsewhereBody', { machine: context.machineName })
    // A wrong answer says what came back (lab svcDom "answers 502"): the Domain health owner's observed status.
    : item.health?.needsYou?.cause === 'http' && item.health.needsYou.httpStatus !== undefined
      ? t('projects.deployments.editors.domainAnswers', { status: item.health.needsYou.httpStatus })
    : content.target.kind !== 'provider' && content.target.redirectTo ? t('projects.deployments.domainRedirect', { target: content.target.redirectTo })
    : content.basicAuth ? t('projects.deployments.domainTagBasicAuth')
    : content.addressKind ? t('projects.deployments.editors.domainGeneratedPublic')
    : null;
  return { records, lead };
}

/**
 * Whether the row has a second line at all, decided before it renders: a row with none is one line, so the list draws
 * no rule under it (the one list-row rule, R2-D9).
 */
function domainBylineShown(item: DomainItem, context: DomainRowContext, columns: boolean): boolean {
  // A phone always has one: the Environment, else the route its missing Reaches column would say.
  if (!columns) return true;
  // Where the address stands is its second line on every width (no State column cuts it).
  const { attention, state } = domainRowFacts(item as DomainRowItem, context);
  return attention !== null || state === 'active' || domainBylineLead(item, context).lead !== null
    || domainRouteMachineIds(item.domain.routedReplicas?.replicas, context.ownMachineId).length > 0;
}

/**
 * The row's second line: the record to add while DNS is missing, or what sets the address apart (a redirect, a
 * password), then the Machines it leads to. A phone has no Reaches column, so a row with nothing else says its route.
 */
function DomainByline(props: Readonly<{ item: DomainRowItem; context: DomainRowContext; columns: boolean; environment: string | null }>) {
  const { theme } = useUnistyles();
  const { item, context } = props;
  // Where the address stands leads the line on every width, in the one wrapping run (DomainStateLine's anatomy):
  // DNS, route and HTTPS as marks while an address of ours is not reachable yet, else its state word.
  const facts = domainRowFacts(item, context);
  const { attention, state } = facts;
  const marks = domainReadinessMarks(item, facts);
  const stateWord = marks ? null : attention ? { variant: attention.variant, label: attention.label }
    : state === 'active' ? { variant: 'neutral' as const, label: t('projects.deployments.editors.domainServing') } : null;
  const { content } = item;
  // Where the address leads, by Machine name, unless it is only the Machine the page already names; raw ids stay out.
  const routedMachineIds = React.useMemo(() => domainRouteMachineIds(item.domain.routedReplicas?.replicas, context.ownMachineId),
    [item.domain.routedReplicas, context.ownMachineId]);
  const routedNames = useMachineDisplayNamesById(routedMachineIds);
  const routedOn = routedMachineIds.length > 0 ? t('projects.deployments.domainRoutedOn', {
    machines: [...new Set(routedMachineIds.map(machineId => routedNames[machineId] ?? t('projects.deployments.aMachine')))].join(', '),
  }) : null;
  const { records, lead } = domainBylineLead(item, context);
  // A phone has no Environment column: the line names it first.
  const parts = [props.columns ? null : props.environment, lead, routedOn].filter(Boolean);
  const line = parts.length > 0 ? parts.join(' · ') : props.columns ? null : domainRoute(content);
  if (!line && !stateWord && !marks) return null;
  const id = `project-deployments.environment.domains.${item.domain.id}`;
  // The marks say which step stands; the line beside them says only what the person can do about it (the comparison
  // toggle names a mismatch, so the line never repeats it).
  if (marks) return <View style={styles.marksLine} testID={`${id}.line`}>
    <DomainReadinessMarks id={id} marks={marks} />
    {line ? <Text variant="meta" numberOfLines={records.length > 0 ? undefined : 2} selectable={records.length > 0}
      style={[styles.marksText, { color: theme.colors.text.secondary }]}>{line}</Text> : null}
  </View>;
  // A record to add is copied character by character: it wraps whole instead of ending in an ellipsis.
  return <Text variant="meta" {...(records.length > 0 ? {} : { numberOfLines: 2 })} selectable={records.length > 0}
    style={{ color: theme.colors.text.secondary }}
    testID={`project-deployments.environment.domains.${item.domain.id}.line`}>
    {stateWord ? <>
      <StatusWord variant={stateWord.variant} label={stateWord.label}
        testID={`project-deployments.environment.domains.${item.domain.id}.state`} />
      {line ? ` · ${line}` : null}
    </> : line}
  </Text>;
}

/** A failed address's investigation and recovery beside it, a failed change's details, and the DNS comparison toggle. */
function DomainRowControls(props: Readonly<{ item: DomainRowItem; context: DomainRowContext }>) {
  const { item, context } = props;
  const facts = domainRowFacts(item, context);
  const { attention, state, failure } = facts;
  const id = `project-deployments.environment.domains.${item.domain.id}`;
  const verify = context.actions?.verify;
  const { comparison, mismatch, comparisonShown } = facts;
  const verifyWithEvidence = () => verifyDomainWithEvidence(item, context);
  const disclosure = useCoreDisclosureToggleBinding();
  const rowKey = keyOf(item);
  const comparisonOpen = context.useComparisonOpen(rowKey);
  const failureDetails: unknown = failure?.details;
  const recovery = DeploymentDomainCloudflareRecoveryV1Schema.safeParse(isRecord(failureDetails) ? failureDetails.recovery : undefined);
  const adopt = context.actions?.adopt;
  const adoptTunnel = adopt && recovery.success && state !== 'removing' ? (
    <RoundButton testID={`${id}.adopt`} size="small" display="secondary" title={t('projects.deployments.domainAdoptTunnel')}
      disabled={context.disabled} onPress={() => adopt(item, recovery.data)} />
  ) : null;
  // Only a failed address carries the investigation beside it (lab svcDom: a row says its state; G5); the
  // investigation keeps its own outcome and placement line, so it stays in the row rather than a menu.
  const investigate = attention?.variant === 'danger' ? (
    <FailureInvestigationActions subject={{ kind: 'domain', serverId: context.serverId,
      environmentId: item.domain.environmentId, domainId: item.domain.id }} serverId={context.serverId}
      controllerMachineId={item.domain.operationAddress?.machineId} compact emphasis="secondary" testID={`${id}.investigate`} />
  ) : null;
  // Records a provider still waits for can be written at the domain's DNS host, beside where the row lists them.
  const addDnsRecords = context.actions?.addDnsRecords;
  const observation = item.content.providerObservation;
  const addRecords = addDnsRecords && state !== 'removing' && observation?.state === 'pending' && observation.dns.length > 0 ? (
    <RoundButton testID={`${id}.dnsProvider`} size="small" display="secondary"
      title={t('projects.deployments.editors.domainDnsAction')} disabled={context.disabled}
      onPress={() => addDnsRecords(item)} />
  ) : null;
  // Why the provider could not set the address up, through the one failure-details presenter.
  const providerCause = observation?.failureCause;
  const providerDetails = providerCause ? presentActionFailureTechnicalDetails({ error: providerCause.errorCode ?? providerCause.phase,
    errorCode: providerCause.errorCode ?? providerCause.phase, failureCause: providerCause }, 'deployment') : null;
  if (!domainRowControlsShown(item, facts, context)) return null;
  const actions = adoptTunnel || addRecords || investigate ? <View style={styles.controls}>
    {adoptTunnel}
    {addRecords}
    {/* The investigation can say why it has no actions in a sentence: it takes its own line and wraps there, never
        running over the columns beside the host. */}
    {investigate ? <View style={styles.investigateLine}>{investigate}</View> : null}
  </View> : null;
  // The comparison itself opens beneath the row (`DomainRowComparison`); opening it before any check runs the check once.
  const comparisonToggle = comparisonShown ? (
    <HappierDisclosureToggle testID="deployment-domain-dns-comparison" label={domainDnsComparisonTitle(mismatch)}
      open={comparisonOpen} caret={disclosure.renderCaret(comparisonOpen)} renderLabel={disclosure.renderLabel}
      focusColor={disclosure.focusColor} onPress={() => {
        if (!comparisonOpen && !comparison && verify) void verifyWithEvidence();
        context.toggleComparison(rowKey);
      }} />
  ) : null;
  // Details open beneath the row's actions, never beside them: an open disclosure is a block, not a control.
  return <View style={styles.controlStack}>
    {actions}
    <ItemGroupRowPositionBoundary>
      {failure ? <ApprovalTechnicalDetails lines={presentActionFailureTechnicalDetails(failure)} /> : null}
      {providerDetails ? <ApprovalTechnicalDetails lines={providerDetails} /> : null}
      {comparisonToggle}
    </ItemGroupRowPositionBoundary>
  </View>;
}

/** A serving Domain re-runs its saved observation. Setup and the comparison can re-check DNS. */
function readDomainCheckAgain(item: DomainRowItem, context: DomainRowContext) {
  const { actions } = context;
  if (!actions) return null;
  if (item.attached && item.content.hostname && (item.domain.state === 'active' || item.domain.state === 'warning')) {
    const { checkAgain } = actions;
    return checkAgain ? () => { if (!context.disabled) checkAgain(item); } : null;
  }
  return actions.verify ? () => { void verifyDomainWithEvidence(item, context); } : null;
}

/** The explicit DNS check keeps its answer for the row and its comparison. */
async function verifyDomainWithEvidence(item: DomainRowItem, context: DomainRowContext) {
  const verify = context.actions?.verify;
  if (!verify || context.disabled) return;
  const evidence = await verify(item) || undefined;
  const id = item.domain.id;
  context.dnsEvidence.setState((all) => {
    if (all[id] === evidence) return all;
    if (evidence) return { ...all, [id]: evidence };
    const { [id]: _dropped, ...rest } = all;
    return rest;
  }, true);
}

/** The row's comparison, beneath it: what Happier expects, what the name answers, and the next step. */
function DomainRowComparison(props: Readonly<{ item: DomainRowItem; context: DomainRowContext }>) {
  const { comparison, mismatch } = domainRowFacts(props.item, props.context);
  return <View style={styles.comparison}>
    <DomainDnsComparisonFacts mismatch={mismatch} {...(comparison ? { comparison } : {})}
      generated={props.item.content.addressKind === 'generatedCaddy'} />
  </View>;
}

/** A row's `⋯`: a missing credential first, then Check again and Add check, then Remove. */
function DomainRowMenu(props: Readonly<{ item: DomainRowItem; context: DomainRowContext }>) {
  const { theme } = useUnistyles();
  const { item, context } = props;
  const { actions } = context;
  const { retryRemoval, missing } = domainRowFacts(item, context);
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<View>(null);
  const id = `project-deployments.environment.domains.${item.domain.id}.menu`;
  const removing = item.domain.state === 'removing';
  const temporary = !!readDeploymentDomainTemporaryMachineIdV1(item.content);
  const chooseCredential = actions?.chooseCredential;
  const remove = actions?.remove;
  const configureChecks = temporary ? undefined : actions?.configureChecks;
  const checkAgain = readDomainCheckAgain(item, context);
  const canCheckAgain = checkAgain !== null;
  const items = React.useMemo(
    (): readonly DropdownMenuItem[] => [
      // What the address still needs leads its menu, as the row's state says.
      ...(!removing && chooseCredential ? missing.map(role => ({
        id: `credential:${role}`, category: 'credential', testID: `${id}.credential.${role}`, title: credentialChoiceTitle(role),
        icon: <Icon name="key" size={16} color={theme.colors.text.secondary} />,
      })) : []),
      ...(!removing && canCheckAgain ? [{
        id: 'verify', category: 'check', testID: `${id}.verify`, title: t('projects.deployments.domainCheckAgain'),
        icon: <Icon name="arrow-clockwise" size={16} color={theme.colors.text.secondary} />,
      }] : []),
      ...(!removing && configureChecks ? [{
        id: 'configure-checks', category: 'check', testID: `${id}.configure-checks`,
        title: t('projects.deployments.settingsSections.addCheck'),
        icon: <Icon name="pulse" size={16} color={theme.colors.text.secondary} />,
      }] : []),
      ...(remove ? [{
        id: 'remove', category: 'operations', testID: `${id}.remove`, title: t('projects.deployments.domainRemove'), destructive: true,
        icon: <Icon name="x" size={16} color={theme.colors.text.secondary} />,
      }] : []),
    ],
    [canCheckAgain, chooseCredential, configureChecks, id, missing, remove, removing, theme.colors.text.secondary],
  );
  if (!actions || (!item.content.hostname && !temporary) || !rowMenusShown(context)) return null;
  if (items.length === 0 || (removing && !retryRemoval)) return <View style={styles.menuSlot} />;
  const address = item.content.hostname ?? t('projects.deployments.providerDomainPending');
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      items={items}
      matchTriggerWidth={false}
      placement="bottom"
      popoverAccessibilityLabel={address}
      separateCategories
      onSelect={(itemId) => {
        if (itemId.startsWith('credential:')) {
          const role = missing.find(entry => `credential:${entry}` === itemId);
          if (role) chooseCredential?.(item, role);
        } else if (itemId === 'verify') checkAgain?.();
        else if (itemId === 'configure-checks') configureChecks?.(item, anchorRef);
        else if (itemId === 'remove') void remove?.(item, address);
      }}
      trigger={({ toggle }) => (
        <View ref={anchorRef}><IconButton testID={id} iconName="dots-three" variant="plain"
          accessibilityLabel={t('common.more')} onPress={toggle} /></View>
      )}
    />
  );
}

/** "Needs a look · admin : 8080 · all paths": the state word and the route wrap as one run in the row's subtitle role. */
export function DomainStateLine(
  props: Readonly<{
    state: Readonly<{ variant: StatusPillVariant; label: string }>;
    route: string | null;
  }>,
) {
  const subtitleStyle = useItemSubtitleTextStyle();
  return (
    <Text style={subtitleStyle}>
      <StatusWord variant={props.state.variant} label={props.state.label} />
      {props.route ? ` · ${props.route}` : null}
    </Text>
  );
}

/** The Machines a route names: none when its replicas run only on the Machine the page already names. */
export function domainRouteMachineIds(
  replicas: ReadonlyArray<Readonly<{ machineId: string }>> | undefined,
  ownMachineId: string | null,
): readonly string[] {
  const ids = [...new Set(replicas?.map(replica => replica.machineId) ?? [])];
  return ids.length === 1 && ids[0] === ownMachineId ? [] : ids;
}

/** Where the address leads: a redirect, or the service and port (and path, when it is not every path). */
function domainRoute(content: DomainItem['content']): string | null {
  const { target } = content;
  if (target.kind === 'provider' || target.kind === 'telemetry') return null;
  if (target.redirectTo)
    return t('projects.deployments.domainRedirect', {
      target: target.redirectTo,
    });
  return t('projects.deployments.domainRoute', {
    service: target.service,
    port: target.containerPort,
    path: target.path ?? t('projects.deployments.domainAllPaths'),
  });
}

function credentialChoiceTitle(role: DomainCredentialRole): string {
  switch (role) {
    case 'basicAuth': return t('projects.deployments.editors.choosePassword');
    case 'certificateChain': return t('projects.deployments.editors.chooseCertificate');
    case 'privateKey': return t('projects.deployments.editors.chooseKey');
  }
}

const styles = StyleSheet.create((theme) => ({
  // Never wider than its column: a long state ("Needs a look · DNS points elsewhere") truncates instead of running
  // left over the Certificate beside it.
  rowEnd: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minWidth: 0, maxWidth: '100%' },
  menuSlot: { width: HAPPIER_ICON_BUTTON_SIZE },
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
  investigateLine: { flexBasis: '100%', minWidth: 0 },
  controlStack: { gap: theme.space.s4, minWidth: 0, maxWidth: '100%' },
  comparison: { paddingTop: theme.space.s4 },
  // It shrinks within the row's line beside the comparison toggle, so a phone wraps it instead of running under the ⋯.
  marksLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s2,
    minWidth: 0, flexShrink: 1 },
  marks: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  marksText: { flexShrink: 1, minWidth: 0 },
}));
