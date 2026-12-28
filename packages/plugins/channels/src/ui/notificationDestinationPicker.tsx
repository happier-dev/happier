import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import { readInputTypePickerLaunchInput } from '@happier-dev/plugin-sdk/actions';
import type { RenderContext, SelectActionInputRequest } from '@happier-dev/plugin-sdk/ui';
import {
  Action, Button, EmptyState, ErrorState, List, LoadingState,
  useExecutePluginAction, useLivePluginResource, usePluginHostApi, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  ConversationNotificationDestinationSetupResultV1Schema,
  NOTIFICATION_DESTINATION_INPUT_TYPE_V1, NotificationDestinationSelectionV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { CHANNELS_SETTINGS_PAGE_ID } from '../sessionSurfaceIds.js';
import { CHANNELS_CONNECTIONS_RESOURCE, connectionLabel, connectionTwinIdentities, parseConnectionsResource, type ChannelsConnection } from './conversationRows.js';
import { hostRefusalDescription, hostRefusalDetails, providerSelectionRefusal, type ProviderSelectionRefusal } from './hostRefusal.js';

type ProviderOperation = Extract<SelectActionInputRequest, Readonly<{ operation: unknown }>>['operation'];
type Selection = ReturnType<typeof NotificationDestinationSelectionV1Schema.parse>;

type Destination = NonNullable<Selection['destination']>;
type PickerRow =
  | Readonly<{ kind: 'connection'; key: string; connection: ChannelsConnection }>
  | Readonly<{ kind: 'destination'; key: string; destination: Destination }>;

const pickerRowKey = (row: PickerRow): string => row.key;

/** One provider's connections, then the places found through the connection that was chosen. */
function ConnectionDestinations(props: Readonly<{
  connections: readonly ChannelsConnection[]; operation: ProviderOperation; selection: Selection; signal: AbortSignal;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  const action = useExecutePluginAction(props.operation.action);
  const [chosen, setChosen] = React.useState<ChannelsConnection | null>(null);
  const [refusal, setRefusal] = React.useState<ProviderSelectionRefusal | null>(null);
  const pending = action.execution.status === 'pending';
  const search = async (connection: ChannelsConnection) => {
    // Another connection's places must not stay choosable under this one.
    if (connection.connectionId !== chosen?.connectionId) action.reset();
    setChosen(connection);
    setRefusal(null);
    try {
      const selected = await host.selectActionInput({ operation: props.operation,
        draft: { connectionId: connection.connectionId } }, { signal: props.signal });
      if (selected.kind !== 'submitted' || props.signal.aborted) return;
      await action.execute(selected.input, { signal: props.signal,
        selectedActionInput: { operation: props.operation, result: selected } });
    } catch (error) {
      if (!props.signal.aborted) setRefusal(providerSelectionRefusal(error));
    }
  };
  const result = action.execution.status === 'success'
    ? ConversationNotificationDestinationSetupResultV1Schema.safeParse(action.execution.result) : null;
  const destinations = result?.success && result.data.kind === 'resolved' ? result.data.destinations : [];
  const twins = connectionTwinIdentities(props.connections);
  const unavailable = t('plugins.channels.surface.destinationUnavailable', 'Destinations could not be loaded');
  const outcome = refusal !== null && chosen !== null ? <ErrorState kind="unavailable" layout="line" title={unavailable}
    description={hostRefusalDescription(refusal.error, t('plugins.channels.surface.destinationRetry', 'Choose the connection again to retry.'))}
    details={hostRefusalDetails(refusal.error)} onRetry={() => search(chosen)} />
    : action.execution.status === 'error' || action.execution.status === 'outcomeUnknown'
      ? <Action.Failure kind="unavailable" title={unavailable} execution={action.execution} />
      : result === null ? null
        : !result.success ? <ErrorState kind="error" layout="line"
          title={t('plugins.channels.surface.destinationInvalid', 'The provider returned an unusable destination')} />
          : result.data.kind === 'unavailable' ? <ErrorState kind="unavailable" layout="line" title={unavailable}
            description={result.data.reason} />
            : destinations.length === 0 ? <EmptyState layout="line"
              title={t('plugins.channels.surface.destinationEmpty', 'No matching conversations were found. Choose the connection again to search.')} />
              : null;
  return <List<PickerRow>
    style={{ flex: 1 }}
    accessibilityLabel={t('plugins.channels.text.alertDestination', 'Alert destination')}
    sections={[
      { key: 'connections', title: t('plugins.channels.surface.destinationSendFrom', 'Send from'),
        data: props.connections.map((connection) => ({ kind: 'connection' as const, key: `connection:${connection.connectionId}`, connection })) },
      ...(destinations.length === 0 ? [] : [{ key: 'destinations', title: t('plugins.channels.surface.destinationSendTo', 'Send to'),
        data: destinations.map((destination) => ({ kind: 'destination' as const, key: `destination:${JSON.stringify(destination)}`, destination })) }]),
    ]}
    keyForItem={pickerRowKey}
    renderItem={(row) => row.kind === 'connection'
      ? <List.Item title={connectionLabel(row.connection)} detail={twins.get(row.connection.connectionId)}
        showChevron disabled={pending} busy={pending && chosen?.connectionId === row.connection.connectionId}
        onPress={() => search(row.connection)} />
      : <List.Item title={row.destination.endpoint.label ?? row.destination.endpoint.id}
        onPress={() => host.settleEphemeralInput({ kind: 'completed',
          input: { channelId: props.selection.channelId, destination: row.destination } }, { signal: props.signal })} />}
    endContent={outcome}
  />;
}

function ProviderDestinations(props: Readonly<{
  operations: readonly ProviderOperation[]; selection: Selection; signal: AbortSignal;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  const { resource } = useLivePluginResource(CHANNELS_CONNECTIONS_RESOURCE);
  const parsed = resource.value === undefined ? null : parseConnectionsResource(resource.value);
  if (resource.error !== undefined) return <ErrorState kind="unavailable"
    title={t('plugins.channels.surface.connectionsUnavailable', 'Connections could not be loaded')}
    resourceError={resource.error}
    details={hostRefusalDetails(resource.error)} />;
  if (parsed === null) return <LoadingState rows={2} title={t('plugins.channels.surface.loadingConnections', 'Loading connections')} />;
  if (parsed.kind === 'invalid') return <ErrorState kind="error"
    title={t('plugins.channels.surface.connectionsInvalid', 'Connections could not be read')} />;
  const connections = parsed.connections.filter((connection) => connection.enabled && connection.deletionState === 'none');
  const choices = props.operations.flatMap((operation) => {
    const own = connections.filter((connection) => connection.providerPluginId === operation.contributor.pluginId);
    return own.length === 0 ? [] : [<ConnectionDestinations key={JSON.stringify(operation)} operation={operation}
      connections={own} selection={props.selection} signal={props.signal} />];
  });
  return choices.length === 0
    ? <EmptyState title={t('plugins.channels.surface.destinationNotConnected', 'Not connected yet')}
      description={t('plugins.channels.surface.destinationNeedsConnection', 'Connect this app or account first, then choose where to send it.')}
      action={<Button title={t('plugins.channels.surface.connectionsAdd', 'Add a connection')}
        onPress={() => host.openSurface(CHANNELS_SETTINGS_PAGE_ID)} />} />
    : <>{choices}</>;
}

/**
 * A finite Channels-owned selection. Choosing only returns addressing to the caller's draft; the sheet it stands in
 * draws its title and its Cancel.
 */
export function NotificationDestinationPicker(props: Readonly<{
  context: RenderContext; operations: readonly ProviderOperation[];
}>): React.ReactElement {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  const launch = readInputTypePickerLaunchInput(props.context.launchInput);
  const parsed = launch?.inputType.pluginId === NOTIFICATION_DESTINATION_INPUT_TYPE_V1.pluginId
    && launch.inputType.localId === NOTIFICATION_DESTINATION_INPUT_TYPE_V1.localId
    ? NotificationDestinationSelectionV1Schema.safeParse(launch.value) : null;
  const selection = parsed?.success ? parsed.data : null;
  const provider = selection === null ? null : parseQualifiedPluginContributionKey(selection.channelId);
  const operations = props.operations.filter((operation) => operation.contributor.pluginId === provider?.pluginId);
  if (selection === null) return <EmptyState
    title={t('plugins.channels.surface.destinationReopen', 'Reopen the destination picker from your alert settings.')} />;
  if (operations.length === 0) return <List><List.Item title={t('plugins.channels.surface.useChannel', 'Use channel')}
    onPress={() => host.settleEphemeralInput({ kind: 'completed', input: selection }, { signal: props.context.signal })} /></List>;
  return <ProviderDestinations operations={operations} selection={selection} signal={props.context.signal} />;
}
