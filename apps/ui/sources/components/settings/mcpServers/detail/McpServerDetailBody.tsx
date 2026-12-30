import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { CapabilityBlockingBanner } from '@/components/capabilities/detail/CapabilityBlockingBanner';
import {
  CapabilityMachineTruth,
  type CapabilityMachineTruthRow,
} from '@/components/capabilities/detail/CapabilityMachineTruth';
import {
  pickMostBlockingCapabilityStatus,
  type CapabilityStatus,
} from '@/components/capabilities/status/capabilityStatusPresentation';
import { WhereItsOnControl } from '@/components/capabilities/where/WhereItsOnControl';
import { formatWhereItsOnSentence, sayWhereItsOn } from '@/components/capabilities/where/whereItsOnPresentation';
import { useWhereItsOnNames } from '@/components/capabilities/where/useWhereItsOnNames';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import {
  ExpandableItem,
} from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import {
  useReachMachines,
  useReachProjection,
} from '@/sync/domains/capabilities/reach/useReachProjection';
import { useReachRules } from '@/sync/domains/capabilities/reach/useReachRules';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  mcpServerMachineStatuses,
  mcpServerTestForCurrentSignIn,
  mcpServerStatus,
  type McpSavedSecretAvailability,
  type McpServerMachineFact,
} from '../status/mcpServerStatus';
import { useMcpServerMachineTests } from '../status/useMcpServerMachineTests';
import { McpServerToolsSection } from '../tools/McpServerToolsSection';
import { useMcpServerTools } from '../tools/useMcpServerTools';
import { useMcpServerSignIn } from '../signIn/useMcpServerSignIn';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import type { McpServerRecovery } from './mcpServerRecovery';
import { useMcpServerUpdate } from './useMcpServerUpdate';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { refreshMcpServerCatalog } from '@/sync/engine/settings/mcpServerCatalogEngine';
import { useMcpAgentTakes } from '../add/useMcpAddPlaces';

const MCP_DETAIL_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ hour: 'numeric', minute: '2-digit' });
const MCP_DETAIL_DAY_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ month: 'short', day: 'numeric' });

function formatTime(ms: number): string {
  return formatWithCachedDateTimeFormatter(ms, undefined, MCP_DETAIL_TIME_OPTIONS);
}
function formatDay(ms: number): string {
  return formatWithCachedDateTimeFormatter(ms, undefined, MCP_DETAIL_DAY_OPTIONS);
}

/**
 * The server page between its header and its Configuration (md A order): the one blocking banner, Where
 * it's on, Tools; and after Configuration, the truth on each machine and the Details. Data comes from the
 * `mcp.servers` Actions, P2's reach owners and REACH's presence; nothing here stores per-machine state.
 */
export function useMcpServerDetail(
  server: McpServerCatalogEntryV1,
  catalogRevision: number | 'absent' | null,
  savedSecretCatalog: McpSavedSecretAvailability,
  recovery?: McpServerRecovery,
): {
  reach: ReturnType<typeof useReachRules>;
  folderScopeLabel: string | null;
  projection: ReturnType<typeof useReachProjection>;
  placeMachines: { machineId: string; name: string; online: boolean | null }[];
  projects: ReturnType<typeof useWhereItsOnNames>['projects'];
  agentIds: readonly string[];
  agentTakes: ReturnType<typeof useMcpAgentTakes>;
  names: ReturnType<typeof useWhereItsOnNames>['names'];
  agentCatalogScope: NonNullable<React.ComponentProps<typeof WhereItsOnControl>['agentCatalogScope']>;
  onMachines: readonly (McpServerMachineFact & Readonly<{ lastSeenAt: number | null }>)[];
  tests: ReturnType<typeof useMcpServerMachineTests>;
  tools: ReturnType<typeof useMcpServerTools>;
  snapshot: McpServerCatalogEntryV1['toolsSnapshot'];
  lastSuccessfulTools?: string;
  update: ReturnType<typeof useMcpServerUpdate>;
  execution: ReturnType<typeof useMountedActionExecution>;
  signIn: ReturnType<typeof useMcpServerSignIn>;
  statuses: ReturnType<typeof mcpServerStatus>;
  machineStatuses: ReturnType<typeof mcpServerMachineStatuses>;
  testMachines: () => void;
} {
  const router = useRouter();
  const serverId = server.id;
  const reach = useReachRules('mcp_server', serverId);
  const projection = useReachProjection('mcp_server', serverId);
  const { machines, scope, placeMachines: machineNames, agentIds } = useReachMachines();
  const agentTakes = useMcpAgentTakes(machines);
  const heldTests = useMcpServerMachineTests(serverId, server);
  const updateExecution = useMountedActionExecution(scope);
  const reloadCatalog = React.useCallback(() => scope ? refreshMcpServerCatalog(scope) : Promise.resolve(), [scope]);
  const update = useMcpServerUpdate({ server, catalogRevision, execution: updateExecution,
    scopeKey: JSON.stringify(scope), reload: reloadCatalog });

  const placeMachines = React.useMemo(
    () =>
      machines.map((machine) => ({
        machineId: machine.machineId,
        name: machine.name ?? machine.machineId,
        online: machine.online,
      })),
    [machines],
  );
  const tools = useMcpServerTools(serverId, catalogRevision, agentIds);
  const snapshot = tools.list?.snapshot ?? server.toolsSnapshot;
  const toolMachineId = tools.list?.perAgent.machineId ?? null;
  const catalogServerId = scope?.serverId ?? null;
  const agentCatalogScope = React.useMemo(() => ({ machineId: toolMachineId, serverId: catalogServerId }), [toolMachineId, catalogServerId]);
  const { names, projects } = useWhereItsOnNames({ agentIds, machines: machineNames, ...agentCatalogScope });

  // The machines where it is on (any Agent there takes it), with presence and last-seen.
  const onMachines = React.useMemo((): readonly (McpServerMachineFact &
    Readonly<{ lastSeenAt: number | null }>)[] => {
    const on = new Set(
      projection
        .filter((row) => row.agents.some((agent) => agent.enabled))
        .map((row) => row.machineId),
    );
    return machines
      .filter((machine) => on.has(machine.machineId))
      .map((machine) => ({
        machineId: machine.machineId,
        name: machine.name ?? machine.machineId,
        online: machine.online,
        lastSeenAt: machine.lastSeenAt,
        ...(machine.lastSeenAt
          ? { lastSeen: formatDay(machine.lastSeenAt) }
          : {}),
      }));
  }, [machines, projection]);

  // The machine projection has no session folder, so use the saved scope when it is folder-only.
  const folderScopeLabel = React.useMemo(() => {
    if (reach.status !== 'ready' || onMachines.length > 0) return null;
    const sentence = sayWhereItsOn(reach.rules, names);
    if (sentence.headStatement?.place.t !== 'workspace' ||
        sentence.clauses.some(clause => clause.state === 'on' && clause.place.t !== 'workspace')) return null;
    return formatWhereItsOnSentence(sentence);
  }, [reach.status, reach.rules, names, onMachines.length]);

  const signIn = useMcpServerSignIn(server, placeMachines, { authenticationRequired:
    Object.values(heldTests.results).some(result => result?.ok === false && result.errorCode === 'mcp_sign_in_required'),
  });
  const signInFact = signIn.fact;
  const signedIn = signInFact?.state === 'connected';
  const startSignIn = signIn.start;
  const run = heldTests.run;
  const runTest = React.useCallback((machineIds: readonly string[]) => run(machineIds, signedIn), [run, signedIn]);
  const tests = React.useMemo(() => {
    if (signInFact?.state !== 'connected') return heldTests;
    const results = Object.fromEntries(Object.entries(heldTests.results)
      .map(([machineId, test]) => [machineId, mcpServerTestForCurrentSignIn(test, signInFact)] as const));
    return { ...heldTests, results };
  }, [heldTests, signInFact]);
  const latestSnapshotMachineTest = snapshot && tests.results[snapshot.machineId];
  const lastSuccessfulTools = server.transport !== 'stdio' && snapshot && latestSnapshotMachineTest?.ok === false
    ? formatLastSuccessfulTools(snapshot.tools.length)
    : undefined;
  const { afterAdd } = useLocalSearchParams<{ afterAdd?: string }>();
  const administration = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.mcpServers,
    { enabled: afterAdd === '1' && server.origin?.kind === 'registry', rows: 'selected' });
  const addHandled = React.useRef<string | null>(null);
  React.useEffect(() => {
    const targetKey = JSON.stringify([scope?.serverId, scope?.accountId, serverId]);
    if (afterAdd !== '1' || addHandled.current === targetKey || !server.origin || !updateExecution.ready) return;
    // A found server is tested where it was found: only that machine can offer its events.
    const machineId = server.origin.kind === 'machine' ? server.origin.machineId
      : administration.resolveExecutionTarget({ accountScope: scope })?.machine.id;
    if (!machineId) return;
    addHandled.current = targetKey;
    router.setParams({ afterAdd: undefined });
    // This navigation follows the person's Registry or Found Add. Ordinary opens, edits,
    // Paste, Custom and session selection never request an administrative Test.
    if (server.remote?.auth?.kind === 'oauth') void startSignIn();
    else runTest([machineId]);
  }, [administration, afterAdd, router, runTest, scope, serverId, server.origin, server.remote?.auth?.kind, startSignIn, updateExecution.ready]);
  const fixes = React.useMemo(
    () => ({
      signIn: () => void startSignIn(),
      reconnect: () => void startSignIn(),
      grantAccess: () => void startSignIn({ stepUp: true }),
      addKey: recovery?.addKey,
      howToFix: recovery?.howToFix ?? ((machineId: string) => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId: scope?.serverId }, tab: { id: 'setup', page: 'tools' } }) as never)),
      tryAgain: (machineId: string) => runTest([machineId]),
    }),
    [recovery, router, runTest, scope?.serverId, startSignIn],
  );
  const statusInput = React.useMemo(
    () => ({
      entry: server,
      signIn: signInFact,
      tests: tests.results,
      machines: onMachines,
      savedSecretCatalog,
      fixes,
    }),
    [fixes, onMachines, savedSecretCatalog, server, signInFact, tests.results],
  );
  const statuses = React.useMemo(
    () => mcpServerStatus(statusInput),
    [statusInput],
  );
  const machineStatuses = React.useMemo(
    () => mcpServerMachineStatuses(statusInput),
    [statusInput],
  );
  const testMachines = React.useCallback(
    () => runTest(onMachines.map((machine) => machine.machineId)),
    [onMachines, runTest],
  );

  return {
    reach,
    projection,
    folderScopeLabel,
    placeMachines,
    projects,
    agentIds,
    agentTakes,
    names,
    agentCatalogScope,
    onMachines,
    tests,
    tools,
    snapshot,
    lastSuccessfulTools,
    update,
    execution: updateExecution,
    signIn,
    statuses,
    machineStatuses,
    testMachines,
  };
}

export type McpServerDetail = ReturnType<typeof useMcpServerDetail>;

function bannerCopy(
  status: CapabilityStatus,
  name: string,
  toolCount: number | undefined,
): Readonly<{ title: string; body: string }> | null {
  switch (status.kind) {
    case 'expired':
      return {
        title: t('capabilities.mcp.detail.banner.expiredTitle', { name }),
        body: t('capabilities.mcp.detail.banner.expiredBody', {
          name,
          date: status.detail,
          count: toolCount,
        }),
      };
    case 'signin':
      return {
        title: t('capabilities.mcp.detail.banner.signinTitle', { name }),
        body: t('capabilities.mcp.detail.banner.signinBody'),
      };
    case 'more_access':
      return {
        title: t('capabilities.mcp.detail.banner.moreAccessTitle', { name }),
        body: t('capabilities.mcp.detail.banner.moreAccessBody'),
      };
    case 'revoked':
      return {
        title: t('capabilities.mcp.detail.banner.revokedTitle', { name }),
        body: t('capabilities.mcp.detail.banner.revokedBody'),
      };
    case 'key':
      return {
        title: t('capabilities.mcp.detail.banner.keyTitle', { name }),
        body: t('capabilities.mcp.detail.banner.keyBody'),
      };
    case 'error':
      return {
        title: t('capabilities.mcp.detail.banner.errorTitle', {
          name,
          machine: status.machineName ?? '',
        }),
        body: status.detail ?? t('capabilities.mcp.detail.banner.errorBody'),
      };
    case 'cantrun':
      return {
        title: t('capabilities.mcp.detail.banner.cantrunTitle', {
          name,
          machine: status.machineName ?? '',
        }),
        body: t('capabilities.mcp.detail.banner.cantrunBody', {
          runtime: status.detail ?? '',
        }),
      };
    default:
      return null;
  }
}

const SIGN_IN_KINDS: ReadonlySet<CapabilityStatus['kind']> = new Set(['signin', 'signing', 'connected', 'more_access', 'expired', 'revoked']);

/** The banner: the one most blocking status, said once with its fix. */
export function McpServerBanner(
  props: Readonly<{
    detail: McpServerDetail;
    name: string;
    toolCount?: number;
  }>,
) {
  // The Sign-in section, right under the header, already says any sign-in state with its one action.
  const statuses = props.detail.signIn.view
    ? props.detail.statuses.filter((status) => !SIGN_IN_KINDS.has(status.kind))
    : props.detail.statuses;
  const top = pickMostBlockingCapabilityStatus(statuses, 'header');
  const copy = top ? bannerCopy(top, props.name, props.toolCount) : null;
  if (!top || !copy) return null;
  return (
    <CapabilityBlockingBanner
      testID="mcp.server.banner"
      status={top}
      title={copy.title}
      body={copy.body}
    />
  );
}

export function McpServerWhereAndTools(
  props: Readonly<{ detail: McpServerDetail; readOnly?: boolean }>,
) {
  const { detail } = props;
  const places = React.useMemo(
    () => ({
      agentIds: detail.agentIds,
      machines: detail.placeMachines,
      projects: detail.projects,
    }),
    [detail.agentIds, detail.placeMachines, detail.projects],
  );
  const onUndo = React.useCallback(async () => {
    await detail.reach.undoLast();
  }, [detail.reach.undoLast]);
  return (
    <>
      <WhereItsOnControl
        testID="mcp.server.where"
        kind="mcp_server"
        presentation="section"
        rules={detail.reach.rules}
        status={detail.reach.status}
        valueAvailable={detail.reach.valueAvailable}
        projection={detail.folderScopeLabel ? undefined : detail.reach.status === 'ready' ? detail.projection : null}
        places={places}
        agentCatalogScope={detail.agentCatalogScope}
        agentTakes={detail.agentTakes}
        onChange={detail.reach.change}
        onUndo={onUndo}
      />
      <McpServerToolsSection
        testID="mcp.server.tools"
        status={detail.tools.status}
        list={detail.tools.list}
        agentNames={detail.names.agentNames}
        installedAgentIds={detail.agentIds}
        onChange={detail.tools.set}
        loading={detail.tools.loading}
        settledTokensPerTurn={detail.tools.settledTokensPerTurn}
        onLoadingChange={detail.tools.setLoading}
        errorCode={detail.tools.errorCode}
        onRetry={detail.tools.reload}
        lastSuccessfulTools={detail.lastSuccessfulTools}
        readOnly={props.readOnly}
      />
    </>
  );
}

/** A machine row already names its machine: its chip says only what happened ("Couldn't start"). */
function rowStatus(status: CapabilityStatus | undefined): CapabilityStatus | null {
  if (!status) return null;
  if (status.kind !== 'error' && status.kind !== 'cantrun') return status;
  const { machineName: _named, ...rest } = status;
  return rest;
}

function formatLastSuccessfulTools(count: number): string {
  return t('capabilities.mcp.detail.remoteTest.lastSuccessful', {
    tools: t('capabilities.mcp.detail.toolsOn', { count }),
  });
}

export function McpServerMachinesAndDetails(
  props: Readonly<{ detail: McpServerDetail; server: McpServerCatalogEntryV1 }>,
) {
  const { detail, server } = props;
  const { theme } = useUnistyles();
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const { snapshot } = detail;
  const rows = detail.onMachines.map((machine): CapabilityMachineTruthRow => {
    const test = detail.tests.results[machine.machineId];
    const failed = test?.ok === false;
    // Beside a failed check only this machine's own earlier count may stand, named as the earlier one.
    const snapshotCount = snapshot && ((server.transport === 'stdio' && !failed) || snapshot.machineId === machine.machineId)
      ? snapshot.tools.length
      : undefined;
    const count = test?.ok ? test.toolCount : snapshotCount;
    const earlierTools = failed && count !== undefined ? formatLastSuccessfulTools(count) : null;
    // The row's note names the earlier count; an offline machine's note is its date already.
    const who = [
      earlierTools !== null
        ? machine.online ? null : earlierTools
        : count !== undefined ? t('capabilities.mcp.detail.toolsOn', { count }) : null,
      !machine.online
        ? null
        : test
          ? t('capabilities.mcp.detail.checked', {
              time: formatTime(test.checkedAt),
            })
          : t('capabilities.mcp.detail.notChecked'),
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      machineId: machine.machineId,
      machineName: machine.name,
      deviceIcon: 'desktop',
      who,
      offline: machine.online === false,
      // Offline is said once by the section's offline row; the row keeps its last-known tools and date.
      status: machine.online === false ? null : rowStatus(detail.machineStatuses.get(machine.machineId)),
      ...(machine.online === null ? { note: t('common.unknown') } : {}),
      ...(machine.online && earlierTools !== null ? { note: earlierTools } : {}),
      ...(machine.online && test?.ok && test.eventListFailure
        ? { note: t(`capabilities.mcp.detail.eventListFailure.${test.eventListFailure}`) } : {}),
      ...(machine.online === false && machine.lastSeenAt
        ? {
            note: t('capabilities.mcp.detail.lastKnown', {
              time: formatDay(machine.lastSeenAt),
            }),
          }
        : {}),
    };
  });
  const counts = { ready: 0, problems: 0, offline: 0, unchecked: 0 };
  let eventListWarning = false;
  for (const machine of detail.onMachines) {
    const test = detail.tests.results[machine.machineId];
    if (machine.online === null) continue;
    if (machine.online === false) counts.offline += 1;
    else if (!test) counts.unchecked += 1;
    else if (test.ok) {
      counts.ready += 1;
      eventListWarning ||= test.eventListFailure !== undefined;
    }
    else counts.problems += 1;
  }
  const lastOutput = Object.values(detail.tests.results)
    // The machine's own words: its stderr tail, else the error it answered with. A named reason stands in the banner.
    .map((result) => result?.stderrTail ?? (result && !result.ok && !result.remoteFailure ? result.message : undefined))
    .find((tail): tail is string => Boolean(tail));
  const version = snapshot?.serverInfo?.version;
  const running = detail.tests.running.size > 0;
  const hasDetails = Boolean(version || snapshot?.instructions || lastOutput);
  return (
    <>
      <CapabilityMachineTruth
        testID="mcp.server.machines"
        description={t('capabilities.mcp.detail.machinesDescription')}
        rows={rows}
        summary={t('capabilities.mcp.detail.summary', counts)}
        summaryNote={eventListWarning ? t('capabilities.mcp.detail.eventsUnavailable')
          : detail.onMachines.some(machine => machine.online === null) ? t('common.unknown') : undefined}
        emptyLabel={detail.folderScopeLabel ?? t('capabilities.mcp.detail.onNowhere')}
        defaultExpanded={rows.length > 0 && rows.length <= 6}
        sectionAction={rows.length > 0 ? {
          label: t('capabilities.mcp.detail.test'),
          icon: 'play',
          busy: running,
          onPress: detail.testMachines,
        } : undefined}
      />
      {hasDetails ? (
        <ItemGroup header="none">
          <ExpandableItem
            testID="mcp.server.details"
            expanded={detailsOpen}
            onExpandedChange={setDetailsOpen}
            showDivider={false}
            header={({ headerProps }) => (
              <Item
                {...(headerProps as Readonly<Record<string, unknown>>)}
                title={t('capabilities.mcp.detail.detailsTitle')}
                keepChevronWithRightElement
                rightElement={
                  version ? (
                    <Text
                      variant="meta"
                      style={{ color: theme.colors.text.secondary }}
                    >
                      {t('capabilities.mcp.detail.versionLine', {
                        version,
                        protocol: snapshot?.protocolVersion,
                      })}
                    </Text>
                  ) : undefined
                }
              />
            )}
          >
            {detailsOpen ? (
              <>
                {snapshot?.instructions ? (
                  <SectionContentRow>
                    <View style={styles.block}>
                      <Text variant="label">
                        {t('capabilities.mcp.detail.serverInstructions')}
                      </Text>
                      <Text
                        variant="body"
                        style={{ color: theme.colors.text.secondary }}
                      >
                        {snapshot.instructions}
                      </Text>
                    </View>
                  </SectionContentRow>
                ) : null}
                {lastOutput ? (
                  <SectionContentRow>
                    <View style={styles.block}>
                      <Text variant="label">
                        {t('capabilities.mcp.detail.lastError')}
                      </Text>
                      <CodeBlockView
                        code={lastOutput}
                        wrap
                        selectable
                        showCopyButton
                      />
                    </View>
                  </SectionContentRow>
                ) : null}
              </>
            ) : null}
          </ExpandableItem>
        </ItemGroup>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  block: { gap: theme.space.s6, minWidth: 0 },
}));
