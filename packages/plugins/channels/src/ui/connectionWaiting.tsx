import * as React from 'react';
import { Banner, Button, usePluginHostApi } from '@happier-dev/plugin-ui';
import { useWaitingMachine, type PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';
import { conversationConnectionWebhookSourceInstanceIdV1 } from '@happier-dev/channels-protocol/v1';

/** The connection facts that decide what it waits for. */
type WaitingConnection = Readonly<{
  connectionId: string;
  selectedMachineId: string;
  selectedTransport: string;
  enabled: boolean;
  deletionState: string;
}>;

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
 * The machine a connection waits for. A webhook connection waits only while messages are kept for it: an idle cloud
 * machine that is off is normal, a message wakes it. Any other connection reads nothing while its machine is off.
 */
export function useConnectionWaiting(connection: WaitingConnection, messages: UntakenWebhookMessages): PluginUiWaitingMachine | null {
  const machine = useWaitingMachine(connection.enabled && connection.deletionState === 'none' ? connection.selectedMachineId : null);
  const webhook = connection.selectedTransport === 'durablePush';
  const machineState = machine?.title;
  const { read } = messages;
  React.useEffect(() => {
    if (webhook && machineState !== undefined) read();
  }, [connection, machineState, read, webhook]);
  return webhook && !messages.sourceInstanceIds.has(conversationConnectionWebhookSourceInstanceIdV1(connection.connectionId))
    ? null : machine;
}

/** The opened connection's reason nothing was answered yet, with the machine's own next step. */
export function ConnectionWaitingBanner(props: Readonly<{
  waiting: PluginUiWaitingMachine;
  connection: WaitingConnection;
  t: (key: string, fallback: string) => string;
}>): React.ReactElement {
  const { waiting, t } = props;
  const consequence = props.connection.selectedTransport === 'durablePush'
    ? t('plugins.channels.surface.waitingMessagesKept', 'Messages are kept for up to 7 days.')
    : t('plugins.channels.surface.waitingMessagesNotRead', 'It doesn’t read new messages while that machine is off.');
  return (
    <Banner
      testID="channels-connection-waiting"
      tone={waiting.tone}
      title={waiting.title}
      description={[waiting.reason, consequence].filter(Boolean).join(' ')}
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
