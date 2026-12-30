import * as React from 'react';
import { Banner, Button, Text, usePluginHostApi } from '@happier-dev/plugin-ui';
import { useMachineRoleOff, useWaitingMachine, type PluginUiMachineRoleOff, type PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';
import { conversationConnectionWebhookSourceInstanceIdV1 } from '@happier-dev/channels-protocol/v1';

import { WORK_INTAKE_ROLE_ID } from '../actionIds.js';
import type { Translate } from './conversationRows.js';

/** The connection facts that decide what it waits for. */
type WaitingConnection = Readonly<{
  connectionId: string;
  selectedMachineId: string;
  selectedTransport: string;
  enabled: boolean;
  deletionState: string;
}>;

/** The machine this page connects apps on, while it doesn't take in messages. */
export function usePageMachineIntakeOff(): PluginUiMachineRoleOff | null {
  return useMachineRoleOff('page', WORK_INTAKE_ROLE_ID);
}

/** What connecting on such a machine also does, or who can turn it on. Alerts work there without it, so nothing is refused. */
export function ConnectIntakeNotice(props: Readonly<{ intakeOff: PluginUiMachineRoleOff; t: Translate }>): React.ReactElement {
  const { intakeOff, t } = props;
  return intakeOff.turnOn === undefined ? (
    <Banner
      testID="channels-connect-intake-unavailable"
      tone="warning"
      title={intakeOffTitle(intakeOff, t)}
      description={intakeOff.reason}
    />
  ) : (
    <Text
      testID="channels-connect-intake"
      tone="secondary"
      value={t('plugins.channels.surface.connectTurnsIntakeOn', 'This also lets {machine} take in messages.', { machine: intakeOff.machineName })}
    />
  );
}

function intakeOffTitle(intakeOff: PluginUiMachineRoleOff, t: Translate): string {
  return t('plugins.channels.surface.intakeOffTitle', '{machine} doesn’t take in messages', { machine: intakeOff.machineName });
}

/** Webhook sources whose messages nobody took yet, from the Home's one webhook status read. */
export type UntakenWebhookMessages = Readonly<{ sourceInstanceIds: ReadonlySet<string>; read: () => void }>;

const NO_SOURCES: ReadonlySet<string> = new Set();

/** One status read for the page, asked for by the rows whose machine is off; with every machine on it reads nothing. */
export function useUntakenWebhookMessages(signal: AbortSignal): UntakenWebhookMessages {
  const hostApi = usePluginHostApi();
  const [sourceInstanceIds, setSourceInstanceIds] = React.useState(NO_SOURCES);
  const reading = React.useRef(false);
  const read = React.useCallback(() => {
    if (reading.current || !hostApi.version().methods.includes('executeAction')) return;
    reading.current = true;
    void (async () => {
      const untaken = new Set<string>();
      let endpointCursor: string | undefined;
      do {
        const status = await hostApi.executeAction('plugin.webhook.status.read', {
          pageSize: 100, deadLetterPageSize: 0, ...(endpointCursor === undefined ? {} : { endpointCursor }),
        });
        for (const endpoint of status.endpoints) {
          if (endpoint.queue.queued + endpoint.queue.retrying > 0) untaken.add(endpoint.sourceInstanceId);
        }
        endpointCursor = status.nextEndpointCursor ?? undefined;
      } while (endpointCursor !== undefined && !signal.aborted);
      if (!signal.aborted) setSourceInstanceIds(untaken);
    // The row keeps its other facts; opening the page or the machine's next change asks again.
    })().catch(() => undefined).finally(() => { reading.current = false; });
  }, [hostApi, signal]);
  return React.useMemo(() => ({ sourceInstanceIds, read }), [read, sourceInstanceIds]);
}

/**
 * What keeps the machine of a connection from answering, with the one step that helps. A machine that doesn't take in
 * messages comes first: starting it wouldn't change that. Otherwise the machine it waits for. A webhook connection waits only while messages are kept for it: an idle cloud
 * machine that is off is normal, a message wakes it. Any other connection reads nothing while its machine is off.
 */
export function useConnectionWaiting(connection: WaitingConnection, messages: UntakenWebhookMessages, t: Translate): Readonly<{
  waiting: ConnectionWaiting | null;
  machine: PluginUiWaitingMachine | null;
}> {
  const machineId = connection.enabled && connection.deletionState === 'none' ? connection.selectedMachineId : null;
  const machine = useWaitingMachine(machineId);
  const intakeOff = useMachineRoleOff(machineId, WORK_INTAKE_ROLE_ID);
  const webhook = connection.selectedTransport === 'durablePush';
  const machineState = machine?.title;
  const { read } = messages;
  React.useEffect(() => {
    if (webhook && machineState !== undefined) read();
  }, [connection, machineState, read, webhook]);
  if (intakeOff !== null) {
    const { turnOn } = intakeOff;
    return { machine, waiting: {
      title: intakeOffTitle(intakeOff, t),
      reason: intakeOff.reason ?? t('plugins.channels.surface.intakeOffDescription', 'People who write get no answer until it does.'),
      tone: 'warning',
      consequence: false,
      // Someone else's or a sleeping machine: the machine's own next step stays, when there is one.
      ...(turnOn === undefined ? (machine?.action === undefined ? {} : { action: machine.action }) : {
        action: { label: t('plugins.channels.surface.intakeTurnOn', 'Take in messages'), onPress: () => { if (!intakeOff.busy) void turnOn(); } },
      }),
    } };
  }
  return { machine, waiting: webhook && !messages.sourceInstanceIds.has(conversationConnectionWebhookSourceInstanceIdV1(connection.connectionId))
    ? null : machine };
}

/** `consequence: false` when the reason already says what follows for the people who write. */
export type ConnectionWaiting = PluginUiWaitingMachine & Readonly<{ consequence?: false }>;

/** The opened connection's reason nothing was answered yet, with the machine's own next step. */
export function ConnectionWaitingBanner(props: Readonly<{
  waiting: ConnectionWaiting;
  connection: WaitingConnection;
  t: Translate;
}>): React.ReactElement {
  const { waiting, t } = props;
  const consequence = waiting.consequence === false ? undefined : props.connection.selectedTransport === 'durablePush'
    ? t('plugins.channels.surface.waitingMessagesKept', 'Messages are kept for up to 7 days.')
    : t('plugins.channels.surface.waitingMessagesNotRead', 'It doesn’t read new messages while that machine is off.');
  return (
    <Banner
      testID="channels-connection-waiting"
      tone={waiting.tone}
      // The row above already names the machine it waits for; this says what follows.
      title={consequence ?? waiting.title}
      description={waiting.reason}
      action={waiting.action ? (
        <Button
          testID="channels-connection-waiting-action"
          variant="secondary"
          size="small"
          title={waiting.action.label}
          onPress={waiting.action.onPress}
        />
      ) : undefined}
    />
  );
}
