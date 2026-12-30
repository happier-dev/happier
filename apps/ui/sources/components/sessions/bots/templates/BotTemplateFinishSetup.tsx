import * as React from 'react';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents';
import { CHANNELS_PLUGIN_ID, CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID } from '@happier-dev/channels-protocol/v1';
import type { BotTemplateInstance } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { bindBotTemplateMcpDefinitionV1 } from '@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1';
import { readMcpServerConnectionV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { readAppliedSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { readSessionCapabilityOverrideV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildSessionAutomationsRouteHref } from '@/components/workspaceCockpit/session/sessionCockpitNavigation';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { PluginContextualResourceState, PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { CONNECTED_SERVICES_AUTH_CHIP_KEY } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { SESSION_CAPABILITIES_CHIP_KEY } from '@/components/sessions/capabilities/capabilitiesActionChipPlacement';
import { requestRegisteredSessionComposerActionChip } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolvePluginContextualResourceBinding } from '@/components/plugins/surfaces/pluginResourceBinding';
import { useSessionAddressForSessionId, useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readPluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import { t } from '@/text';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { useBotTemplateSoftwareSetup } from './useBotTemplateSoftwareSetup';
import { readBoundChannelProviders } from './botTemplateChannelSetup';
import { BotTemplateSourceWorkflowNeeds } from './SessionTemplateSection';

type Props = Readonly<{
    session: Session;
    serverId: string;
    onRevealComposer?: () => void;
    onOpenConnections?: () => void;
    onOpenAutomations?: () => void;
}>;
const channelsResource = { pluginId: CHANNELS_PLUGIN_ID, localId: CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID };

export function BotTemplateFinishSetup(props: Props) {
    if (readSessionBotV1(props.session.metadata?.bot)?.kind !== 'bot') return null;
    const metadata = readSessionOwnerMetadataView(props.session);
    const instance = metadata ? readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance') : null;
    return instance ? <FinishSetupRows key={JSON.stringify([props.serverId, props.session.id, instance.acceptedBase, instance.acceptedVersion])}
        {...props} instance={instance} metadata={metadata} /> : null;
}

function FinishSetupRows({ instance, session, serverId, metadata, onRevealComposer, onOpenConnections, onOpenAutomations }: Props & Readonly<{
    instance: BotTemplateInstance;
    metadata: ReturnType<typeof readSessionOwnerMetadataView>;
}>) {
    const router = useRouter();
    const [optionalDeferred, setOptionalDeferred] = React.useState(false);
    const { preview, execution } = useBotTemplateRecipient({ kind: 'artifact', ...instance.acceptedBase }, serverId);
    const accepted = preview?.release.version === instance.acceptedVersion ? preview.release.content : null;
    const needs = accepted?.needs;
    const hasStarterAutomations = accepted?.pausedWorkflows?.some(workflow => workflow.kind !== 'sourceBound') === true;
    const address = { serverId, sessionId: session.id };
    const revealControl = (key: string) => {
        onRevealComposer?.();
        requestRegisteredSessionComposerActionChip(address, key);
    };
    const canSubmit = session.access?.capabilities.submitAgentInput === true;
    const openAccounts = canSubmit ? () => revealControl(CONNECTED_SERVICES_AUTH_CHIP_KEY) : undefined;
    const openMcp = canSubmit ? onOpenConnections ?? (() => revealControl(SESSION_CAPABILITIES_CHIP_KEY)) : undefined;
    const bindings = readSessionConnectedServiceBindings({ metadata, agentId: readSessionPresentationAgentId(session) ?? '' });
    const accounts = needs?.connectedAccounts.filter(need => {
        const service = resolveQualifiedConnectedAccountServiceKey(need.serviceId);
        return !service || bindings?.bindingsByServiceId[service]?.source !== 'connected';
    }) ?? [];
    const applied = readAppliedSessionCapabilitySelectionFromMetadataV1(metadata);
    const needsCatalog = applied.mcp.forceIncludeServerIds.length > 0 && Boolean(needs?.mcpServers.some(need => !instance.mcpServerIds[need.key]));
    const catalog = useMcpServerCatalogForServer(serverId, needsCatalog, execution.binding?.scope ?? null);
    const mcp = needs?.mcpServers.filter(need => {
        const boundId = instance.mcpServerIds[need.key];
        if (boundId) return readSessionCapabilityOverrideV1(applied, 'mcp_server', boundId) !== 'on';
        // Send anyway leaves no binding. Connections can complete an input-free need with the same configuration.
        if (catalog.stale || !catalog.value || need.definition.inputs.length > 0) return true;
        const expected = bindBotTemplateMcpDefinitionV1({ definition: need.definition, inputs: {}, id: need.key, nowMs: 0 });
        const connection = readMcpServerConnectionV1(expected);
        return !catalog.value.servers.some(entry =>
            readSessionCapabilityOverrideV1(applied, 'mcp_server', entry.id) === 'on'
            && entry.name === expected.name
            && sameStrictJsonValue(entry.stdio, expected.stdio)
            && sameStrictJsonValue(readMcpServerConnectionV1(entry), connection));
    }) ?? [];
    // Only the computer itself knows what is installed: a tool it reports as missing is listed, one nobody could look up is not.
    const softwareNeeds = needs?.software ?? [];
    const machineId = softwareNeeds.length > 0 ? metadata?.machineId ?? null : null;
    const machineOnline = useMachinePresenceSummary(serverId, machineId, execution.binding).reachability === 'reachable';
    const { facts: softwareFacts } = useBotTemplateSoftwareSetup({ needs: softwareNeeds, machineId, machineOnline, serverId, execution });
    const software = softwareNeeds.filter((_need, index) => softwareFacts[index]?.status === 'missing');
    const openMachine = machineId ? () => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId }, tab: { id: 'setup', page: 'tools' } }) as never) : undefined;
    const channels = instance.channelNeeds ?? needs?.channels ?? [];
    const workflows = instance.sourceWorkflowNeeds ?? [];
    const render = (boundProviders: readonly string[]) => {
        const unboundChannels = channels.filter(need => !need.providerKinds.some(kind =>
            boundProviders.includes(kind) || boundProviders.includes(`happier.channel.${kind}`)));
        const rows = [
            ...software.map(need => ({ kind: 'software', need, open: openMachine })),
            ...accounts.map(need => ({ kind: 'account', need, open: openAccounts })),
            ...mcp.map(need => ({ kind: 'mcp', need, open: openMcp })),
            ...unboundChannels.map(need => ({ kind: 'channel', need, open: onOpenConnections })),
        ];
        if (rows.length === 0 && workflows.length === 0 && !hasStarterAutomations) return null;
        const hasOptional = hasStarterAutomations || workflows.length > 0 || rows.some(row => row.need.requirement === 'optional');
        return <WorkSection testID="bot-template-finish-setup" title={t('botTemplates.finishSetup')} anatomy="page" count={0}
            action={hasOptional ? <TextLinkButton testID={optionalDeferred ? 'bot-template-setup-show-optional' : 'bot-template-setup-later'}
                label={t(optionalDeferred ? 'botTemplateRecipient.optional' : 'bots.guide.notNow')}
                expanded={!optionalDeferred} onPress={() => setOptionalDeferred(deferred => !deferred)} /> : undefined}>
            {rows.filter(({ need }) => !optionalDeferred || need.requirement === 'required').map(({ kind, need, open }) =>
                <Item key={`${kind}:${need.key}`} testID={`bot-template-setup-${kind}:${need.key}`} title={need.name}
                    subtitle={`${t(need.requirement === 'required' ? 'botTemplateRecipient.required' : 'botTemplateRecipient.optional')} · ${need.purpose}`}
                    {...(open ? { onPress: open } : { mode: 'info' as const, showChevron: false })} />)}
            {!optionalDeferred && hasStarterAutomations ? <StarterAutomationsRow {...address} onOpen={onOpenAutomations} /> : null}
            {optionalDeferred || workflows.length === 0 ? null :
                <FinishWorkflowSetup {...address} workflows={workflows} accountLifetime={execution.binding ?? null} />}
        </WorkSection>;
    };
    return channels.length > 0 ? <TemplateBoundChannels serverId={serverId} sessionId={session.id}>
        {render}
    </TemplateBoundChannels> : render([]);
}

function StarterAutomationsRow({ sessionId, serverId, onOpen }: Readonly<{
    sessionId: string;
    serverId: string;
    onOpen?: () => void;
}>) {
    const router = useRouter();
    const { cockpitEnabled } = useMobileWorkspaceExperienceState();
    return <Item testID="bot-template-setup-automations" title={t('botTemplateRecipient.suggestedAutomations')}
        onPress={onOpen ?? (() => router.push(buildSessionAutomationsRouteHref({ sessionId, serverId, cockpitEnabled }) as never))} />;
}

function FinishWorkflowSetup({ sessionId, serverId, workflows, accountLifetime }: Readonly<{
    sessionId: string; serverId: string; workflows: NonNullable<BotTemplateInstance['sourceWorkflowNeeds']>;
    accountLifetime: ServerAccountScopeLifetime | null;
}>) {
    const homeId = resolvePortableServerIdentityForRoutingId(serverId);
    const needsPullRequests = workflows.some(workflow => workflow.source.trigger.kind !== 'pluginEvent');
    const { pullRequestLinks } = useWorkflowTriggerSets(needsPullRequests ? { lifetimeSession: { sessionId } } : null, accountLifetime);
    if (!homeId) return null;
    return <BotTemplateSourceWorkflowNeeds subject={{ kind: 'session', serverId: homeId, sessionId }} workflows={workflows}
        pullRequestLinks={pullRequestLinks} accountLifetime={accountLifetime} />;
}

function TemplateBoundChannels({ serverId, sessionId, children }: Readonly<{
    serverId: string;
    sessionId: string;
    children(providers: readonly string[]): React.ReactNode;
}>) {
    const address = useSessionAddressForSessionId(sessionId, serverId);
    const runtime = useSessionPluginRuntime({ address });
    const declaration = readPluginUiResourceProjection(runtime.pluginUiProjection?.resourcesById, channelsResource);
    const binding = declaration && runtime.phase === 'current' && runtime.accountLifetime
        ? resolvePluginContextualResourceBinding({
            projection: runtime.pluginUiProjection, machineId: runtime.machineId, serverId: runtime.serverId,
            accountLifetime: runtime.accountLifetime, isCurrent: () => runtime.phase === 'current',
        }, declaration, { kind: 'session', sessionId })
        : null;
    if (!binding) return <>{children([])}</>;
    return <PluginContextualResourceStoreProvider>
        <PluginContextualResourceState binding={binding} resource={channelsResource}>
            {snapshot => <BoundChannelRows sessionId={sessionId} content={snapshot?.error ? undefined : snapshot?.value}>{children}</BoundChannelRows>}
        </PluginContextualResourceState>
    </PluginContextualResourceStoreProvider>;
}

function BoundChannelRows({ content, sessionId, children }: Readonly<{
    content: Parameters<typeof readBoundChannelProviders>[0];
    sessionId: string;
    children(providers: readonly string[]): React.ReactNode;
}>) {
    const providers = React.useMemo(() => readBoundChannelProviders(content, sessionId), [content, sessionId]);
    return <>{children(providers)}</>;
}
