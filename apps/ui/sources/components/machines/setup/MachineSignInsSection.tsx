import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  useMachineCliSignIns,
  type MachineCliConnectedLaunch,
  type MachineCliSignInRow,
} from '@/agents/machineAgents/signIn/useAgentSignIn';
import type { AgentSignInLaunchId } from '@happier-dev/protocol/daemon/agentSignIn';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { storage } from '@/sync/domains/state/storage';
import { MachineAgentMark } from '@/components/machines/agents/MachineAgentMark';
import { MachineOfflineNotice } from '@/components/machines/page/MachineOfflineNotice';
import { showAgentSignInTerminalSheet } from '@/components/machines/agents/AgentSignInTerminalSheet';
import { useAgentSignInTerminalHost } from '@/components/machines/agents/signInTerminalHost';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonItem } from '@/components/ui/lists/SkeletonRows';
import { useMachineField, useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';

import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';

import { readOtherMachineOwner, reviewMachineSignInLaunch } from './machineSignInScope';

/** One row's state in words: the native sign-in owner's reported status, never a local guess. */
function describeSignIn(row: MachineCliSignInRow): string {
  if (row.signIn.phase === 'opening' || row.signIn.phase === 'waiting')
    return t('machineAgents.waitingForSignIn');
  const status = row.authentication;
  if (!status)
    return row.signIn.phase === 'failed'
      ? t('machineAgents.unknown')
      : t('machineAgents.checking');
  if (status.status === 'signedIn') {
    return status.accountLabel
      ? t('machineAgents.signedInAs', { label: status.accountLabel })
      : t('machineAgents.signedInHere');
  }
  // A CLI that only signs in through a connected account says so instead of asking for a login it can't run.
  if (status.nativeLogin === 'unsupported')
    return t('machinePresets.setup.tab.signInConnectedOnly');
  return status.status === 'signedOut'
    ? t('machineAgents.needsSignIn')
    : t('machineAgents.unknown');
}

type ConnectedAccountRow = Readonly<{
  ref: Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; accountId: string }>;
  status: string;
}>;

export type MachineSignInConnectedChoice =
  | Readonly<{ kind: 'set'; input: Readonly<{ purpose: MachineCliConnectedLaunch['purpose'];
      target: Readonly<{ kind: 'account'; account: ConnectedAccountRow['ref'] }> }> }>
  | Readonly<{ kind: 'connect' | 'choose'; service: MachineCliConnectedLaunch['service'] }>;

/**
 * What "Use connected account" does for one CLI (plan E U4): with one connected account for its service, or the
 * Account's default among several, it sets the Account default for the CLI's declared purpose
 * (`connectedServices.purposes.default.set`). With none it connects one; with several and no default, the
 * connected-services page lets the person choose. The launch owner then delivers that account to the process.
 */
export function resolveMachineSignInConnectedChoice(
  launch: MachineCliConnectedLaunch,
  accounts: readonly ConnectedAccountRow[],
  defaultAccountIdByServiceKey: Readonly<Record<string, string | undefined>>,
): MachineSignInConnectedChoice {
  const { service } = launch;
  const ready = accounts.filter(account => account.status === 'connected'
    && account.ref.service.pluginId === service.pluginId && account.ref.service.localId === service.localId);
  const preferred = ready.length === 1 ? ready[0]
    : ready.find(account => account.ref.accountId === defaultAccountIdByServiceKey[`${service.pluginId}/${service.localId}`]);
  if (preferred) return { kind: 'set', input: { purpose: launch.purpose, target: { kind: 'account', account: preferred.ref } } };
  return { kind: ready.length === 0 ? 'connect' : 'choose', service };
}

/**
 * The connected account this CLI accepts (plan E U4: "Use your GitHub connected account"), offered while the
 * CLI isn't already signed in through one. Choosing it goes to the connected-services owner; the launch then
 * delivers that account to the Session's process, never to the Machine's own login.
 */
function readConnectedChoice(row: MachineCliSignInRow): string | null {
  const status = row.authentication;
  // Only a CLI declaring a connected launch is chosen here; an Agent's connected account belongs to its own
  // sign-in chooser on the Agents tab, so its row offers only this Machine's sign-in.
  if (!row.connectedLaunch || !status || status.credentialSource === 'connectedAccount') return null;
  return status.connectedServices[0]?.serviceId ?? null;
}

function canStartNativeSignIn(row: MachineCliSignInRow): boolean {
  const status = row.authentication;
  return (
    status !== null &&
    (status.status !== 'signedIn' || status.credentialSource === 'connectedAccount') &&
    status.nativeLogin === 'login_terminal' &&
    row.signIn.phase !== 'opening' &&
    row.signIn.phase !== 'waiting'
  );
}

/**
 * The Machine's own sign-ins (lab L10 row): every CLI that signs in on it, agents and declared tools (GitHub CLI,
 * 1Password CLI) in one list, read through the one machine sign-in owner (`machines.agents.signIn.*`). "Sign in…"
 * opens that owner's terminal sign-in, the same one the Agents tab uses. A connected account chosen for a CLI is
 * used instead of this login when the CLI runs; that choice belongs to Connected services.
 */
export const MachineSignInsSection = React.memo(function MachineSignInsSection(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    presented: boolean;
    editable: boolean;
    connectedServiceKey?: string;
    /**
     * The Machine's presence as the page knows it. Offline, nothing is read and the section says when its sign-ins
     * show instead of disappearing; `null` or absent means not known yet, and the report is read as usual.
     */
    online?: boolean | null;
    /**
     * Told once this Machine's sign-in report has settled (rows landed, none installed, the read failed, or the Machine
     * is offline and no report can come), so a page that lands its sections together can count it among its first reads.
     */
    onReportSettled?: (machineId: string) => void;
  }>,
) {
  const offline = props.online === false;
  const { items: rows, start, phase } = useMachineCliSignIns({
    serverId: props.serverId,
    machineId: props.machineId,
    presented: props.presented && !offline,
    connectedServiceKey: props.connectedServiceKey,
  });
  const terminalHost = useAgentSignInTerminalHost();
  const execution = useMountedActionExecution(props.serverId);
  const { isCurrent } = execution;
  const router = useRouter();
  const hostUser = useMachineField(props.machineId, 'metadata', 'username', { serverId: props.serverId }) ?? null;
  const owner = useServerScopedMachine(props.serverId, props.machineId, readOtherMachineOwner);
  const open = React.useCallback(
    (row: MachineCliSignInRow, launchId?: AgentSignInLaunchId) => {
      const target = {
        serverId: props.serverId,
        machineId: props.machineId,
        machineName: props.machineName,
        agentId: row.id,
        agentTitle: row.title,
      };
      const openTerminal = () => {
        if (!isCurrent()) return;
        if (terminalHost) terminalHost.open(target);
        else showAgentSignInTerminalSheet(target);
      };
      if (row.signIn.phase === 'waiting') {
        openTerminal();
        return;
      }
      // A sign-in into an OS user other people's Sessions run as is theirs to use too: the start sequence has the
      // person confirm it from the daemon's prepared scope before anything launches, and the terminal opens then.
      const review = reviewMachineSignInLaunch({ tool: row.title, machine: props.machineName, hostUser, owner,
        account: row.authentication?.connectedServices[0]?.title ?? row.title, onLaunch: openTerminal });
      fireAndForget(start(row.id, { method: 'native', ...(launchId ? { launchId } : {}) }, review), { tag: 'MachineSignIns.startNative' });
    },
    [hostUser, isCurrent, owner, props.machineId, props.machineName, props.serverId, start, terminalHost],
  );
  const useConnected = React.useCallback((row: MachineCliSignInRow, serviceId: string) => {
    const state = storage.getState();
    const choice = row.connectedLaunch
      ? resolveMachineSignInConnectedChoice(
          row.connectedLaunch,
          state.profile.connectedAccountsV4,
          state.settings.connectedServicesDefaultProfileByServiceId,
        )
      : null;
    if (choice?.kind === 'set') {
      fireAndForget((async () => {
        const result = await execution.execute('connectedServices.purposes.default.set', choice.input);
        if (!result.ok) throw createActionExecuteFailureError(result);
      })(), { tag: 'MachineSignIns.setConnectedDefault' });
      return;
    }
    if (choice?.kind === 'choose') {
      router.push(`${SETTINGS_ROUTES.connectedServices}/${encodeURIComponent(`${choice.service.pluginId}/${choice.service.localId}`)}` as never);
      return;
    }
    // Connecting an account is the connected-services owner's flow, started for this Machine.
    const serviceKey = resolveQualifiedConnectedAccountServiceKey(serviceId);
    const service = serviceKey ? parseQualifiedPluginContributionKey(serviceKey) : null;
    if (!service) return;
    fireAndForget(presentConnectSheet({
      scope: execution.binding?.scope ?? null,
      service,
      intent: 'link',
      initialMachineTarget: { serverIdentityId: captureServerProfileScopeResolver()(props.serverId), machineId: props.machineId },
    }), { tag: 'MachineSignIns.useConnected' });
  }, [execution, props.machineId, props.serverId, router]);
  // The owner lists only CLIs installed on this Machine (512b12e307d); each row says what the Machine reported.
  // Until every CLI has reported, the owner publishes no rows and the section holds one row's shape; the rows then land
  // together. A Machine that reports none drops the held section.
  const reportSettled = offline || (phase !== 'loading' && phase !== 'idle');
  const { onReportSettled, machineId } = props;
  React.useEffect(() => {
    if (reportSettled) onReportSettled?.(machineId);
  }, [machineId, onReportSettled, reportSettled]);
  if (rows.length === 0 && phase !== 'loading' && !offline) return null;
  return <MachineSignInsList serverId={props.serverId} machineId={props.machineId} machineName={props.machineName}
    rows={rows} offline={offline} editable={props.editable && !offline} onSignIn={open}
    onUseConnected={useConnected} />;
});

/** The rows themselves, drawn from the owner's reported rows; the section and its `/dev` specimen both mount it. */
export const MachineSignInsList = React.memo(function MachineSignInsList(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    rows: readonly MachineCliSignInRow[];
    /** The Machine is offline: with nothing read, the section keeps its place and says when its sign-ins show. */
    offline?: boolean;
    editable: boolean;
    onSignIn: (row: MachineCliSignInRow, launchId?: AgentSignInLaunchId) => void;
    onUseConnected: (row: MachineCliSignInRow, serviceId: string) => void;
  }>,
) {
  return (
    <ItemGroup
      testID="machine-setup-sign-ins"
      title={t('machinePresets.setup.tab.signInsTitle', {
        machine: props.machineName,
      })}
      description={t('machinePresets.setup.tab.signInsHelp', {
        machine: props.machineName,
      })}
    >
      {/* One sign-in row's shape while the Machine's report is still arriving; offline, what that means here instead. */}
      {props.rows.length > 0 ? null : props.offline ? (
        <MachineOfflineNotice testID="machine-setup-sign-ins-offline" title={t('machinePresets.setup.tab.signInsOffline')} />
      ) : <SkeletonItem testID="machine-setup-sign-ins-loading" />}
      {props.rows.map((row) => (
        <Item
          key={row.id}
          testID={`machine-setup-sign-in:${row.id}`}
          accessoryLayout="adaptive"
          icon={
            row.kind === 'agent' ? (
              <MachineAgentMark
                agentId={row.id}
                machineId={props.machineId}
                serverId={props.serverId}
              />
            ) : (
              <ConnectedServiceMark
                legacyServiceId={null}
                pluginId={row.id.split('/')[0] ?? null}
                size="title"
              />
            )
          }
          title={row.title}
          subtitle={describeSignIn(row)}
          showChevron={false}
          rightElement={
            props.editable && (row.signIn.phase === 'waiting' || canStartNativeSignIn(row) || readConnectedChoice(row)) ? (
              // Natural width when the row stacks it under the words on a phone, not the row's full width.
              <View style={styles.action}>
                {readConnectedChoice(row) ? (
                  <RoundButton
                    testID={`machine-setup-sign-in-connected:${row.id}`}
                    size="small"
                    display="inverted"
                    title={t('machinePresets.setup.tab.signInConnected')}
                    onPress={() => props.onUseConnected(row, readConnectedChoice(row)!)}
                  />
                ) : null}
                {row.signIn.phase === 'waiting' ? <RoundButton
                  testID={`machine-setup-sign-in-show-terminal:${row.id}`}
                  size="small"
                  display="secondary"
                  title={t('machineAgents.actionShowTerminal')}
                  onPress={() => props.onSignIn(row)}
                /> : canStartNativeSignIn(row) ? <RoundButton
                  testID={`machine-setup-sign-in-start:${row.id}`}
                  size="small"
                  display="secondary"
                  title={t('machinePresets.setup.tab.signInAction')}
                  onPress={() => props.onSignIn(row)}
                /> : null}
                {canStartNativeSignIn(row) && row.supportsDeviceCodeSignIn ? (
                  <RoundButton
                    testID={`machine-setup-sign-in-device-code:${row.id}`}
                    size="small"
                    display="inverted"
                    accessibilityLabel={`${t('machineAgents.useDeviceCode')}, ${row.title}`}
                    title={t('machineAgents.useDeviceCode')}
                    onPress={() => props.onSignIn(row, 'device_code')}
                  />
                ) : null}
              </View>
            ) : undefined
          }
        />
      ))}
    </ItemGroup>
  );
});

const styles = StyleSheet.create((theme) => ({
  action: { alignSelf: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));
