import { readRecord } from '../../inputs/inputRecords.js';
import { lazyActionSpecArray, lazyActionSpecRecord } from '../lazyActionSpecValue.js';
import { readBrowserActionInputHintFields, readComputerActionInputHintFields } from './remoteControlInputHints.js';
import { z } from '../../zodRuntimePolicy.js';

import { RuntimeActionIdV1Schema, isBrowserBridgeActionIdV1, isBrowserExtensionActionIdV1, isBrowserProfileActionIdV1, isComputerVoiceShareActionId, type RuntimeActionIdV1 } from '../actionIds.js';
import { COMPUTER_RECORDING_ACTION_IDS_V1 } from '../recordingActionIds.js';
import type { PreNormalizedActionSpec, PreNormalizedActionSurfaces } from '../actionSpecs.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { MOUNTED_BROWSER_DIAGNOSTICS_ACTION_IDS } from '../../browser/automation/reverseDispatchV1.js';
import { voiceBrowserAutomationOperandsV1Schema } from '../../browser/automation/v1.js';
import { ComputerRecordingVoiceStartOperandsV1Schema } from '../../computer/recording.js';
import { BrowserHttpUrlV1Schema } from '../../browser/url.js';
import { RUNTIME_DANGER_ACTION_IDS } from '../danger.js';
import { runtimeActionSideEffectClass } from '../safety.js';
import { isRuntimeActionExecutorReal, resolveRuntimeActionSurfaces } from '../surfaces.js';
import {
  BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS,
  BROWSER_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  BROWSER_RUNTIME_ACTION_SPEC_FAMILY,
  BROWSER_RUNTIME_ACTION_INPUT_HINT_FIELDS,
  BROWSER_ANNOTATION_HOST_ACTION_IDS,
} from './browser.js';
import type { RuntimeActionSpecFamily } from './common.js';
import { BROWSER_HAR_SAVE_ACTION_ID_V1, isBrowserVoiceActionIdV1, readBrowserVoiceActionBindingV1, type BrowserBridgeActionIdV1 } from '../actionIdsBrowser.js';
import {
  COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS,
  COMPUTER_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  COMPUTER_RUNTIME_ACTION_SPEC_FAMILY,
  projectComputerCaptureObservation,
  projectComputerObservationInput,
  projectComputerRecordingAttachObservation,
  computerTargetSelectionNarrowing,
  COMPUTER_TARGET_APPROVAL_REVIEWS,
} from './computer.js';
import {
  LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS,
  LOCAL_SERVICES_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  LOCAL_SERVICES_RUNTIME_ACTION_SPEC_FAMILY,
  LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS,
  createLocalServiceActionCliProjection,
  resolveLocalServiceDomainActionRpcBinding,
  resolveLocalServiceActionKindForRuntimeActionId,
} from './localServices.js';
import {
  PEER_MEDIATION_RUNTIME_ACTION_INPUT_SCHEMAS,
  PEER_MEDIATION_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  PEER_MEDIATION_RUNTIME_ACTION_SPEC_FAMILY,
} from './peerMediation.js';
import {
  SIMULATOR_RUNTIME_ACTION_INPUT_SCHEMAS,
  SIMULATOR_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  SIMULATOR_RUNTIME_ACTION_SPEC_FAMILY,
} from './simulator.js';

/** What outlives the Session on the owner's computer: browser profiles and their sign-ins and extensions, what is installed for every browser, and a preview published as the owner. */
const RUNTIME_ACCOUNT_CHANGING_ACTION_IDS: ReadonlySet<RuntimeActionIdV1> = new Set<RuntimeActionIdV1>([
  'browser.profile.create', 'browser.profile.delete', 'browser.profile.logins.import',
  'browser.extensions.install', 'browser.extensions.update', 'browser.extensions.enable', 'browser.extensions.disable', 'browser.extensions.remove',
  'browser.bridge.installHost', 'browser.bridge.removeHost', 'browser.sandbox.install', 'localServices.publicPreview.create',
]);

const RUNTIME_ACTION_SPEC_FAMILIES: readonly RuntimeActionSpecFamily[] = Object.freeze([
  COMPUTER_RUNTIME_ACTION_SPEC_FAMILY,
  BROWSER_RUNTIME_ACTION_SPEC_FAMILY,
  LOCAL_SERVICES_RUNTIME_ACTION_SPEC_FAMILY,
  PEER_MEDIATION_RUNTIME_ACTION_SPEC_FAMILY,
  SIMULATOR_RUNTIME_ACTION_SPEC_FAMILY,
]);

function mergeRuntimeActionTextMaps<Text>(
  readMap: (family: RuntimeActionSpecFamily) => Readonly<Partial<Record<RuntimeActionIdV1, Text>>> | undefined,
): Readonly<Partial<Record<RuntimeActionIdV1, Text>>> {
  return Object.freeze(Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family) => readMap(family) ?? {})));
}

const RUNTIME_ACTION_SESSION_ALLOWED_OUTCOMES = mergeRuntimeActionTextMaps(family => family.sessionAllowedOutcomes);
const RUNTIME_ACTION_TITLES = mergeRuntimeActionTextMaps((family) => family.titles);
function readRuntimeActionAgentMachineReach(actionId: RuntimeActionIdV1, sideEffectClass: string) {
  const family = RUNTIME_ACTION_SPEC_FAMILIES.find((candidate) => Object.hasOwn(candidate.titles, actionId))?.agentMachineReach;
  return family?.exceptions?.[actionId] ?? (family?.readsShowMachine && sideEffectClass === 'read' ? 'drive' as const : undefined);
}
const RUNTIME_ACTION_DESCRIPTIONS = mergeRuntimeActionTextMaps((family) => family.descriptions);
const RUNTIME_ACTION_AGENT_GUIDANCE = mergeRuntimeActionTextMaps((family) => family.agentGuidance);
const RUNTIME_ACTION_RETURNS_CONTENT: NonNullable<RuntimeActionSpecFamily['returnsContent']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.returnsContent ?? {})),
);
const RUNTIME_ACTION_ORIGINAL_EXECUTION: NonNullable<RuntimeActionSpecFamily['originalExecution']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.originalExecution ?? {})),
);
const RUNTIME_ACTION_CONFIRMATION_FACTS: NonNullable<RuntimeActionSpecFamily['confirmationFacts']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.confirmationFacts ?? {})),
);
const RUNTIME_ACTION_OBSERVATION_OUTPUTS: NonNullable<RuntimeActionSpecFamily['observationOutputs']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.observationOutputs ?? {})),
);
const RUNTIME_ACTION_APPROVAL_POLICIES: NonNullable<RuntimeActionSpecFamily['approvalPolicies']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.approvalPolicies ?? {})),
);
const RUNTIME_ACTION_APPROVAL_TECHNICAL_INPUT_PATHS: NonNullable<RuntimeActionSpecFamily['approvalTechnicalInputPaths']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.approvalTechnicalInputPaths ?? {})),
);
const RUNTIME_ACTION_TECHNICAL_RESULT_PATHS: NonNullable<RuntimeActionSpecFamily['technicalResultPaths']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.technicalResultPaths ?? {})),
);
const RUNTIME_ACTION_APPROVAL_SUMMARIES: NonNullable<RuntimeActionSpecFamily['approvalSummaries']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.approvalSummaries ?? {})),
);
const RUNTIME_ACTIONS_RETAINING_APPROVAL_INPUT: ReadonlySet<RuntimeActionIdV1> = new Set(
  RUNTIME_ACTION_SPEC_FAMILIES.flatMap((family: RuntimeActionSpecFamily) => family.approvalRetainsInput ?? []),
);
const RUNTIME_ACTION_APPROVAL_INPUT_HINTS: NonNullable<RuntimeActionSpecFamily['approvalInputHints']> = Object.freeze(
  Object.assign({}, ...RUNTIME_ACTION_SPEC_FAMILIES.map((family: RuntimeActionSpecFamily) => family.approvalInputHints ?? {})),
);

/**
 * The sole aggregate runtime-schema owner. Family maps retain literal schema
 * carriers and this exhaustive merge gives the Action registry one concrete
 * input/output schema for every runtime id — no prefix fallback or unknown
 * public result carrier remains.
 */
type RuntimeActionInputSchemas = Readonly<
  typeof COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS
  & typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS
  & typeof LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS
  & typeof PEER_MEDIATION_RUNTIME_ACTION_INPUT_SCHEMAS
  & typeof SIMULATOR_RUNTIME_ACTION_INPUT_SCHEMAS
>;

type RuntimeActionOutputSchemas = Readonly<
  typeof COMPUTER_RUNTIME_ACTION_OUTPUT_SCHEMAS
  & typeof BROWSER_RUNTIME_ACTION_OUTPUT_SCHEMAS
  & typeof LOCAL_SERVICES_RUNTIME_ACTION_OUTPUT_SCHEMAS
  & typeof PEER_MEDIATION_RUNTIME_ACTION_OUTPUT_SCHEMAS
  & typeof SIMULATOR_RUNTIME_ACTION_OUTPUT_SCHEMAS
>;

export const RUNTIME_ACTION_INPUT_SCHEMAS: RuntimeActionInputSchemas = lazyActionSpecRecord(() => Object.freeze({
  ...COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS,
  ...BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS,
  ...LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS,
  ...PEER_MEDIATION_RUNTIME_ACTION_INPUT_SCHEMAS,
  ...SIMULATOR_RUNTIME_ACTION_INPUT_SCHEMAS,
} as const satisfies Readonly<Record<RuntimeActionIdV1, z.ZodMiniType>>));

export const RUNTIME_ACTION_OUTPUT_SCHEMAS: RuntimeActionOutputSchemas = lazyActionSpecRecord(() => Object.freeze({
  ...COMPUTER_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  ...BROWSER_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  ...LOCAL_SERVICES_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  ...PEER_MEDIATION_RUNTIME_ACTION_OUTPUT_SCHEMAS,
  ...SIMULATOR_RUNTIME_ACTION_OUTPUT_SCHEMAS,
} as const satisfies Readonly<Record<RuntimeActionIdV1, z.ZodMiniType>>));

// UX-3: the fail-closed projection-contract copy belongs only to runtime actions whose executor is
// not yet real. Enabled runtime actions surface human-facing copy from the family maps.
const RUNTIME_ACTION_PROJECTION_CONTRACT_DESCRIPTION =
  'Runtime-unification action projection contract. It remains fail-closed until the owning runtime adapter enables a concrete surface and executor.';
const RUNTIME_ACTION_PROJECTION_CONTRACT_HINT_DESCRIPTION =
  'No UI, tool, RPC, or SDK surface is enabled until the runtime owner wires a real executor and feature gate.';

type RuntimeActionSpecFor<
  TActionId extends RuntimeActionIdV1,
  TInputSchema extends z.ZodMiniType,
  TOutputSchema extends z.ZodMiniType,
> = Omit<PreNormalizedActionSpec, 'id' | 'inputSchema' | 'outputSchema' | 'surfaces'> & Readonly<{
  id: TActionId;
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
  surfaces: PreNormalizedActionSurfaces;
}>;

const BROWSER_BRIDGE_CLI_VERBS: Readonly<Record<BrowserBridgeActionIdV1, string>> = {
  'browser.bridge.status': 'status',
  'browser.bridge.installHost': 'install',
  'browser.bridge.removeHost': 'remove',
  'browser.bridge.attachTab': 'attach',
  'browser.bridge.detachAll': 'detach-all',
  'browser.bridge.captureToTarget': 'capture',
};

function readBrowserVoiceInputSchema(actionId: string): z.ZodMiniType | null {
  const kind = readBrowserVoiceActionBindingV1(actionId)?.kind;
  if (!kind) return null;
  if (kind === 'openView') return z.strictObject({ url: BrowserHttpUrlV1Schema });
  if (kind === 'listViews' || kind === 'focusView') return z.strictObject({});
  return voiceBrowserAutomationOperandsV1Schema(kind);
}

function createRuntimeActionSpecFor<
  const TActionId extends RuntimeActionIdV1,
  const TInputSchema extends z.ZodMiniType,
  const TOutputSchema extends z.ZodMiniType,
>(params: Readonly<{
  actionId: TActionId;
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
}>): RuntimeActionSpecFor<TActionId, TInputSchema, TOutputSchema> {
  const { actionId } = params;
  const sideEffectClass = runtimeActionSideEffectClass(actionId);
  const agentMachineReach = readRuntimeActionAgentMachineReach(actionId, sideEffectClass);
  const titleCopy = RUNTIME_ACTION_TITLES[actionId];
  const title = typeof titleCopy === 'string' ? titleCopy : titleCopy?.title ?? actionId;
  const executorReal = isRuntimeActionExecutorReal(actionId);
  const humanDescription = RUNTIME_ACTION_DESCRIPTIONS[actionId] ?? title;
  const controlRpcMethod = Object.hasOwn(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS, actionId)
    ? LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS[actionId as keyof typeof LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS] : undefined;
  const controlKind = resolveLocalServiceActionKindForRuntimeActionId(actionId);
  const requiresAnsweringClient = controlKind === 'copy_url'
    || actionId === 'localServices.launcher.openPreview' || actionId === 'localServices.publicPreview.copyUrl';
  const domainRpc = resolveLocalServiceDomainActionRpcBinding(actionId);
  const serviceCli = createLocalServiceActionCliProjection(actionId);
  const browserVoiceInputSchema = readBrowserVoiceInputSchema(actionId);
  return {
    id: actionId, approvalPolicy: { ...RUNTIME_ACTION_APPROVAL_POLICIES[actionId] }, approval: actionId === 'computer.secret.fill' || actionId === 'browser.automation.secret.fill' ? { result: 'required', flow: 'deferred' } : { result: 'required' },
    executionPlacement: actionId === 'browser.workspace.open' || actionId === 'devices.simulator.input.orientation'
      ? 'client' : actionId === 'browser.recording.attachToComposer' ? 'session' : 'machine',
    title,
    sessionAllowedOutcome: RUNTIME_ACTION_SESSION_ALLOWED_OUTCOMES[actionId],
    ...(typeof titleCopy === 'object' ? { titleKey: titleCopy.titleKey } : {}),
    ...(RUNTIME_ACTION_ORIGINAL_EXECUTION[actionId] ? { originalExecution: RUNTIME_ACTION_ORIGINAL_EXECUTION[actionId] } : {}),
    ...RUNTIME_ACTION_CONFIRMATION_FACTS[actionId],
    ...(actionId === BROWSER_HAR_SAVE_ACTION_ID_V1 ? { workspaceWrite: true } : {}),
    description: executorReal ? humanDescription : RUNTIME_ACTION_PROJECTION_CONTRACT_DESCRIPTION,
    safety: RUNTIME_DANGER_ACTION_IDS.has(actionId) ? 'danger' : 'safe',
    placements: [],
    surfaces: {
      ...resolveRuntimeActionSurfaces(actionId),
      ...(actionId === 'localServices.launcher.start' || controlRpcMethod ? { rpc: true, cli: true, voice: !requiresAnsweringClient } : {}),
      ...(domainRpc ? { cli: true, voice: !requiresAnsweringClient, ...(requiresAnsweringClient ? { rpc: false } : {}) } : {}),
    },
    sideEffectClass,
    changesAccount: actionId === 'localServices.launcher.start'
      ? (input: unknown) => (() => {
        const request = readRecord(input);
        return request.environmentBindings !== undefined || request.testSecrets !== undefined;
      })()
      : RUNTIME_ACCOUNT_CHANGING_ACTION_IDS.has(actionId),
    ...(RUNTIME_ACTION_RETURNS_CONTENT[actionId] ? { returnsContent: RUNTIME_ACTION_RETURNS_CONTENT[actionId] } : {}),
    ...(agentMachineReach ? { agentMachineReach } : {}),
    ...(RUNTIME_ACTION_OBSERVATION_OUTPUTS[actionId] ? { projectObservationOutput: RUNTIME_ACTION_OBSERVATION_OUTPUTS[actionId] } : {}),
    outputSchema: params.outputSchema,
    inputSchema: params.inputSchema,
    ...(isBrowserVoiceActionIdV1(actionId) || isComputerVoiceShareActionId(actionId)
      ? { bindings: { voiceActionById: 'mounted_client' as const } } : {}),
    ...(browserVoiceInputSchema ? { surfaceBindings: { voice: {
      inputSchema: browserVoiceInputSchema,
      inputHints: { fields: lazyActionSpecArray(() => readBrowserActionInputHintFields(browserVoiceInputSchema, [])) },
    } } } : {}),
    ...(isComputerVoiceShareActionId(actionId) ? { surfaceBindings: { voice: {
      inputSchema: actionId === 'computer.input'
        ? z.pick(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS['computer.input'], { captureId: true, operation: true, coordinateSpace: true })
        : actionId === COMPUTER_RECORDING_ACTION_IDS_V1.start
          ? ComputerRecordingVoiceStartOperandsV1Schema
          : z.strictObject({}),
      inputHints: { fields: actionId === 'computer.input'
        ? readComputerActionInputHintFields(params.inputSchema).filter(({ path }) => path === 'captureId' || path.startsWith('operation'))
        : [] },
    } } } : {}),
    ...(actionId === 'browser.profile.logins.import' ? {
      bindings: { mcpToolName: 'browser_profile_logins_import' } } : {}),
    ...(isBrowserExtensionActionIdV1(actionId) ? { bindings: { mcpToolName: actionId.replaceAll('.', '_') } } : {}),
    ...(isBrowserBridgeActionIdV1(actionId) ? {
      bindings: { mcpToolName: actionId.replaceAll('.', '_') },
      cli: { acceptsServerId: true as const,
        commands: [{ path: ['browser', 'bridge', BROWSER_BRIDGE_CLI_VERBS[actionId]], visibility: 'canonical' as const }] },
    } : {}),
    ...(isBrowserProfileActionIdV1(actionId) ? { bindings: { mcpToolName: actionId.replaceAll('.', '_') } } : {}),
    ...((BROWSER_ANNOTATION_HOST_ACTION_IDS as readonly string[]).includes(actionId)
      ? { executionPlacement: 'client' as const } : {}),
    ...(actionId === 'browser.context.attachToComposer' ? {
      executionPlacements: ['client', 'machine'] as const,
      executionPlacementForInput: (input: unknown) => typeof input === 'object' && input !== null
        && 'source' in input && input.source === 'activePage' ? 'client' as const : 'machine' as const,
    } : {}),
    ...(actionId === 'browser.context.captureSelectedElement' ? {
      executionPlacements: ['client', 'machine'] as const,
      executionPlacementForInput: (input: unknown) => typeof input === 'object' && input !== null
        && 'pickerResult' in input && input.pickerResult !== undefined ? 'client' as const : 'machine' as const,
    } : {}),
    ...((MOUNTED_BROWSER_DIAGNOSTICS_ACTION_IDS as readonly string[]).includes(actionId) ? {
      executionPlacements: ['client', 'machine'] as const,
      executionPlacementForInput: (input: unknown) => typeof input === 'object' && input !== null
        && 'tier' in input && input.tier === 'injectedPage' ? 'client' as const : 'machine' as const,
    } : {}),
    ...(actionId === 'browser.view.open' ? {
      operation: { version: 1 as const, visibility: 'activity' as const, progress: 'reported' as const,
        presentation: { onStart: 'current' as const } },
    } : {}),
    ...(RUNTIME_ACTION_APPROVAL_TECHNICAL_INPUT_PATHS[actionId] || RUNTIME_ACTION_APPROVAL_SUMMARIES[actionId]
      || COMPUTER_TARGET_APPROVAL_REVIEWS[actionId] ? { approvalPresentation: {
      summary: RUNTIME_ACTION_APPROVAL_SUMMARIES[actionId] ?? (() => null),
      ...(RUNTIME_ACTION_APPROVAL_TECHNICAL_INPUT_PATHS[actionId] ? { technicalInputPaths: RUNTIME_ACTION_APPROVAL_TECHNICAL_INPUT_PATHS[actionId] } : {}),
      ...(RUNTIME_ACTION_TECHNICAL_RESULT_PATHS[actionId] ? { technicalResultPaths: RUNTIME_ACTION_TECHNICAL_RESULT_PATHS[actionId] } : {}),
      ...(RUNTIME_ACTION_APPROVAL_INPUT_HINTS[actionId] ? { inputHints: RUNTIME_ACTION_APPROVAL_INPUT_HINTS[actionId] } : {}),
      ...(RUNTIME_ACTIONS_RETAINING_APPROVAL_INPUT.has(actionId) ? { retainInputOnSettlement: true as const } : {}),
      ...COMPUTER_TARGET_APPROVAL_REVIEWS[actionId] } } : {}),
    ...(actionId === 'computer.target.select' ? { approvalNarrowing: computerTargetSelectionNarrowing } : {}),
    ...(serviceCli ? { cli: serviceCli } : {}),
    ...(domainRpc ? { executionPlacement: 'machine' as const, bindings: { rpcMethod: domainRpc.rpcMethod,
      voiceClientToolName: actionId.replaceAll('.', '_'), mcpToolName: actionId.replaceAll('.', '_') } } : {}),
    ...(actionId === 'localServices.launcher.start' ? {
      executionPlacement: 'machine' as const,
      operation: { version: 1 as const, visibility: 'activity' as const, progress: 'reported' as const,
        presentation: { onStart: 'current' as const } },
      bindings: { rpcMethod: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START, voiceClientToolName: actionId.replaceAll('.', '_'),
        mcpToolName: actionId.replaceAll('.', '_') },
    } : {}),
    ...(controlRpcMethod ? { executionPlacement: 'machine' as const, bindings: { rpcMethod: controlRpcMethod,
      ...(!requiresAnsweringClient ? { voiceClientToolName: actionId.replaceAll('.', '_') } : {}),
      ...(!requiresAnsweringClient ? { mcpToolName: actionId.replaceAll('.', '_') } : {}) } } : {}),
    ...(requiresAnsweringClient ? { executionPlacement: 'client' as const } : {}),
    ...(controlKind === 'copy_url' ? {
      executionPlacements: ['client', 'machine'] as const,
      // The Machine resolves the destination for concrete callers. The invoking UI owns its clipboard.
      executionPlacementForInput: (_input: unknown, _caller: Readonly<{ kind: string }> | undefined, surface: keyof PreNormalizedActionSurfaces) =>
        surface === 'rpc' || surface === 'cli' || surface === 'ui' || surface === 'agent' || surface === 'mcp'
          ? 'machine' as const : 'client' as const,
    } : {}),
    ...(actionId === 'projects.service.relocate' ? {
      executionPlacement: 'machine' as const,
      operation: { version: 1 as const, visibility: 'activity' as const, progress: 'reported' as const,
        presentation: { onStart: 'detail' as const } },
      ...(executorReal ? {
        cli: { commands: [{ path: ['projects', 'service', 'relocate'], visibility: 'canonical' as const }] },
        bindings: { mcpToolName: 'projects_service_relocate', voiceClientToolName: 'projects_service_relocate' },
        examples: { voice: { argsExample: JSON.stringify({
          workspace: { serverId: 'home', refId: 'checkout' },
          sourceMachineId: 'source-machine',
          serviceName: 'web',
          requestId: 'move-web-1',
          currentTarget: {
            kind: 'managed_service',
            managedServiceId: 'web-current',
            machineId: 'source-machine',
            workspaceId: 'checkout',
            cwd: '/workspace',
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } },
          },
          destination: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
          desiredPlacement: {
            workspace: { serverId: 'home', refId: 'checkout' },
            serviceName: 'web',
            expectedRevision: 'absent',
            expected: { kind: 'absent' },
            value: {
              runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
              unavailable: 'fail',
            },
          },
          selectedTarget: { machineId: 'worker-1' },
        }) } },
      } : {}),
    } : {}),
    ...(actionId !== 'computer.secret.fill' && Object.hasOwn(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS, actionId)
      ? { projectObservationInput: projectComputerObservationInput } : {}),
    ...(actionId === 'computer.capture' ? {
      approvalResultCustody: 'projected' as const,
      projectObservationOutput: projectComputerCaptureObservation,
    } : {}),
    ...(actionId === COMPUTER_RECORDING_ACTION_IDS_V1.attachToComposer ? {
      projectObservationOutput: projectComputerRecordingAttachObservation,
    } : {}),
    ...(actionId === 'computer.clipboard.read' || actionId === 'computer.clipboard.write' ? {
      outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }] as const,
      approvalInputCustody: 'live_only' as const,
      approvalResultCustody: 'live_only' as const,
      projectObservationInput: () => ({}),
      projectObservationOutput: () => ({}),
      approvalPresentation: { summary: () => 'Exchange clipboard text with the selected computer. Content stays private to this live invocation.' },
    } : {}),
    ...(RUNTIME_ACTION_AGENT_GUIDANCE[actionId] ? { prompting: { agentGuidance: RUNTIME_ACTION_AGENT_GUIDANCE[actionId] } } : {}),
    inputHints: {
      title,
      description: executorReal ? humanDescription : RUNTIME_ACTION_PROJECTION_CONTRACT_HINT_DESCRIPTION,
      fields: lazyActionSpecArray(() => Object.hasOwn(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, actionId)
        ? readBrowserActionInputHintFields(params.inputSchema, BROWSER_RUNTIME_ACTION_INPUT_HINT_FIELDS[actionId] ?? [])
        : Object.hasOwn(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS, actionId)
          ? readComputerActionInputHintFields(params.inputSchema) : []),
    },
  };
}

function createRuntimeActionSpec(actionId: RuntimeActionIdV1): RuntimeActionSpec {
  return createRuntimeActionSpecFor<RuntimeActionIdV1, RuntimeActionInputSchemas[RuntimeActionIdV1], RuntimeActionOutputSchemas[RuntimeActionIdV1]>({
    actionId,
    inputSchema: RUNTIME_ACTION_INPUT_SCHEMAS[actionId],
    outputSchema: RUNTIME_ACTION_OUTPUT_SCHEMAS[actionId],
  });
}

type RuntimeActionSpec = RuntimeActionSpecFor<
  RuntimeActionIdV1,
  RuntimeActionInputSchemas[RuntimeActionIdV1],
  RuntimeActionOutputSchemas[RuntimeActionIdV1]
>;

export const RUNTIME_ACTION_SPECS: readonly RuntimeActionSpec[] = lazyActionSpecArray(() => Object.freeze(
  RuntimeActionIdV1Schema.options.map(createRuntimeActionSpec),
) satisfies readonly PreNormalizedActionSpec[]);
