import { z } from '../../zodRuntimePolicy.js';
import { formatGovernanceApprovalSummary } from './definition.js';
import { lazyActionSpecArray , type ActionSpecArrayConcat } from '../lazyActionSpecValue.js';
import { MACHINE_PRESET_INPUT_FIELDS, MACHINE_POOL_INPUT_FIELDS, MANAGED_MACHINE_INPUT_FIELDS, MANAGED_RETENTION_UPDATE_APPROVAL_INPUT_HINTS } from './machineInputHints.js';
import { declareDeploymentPreparationScopeV1 } from './deploymentPreparationScope.js';
import { ActionOperationCompletionOutputV1Schema, type ActionCompletionDeclaration } from '../actionCompletion.js';
import { MachineSetupApplyResultV1Schema } from '../../machines/setup/machineSetupOperationV1.js';
import { ActionOperationAcceptedResultSchema } from '../actionExecutionResult.js';
import { PrivateLabelStoredV1Schema } from '../../crypto/privateLabelSchemaV1.js';
import { MachinePoolAudienceV1Schema } from '../../machines/pools/v1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { MACHINE_POOL_ACTION_IDS_V1, MachinePoolActionInputSchemasV1, MachinePoolActionOutputSchemasV1, MachinePoolWireInputSchemasV1, machinePoolActionEndpointPathV1, type MachinePoolActionIdV1 } from '../../machines/pools/actionsV1.js';
import { MACHINE_PRESET_HTTP_ACTION_IDS_V1, MACHINE_PRESET_PREPARE_ACTION_ID_V1, MachinePresetActionInputSchemasV1, MachinePresetActionOutputSchemasV1, machinePresetActionEndpointPathV1 } from '../../machines/managed/machinePresetActionsV1.js';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1, MACHINE_PRESET_CREATE_ACTION_ID_V1, MACHINE_PRESET_UPDATE_ACTION_ID_V1 } from '../../machines/managed/machinePresetActionIdsV1.js';
import { EPHEMERAL_RUNNER_ACTION_IDS_V1, EPHEMERAL_RUNNER_ACTION_TRANSPORTS_V1, EphemeralRunnerActionInputSchemasV1, EphemeralRunnerActionOutputSchemasV1, type EphemeralRunnerActionIdV1 } from '../../ephemeralRunner/actionsV1.js';
import {
  MANAGED_MACHINE_ACTION_IDS_V1,
  ManagedMachineActionInputSchemasV1,
  ManagedMachineActionInvocationInputSchemasV1,
  ManagedMachineActionResultSchemasV1,
  ManagedRetentionUpdateInputV1Schema,
  managedMachineActionEndpointPathV1,
  type ManagedAcquireInputV1,
  type ManagedMachineActionIdV1,
} from '../../machines/managed/actionsV1.js';
import { readManagedAcquireSessionStartV1 } from '../../machines/managed/agentStartV1.js';
import { resolveManagedMachineEnrollmentAdminAccessV1, resolveManagedMachineEnrollmentAgentIsolationV1 } from '../../machines/managed/enrollmentIdentityV1.js';
import { readMachineProvisionerActionRolesV1 } from '../../plugins/contributions/machineProvisioners.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { managedAcquireApprovalPresentation } from './managedAcquireApproval.js';
import { sessionProjectFilesOpenChildrenV1 } from '../../sessions/creation/sessionProjectFilesOpenV1.js';
import {
  isMachineSetupCombinedActionIdV1,
  isMachineSetupOperationActionIdV1,
  isMachineSetupPlanOrApplyActionIdV1,
  isManagedAccountOrMachineControlActionIdV1,
  isManagedAccountPlacedActionIdV1,
  MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1,
  isManagedActionWithoutServerTransportV1,
  isManagedDirectConfirmationActionIdV1,
  isManagedEffectActionIdV1,
  isManagedProvisionerPlacementActionIdV1,
  MACHINE_SETUP_APPLY_ACTION_ID_V1,
  MACHINE_SETUP_PLAN_ACTION_ID_V1,
  MACHINE_SETUP_REMOVE_ACTION_ID_V1,
  MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1,
  MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1,
  MANAGED_ACQUIRE_ACTION_ID_V1,
  MANAGED_AGENT_START_PHASE_V1,
  MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1,
  MANAGED_CANCEL_ACTION_ID_V1,
  MANAGED_EXEC_ACTION_ID_V1,
  MANAGED_GET_ACTION_ID_V1,
  MANAGED_INSPECT_ACTION_ID_V1,
  MANAGED_POWER_SET_ACTION_ID_V1,
  MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
} from '../../machines/managed/actionIdsV1.js';

/** The existing Home result can be replayed without the requester's local opening. */
const presetReadApprovalCustody = {
  approvalResultCustody: 'projected',
  projectObservationOutput: (result: unknown) => {
    const { opened: _opened, ...sealed } = readRecord(result);
    return sealed;
  },
} as const satisfies Pick<PreNormalizedActionSpec, 'approvalResultCustody' | 'projectObservationOutput'>;

const managedMachineCopy = {
  'machines.provisioners.list': ['List machine provisioners', 'See the providers offered for creating a managed Machine on this Home.'],
  'machines.provisioners.check': ['Check machine provisioner', 'Check whether the selected provider is ready to create a managed Machine.'],
  'machines.provisioners.options': ['Get machine provisioner choices', 'See configuration choices for the selected provider before creating a Machine.'],
  'machines.managed.acquire': ['Create managed machine', 'Create a managed Machine with the reviewed provider, price and lifetime, and install Happier.'],
  'machines.managed.credentials.install': ['Install credential delivery', 'Request installation of credential delivery on the selected managed Machine.'],
  'machines.managed.list': ['List managed machines', 'See your managed Machines without starting them.'],
  'machines.managed.get': ['Get managed machine', 'Read the saved information for a managed Machine without waking it.'],
  'machines.managed.birth.get': ['Read managed machine creation source', 'See how a managed Machine was originally created.'],
  'machines.managed.references.get': ['Review managed machine dependencies', 'See which resources depend on this managed Machine before changing or removing it.'],
  'machines.managed.inspect': ['Check managed machine now', 'Check the current state of a managed Machine without waking it. Its owner can choose to include redacted diagnostics.'],
  [MANAGED_EXEC_ACTION_ID_V1]: ['Run command on managed machine', 'Run a command as the selected managed Machine’s guest user and read its output.'],
  'machines.managed.bootstrap.retry': ['Retry Happier installation', 'Try installing Happier again on the same managed Machine.'],
  'machines.managed.setup.skip': ['Continue without setup', 'Continue provisioning the selected Machine without applying its optional setup.', { titleKey: 'managedMachines.creation.skipSetup' }],
  'machines.setup.plan': ['Review machine setup', 'Preview the effects of setup or operating-system package changes on the chosen Machine.'],
  'machines.setup.apply': ['Apply machine setup', 'Request the reviewed setup changes on the selected Machine.'],
  'machines.setup.remove': ['Remove machine setup items', 'Remove reviewed operating-system setup items from the selected Machine while keeping user data and apps.'],
  'machines.setup.updates.apply': ['Apply machine package changes', 'Apply the reviewed package updates or holds. Services may restart during the change.'],
  'machines.setup.updates.rollout': ['Update a fleet of Machines', 'Request the reviewed updates across the selected Machines.'],
  'machines.managed.cancel': ['Cancel managed machine creation', 'Request cancellation of a managed Machine creation and see what cleanup remains.'],
  'machines.managed.power.set': ['Change machine power', 'Request the selected power change for the managed Machine.'],
  'machines.managed.rebuild': ['Rebuild Dev Container', 'Request a rebuild of the selected Dev Container.'],
  'machines.managed.resize': ['Resize managed machine', 'Request a change to the resources assigned to the selected managed Machine.'],
  'machines.managed.retention.update': ['Change when a machine stops', 'Change how long the selected managed Machine stays running.'],
  'machines.managed.delete': ['Delete managed machine', 'Request deletion of the managed Machine from its provider.'],
  'machines.managed.controller.update': ['Move machine management', 'Move responsibility for managing this Machine to another controller.'],
  'machines.managed.retire': ['Hide managed machine with manual responsibility', 'Hide the managed Machine from Happier and take responsibility for managing or deleting it yourself.'],
} as const satisfies Record<ManagedMachineActionIdV1, readonly [title: string, description: string, localization?: Readonly<{ titleKey: string }>]>;

/** Setup acceptance names a finite native operation; it never settles a Workflow leaf. */
function machineSetupCompletion(actionId: typeof MACHINE_SETUP_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_REMOVE_ACTION_ID_V1 | typeof MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1
  | typeof MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1): ActionCompletionDeclaration {
  return {
    awaits: 'action_operations', terminalOutputSchema: ActionOperationCompletionOutputV1Schema,
    launched: (output, context) => {
      const input = ManagedMachineActionInputSchemasV1[actionId].parse(context?.input);
      const accepted = ActionOperationAcceptedResultSchema.safeParse(output);
      const receipt = accepted.success ? accepted.data : MachineSetupApplyResultV1Schema.parse(output);
      return { operations: [{ key: 'setup', serverId: context?.serverId ?? input.homeId,
        machineId: accepted.success ? accepted.data.machineId : input.machineId, operationId: receipt.operationId }] };
    },
    terminal: (_output, operations) => ({ operation: operations[0]!.operation }),
  };
}

function createManagedMachineActionSpecs() {
  return MANAGED_MACHINE_ACTION_IDS_V1.map((actionId): PreNormalizedActionSpec => {
  if (actionId === MANAGED_EXEC_ACTION_ID_V1) return {
    id: actionId,
    title: managedMachineCopy[actionId][0],
    description: 'Run a finite command as the retained guest Machine user and return its output.',
    safety: 'danger', sideEffectClass: 'danger', executionPlacement: 'machine', changesAccount: false,
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority', uiConfirmation: 'direct' },
    originalExecution: { terminalRoot: 'allowed', daemonIngressSurfaces: ['ui', 'cli'] },
    machineRuntimeDemandForInput: (value) => {
      const parsed = ManagedMachineActionInputSchemasV1[MANAGED_EXEC_ACTION_ID_V1].safeParse(value);
      if (!parsed.success) return null;
      const { homeId, managedId } = parsed.data;
      return { target: { kind: 'managed-machine', homeId, managedId } };
    },
    placements: [],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'machines_managed_exec' },
    sessionAllowedOutcome: false,
    cli: { acceptsServerId: true, commands: [{ path: ['machines', 'managed', 'exec'], visibility: 'canonical' }] },
    inputHints: { title: managedMachineCopy[actionId][0], description: managedMachineCopy[actionId][1], fields: MANAGED_MACHINE_INPUT_FIELDS[actionId] },
    inputSchema: ManagedMachineActionInputSchemasV1[actionId],
    outputSchema: ManagedMachineActionResultSchemasV1[actionId],
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'supported', presentation: { onStart: 'current' } },
  };
  const effect = isManagedEffectActionIdV1(actionId);
  const account = isManagedAccountPlacedActionIdV1(actionId);
  return {
    id: actionId, approval: { result: 'required' }, originalExecution: { terminalRoot: 'allowed' },
    ...(isMachineSetupPlanOrApplyActionIdV1(actionId) || isMachineSetupCombinedActionIdV1(actionId) ? { deploymentPreparationScope: declareDeploymentPreparationScopeV1('setup') } : {}),
    ...(isMachineSetupCombinedActionIdV1(actionId) ? { requesterAccountContentDemandForInput: () => true } : {}),
    ...(actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? { hostReviewedChildren: (normalizedInput: unknown) => {
      const input = normalizedInput as ManagedAcquireInputV1;
      // The Start opens the folder it names, so the creation asks for that too. The new Machine doesn't ask again.
      // A Run start stays with the Home, and its computer sends it as its own Action.
      const sessionStart = readManagedAcquireSessionStartV1(input.agentStart);
      const startChildren = sessionStart ? [{ action: 'session.spawn_new' as const, role: 'session.spawn_new' },
        ...sessionProjectFilesOpenChildrenV1(sessionStart)] : [];
      if (!('enrollmentIdentity' in input)) {
        // The preset declaration is private. Its custodian opens the exact
        // admitted carrier before issuing provider children through the
        // opaque-preset reviewed-child owner.
        return startChildren;
      }
      // The guest operands arrive after enrollment. Declare only work already
      // demanded by this normalized creation, without inventing guest inputs.
      return [
        ...(input.reviewedFacts?.provisioner
          ? readMachineProvisionerActionRolesV1(input.reviewedFacts.provisioner)
            .filter(({ role }) => role === 'acquire' || role === 'bootstrap' || role === 'inspect' || role === 'destroy'
              || role === 'exec' || role === 'putFile' || role === 'reconcile' || role === 'cleanup')
            .map(({ action, role }) => ({ action: { pluginId: input.reviewedFacts!.launch.provider.pluginId, localId: action }, role }))
          : []),
        ...(resolveManagedMachineEnrollmentAdminAccessV1(input.enrollmentIdentity)
          ? [{ action: 'machines.setup.adminAccess.set' as const, role: 'machines.setup.adminAccess.set' }] : []),
        ...(resolveManagedMachineEnrollmentAgentIsolationV1(input.enrollmentIdentity)
          ? [{ action: 'machines.agentIsolation.preview' as const, role: 'machines.agentIsolation.preview' },
            { action: 'machines.agentIsolation.set' as const, role: 'machines.agentIsolation.set' }] : []),
        ...startChildren,
      ];
    } } : {}),
    ...(isManagedDirectConfirmationActionIdV1(actionId)
      ? { approvalPolicy: { uiConfirmation: 'direct' as const } }
      : effect ? { approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
    title: managedMachineCopy[actionId][0], ...managedMachineCopy[actionId][2],
    ...(actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? { approvalPresentation: managedAcquireApprovalPresentation } : {}),
    ...(actionId === MANAGED_RETENTION_UPDATE_ACTION_ID_V1 ? {
      approvalPresentation: {
        inputHints: MANAGED_RETENTION_UPDATE_APPROVAL_INPUT_HINTS,
        projectInput: (raw: unknown) => {
          const input = ManagedRetentionUpdateInputV1Schema.parse(raw);
          return 'creationScopeRetention' in input
            ? { ...input, creationScopeRetention: input.creationScopeRetention?.effect ?? 'keep' }
            : input;
        },
      },
    } : {}),
    ...(isMachineSetupOperationActionIdV1(actionId) ? { approvalScope: 'machine' as const } : {}),
    ...({
      'machines.managed.bootstrap.retry': { confirmVerb: { key: 'common.retry', fallback: 'Retry' } },
      // Its own words, not "Cancel": the dialog's dismiss button already says Cancel.
      'machines.managed.cancel': { confirmVerb: { key: 'managedMachines.actions.cancelCreation', fallback: 'Cancel creation' } },
      'machines.setup.apply': { confirmVerb: { key: 'common.run', fallback: 'Run' } },
      'machines.setup.remove': { confirmVerb: { key: 'common.remove', fallback: 'Remove' } },
      'machines.setup.updates.apply': { confirmVerb: { key: 'common.run', fallback: 'Run' } },
      'machines.managed.rebuild': { confirmVerb: { key: 'common.update', fallback: 'Update' } },
      'machines.managed.delete': { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true },
      'machines.managed.retire': { confirmVerb: { key: 'common.remove', fallback: 'Remove' } },
    } as Partial<Record<typeof actionId, Pick<PreNormalizedActionSpec, 'confirmVerb' | 'irreversible'>>>)[actionId],
    description: actionId === MANAGED_ACQUIRE_ACTION_ID_V1
      ? 'Create Account-owned compute and install Happier using the reviewed provider, price and lifetime on the selected Home. For a one-off selection, read descriptor.launchSchema on the selected entry from machines.provisioners.list and resolve its options with machines.provisioners.options. Supply schema-shaped launch.choices; an option display label is not a launch input. Retain the reviewed facts from that configuration.'
      : actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
        ? 'Retry installation on the same managed resource using its current enrollment attempt.'
        : actionId === MANAGED_CANCEL_ACTION_ID_V1
          ? 'Cancel the admitted creation request and retain the resulting resource cleanup disposition.'
          : actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
            ? 'Apply the reviewed setup sources on the exact Machine through current approval and native admission; acceptance does not confirm a native effect.'
          : actionId === MACHINE_SETUP_REMOVE_ACTION_ID_V1
            ? 'Remove only reviewed, declared, native-owned setup or software effects on this Machine; apps, scripts, toolchains and user data are not removal operands.'
          : actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1
            ? 'Review setup or OS updates on the exact Machine. To prepare a package hold or release, use mode effects and supply updates.scope all and updates.hold with the package name and operation hold or release. Pass the returned OS update plan to machines.setup.updates.apply. An API token plans one computer at a time: call this once per computer, on that computer, then pass all plans to machines.setup.apply together.'
          : actionId === MACHINE_SETUP_UPDATES_APPLY_ACTION_ID_V1
            ? 'Apply the exact reviewed OS update, package hold or release plan from machines.setup.plan. Package updates may restart services. This operation never reboots the Machine.'
          : actionId === MANAGED_POWER_SET_ACTION_ID_V1
            ? 'Apply the admitted power intent to the retained native resource; acceptance does not confirm a native effect.'
          : actionId === MANAGED_INSPECT_ACTION_ID_V1
            ? 'Check the retained resource without starting or waking compute. Set includeGuestDiagnostics to read redacted daemon logs as its custodian; unavailable transport or guest identity is returned explicitly.'
          : effect ? `${managedMachineCopy[actionId][0]} on the retained resource through its admitted operation; acceptance does not confirm a native effect.`
            : `${managedMachineCopy[actionId][0]} on the exact Home without starting or waking compute.`,
    safety: effect ? 'danger' : 'safe',
    returnsContent: 'none',
    sideEffectClass: effect ? 'danger' : 'read', changesAccount: effect,
    executionPlacement: account ? 'account' : 'machine',
    ...(isManagedAccountOrMachineControlActionIdV1(actionId)
      ? { executionPlacements: ['account', 'machine'] as const } : {}),
    ...(actionId === MANAGED_CONTROLLER_UPDATE_ACTION_ID_V1 ? {
      executionPlacementForInput: (input: unknown) =>
        input && typeof input === 'object' && 'controller' in input && input.controller ? 'machine' as const : 'account' as const,
    } : {}),
    ...(isManagedProvisionerPlacementActionIdV1(actionId) ? {
      executionPlacements: ['account', 'machine'] as const,
      executionPlacementForInput: (input: unknown) => {
        if (!input || typeof input !== 'object') return 'account' as const;
        if ('controller' in input && input.controller !== undefined) return 'machine' as const;
        const selection = 'selection' in input ? input.selection : undefined;
        return selection && typeof selection === 'object' && 'controller' in selection && selection.controller !== undefined
          ? 'machine' as const : 'account' as const;
      },
    } : {}),
    placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: actionId.replaceAll('.', '_'), voiceClientToolName: actionId.replaceAll('.', '_'), rpcMethod: actionId },
    cli: { acceptsServerId: true, commands: [{ path: actionId.split('.'), visibility: 'canonical' }] },
    inputHints: { title: managedMachineCopy[actionId][0], description: managedMachineCopy[actionId][1], fields: MANAGED_MACHINE_INPUT_FIELDS[actionId] },
    inputSchema: ManagedMachineActionInvocationInputSchemasV1[actionId],
    outputSchema: ManagedMachineActionResultSchemasV1[actionId],
    ...(actionId === MANAGED_GET_ACTION_ID_V1 ? presetReadApprovalCustody : {}),
    ...(isMachineSetupOperationActionIdV1(actionId)
      ? { completion: machineSetupCompletion(actionId) } : {}),
    // These receipts describe preparation and dispatch, before any Machine applies the change.
    ...((actionId === MANAGED_ACQUIRE_ACTION_ID_V1 || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
      || actionId === 'machines.setup.apply' || actionId === 'machines.setup.remove'
      || actionId === 'machines.setup.updates.apply' || actionId === 'machines.setup.updates.rollout')
      ? { sessionAllowedOutcome: false as const } : {}),
    ...(isManagedActionWithoutServerTransportV1(actionId) ? {} : {
      serverTransport: { method: 'POST' as const, path: managedMachineActionEndpointPathV1(actionId) },
    }),
    ...(effect ? { operation: {
      version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'detail' },
    } as const } : {}),
    ...(actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? { operationReentry: (snapshot) => (
      snapshot.state === 'running' && snapshot.observation?.kind === 'outcome_uncertain' ? 'reinvoke'
        // The computer joined and only its Session Start failed. Home returns that computer for the
        // same request, and the computer's own Start decides whether it may run again.
        : snapshot.state === 'failed' && snapshot.progress?.kind === 'phase' && snapshot.progress.phase === MANAGED_AGENT_START_PHASE_V1 ? 'fresh'
        // No computer was reached. Home admits one computer for the same request, however often it is asked.
        : snapshot.state === 'failed' && !snapshot.domainRef ? 'fresh'
        : snapshot.state === 'succeeded' || snapshot.state === 'failed' || snapshot.state === 'cancelled' ? 'replay' : 'refuse'
    ) } : actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 ? { operationReentry: (snapshot) => (
      snapshot.observation?.kind === 'outcome_uncertain' || snapshot.state === 'failed' || snapshot.state === 'cancelled' ? 'fresh'
        : snapshot.state === 'succeeded' ? 'replay' : 'refuse'
    ) } : {}),
  };
});
}

export const MANAGED_MACHINE_ACTION_SPECS: ReturnType<typeof createManagedMachineActionSpecs> = lazyActionSpecArray(createManagedMachineActionSpecs);


export const MACHINE_PRESET_ACTION_SPECS: ActionSpecArrayConcat<readonly [
  PreNormalizedActionSpec[],
]> = lazyActionSpecArray(() => Object.freeze([
  {
    id: MACHINE_PRESET_PREPARE_ACTION_ID_V1, executionPlacement: 'machine',
    originalExecution: { terminalRoot: 'allowed', daemonIngressSurfaces: ['ui', 'cli'] },
    approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Prepare Machine preset',
    description: 'Build a prepared image for this preset on the selected machine. Provider build and artifact storage charges may apply.',
    approvalPresentation: { summary: (_input, context) => formatGovernanceApprovalSummary(context,
      { kind: 'machinePresetPrepare' }, () => 'Build a prepared image for this preset. Provider build and artifact storage charges may apply.') },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'machines_presets_prepare', voiceClientToolName: 'machines_presets_prepare',
      rpcMethod: MACHINE_PRESET_PREPARE_ACTION_ID_V1 },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    cli: { acceptsServerId: true, commands: [{ path: ['machines', 'presets', 'prepare'], visibility: 'canonical' }] },
    inputHints: { title: 'Prepare Machine preset', description: 'Build an image from this Machine preset. The provider may charge for building or storing it.', fields: MACHINE_PRESET_INPUT_FIELDS[MACHINE_PRESET_PREPARE_ACTION_ID_V1] },
    inputSchema: MachinePresetActionInputSchemasV1[MACHINE_PRESET_PREPARE_ACTION_ID_V1],
    outputSchema: MachinePresetActionOutputSchemasV1[MACHINE_PRESET_PREPARE_ACTION_ID_V1],
    operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'detail' } },
  } satisfies PreNormalizedActionSpec,
  ...(MACHINE_PRESET_HTTP_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => {
    const verb = id.slice('machines.presets.'.length);
    const read = id === 'machines.presets.list' || id === 'machines.presets.get';
    const title = `${verb[0]!.toUpperCase()}${verb.slice(1)} Machine preset`;
    const personDescription = {
    'machines.presets.list': 'See the Machine presets available to your Account on this Home.',
    'machines.presets.get': 'Read a Machine preset you can access, including its setup and secret references without secret values.',
    'machines.presets.create': 'Save selected setup from a Machine as a preset for future Machines.',
    'machines.presets.update': 'Change the preset used for future Machines. Existing Machines keep their setup.',
    'machines.presets.archive': 'Hide a preset from choices for new Machines. Machines already created keep their setup.',
    'machines.presets.restore': 'Make an archived preset available again when creating Machines.',
    }[id];
    return {
      id, executionPlacement: 'account', approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'direct' }, title, description: `${title} on the exact authenticated Home. ${read
        ? 'The host adds opened content for end-to-end encrypted presets you can open with your Account key, including Team presets. Saved Secret bindings stay references.'
        : id === MACHINE_PRESET_CREATE_ACTION_ID_V1
          ? 'Save retained Setup as a new preset from a signed-in Account. API tokens cannot use retained Setup capture. Pass the Machine and desiredRevision from Setup Plan, and the selected source references without setup or presetContentOverride.'
          : 'Preset changes affect future machines only.'}`,
      returnsContent: 'none',
      safety: read ? 'safe' : 'danger', sideEffectClass: read ? 'read' : 'danger', changesAccount: !read, placements: [],
      ...(read ? presetReadApprovalCustody : {}),
      bindings: { mcpToolName: `machines_presets_${verb}`, voiceClientToolName: `machines_presets_${verb}` },
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
      cli: { acceptsServerId: true, commands: [{ path: ['machines', 'presets', verb], visibility: 'canonical' }] },
      inputHints: { title, description: personDescription, fields: MACHINE_PRESET_INPUT_FIELDS[id] },
      ...(id === MACHINE_PRESET_UPDATE_ACTION_ID_V1 ? { approvalPresentation: {
        clearInputPaths: ['patch.controller', 'patch.controllerPoolId', 'patch.retention',
          'patch.wakeOnAcceptedMessage', 'patch.simultaneousLimit', 'patch.stopWhenQuiet', 'patch.workflowRunEndEffect'],
        inputHints: { title, fields: MACHINE_PRESET_INPUT_FIELDS[id].map(field =>
          field.path === 'patch.controllerPoolId' ? { ...field, title: 'Controller pool' } : field) },
      } } : {}),
      inputSchema: MachinePresetActionInputSchemasV1[id], outputSchema: MachinePresetActionOutputSchemasV1[id],
      serverTransport: { method: 'POST', path: machinePresetActionEndpointPathV1(id) },
      ...(id === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 ? {
        requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
      } : id === MACHINE_PRESET_CREATE_ACTION_ID_V1 ? {
        requesterAccountContentDemandForInput: input => 'capture' in readRecord(input),
      } : {}),
    };
  }) satisfies readonly PreNormalizedActionSpec[]),
] as const));


export const EPHEMERAL_RUNNER_ACTION_SPECS: ActionSpecArrayConcat<readonly [
  PreNormalizedActionSpec[],
]> = lazyActionSpecArray(() => Object.freeze([
  ...(EPHEMERAL_RUNNER_ACTION_IDS_V1.map((actionId): PreNormalizedActionSpec => {
    const titles: Record<EphemeralRunnerActionIdV1, string> = {
      'sessions.runner.activation.create': 'Create Temporary computer request',
      'sessions.runner.activation.get': 'Get Temporary computer request',
      'sessions.runner.activation.cancel': 'Cancel Temporary computer request',
    };
    const isRead = actionId === 'sessions.runner.activation.get';
    return {
      id: actionId, executionPlacement: 'account', approval: isRead ? { result: 'required' } : { result: 'optional', flow: 'deferred' },
      title: titles[actionId],
      description: `${titles[actionId]} on the exact authenticated Home.`,
      safety: actionId === 'sessions.runner.activation.cancel' ? 'danger' : 'safe',
      sideEffectClass: isRead ? 'read' : actionId === 'sessions.runner.activation.cancel' ? 'danger' : 'write', changesAccount: !isRead,
      placements: [],
      bindings: {},
      surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
      inputHints: { title: titles[actionId], fields: [] },
      inputSchema: EphemeralRunnerActionInputSchemasV1[actionId],
      outputSchema: EphemeralRunnerActionOutputSchemasV1[actionId],
      serverTransport: EPHEMERAL_RUNNER_ACTION_TRANSPORTS_V1[actionId],
    };
  }) satisfies readonly PreNormalizedActionSpec[]),
] as const));


export const MACHINE_POOL_ACTION_SPECS: ActionSpecArrayConcat<readonly [
  PreNormalizedActionSpec[],
]> = lazyActionSpecArray(() => Object.freeze([
  ...(MACHINE_POOL_ACTION_IDS_V1.map((actionId): PreNormalizedActionSpec => {
    const verb = actionId.slice('machines.pools.'.length);
    const isDelete = actionId === 'machines.pools.delete';
    const isRead = actionId === 'machines.pools.list'
      || actionId === 'machines.pools.get'
      || actionId === 'machines.pools.resolve';
    const copy = {
      'machines.pools.list': ['List Machine Pools', 'See the Machine Pools available on this Home.'],
      'machines.pools.get': ['Get Machine Pool', 'Read a Machine Pool’s saved configuration.'],
      'machines.pools.create': ['Create Machine Pool', 'Create a Machine Pool on this Home.'],
      'machines.pools.update': ['Update Machine Pool', 'Change the configuration of an existing Machine Pool.'],
      'machines.pools.delete': ['Delete Machine Pool', 'Delete the selected Machine Pool.'],
      'machines.pools.resolve': ['Resolve Machine Pool target', 'See which Machine a pool would select for the requested work. A start_preset answer names a saved preset to start: create the Session with that preset and this pool’s poolId in its placement.'],
    } as const satisfies Record<MachinePoolActionIdV1, readonly [title: string, description: string]>;
    return {
      id: actionId, executionPlacement: 'account', approval: isRead ? { result: 'required' } : { result: 'optional', flow: 'deferred' },
      ...(isDelete ? { approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
      ...(isDelete ? { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true as const } : {}),
      title: copy[actionId][0],
      description: `${copy[actionId][0]} on the authenticated Home.`,
      safety: isDelete ? 'danger' : 'safe',
      sideEffectClass: isDelete ? 'danger' : isRead ? 'read' : 'write', changesAccount: !isRead,
      // These answer with the group's private name, which a computer opens with the requester's own Account content.
      ...(isDelete || actionId === 'machines.pools.resolve' ? {} : {
        requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine' }),
      placements: [],
      bindings: { mcpToolName: `machines_pools_${verb}` },
      surfaces: {
        ui: true,
        voice: false,
        agent: true,
        mcp: true,
        cli: true,
        rpc: false,
      },
      cli: {
        acceptsServerId: true,
        commands: [{
          path: ['machines', 'pools', verb],
          visibility: 'canonical',
        }],
      },
      inputHints: { title: copy[actionId][0], description: copy[actionId][1], fields: MACHINE_POOL_INPUT_FIELDS[actionId] },
      ...(verb === 'create' || verb === 'update' ? { approvalPresentation: {
        clearInputPaths: ['description'],
        referenceForField: (field, value, input) => {
          if ((field !== 'name' && field !== 'description') || !input || typeof input !== 'object'
              || !('poolId' in input) || typeof input.poolId !== 'string') return undefined;
          const stored = PrivateLabelStoredV1Schema.safeParse(value);
          if (!stored.success) return undefined;
          const audience = MachinePoolAudienceV1Schema.safeParse('audience' in input ? input.audience : undefined);
          const owner = audience.success ? audience.data.kind === 'team' ? 'teamPool' : 'privatePool'
            : verb === 'update' && 'expectedRevision' in input && typeof input.expectedRevision === 'number'
              ? { kind: 'retainedPool' as const, expectedRevision: input.expectedRevision } : 'privatePool';
          return { kind: 'privateLabel', id: input.poolId, field, stored: stored.data, owner };
        },
      } } : {}),
      inputSchema: MachinePoolActionInputSchemasV1[actionId],
      outputSchema: MachinePoolActionOutputSchemasV1[actionId],
      serverTransport: {
        method: 'POST',
        path: machinePoolActionEndpointPathV1(actionId),
        ...(verb === 'create' || verb === 'update' || isDelete
          ? { inputSchema: MachinePoolWireInputSchemasV1[actionId] }
          : {}),
      },
    };
  }) satisfies readonly PreNormalizedActionSpec[]),
] as const));
