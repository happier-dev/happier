import { throwIfAborted } from '../../abortSignal.js';
import { readSessionWorkspaceWriteRoleSourceIdV1, readSessionWorkspaceWritesV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, DaemonPluginActionSchemasReadResponseSchema } from '../../daemon/contributionRegistryProjection.js';
import { buildMachineAgentsDetectRequest, buildMachineAgentInventoryDescriptors, MachineAgentInventoryUnavailableError, projectMachineAgentsDetectResponse } from '../../capabilities/machineAgentInventory.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { listAgentExecutionTargetsV1 } from '../../agents/executionTargetV1.js';
import { canKeepBackgroundRunFromWritingV1 } from '../../plugins/contributions/agentSessionCapabilities.js';
import type { AcpCatalogSnapshotV1 } from '../../acp/catalog/catalogRowsV1.js';
import { presetNamesAgentProgram, type AiLaunchProfile } from '../../profiles/read.js';
import type { materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import type { WorkflowTargetUnavailableDetailsV1 } from '../../workflows/workflowProgressV1.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { ActionSessionAddressV1Schema } from '../sessionTargetV1.js';
import { freezeWorkflowActionContractV1 } from '../actionCatalog.js';
import { parseQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionKey.js';
import { readCurrentSessionGoalItemV1 } from '../../sessions/work/state/sessionWorkStatePrimary.js';
import { readSessionWorkStateV1FromMetadata } from '../../sessions/work/state/sessionWorkStateV1.js';
import type { QualifiedConnectedAccountRef, ReviewedConnectedAccountV1 } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { readWorkflowFixedReadActionAccountRefV1 } from '../../workflows/builtins/sessionWorkSuggestion.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../../plugins/actions/jsonSchemaValidation.js';
import { PluginActionContributionV2Schema } from '../../plugins/actions/v2.js';

type Materialization = Pick<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0], 'roleSelection' | 'effects'>;
type RoleSelection = NonNullable<Materialization['roleSelection']>;
export type WorkflowMaterializationMachineTargetV1 = Readonly<{ machineId: string; directory: string; signal?: AbortSignal;
  roleSelection?: RoleSelection | (() => Promise<RoleSelection>); fixedReadActionId?: string }>;
type MachineTarget = WorkflowMaterializationMachineTargetV1;

/** Host readers authorize Account content; one shared owner projects exact-Machine materialization facts. */
export type WorkflowMaterializationHostDepsV1 = Readonly<{
  serverId?: string;
  serverIdentityId?: string;
  readAuthorizedSession: (sessionId: string, signal?: AbortSignal) => Promise<Readonly<{
    target: Readonly<{ sessionId: string }>; machineId: string; metadata?: unknown;
  }> | null>;
  isHomeEquivalent: (serverId: string) => boolean | Promise<boolean>;
  callMachineAction: (input: Readonly<{ machineId: string; method: string; request: unknown; signal?: AbortSignal }>) => Promise<unknown>;
  readRoleSelection: (roleId: string, signal?: AbortSignal) => Promise<RoleSelection>;
  acpCatalogSnapshot?: AcpCatalogSnapshotV1;
  /** A pressed Run's Session admission opens the specific Agent admitted for its step. */
  deferSessionAgentCatalogToStep?: boolean;
  readAcpCatalog?: (signal?: AbortSignal) => Promise<AcpCatalogSnapshotV1>;
  readLaunchProfile: (profileId: string, signal?: AbortSignal) => Promise<AiLaunchProfile | null>;
  jobPresetWorkSettings?: Materialization['effects']['jobPresetWorkSettings'];
  /** The Agent an ordinary new Session on this Machine starts with when neither its Preset nor its Role names one. */
  readDefaultSessionAgentTarget?: (target: MachineTarget) => ReturnType<NonNullable<Materialization['effects']['readDefaultSessionAgentTarget']>>;
  sessionActionPermissionDefaults?: Materialization['effects']['sessionActionPermissionDefaults'];
  readScheduledRoleManagedDefaults?: (...args: [...Parameters<NonNullable<Materialization['effects']['readScheduledRoleManagedDefaults']>>,
    target: MachineTarget]) => ReturnType<NonNullable<Materialization['effects']['readScheduledRoleManagedDefaults']>>;
  readSetupConnectedServiceFacts?: (...args: [...Parameters<NonNullable<Materialization['effects']['readSetupConnectedServiceFacts']>>,
    target: MachineTarget]) => ReturnType<NonNullable<Materialization['effects']['readSetupConnectedServiceFacts']>>;
  readWorkflowDefinition: (ref: Parameters<NonNullable<Materialization['effects']['readWorkflowDefinition']>>[0], signal?: AbortSignal)
    => ReturnType<NonNullable<Materialization['effects']['readWorkflowDefinition']>>;
  /** The local declaration and the authenticated Account's metadata for a supported fixed read. */
  requesterFixedRead?: Readonly<{
    readSource: () => Promise<Readonly<{ pluginId: string; localId: string; actions: readonly Readonly<{ id: string }>[] | undefined }>>;
    readConnectedAccount: (account: QualifiedConnectedAccountRef, signal?: AbortSignal) => Promise<ReviewedConnectedAccountV1 | null>;
  }>;
  /** The requester's Account catalog and the executing Machine's native Action catalog. */
  readHostActionContract?: (actionId: string, target: MachineTarget) => ReturnType<NonNullable<Materialization['effects']['readActionContract']>>;
}>;

function object(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/** Captures one exact-machine catalog observation for one admission. */
export function createWorkflowMaterializationHostV1(deps: WorkflowMaterializationHostDepsV1) {
  return async (target: MachineTarget): Promise<Materialization & Readonly<{ readUnpreparedAgent: (checked: object) => string | undefined }>> => {
    const call = (method: string, request: unknown) => deps.callMachineAction({
      machineId: target.machineId, method, request, ...(target.signal ? { signal: target.signal } : {}),
    });
    const observeRoster = async (
      selection: 'agents' | 'workflowMaterialization',
      actionPluginIds?: readonly string[],
    ) => {
      try {
        return DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await call(
          RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
          {
            machineId: target.machineId,
            selection,
            ...(actionPluginIds ? { actionPluginIds } : {}),
          },
        ));
      } catch (error) {
        throwIfAborted(target.signal);
        throw error;
      }
    };
    let agentRosterObservation: ReturnType<typeof observeRoster> | undefined;
    const pluginActionRosterByPluginId = new Map<string, ReturnType<typeof observeRoster>>();
    const readAgentRoster = () =>
      pluginActionRosterByPluginId.values().next().value
      ?? (agentRosterObservation ??= observeRoster('agents'));
    const readPluginActionRoster = (pluginId: string) => {
      let existing = pluginActionRosterByPluginId.get(pluginId);
      if (!existing) {
        existing = observeRoster('workflowMaterialization', [pluginId]);
        pluginActionRosterByPluginId.set(pluginId, existing);
      }
      return existing;
    };
    type InventoryProjection = ReturnType<typeof projectMachineAgentsDetectResponse>;
    type DetachedObservation = Readonly<{
      detachedFacts: Readonly<Record<string, unknown>> | null;
      detachedBackends: Readonly<Record<string, unknown>> | null;
      detachedFeatures: Readonly<Record<string, unknown>> | null;
    }>;
    const agentProbeById = new Map<string, Promise<Readonly<{
      item: InventoryProjection['items'][number] | undefined;
      unavailable: NonNullable<InventoryProjection['unavailable']>[number] | undefined;
    }>>>();
    let detachedObservation: Promise<DetachedObservation> | undefined;
    const extractDetachedObservation = (response: unknown): DetachedObservation => {
      const results = object(object(response)?.results);
      const detached = object(results?.['tool.executionRuns']);
      const detachedFacts = detached?.ok === true ? object(detached.data) : null;
      return {
        detachedFacts,
        detachedBackends: object(detachedFacts?.backends),
        detachedFeatures: object(detachedFacts?.features),
      };
    };
    const observeMachine = async () => {
      try {
        const roster = await readAgentRoster();
        if (!roster) return null;
        const agents = buildMachineAgentInventoryDescriptors(roster.projection);
        const request = buildMachineAgentsDetectRequest({ agents, readinessOnly: true });
        const response = await call(RPC_METHODS.CAPABILITIES_DETECT, {
          ...request, requests: [...(request.requests ?? []), { id: 'tool.executionRuns' }],
        });
        const inventory = projectMachineAgentsDetectResponse({ agents, response });
        const detached = extractDetachedObservation(response);
        detachedObservation ??= Promise.resolve(detached);
        for (const descriptor of agents) {
          if (descriptor.definitionId !== undefined || agentProbeById.has(descriptor.agentId)) continue;
          const item = inventory.items.find((candidate) => candidate.agentId === descriptor.agentId);
          const unavailable = inventory.unavailable?.find((candidate) => candidate.agentId === descriptor.agentId);
          agentProbeById.set(descriptor.agentId, Promise.resolve({ item, unavailable }));
        }
        return { roster, inventory, ...detached };
      } catch (error) {
        throwIfAborted(target.signal);
        throw error;
      }
    };
    let observation: ReturnType<typeof observeMachine> | undefined;
    const readMachine = () => observation ??= observeMachine();
    const readScheduledRoleAgentInventory: NonNullable<Materialization['effects']['readScheduledRoleAgentInventory']> = async () => {
      try {
        const machine = await readMachine();
        throwIfAborted(target.signal);
        if (!machine || machine.inventory.unavailable?.length
          || machine.inventory.items.some(item => item.preparation === 'member_not_prepared')) return undefined;
        return machine.inventory.items.flatMap(({ agentId, installed, title }) => {
          const identity = machine.roster.projection.agentsById[agentId]?.identity;
          return installed && identity ? listAgentExecutionTargetsV1(identity).map(target => ({ target, title })) : [];
        });
      } catch (error) {
        throwIfAborted(target.signal);
        if (error instanceof MachineAgentInventoryUnavailableError) return undefined;
        throw error;
      }
    };
    const observeTargetReadiness = async (
      roster: NonNullable<Awaited<ReturnType<typeof observeRoster>>>,
      agentId: string,
      needsAgentProbe: boolean,
      needsDetached: boolean,
    ) => {
      try {
        const missingAgent = needsAgentProbe && !agentProbeById.has(agentId);
        const missingDetached = needsDetached && !detachedObservation;
        if (missingAgent || missingDetached) {
          const singleProjection = missingAgent
            ? { agentsById: { [agentId]: roster.projection.agentsById[agentId]! } }
            : { agentsById: {} };
          const agents = missingAgent ? buildMachineAgentInventoryDescriptors(singleProjection) : [];
          const agentRequest = agents.length > 0 ? buildMachineAgentsDetectRequest({ agents, readinessOnly: true }) : { requests: [] };
          const requests = [
            ...(agentRequest.requests ?? []),
            ...(missingDetached ? [{ id: 'tool.executionRuns' as const }] : []),
          ];
          const detectPromise = call(RPC_METHODS.CAPABILITIES_DETECT, { ...agentRequest, requests });
          if (missingAgent) {
            agentProbeById.set(agentId, detectPromise.then((response) => {
              const inventory = projectMachineAgentsDetectResponse({ agents, response });
              return {
                item: inventory.items.find((candidate) => candidate.agentId === agentId),
                unavailable: inventory.unavailable?.find((candidate) => candidate.agentId === agentId),
              };
            }));
          }
          if (missingDetached) {
            detachedObservation = detectPromise.then(extractDetachedObservation);
          }
        }
        const [agentProbe, detached] = await Promise.all([
          needsAgentProbe ? agentProbeById.get(agentId) : Promise.resolve(undefined),
          needsDetached ? detachedObservation : Promise.resolve(undefined),
        ]);
        return { agentProbe, detached };
      } catch (error) {
        throwIfAborted(target.signal);
        throw error;
      }
    };
    const sessions = new Map<string, ReturnType<WorkflowMaterializationHostDepsV1['readAuthorizedSession']>>();
    const readSession = (sessionId: string) => {
      let observation = sessions.get(sessionId);
      if (!observation) {
        observation = deps.readAuthorizedSession(sessionId, target.signal)
          .catch((error) => {
            throwIfAborted(target.signal);
            throw error;
          });
        sessions.set(sessionId, observation);
      }
      return observation;
    };
    let catalogObservation: Promise<AcpCatalogSnapshotV1 | undefined> | undefined;
    const readDefinitionIds = async (required = false) => {
      catalogObservation ??= deps.readAcpCatalog
        ? deps.readAcpCatalog(target.signal) : Promise.resolve(deps.acpCatalogSnapshot);
      const catalog = await catalogObservation;
      throwIfAborted(target.signal);
      // Optional contextual choices cannot make native admission depend on the
      // configured catalog. Explicit selections still require ready membership.
      const { requireReadyAcpCatalog } = await import('../../acp/catalog/catalogRowsV1.js');
      return !required && catalog?.status !== 'ready' ? [] : requireReadyAcpCatalog(catalog).record.definitions.map((definition) => definition.id);
    };
    const readAmbientRoleSelection = async (): Promise<RoleSelection> => {
      const roleSelection = { ...(typeof target.roleSelection === 'function'
        ? await target.roleSelection() : target.roleSelection) };
      if (roleSelection.defaultEngine) {
        // Contextual second-opinion selection can choose another Agent family.
        // Observe that inventory before roles; availability is still decided by
        // the materializer only after its policy admission.
        const machine = await readMachine();
        const definitionIds = machine && Object.values(machine.roster.projection.agentsById)
          .some((agent) => agent.identity && listAgentExecutionTargetsV1(agent.identity).length === 0)
          ? await readDefinitionIds() : [];
        const readOnlyAgentTargetKeys: string[] = [];
        roleSelection.availableAgentTargetKeys = machine ? Object.entries(machine.roster.projection.agentsById).flatMap(([agentId, agent]) => {
          const item = machine.inventory.items.find((candidate) => candidate.agentId === agentId);
          return agent.identity ? listAgentExecutionTargetsV1(agent.identity, definitionIds).flatMap((executionTarget) => {
            const key = buildBackendTargetKeyV2(executionTarget);
            const available = executionTarget.definitionId === undefined
              ? item?.installed && item.platform.supported && item.dependencies.every((dependency) => dependency.installed)
              : object(machine.detachedBackends?.[key])?.available === true;
            if (available && canKeepBackgroundRunFromWritingV1(agent.capabilities)) readOnlyAgentTargetKeys.push(key);
            return available ? [key] : [];
          }) : [];
        }) : [];
        if (machine) roleSelection.readOnlyAgentTargetKeys = readOnlyAgentTargetKeys;
      }
      return roleSelection;
    };
    const localFixedRead = target.fixedReadActionId && deps.requesterFixedRead ? deps.requesterFixedRead : undefined;
    const observeActionContract: NonNullable<Materialization['effects']['readActionContract']> = async (actionId) => {
      if (localFixedRead && actionId === target.fixedReadActionId) {
        const source = await localFixedRead.readSource();
        throwIfAborted(target.signal);
        const identity = parseQualifiedPluginActionId(actionId);
        if (!identity || identity.pluginId !== source.pluginId || identity.localId !== source.localId) return null;
        const action = PluginActionContributionV2Schema.safeParse(source.actions?.find(action => action.id === identity.localId)).data;
        if (action?.execution?.target !== 'account' || action.readOnly !== true || !action.inputSchema) return null;
        return freezeWorkflowActionContractV1({ ...action, outputSchema: action.resultSchema ?? {} });
      }
      // Native and contributed Action contracts do not consume Agent launch
      // readiness; a missing requester OS user must not hide their schemas.
      // Workflow executable IDs and the roster/schema RPC's contribution keys
      // use their respective canonical identity owners.
      const identity = parseQualifiedPluginActionId(actionId);
      const slashIndex = identity ? -1 : actionId.indexOf('/');
      if (!identity && slashIndex <= 0) {
        // Built-in Actions are never in daemon plugin actionsById (always pluginId/localId).
        try {
          throwIfAborted(target.signal);
          const contract = await deps.readHostActionContract?.(actionId, target) ?? null;
          throwIfAborted(target.signal);
          return contract;
        } catch (error) {
          throwIfAborted(target.signal);
          throw error;
        }
      }
      const pluginId = identity ? identity.pluginId : actionId.slice(0, slashIndex);
      const roster = await readPluginActionRoster(pluginId);
      if (!roster) return null;
      const contributionKey = identity ? buildQualifiedPluginContributionKey(identity) : actionId;
      const contributed = roster.projection.actionsById[contributionKey];
      if (contributed?.execution.target === 'client') return null;
      try {
        throwIfAborted(target.signal);
        // An Account declaration in Machine inventory cannot decide the
        // requester's release, availability, or schemas.
        if (!contributed || contributed.execution.target === 'account') {
          const contract = await deps.readHostActionContract?.(actionId, target) ?? null;
          throwIfAborted(target.signal);
          return contract;
        }
        if (contributed.available === false) return null;
        const response = await call(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ, {
          machineId: target.machineId, qualifiedActionId: contributionKey, expectedOccurrenceId: contributed.occurrenceId,
        });
        throwIfAborted(target.signal);
        const schemas = DaemonPluginActionSchemasReadResponseSchema.safeParse(response);
        return schemas.success && schemas.data.ok ? freezeWorkflowActionContractV1({ ...schemas.data,
          // An exact contributed declaration can omit its result schema.
          outputSchema: schemas.data.outputSchema ?? {},
          inputHints: contributed.inputHints }) : null;
      } catch (error) {
        throwIfAborted(target.signal);
        throw error;
      }
    };
    const actionContracts = new Map<string, ReturnType<typeof observeActionContract>>();
    const readActionContract: typeof observeActionContract = async (actionId) => {
      throwIfAborted(target.signal);
      let contract = actionContracts.get(actionId);
      if (!contract) {
        // Schema freezing, availability and repeated leaves consume the same
        // admission observation. A replay creates a new host and rechecks it.
        contract = observeActionContract(actionId);
        actionContracts.set(actionId, contract);
      }
      return contract;
    };
    /** Checked starts whose Agent nobody can look for yet: the person has no user on this computer. A Session start sets it up. */
    const unpreparedAgentByCheck = new WeakMap<object, string>();
    return {
      readUnpreparedAgent: (checked: object): string | undefined => unpreparedAgentByCheck.get(checked),
      roleSelection: typeof target.roleSelection === 'function' ? undefined : target.roleSelection,
      effects: {
        readOriginGoal: async (sessionId) => {
          const authorized = await readSession(sessionId);
          throwIfAborted(target.signal);
          const state = readSessionWorkStateV1FromMetadata(authorized?.metadata);
          const goal = state && readCurrentSessionGoalItemV1(state.items);
          return goal?.revision ? { id: goal.id, revision: goal.revision, conditions: goal.conditions } : null;
        },
        readRoleSelection: async (roleId) => {
          if (roleId === undefined) return readAmbientRoleSelection();
          throwIfAborted(target.signal);
          const selected = await deps.readRoleSelection(roleId, target.signal);
          throwIfAborted(target.signal);
          return selected;
        },
        readWorkflowDefinition: (ref) => deps.readWorkflowDefinition(ref, target.signal),
        readLaunchProfile: (profileId) => deps.readLaunchProfile(profileId, target.signal),
        jobPresetWorkSettings: deps.jobPresetWorkSettings,
        ...(deps.readDefaultSessionAgentTarget ? { readDefaultSessionAgentTarget: () => deps.readDefaultSessionAgentTarget!(target) } : {}),
        sessionActionPermissionDefaults: deps.sessionActionPermissionDefaults,
        ...(deps.readScheduledRoleManagedDefaults ? { readScheduledRoleManagedDefaults: project => deps.readScheduledRoleManagedDefaults!(project, target) } : {}),
        readScheduledRoleAgentInventory,
        ...(deps.readSetupConnectedServiceFacts ? { readSetupConnectedServiceFacts: (choices, agentTarget, overrides) =>
          deps.readSetupConnectedServiceFacts!(choices, agentTarget, overrides, target) } : {}),
        readActionContract,
        ...(localFixedRead ? {
          readFixedReadConnectedAccount: async (
            { actionId, input }: Parameters<NonNullable<Materialization['effects']['readFixedReadConnectedAccount']>>[0],
          ) => {
            const refuse = (errorCode: string): never => {
              throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
            };
            if (actionId !== target.fixedReadActionId) return refuse('source_unavailable');
            const contract = await readActionContract(actionId);
            const schema = contract?.inputSchema;
            if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return refuse('source_unavailable');
            const account = readWorkflowFixedReadActionAccountRefV1({ actionId, input });
            if (!account) return refuse('plugin_host_access_resource_not_selected');
            if (!isValidPluginJsonSchemaValue(compilePluginJsonSchema(schema), input)) {
              return refuse('plugin_action_input_schema_invalid');
            }
            const reviewed = await localFixedRead.readConnectedAccount(account, target.signal);
            throwIfAborted(target.signal);
            return reviewed ?? refuse('plugin_host_access_resource_not_selected');
          },
        } : {}),
        readSessionWorkspaceWrites: async sessionId => {
          throwIfAborted(target.signal);
          const metadata = (await readSession(sessionId))?.metadata;
          const roleId = readSessionWorkspaceWriteRoleSourceIdV1(metadata);
          const layers = roleId ? await deps.readRoleSelection(roleId, target.signal) : undefined;
          throwIfAborted(target.signal);
          return readSessionWorkspaceWritesV1(metadata, layers);
        },
        resolveSessionTarget: async (value) => {
          throwIfAborted(target.signal);
          const serverId = deps.serverIdentityId ?? deps.serverId;
          if (!serverId || !deps.serverId) return null;
          const address = ActionSessionAddressV1Schema.safeParse(typeof value === 'string'
            ? { serverId, sessionId: value } : value);
          if (!address.success) return null;
          if (address.data.serverId !== serverId && address.data.serverId !== deps.serverId
            && !await deps.isHomeEquivalent(address.data.serverId)) return null;
          const authorized = await readSession(address.data.sessionId);
          throwIfAborted(target.signal);
          return authorized ? { address: { serverId: address.data.serverId, sessionId: authorized.target.sessionId }, machineId: authorized.machineId } : null;
        },
        resolveTargetAvailability: async (leaf, { sessionIds, selectionAlreadyAdmitted, launchProfile, presetAlreadyAdmitted, freshSessionPool }) => {
          const unavailable = (reason: WorkflowTargetUnavailableDetailsV1['reason'],
            facts: Pick<WorkflowTargetUnavailableDetailsV1, 'agentId' | 'errorCode' | 'platformReason'> = {}): WorkflowTargetUnavailableDetailsV1 => (
            { code: 'target_unavailable', reason, ...facts }
          );
          const participant = leaf.participant;
          if (participant) {
            const serverId = deps.serverIdentityId ?? deps.serverId;
            const participantServerId = participant.kind === 'session'
              ? participant.session.serverId : participant.launch.executionTarget.serverId;
            if (!deps.serverId || !serverId || participantServerId !== serverId
              && participantServerId !== deps.serverId
              && !await deps.isHomeEquivalent(participantServerId)) {
              return unavailable('selection_unavailable');
            }
            if (participant.kind === 'session') {
              const authorized = await readSession(participant.session.sessionId);
              throwIfAborted(target.signal);
              if (!authorized || authorized.machineId !== participant.machineId) return unavailable('session_unavailable');
            } else if ((leaf.executionTarget.kind !== 'session' && participant.launch.executionTarget.machineId !== target.machineId)
              || participant.launch.directory.kind !== 'path'
              || participant.launch.checkoutCreationDraft != null) {
              return unavailable('selection_unavailable');
            }
          }
          for (const sessionId of sessionIds) {
            const conversation = leaf.selection.conversation;
            const machineId = conversation?.kind === 'existing_session' && conversation.sessionId === sessionId
              ? conversation.machineId : target.machineId;
            const authorized = await readSession(sessionId);
            throwIfAborted(target.signal);
            if (!authorized || authorized.machineId !== machineId) return unavailable('session_unavailable');
          }
          // These leaves do not launch an Agent.
          if (leaf.kind === 'wait' || leaf.kind === 'workflow' || leaf.kind === 'code' || leaf.kind === 'finish') return true;
          if (leaf.actionId) return (await readActionContract(leaf.actionId)) !== null || unavailable('action_unavailable');
          const selection = leaf.selection;
          // Bound Session steps continue that Session's own Agent. Synthetic
          // Action Agent-start checks still require creation inventory.
          if (leaf.kind === 'step' && leaf.executionTarget.kind === 'session'
            && (selection.conversation?.kind === 'origin_session' || selection.conversation?.kind === 'existing_session')) return true;
          // A fresh start on a selected receiver uses the receiver's ordinary Session creation catalog.
          if (leaf.kind === 'step' && leaf.executionTarget.kind === 'session' && sessionIds.length === 0
            && (participant?.kind === 'model' ? participant.launch.executionTarget.machineId !== target.machineId : freshSessionPool)) {
            return true;
          }
          const agentTarget = participant?.kind === 'model' ? participant.launch.agentTarget : selection.agentTarget;
          if (!agentTarget) return unavailable('selection_unavailable');
          const definitionIds = agentTarget.definitionId === undefined ? []
            : deps.deferSessionAgentCatalogToStep && leaf.executionTarget.kind === 'session'
              ? [agentTarget.definitionId] : await readDefinitionIds(true);
          if (agentTarget.definitionId !== undefined && !definitionIds.includes(agentTarget.definitionId)) return unavailable('selection_unavailable');
          const key = buildBackendTargetKeyV2(agentTarget);
          const roster = await readAgentRoster();
          if (!roster) return unavailable('machine_check_failed');
          const entry = Object.entries(roster.projection.agentsById).find(([, agent]) => agent.identity
            && listAgentExecutionTargetsV1(agent.identity, definitionIds).some((executionTarget) => buildBackendTargetKeyV2(executionTarget) === key));
          if (!entry) return unavailable('selection_unavailable');
          const [agentId, agent] = entry;
          if (!selectionAlreadyAdmitted && leaf.kind === 'step' && leaf.executionTarget.kind === 'detached_run'
            && (selection.workspaceWrites === 'deny' || selection.permissionMode === 'read-only')) {
            if (!canKeepBackgroundRunFromWritingV1(agent.capabilities)) return { code: 'role_policy_unenforceable' };
          }
          if (leaf.executionTarget.kind === 'session' && agent.capabilities?.sessions?.open.includes('create') !== true) {
            return unavailable('session_creation_unavailable', { agentId });
          }
          const needsAgentProbe = Boolean(agent.capabilities?.sessions && agentTarget.definitionId === undefined
            && !presetAlreadyAdmitted && !presetNamesAgentProgram(launchProfile, agent.catalogAgentId ?? agentId));
          const needsDetached = leaf.executionTarget.kind !== 'session';
          const readiness = await observeTargetReadiness(roster, agentId, needsAgentProbe, needsDetached);
          const detachedFacts = readiness.detached?.detachedFacts ?? null;
          const detachedBackends = readiness.detached?.detachedBackends ?? null;
          const detachedFeatures = readiness.detached?.detachedFeatures ?? null;
          // The person's own catalog decided about an Agent they set up. The computer lists those of its owner, who may be somebody else.
          const backendAvailable = agentTarget.definitionId !== undefined
            || object(detachedBackends?.[agent.catalogAgentId ?? agentId])?.available === true;
          // A Session-backed detached Run opens the same Agent executable.
          // Declared Run support cannot override the Machine's installation facts.
          // Configured commands and execution-only factories retain their own owners.
          if (needsAgentProbe) {
            const current = readiness.agentProbe?.item;
            if (!current) {
              const failed = readiness.agentProbe?.unavailable;
              return unavailable('agent_probe_failed', { agentId, ...(failed?.errorCode ? { errorCode: failed.errorCode } : {}) });
            }
            if (current.preparation === 'member_not_prepared') {
              unpreparedAgentByCheck.set(leaf, agentId);
              if (leaf.executionTarget.kind !== 'session') {
                return unavailable('detached_execution_unavailable', { agentId, errorCode: current.preparation });
              }
            } else if (!current.installed) return unavailable('agent_not_installed', { agentId });
            if (!current.platform.supported) return unavailable('platform_unsupported', { agentId, platformReason: current.platform.reason });
            if (!current.dependencies.every((dependency) => dependency.installed)) return unavailable('dependency_not_installed', { agentId });
          }
          if (leaf.executionTarget.kind === 'session') return true;
          return (detachedFacts?.available === true && detachedFeatures?.detachedScope === true && backendAvailable)
            || unavailable('detached_execution_unavailable', { agentId });
        },
      },
    };
  };
}
