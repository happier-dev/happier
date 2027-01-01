import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, type ActionId } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { readSessionFollowReadSessionIdV1 } from '../sessions/follow/actions.js';
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 } from './sessionCapabilitiesActionIdsV1.js';
import { resolveSpawnCapabilitiesPreviewPlacementV1 } from './specs/sessionCapabilities.js';
import type { ExternalActionTargetV1 } from './externalActionApi.js';
import { isRetainedSessionTranscriptActionIdV1 } from './externalActionBindingAuthority.js';
import { callerInputSchema } from './executor/callerInput.js';
import type { ActionExecutorContext } from './executor/types.js';
import { isSessionComposerOptionsRequestV1 } from '../embed/embedSessionOptionsV1.js';
import { isProjectFiniteActionIdV1, TEST_INBOX_CODE_READ_ACTION_ID_V1 } from './projectActionIdsV1.js';
import { readLocalServiceControlActionRequest } from './specs/localServices.js';
import { MACHINE_PROCESSES_ACTION_IDS } from './specs/machineProcessesActionIdsV1.js';
import { isSessionStateFieldActionId } from './sessionStateFieldActions.js';
import { readBotSettingActionTargetV1 } from './settingsDeclarationGetInputV1.js';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, isDeploymentActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { readDeploymentExecutionMachineOperandV1 } from '../deployments/deploymentActionsV1.js';
import { ManagedAcquireInputV1Schema, resolveManagedAcquireReviewV1 } from '../machines/managed/actionsV1.js';
import { PluginSettingsAdministrationActionIdV1Schema, resolvePluginSettingsAdministrationTargetV1 } from '../plugins/settingsAdministration.js';
import { SessionSpawnNewActionAgentAuthoringInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';

const NESTED_SESSION_SELECTOR_ACTION_IDS = new Set<ActionId>([
  'session.continue_with_replay',
]);

// Only declared execution targets participate. Other nested Machine ids can
// describe SOURCE data, reviewed evidence, or a resource on another Machine.
const NESTED_MACHINE_SELECTOR_FIELDS: Readonly<Partial<Record<ActionId, string>>> = {
  'projects.worker.status': 'destination',
  'daemon.filesystem.copy': 'destination',
  'projects.inspect': 'workspace',
  'projects.manifest.update': 'workspace',
  'projects.prepare': 'workspace',
  [TEST_INBOX_CODE_READ_ACTION_ID_V1]: 'projectService',
  'artifact.publish_from_file': 'workspace',
  'peerMediation.observability.subscribe': 'scope',
  'peerMediation.observability.unsubscribe': 'scope',
};

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

type ExternalActionSessionSelectionV1 =
  | Readonly<{ kind: 'none' | 'conflict' }>
  | Readonly<{
    kind: 'exact';
    target: Extract<ExternalActionTargetV1, { kind: 'session' }>;
    bindsEnvelopeSession: boolean;
  }>;

/** Resolves the exact routing operand from schema-admitted Action input. */
export function readExternalActionSessionSelectionV1(
  actionId: ActionId,
  input: Readonly<Record<string, unknown>>,
): ExternalActionSessionSelectionV1 {
  // Process reads use a Session operand to filter the Machine's census.
  if (MACHINE_PROCESSES_ACTION_IDS.some((id) => id === actionId) && getActionSpec(actionId).sideEffectClass === 'read') {
    return { kind: 'none' };
  }

  const bot = readBotSettingActionTargetV1(actionId, input);
  if (bot) return { kind: 'exact', target: { kind: 'session', sessionId: bot.sessionId }, bindsEnvelopeSession: true };

  const followSessionId = readSessionFollowReadSessionIdV1(actionId, input);
  const isExactRetainedTranscript = isRetainedSessionTranscriptActionIdV1(actionId)
    && asRecord(input.source)?.kind === 'runningSession';
  const selectors = [
    followSessionId,
    readNonEmptyString(input.sessionId),
    readNonEmptyString(input.parentSessionId),
    isExactRetainedTranscript ? readNonEmptyString(input.remoteSessionId) : null,
  ];
  if (NESTED_SESSION_SELECTOR_ACTION_IDS.has(actionId)) {
    selectors.push(readNonEmptyString(asRecord(input.replay)?.previousSessionId));
  }
  const sessionIds = [...new Set(selectors.filter((selector): selector is string => selector !== null))];
  if (sessionIds.length > 1) return { kind: 'conflict' };
  const [sessionId] = sessionIds;
  if (!sessionId) return { kind: 'none' };

  return {
    kind: 'exact',
    target: { kind: 'session', sessionId },
    // Machine-placed transcript paging can name an exact Happier Session.
    bindsEnvelopeSession: followSessionId !== null || isExactRetainedTranscript || isSessionStateFieldActionId(actionId)
      || actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 && isSessionComposerOptionsRequestV1(input),
  };
}

/** Reads semantic routing selectors from schema-admitted Action input only. */
export function readActionMachineSelectorIdsV1(
  actionId: ActionId,
  input: Readonly<Record<string, unknown>>,
): readonly string[] {
  // The Action declaration owns runtime destinations, including nested input.
  // Empty context reads authored selection without introducing ambient routing.
  const runtimeDemand = getActionSpec(actionId).machineRuntimeDemandForInput?.(input, {});
  const acquire = actionId === 'machines.managed.acquire' ? ManagedAcquireInputV1Schema.safeParse(input) : null;
  const controllerMachineId = acquire?.success
    ? resolveManagedAcquireReviewV1(acquire.data).controller?.machineId ?? null
    : actionId === 'machines.managed.acquire'
      || actionId === 'machines.provisioners.list'
      || actionId === 'machines.provisioners.check'
      || actionId === 'machines.provisioners.options'
      ? readNonEmptyString(asRecord(input.controller)?.machineId)
      : null;
  const machineId = readNonEmptyString(input.machineId);
  const portablePreview = actionId === SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 && machineId !== null
    && resolveSpawnCapabilitiesPreviewPlacementV1({ machineId }) === 'account';
  const nestedField = NESTED_MACHINE_SELECTOR_FIELDS[actionId];
  const projectChoice = isProjectFiniteActionIdV1(actionId) ? asRecord(input.choice) : null;
  const exactProjectWorker = projectChoice?.kind === 'workers' ? asRecord(projectChoice.destination) : null;
  const settingsActionId = PluginSettingsAdministrationActionIdV1Schema.safeParse(actionId);
  const settingsTarget = settingsActionId.success
    ? resolvePluginSettingsAdministrationTargetV1(settingsActionId.data, input) : null;
  const selectors = [
    runtimeDemand?.target.kind === 'machine' ? runtimeDemand.target.machineId : null,
    controllerMachineId,
    // Key preparation executes on the explicitly selected trusted key holder.
    // Its qualified machineId addresses the managed Resource, not that holder.
    portablePreview || actionId === 'machines.access.prepareKeys' || actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 ? null
      : isDeploymentActionIdV1(actionId) ? readNonEmptyString(readDeploymentExecutionMachineOperandV1(actionId, input))
      : machineId,
    nestedField ? readNonEmptyString(asRecord(input[nestedField])?.machineId) : null,
    exactProjectWorker?.kind === 'machine' ? readNonEmptyString(exactProjectWorker.machineId) : null,
    settingsTarget?.kind === 'daemon' ? settingsTarget.machineId : null,
    readLocalServiceControlActionRequest(actionId, input)?.target.machineId ?? null,
  ];
  return selectors.filter((selector): selector is string => selector !== null);
}

/**
 * Resolves the canonical ExternalActionTargetV1 from Action input using the
 * same bounded selector vocabulary as daemon ingress and CLI External MCP.
 */
export function resolveExternalActionTargetFromInputV1(
  actionId: ActionId,
  rawInput: unknown,
  context?: Pick<ActionExecutorContext, 'actionCaller' | 'surface'>,
): ExternalActionTargetV1 | undefined {
  const spec = getActionSpec(actionId);
  const schema = actionId === 'session.spawn_new'
    ? SessionSpawnNewActionAgentAuthoringInputV2Schema
    : context?.surface === 'agent' || context?.surface === 'mcp'
      ? callerInputSchema(spec, context)
      : spec.inputSchema;
  const parsed = schema.safeParse(rawInput);
  const inputRecord = asRecord(parsed.success ? parsed.data : rawInput);
  if (!inputRecord) return undefined;

  const sessionSelection = readExternalActionSessionSelectionV1(actionId, inputRecord);
  if (sessionSelection.kind === 'exact') return sessionSelection.target;
  if (sessionSelection.kind === 'conflict') return undefined;

  const machineIds = [...new Set(readActionMachineSelectorIdsV1(actionId, inputRecord))];
  if (machineIds.length === 1) {
    return { kind: 'machine', machineId: machineIds[0]! };
  }
  return undefined;
}
