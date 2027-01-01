import * as React from 'react';
import { readSessionStateFieldFromMetadata, writeSessionStateFieldToMetadata } from '@happier-dev/agents/session/state/bindings/publishField';
import { CHANNELS_PLUGIN_ID, CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID } from '@happier-dev/channels-protocol/v1';
import type {
    BotTemplateAccountNeedV1, BotTemplateChannelNeedV1, BotTemplateInstance, BotTemplateMcpNeedV1,
    BotTemplatePausedWorkflowV1, BotTemplateSoftwareNeedV1, BotTemplateSourceWorkflowV1,
} from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { computeBotTemplateStarterSetupDigestV1, projectBotTemplateInitialTriggerV1, projectBotTemplateInitialTriggersV1,
    readBotTemplateSavedStarterTriggerV1, type BotTemplateSoftwareFactV1 } from '@happier-dev/protocol/bots/templates/templateSetupV1';
import type { SessionTriggerPullRequestLinksV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { bindBotTemplateMcpDefinitionV1 } from '@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1';
import { readMcpServerConnectionV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { readAppliedSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { readSessionCapabilityOverrideV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildSessionAutomationsRouteHref, buildSessionDestinationRouteHref } from '@/components/workspaceCockpit/session/sessionCockpitNavigation';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { PluginContextualResourceState, PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { CONNECTED_SERVICES_AUTH_CHIP_KEY } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { SESSION_CAPABILITIES_CHIP_KEY } from '@/components/sessions/capabilities/capabilitiesActionChipPlacement';
import { requestRegisteredSessionComposerActionChip } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolvePluginContextualResourceBinding } from '@/components/plugins/surfaces/pluginResourceBinding';
import { useSessionAddressForSessionId, useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { addWorkflowTrigger, writeAccountTriggerEnabled, type WorkflowTriggerWriteResult } from '@/sync/domains/workflows/workflowTriggerActions';
import { hasSessionMessageAtHome } from '@/sync/api/session/sessionMessageInvocationApi';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { resolveSessionOwnerMetadataViewRead } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionContentAvailability, type BlockedSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readPluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type SessionPendingRequest } from '@happier-dev/session-core/pending';
import type { OpenApprovalAttentionArtifactForSession } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { useOpenApprovalArtifactsForSession, useSessionApprovalArtifactDiscovery } from '@/sync/store/hooks';
import { SessionPendingPromptCards } from '@/components/tools/shell/permissions/SessionPendingPromptCards';
import { ApprovalPromptCard } from '@/components/tools/shell/approvals/ApprovalPromptCard';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { whenSyncRuntimeReady } from '@/sync/sync';
import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { useBotTemplateSoftwareSetup } from './useBotTemplateSoftwareSetup';
import { readBoundChannelProviders } from './botTemplateChannelSetup';
import { useBotTemplateSourceWorkflowSetup } from './SessionTemplateSection';
import type { BotTemplateOpenRefusal } from './botTemplateOpenRefusal';

type HomeFailure = Exclude<ServerCredentialAccountScopeResolution, { kind: 'bound' | 'resolving' }>;
type ChannelFailure =
    | Readonly<{ kind: 'channelProjection'; reason: ReturnType<typeof useSessionPluginRuntime>['unavailableReasonCode'] }>
    | Readonly<{ kind: 'channelResource'; error: NonNullable<PluginUiResourceSnapshot['error']> }>;
type SetupFailure = ChannelFailure
    | Readonly<{ kind: 'mcpCatalog'; snapshot: ReturnType<typeof useMcpServerCatalogForServer> }>
    | Readonly<{ kind: 'automationRead'; failure: ReturnType<typeof useWorkflowTriggerSets>['failure'] }>
    | Readonly<{ kind: 'automationSource'; code: WorkflowTriggerSetV1['sourceUnavailableCode'] }>
    | Readonly<{ kind: 'starterSetup'; failure: unknown }>
    | Readonly<{ kind: 'automationLinks'; links: Extract<SessionTriggerPullRequestLinksV1, { status: string }> }>
    | Readonly<{ kind: 'home'; resolution: HomeFailure }>;

type SetupStatus =
    | Readonly<{ status: 'loading' | 'open' | 'complete' }>
    | Readonly<{ status: 'unavailable'; failure?: SetupFailure; retry?: () => void | Promise<void> }>;

type SetupStep<K, Need> = SetupStatus & Readonly<{
    kind: K;
    key: string;
    need: Need;
    open?: () => void;
    later?: () => Promise<void>;
    deferred?: true;
}>;

type ConnectionStep =
    | (SetupStep<'software', BotTemplateSoftwareNeedV1> & Readonly<{ fact: BotTemplateSoftwareFactV1 | undefined }>)
    | SetupStep<'account', BotTemplateAccountNeedV1>
    | SetupStep<'mcp', BotTemplateMcpNeedV1>
    | SetupStep<'channel', BotTemplateChannelNeedV1>;

type Starter = Exclude<BotTemplatePausedWorkflowV1, { kind: 'sourceBound' }>;
const NO_STARTERS: readonly Starter[] = [];

function starterTriggerId(sessionId: string, key: string) {
    return AutomationTriggerIdSchema.parse(deriveWorkflowReplacementId(['bot-template-starter', sessionId, key]));
}

function readStarterById(id: string, sessionId: string, sets: readonly WorkflowTriggerSetV1[]) {
    for (const automation of sets) {
        if (automation.scopeSessionId !== sessionId) continue;
        const trigger = automation.triggers.find(trigger => trigger.id === id);
        if (trigger) return { automation, trigger };
    }
}

function useInstallPausedStarters(session: Session, instance: BotTemplateInstance, starters: readonly Starter[] | null,
    accountLifetime: ServerAccountScopeLifetime | null, workflowRead: ReturnType<typeof useWorkflowTriggerSets>): SetupStatus | null {
    const { id: sessionId } = session;
    const pending = instance.starterSetup?.completed !== true ? instance.starterSetup?.firstInputLocalId : undefined;
    const digest = instance.starterSetup?.initialTriggersDigest;
    const releaseChanged = React.useMemo(() => Boolean(pending && starters
        && computeBotTemplateStarterSetupDigestV1(projectBotTemplateInitialTriggersV1([...starters])) !== digest),
    [pending, starters, digest]);
    const [witness, setWitness] = React.useState<{ accountLifetime: ServerAccountScopeLifetime; localId: string } | null>(null);
    const taken = witness?.accountLifetime === accountLifetime && witness?.localId === pending;
    const [completed, setCompleted] = React.useState(false);
    const [failure, setFailure] = React.useState<{ cause: unknown } | null>(null);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const canFinish = Boolean(pending && starters?.length && !releaseChanged && !completed && !session.archivedAt
        && isSessionAccessOwner(session.access, session.accessLevel));
    const seq = canFinish && !taken ? session.seq : undefined;
    const pendingVersion = canFinish && !taken ? session.pendingVersion : undefined;
    React.useEffect(() => {
        if (!canFinish || !pending || taken || !accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        setFailure(null);
        void hasSessionMessageAtHome({ scope: accountLifetime.scope, isCurrent: accountLifetime.isCurrent,
            sessionId, localId: pending, signal: controller.signal, requireTurnStartWitness: true }).then(result => {
            if (result && !controller.signal.aborted && accountLifetime.isCurrent()) {
                setWitness({ accountLifetime, localId: pending });
            }
        }).catch(cause => {
            if (!controller.signal.aborted && accountLifetime.isCurrent()) setFailure({ cause });
        });
        return () => controller.abort();
    }, [canFinish, pending, taken, accountLifetime, sessionId, seq, pendingVersion, attempt]);
    const { acknowledge, status } = workflowRead;
    const { serverId, artifactId } = instance.acceptedBase;
    const version = instance.acceptedVersion;
    React.useEffect(() => {
        if (!canFinish || !starters || !pending || !taken || !accountLifetime?.isCurrent() || status !== 'ready') return;
        const controller = new AbortController();
        const isCurrent = () => !controller.signal.aborted && accountLifetime.isCurrent();
        setFailure(null);
        const finish = async () => {
            for (const starter of starters) {
                if (!isCurrent()) return;
                const newTriggerId = starterTriggerId(sessionId, starter.key);
                const written = await addWorkflowTrigger({ ...projectBotTemplateInitialTriggerV1(starter),
                    lifetimeSession: { sessionId } }, { accountLifetime, newTriggerId, signal: controller.signal });
                if (isCurrent()) acknowledge(written.set);
            }
            if (!isCurrent()) return;
            const { sync } = await whenSyncRuntimeReady();
            if (!isCurrent()) return;
            await sync.patchSessionMetadataWithRetry(sessionId, current => {
                const latest = readSessionStateFieldFromMetadata(current, 'intent.templateInstance');
                if (!latest || latest.acceptedVersion !== version || latest.acceptedBase.serverId !== serverId
                    || latest.acceptedBase.artifactId !== artifactId || latest.starterSetup?.firstInputLocalId !== pending
                    || latest.starterSetup.completed) return current;
                return { ...current, ...writeSessionStateFieldToMetadata(current, 'intent.templateInstance', {
                    ...latest, starterSetup: { ...latest.starterSetup, completed: true },
                }) };
            }, { accountLifetime, shouldContinue: isCurrent });
            if (isCurrent()) setCompleted(true);
        };
        void finish().catch(cause => { if (isCurrent()) setFailure({ cause }); });
        return () => controller.abort();
    }, [canFinish, pending, taken, accountLifetime, status, acknowledge, starters,
        sessionId, serverId, artifactId, version, attempt]);
    if (!pending || completed) return null;
    if (releaseChanged) return UNAVAILABLE;
    return failure ? { ...UNAVAILABLE, failure: { kind: 'starterSetup', failure: failure.cause }, retry } : OPEN;
}
export type StarterTurnOnResult = Readonly<{ kind: 'written'; result: WorkflowTriggerWriteResult }>
    | Readonly<{ kind: 'refused'; failure: WorkflowActionError }>;
type SavedSchedule = Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }>;
type StarterStep = SetupStep<'starterAutomation', Starter> & Readonly<{
    /** The published template it came with, whose words the App may have. */
    templateId?: string;
    automation?: WorkflowTriggerSetV1;
    schedule?: SavedSchedule['schedule'];
    nextRunAt?: SavedSchedule['nextRunAt'];
    turnOn?: () => Promise<StarterTurnOnResult>;
}>;
type SourceStep = SetupStep<'sourceAutomation', BotTemplateSourceWorkflowV1>;
type TemplateStep = ConnectionStep | StarterStep | SourceStep;

type MetadataRead = ReturnType<typeof resolveSessionOwnerMetadataViewRead>;
type TemplateRead =
    | Readonly<{ status: 'none' | 'loading' | 'ready' }>
    | Readonly<{ status: 'unavailable'; refusal: BotTemplateOpenRefusal | null;
        failure?: HomeFailure | Exclude<MetadataRead, { kind: 'available' }>;
        retry?: ReturnType<typeof useBotTemplateRecipient>['reload'] }>;

type WaitingRequest = Readonly<{
    kind: 'request'; key: string; status: 'open'; request: SessionPendingRequest;
    renderCard: () => React.ReactNode;
}>;
type ArtifactApproval = Readonly<{
    kind: 'approval'; key: string; status: 'open'; entry: OpenApprovalAttentionArtifactForSession;
    renderCard: () => React.ReactNode;
}>;

type NativeRequestRead = Readonly<{ status: 'loading' | 'ready' }>
    | Readonly<{ status: 'unavailable'; failure?: BlockedSessionContentAvailability }>;

export type BotFinishSetupItem = TemplateStep | WaitingRequest | ArtifactApproval;
export type BotFinishSetupState = Readonly<{
    address: SessionAddress;
    template: TemplateRead;
    /** Whether the exact Session for native permission and question reads is available. */
    nativeRequests: NativeRequestRead;
    /** Template cards include completed steps so that the conversation can fold them in place. */
    steps: readonly TemplateStep[];
    /** Unresolved setup and native requests (including deferred items), plus opened signed approvals. */
    open: readonly BotFinishSetupItem[];
}>;

type Props = Readonly<{
    session: Session;
    serverId: string;
    onRevealComposer?: () => void;
    onOpenAutomations?: () => void;
    /** Render cards under this Session's transcript provider to retain the surface's interaction. */
    renderSetup: (state: BotFinishSetupState) => React.ReactNode;
}>;
type TemplateSetupState = Readonly<{ template: TemplateRead; steps: readonly TemplateStep[] }>;

const NO_TEMPLATE_STATE: TemplateSetupState = { template: { status: 'none' }, steps: [] };
const OPEN: SetupStatus = { status: 'open' };
const COMPLETE: SetupStatus = { status: 'complete' };
const LOADING: SetupStatus = { status: 'loading' };
const UNAVAILABLE: Extract<SetupStatus, { status: 'unavailable' }> = { status: 'unavailable' };
const INCLUDE_DEFERRED_QUESTIONS = { includeDeferredQuestions: true };
const channelsResource = { pluginId: CHANNELS_PLUGIN_ID, localId: CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID };

export function BotTemplateFinishSetup(props: Props) {
    if (readSessionBotV1(props.session.metadata?.bot)?.kind !== 'bot') return null;
    const metadataRead = resolveSessionOwnerMetadataViewRead(props.session);
    const metadata = metadataRead.kind === 'available' ? metadataRead.metadata : null;
    const instance = metadata ? readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance') : null;
    const address = { serverId: props.serverId, sessionId: props.session.id };
    const renderTemplate = (state: TemplateSetupState) => <BotSetupOpenItems address={address} state={state} render={props.renderSetup} />;
    const noInstance: TemplateSetupState = metadataRead.kind === 'available' ? NO_TEMPLATE_STATE : {
        template: { status: 'unavailable', refusal: null, failure: metadataRead }, steps: [],
    };
    return instance ? <TemplateSetupRead key={JSON.stringify([props.serverId, props.session.id, instance.acceptedBase, instance.acceptedVersion])}
        {...props} instance={instance} metadata={metadata} renderTemplate={renderTemplate} />
        : renderTemplate(noInstance);
}

function BotSetupOpenItems({ address, state, render }: Readonly<{
    address: SessionAddress;
    state: TemplateSetupState;
    render: Props['renderSetup'];
}>) {
    const { session, unanswered } = useSessionPendingPrompts(address, undefined, INCLUDE_DEFERRED_QUESTIONS);
    useSessionApprovalArtifactDiscovery(address.serverId, [address.sessionId]);
    const approvals = useOpenApprovalArtifactsForSession(address, true);
    const open: BotFinishSetupItem[] = state.steps.filter(step => step.status !== 'complete');
    const availability = session ? readSessionContentAvailability(session) : null;
    const nativeRequests: NativeRequestRead = !session ? { status: 'unavailable' }
        : availability === null ? { status: 'loading' }
        : availability === 'ready' ? { status: 'ready' } : { status: 'unavailable', failure: availability };
    if (session && nativeRequests.status === 'ready' && unanswered) {
        for (const request of [...unanswered.permissions, ...unanswered.userActions]) {
            open.push({
                kind: 'request', status: 'open',
                key: pendingRequestOccurrenceKey({ ...address, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }), request,
                renderCard: () => <SessionPendingPromptCards {...address} session={session} testID="bot-setup-request" chrome="card"
                    permissions={request.kind === 'permission' ? [request] : []}
                    userActions={request.kind === 'user_action' ? [request] : []} />,
            });
        }
    }
    for (const entry of approvals) {
        open.push({
            kind: 'approval', status: 'open', key: JSON.stringify(['approval', entry.artifact.id]), entry,
            renderCard: () => <ApprovalPromptCard sessionId={address.sessionId} {...entry} chrome="card" />,
        });
    }
    return <>{render({ ...state, address, nativeRequests, open })}</>;
}

function TemplateSetupRead({ instance, session, serverId, metadata, onRevealComposer, onOpenAutomations, renderTemplate }: Props & Readonly<{
    instance: BotTemplateInstance;
    metadata: Extract<MetadataRead, { kind: 'available' }>['metadata'] | null;
    renderTemplate: (state: TemplateSetupState) => React.ReactNode;
}>) {
    const router = useRouter();
    const { cockpitEnabled } = useMobileWorkspaceExperienceState();
    const { preview, execution, failed, refusal, reload } = useBotTemplateRecipient({ kind: 'artifact', ...instance.acceptedBase }, serverId);
    const accepted = preview?.release.version === instance.acceptedVersion ? preview.release.content : null;
    const { resolution } = execution;
    const unavailableAccount = resolution.kind === 'bound' || resolution.kind === 'resolving' ? undefined : { failure: resolution };
    const needs = accepted?.needs;
    const pausedWorkflows = accepted?.pausedWorkflows;
    const starters = React.useMemo(() => pausedWorkflows?.filter(workflow => workflow.kind !== 'sourceBound') ?? NO_STARTERS,
        [pausedWorkflows]);
    const workflows = instance.sourceWorkflowNeeds ?? [];
    const needsPullRequests = workflows.some(workflow => workflow.source.trigger.kind !== 'pluginEvent');
    const workflowRead = useWorkflowTriggerSets(starters.length > 0 || needsPullRequests ? { lifetimeSession: { sessionId: session.id } } : null,
        execution.binding ?? null, { unavailableAccount });
    const starterSetup = useInstallPausedStarters(session, instance, accepted ? starters : null, execution.binding ?? null, workflowRead);
    const template: TemplateRead = unavailableAccount ? { status: 'unavailable', refusal: null, ...unavailableAccount }
        : failed || (preview && !accepted) ? { status: 'unavailable', refusal, retry: refusal ? undefined : reload }
        : !starters.length && starterSetup?.status === 'unavailable' ? { status: 'unavailable', refusal: null }
        : accepted ? { status: 'ready' } : { status: 'loading' };
    const address = { serverId, sessionId: session.id };
    const revealControl = (key: string) => {
        onRevealComposer?.();
        requestRegisteredSessionComposerActionChip(address, key);
    };
    const canSubmit = session.access?.capabilities.submitAgentInput === true;
    const openAccounts = canSubmit ? () => revealControl(CONNECTED_SERVICES_AUTH_CHIP_KEY) : undefined;
    const openMcp = canSubmit ? () => revealControl(SESSION_CAPABILITIES_CHIP_KEY) : undefined;
    const bindings = readSessionConnectedServiceBindings({ metadata, agentId: readSessionPresentationAgentId(session) ?? '' });
    const accounts = needs?.connectedAccounts.map((need): ConnectionStep => {
        const service = resolveQualifiedConnectedAccountServiceKey(need.serviceId);
        const state = service && bindings?.bindingsByServiceId[service]?.source === 'connected' ? COMPLETE : OPEN;
        return { ...state, kind: 'account', key: need.key, need, open: openAccounts };
    }) ?? [];
    const applied = readAppliedSessionCapabilitySelectionFromMetadataV1(metadata);
    const needsCatalog = applied.mcp.forceIncludeServerIds.length > 0 && Boolean(needs?.mcpServers.some(need => !instance.mcpServerIds[need.key]));
    const catalog = useMcpServerCatalogForServer(serverId, needsCatalog, execution.binding?.scope ?? null);
    const mcp = needs?.mcpServers.map((need): ConnectionStep => {
        const boundId = instance.mcpServerIds[need.key];
        const row = { kind: 'mcp' as const, key: need.key, need, open: openMcp };
        if (boundId) {
            const state = readSessionCapabilityOverrideV1(applied, 'mcp_server', boundId) === 'on' ? COMPLETE : OPEN;
            return { ...row, ...state };
        }
        // Send anyway leaves no binding. Connections can complete an input-free need with the same configuration.
        if (!needsCatalog || need.definition.inputs.length > 0) return { ...row, ...OPEN };
        if (catalog.status === 'loading') return { ...row, ...LOADING };
        if (catalog.stale || !catalog.value) return { ...row, status: 'unavailable', failure: { kind: 'mcpCatalog', snapshot: catalog } };
        const expected = bindBotTemplateMcpDefinitionV1({ definition: need.definition, inputs: {}, id: need.key, nowMs: 0 });
        const connection = readMcpServerConnectionV1(expected);
        const installed = catalog.value.servers.some(entry =>
            readSessionCapabilityOverrideV1(applied, 'mcp_server', entry.id) === 'on'
            && entry.name === expected.name
            && sameStrictJsonValue(entry.stdio, expected.stdio)
            && sameStrictJsonValue(readMcpServerConnectionV1(entry), connection));
        const state: SetupStatus = installed ? COMPLETE : catalog.status === 'ready' ? OPEN
            : { ...UNAVAILABLE, failure: { kind: 'mcpCatalog', snapshot: catalog } };
        return { ...row, ...state };
    }) ?? [];
    // Only the computer itself knows what is installed: a tool it reports as missing is listed, one nobody could look up is not.
    const softwareNeeds = needs?.software ?? [];
    const machineId = softwareNeeds.length > 0 ? metadata?.machineId ?? null : null;
    const machineOnline = useMachinePresenceSummary(serverId, machineId, execution.binding).reachability === 'reachable';
    const { facts: softwareFacts, catalogPending } = useBotTemplateSoftwareSetup({ needs: softwareNeeds, machineId, machineOnline, serverId, execution });
    const openMachine = machineId ? () => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId }, tab: { id: 'setup', page: 'tools' } }) as never) : undefined;
    const software = softwareNeeds.map((need, index): ConnectionStep => {
        const fact = softwareFacts[index];
        const state = fact?.status === 'found' ? COMPLETE : fact?.status === 'missing' ? OPEN : catalogPending ? LOADING : UNAVAILABLE;
        return { ...state, kind: 'software', key: need.key, need, fact, open: openMachine };
    });
    const openConnections = () => router.push(buildSessionDestinationRouteHref({
        ...address, cockpitEnabled, surface: 'connections', rightTabId: 'connections',
    }) as never);
    const channels = instance.channelNeeds ?? needs?.channels ?? [];
    const openAutomations = onOpenAutomations ?? (() => router.push(buildSessionAutomationsRouteHref({ ...address, cockpitEnabled }) as never));
    const starterSteps = starters.map((need): StarterStep => {
        const initial = projectBotTemplateInitialTriggerV1(need);
        const attachment = instance.starterSetup
            ? readStarterById(starterTriggerId(session.id, need.key), session.id, workflowRead.sets)
            : readBotTemplateSavedStarterTriggerV1(initial, session.id, workflowRead.sets);
        const automation = attachment?.automation;
        const saved = attachment?.trigger;
        const enabled = automation?.enabled && saved?.enabled;
        const binding = execution.binding;
        const state: SetupStatus = workflowRead.status === 'loading' ? LOADING
            : workflowRead.status === 'failed' ? { ...UNAVAILABLE, failure: { kind: 'automationRead', failure: workflowRead.failure },
                retry: workflowRead.retryable ? workflowRead.retry : undefined }
            : automation?.health === 'source_unavailable' ? { ...UNAVAILABLE, failure: { kind: 'automationSource', code: automation.sourceUnavailableCode } }
            : starterSetup ?? (enabled ? COMPLETE : OPEN);
        const turnOn = !starterSetup && state.status === 'open' && automation && saved && binding
            ? async (): Promise<StarterTurnOnResult> => {
                let result: WorkflowTriggerWriteResult;
                try {
                    result = await writeAccountTriggerEnabled(automation, saved.id, true, binding);
                } catch (failure) {
                    if (failure instanceof WorkflowActionError) return { kind: 'refused', failure };
                    throw failure;
                }
                workflowRead.acknowledge(result.set);
                return { kind: 'written', result };
            } : undefined;
        return {
            ...state, kind: 'starterAutomation', key: need.key, need, automation,
            templateId: instance.source.kind === 'plugin' ? instance.source.contributionId : undefined, open: openAutomations, turnOn,
            schedule: saved?.kind === 'schedule' ? saved.schedule
                : initial.trigger.kind === 'schedule' ? initial.trigger.schedule : undefined,
            nextRunAt: saved?.kind === 'schedule' ? saved.nextRunAt : undefined,
        };
    });
    const homeId = workflows.length > 0 ? resolvePortableServerIdentityForRoutingId(serverId) : null;
    const sourceRows = useBotTemplateSourceWorkflowSetup({
        subject: homeId ? { kind: 'session', serverId: homeId, sessionId: session.id } : null,
        workflows, pullRequestLinks: workflowRead.pullRequestLinks, accountLifetime: execution.binding ?? null,
    });
    const sourceSteps = sourceRows.map(({ workflow, open }): SourceStep => {
        const links = workflowRead.pullRequestLinks;
        const state: SetupStatus = !homeId ? UNAVAILABLE
            : workflow.source.trigger.kind === 'pluginEvent' ? open ? OPEN
                : unavailableAccount ? { ...UNAVAILABLE, failure: { kind: 'home', resolution: unavailableAccount.failure } } : LOADING
            : workflowRead.status === 'loading' ? LOADING
            : workflowRead.status === 'failed' ? { ...UNAVAILABLE, failure: { kind: 'automationRead', failure: workflowRead.failure },
                retry: workflowRead.retryable ? workflowRead.retry : undefined }
            : links && 'status' in links ? { ...UNAVAILABLE, failure: { kind: 'automationLinks', links } } : OPEN;
        return { ...state, kind: 'sourceAutomation', key: workflow.key, need: workflow, open };
    });

    const accountLifetime = execution.binding;
    const canDefer = isSessionAccessOwner(session.access, session.accessLevel);
    const withDeferral = (step: TemplateStep): TemplateStep => {
        if (step.status !== 'open') return step;
        type StepRef = NonNullable<BotTemplateInstance['deferredSetupSteps']>[number];
        const matches = ([kind, key]: StepRef) => kind === step.kind && key === step.key;
        if (instance.deferredSetupSteps?.some(matches)) return { ...step, deferred: true };
        if (!accountLifetime || !canDefer) return step;
        const later = async () => {
            const { sync } = await whenSyncRuntimeReady();
            await sync.patchSessionMetadataWithRetry(session.id, current => {
                const latest = readSessionStateFieldFromMetadata(current, 'intent.templateInstance');
                if (!latest || latest.acceptedVersion !== instance.acceptedVersion
                    || !sameStrictJsonValue(latest.acceptedBase, instance.acceptedBase)
                    || latest.deferredSetupSteps?.some(matches)) return current;
                return { ...current, ...writeSessionStateFieldToMetadata(current, 'intent.templateInstance', {
                    ...latest, deferredSetupSteps: [...latest.deferredSetupSteps ?? [], [step.kind, step.key]],
                }) };
            }, { serverId, accountLifetime });
        };
        return { ...step, later };
    };
    const render = (read: ChannelRead) => renderTemplate({
        template,
        steps: [...software, ...accounts, ...mcp, ...channels.map((need): ConnectionStep => {
            const state = read.status !== 'ready' ? read
                : need.providerKinds.some(kind => read.providers.includes(kind) || read.providers.includes(`happier.channel.${kind}`))
                    ? COMPLETE : OPEN;
            return { ...state, kind: 'channel', key: need.key, need, open: openConnections };
        }), ...starterSteps, ...sourceSteps].map(withDeferral),
    });
    return channels.length > 0 ? <TemplateBoundChannels serverId={serverId} sessionId={session.id}>
        {render}
    </TemplateBoundChannels> : render({ status: 'ready', providers: [] });
}

type ChannelRead = Readonly<{ status: 'ready'; providers: readonly string[] }>
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'unavailable'; failure?: ChannelFailure; retry?: () => Promise<void> }>;

function TemplateBoundChannels({ serverId, sessionId, children }: Readonly<{
    serverId: string;
    sessionId: string;
    children(read: ChannelRead): React.ReactNode;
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
    if (!binding) return <>{children(runtime.phase === 'establishing' ? { status: 'loading' }
        : { status: 'unavailable', failure: { kind: 'channelProjection', reason: runtime.unavailableReasonCode } })}</>;
    return <PluginContextualResourceStoreProvider>
        <PluginContextualResourceState binding={binding} resource={channelsResource}>
            {(snapshot, controls) => <BoundChannelRows sessionId={sessionId} snapshot={snapshot} retry={controls.refresh}>{children}</BoundChannelRows>}
        </PluginContextualResourceState>
    </PluginContextualResourceStoreProvider>;
}

function BoundChannelRows({ snapshot, sessionId, retry, children }: Readonly<{
    snapshot: PluginUiResourceSnapshot | null;
    retry: () => Promise<void>;
    sessionId: string;
    children(read: ChannelRead): React.ReactNode;
}>) {
    const providers = React.useMemo(() => readBoundChannelProviders(snapshot?.value, sessionId), [snapshot?.value, sessionId]);
    if (snapshot?.error) return <>{children({ status: 'unavailable', failure: { kind: 'channelResource', error: snapshot.error }, retry })}</>;
    if (!snapshot || snapshot.pending === 'initial') return <>{children({ status: 'loading' })}</>;
    return <>{children(providers && snapshot.freshness === 'fresh'
        ? { status: 'ready', providers } : { status: 'unavailable', retry })}</>;
}
