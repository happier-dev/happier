import type { AutomationSubjectKindV1 } from '../automations/automationSubjectV1.js';
import { MACHINES_COMMAND_RUN_ACTION_ID_V1, REPORTS_BOARD_DIGEST_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1, SESSION_LIST_ACTION_ID_V1, type ActionId } from './actionIds.js';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from './actionIdsBrowser.js';
import { WorkflowBrowserSecretFillInputV1Schema } from '../browser/automation/v1.js';
import { WorkflowMachineCommandOutputV1Schema } from '../workflows/commandOutputV1.js';
import { ReportsBoardDigestDeliveryInputV1Schema, ReportsBoardDigestResultV1Schema } from '../reports/reportDigestActionV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { decodeKeysetCursorV1, encodeKeysetCursorV1 } from '../pagination/keysetCursorV1.js';
import {
  findActionSpec,
  findVoiceExecutionActionSpec,
  getActionSpec,
  SecretRequestPublicInputV1Schema,
  isActionEffectHookableV1,
  listVoiceActionBlockSpecs,
  isWorkflowStepActionSpecV1,
  resolveActionPermissionChangingV1,
  isActionSpecSurfacedOn,
  listActionSpecs,
  type ActionInputFieldHint,
  type ActionSpec,
  type ActionSurfaces,
  type VoiceActionTransport,
} from './actionSpecs.js';
import { getCachedActionSpecDeclaration } from './actionSpecNormalization.js';
import {
  actionInputOptionValueSearchText,
  type ActionInputOptionValue,
} from './actionInputHints.js';
import {
  ActionDiscoveryDefinitionSummaryV1Schema,
  ActionDiscoveryDefinitionV1Schema,
  type ActionDiscoveryDefinitionSummaryV1,
  type ActionDiscoveryDefinitionV1,
  type ActionDefinitionSummaryV1,
  type ActionDefinitionV1,
  type ActionAutomationPrimarySubjectV1,
} from './actionDefinitionV1.js';
import { ActionJsonSchemaProjectionError, zodSchemaToJsonSchemaObject, type JsonSchemaObject } from './actionInputJsonSchema.js';
import { freezeActionCompletionContractV1, ActionCompletionContractV1Schema } from './actionCompletion.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { readActionSecretInputPaths } from './actionInputHintsRuntime.js';
import type { InputHintsDescriptor } from '../inputs/inputFields.js';
import type { WorkflowMaterializedLeafV1 } from '../workflows/workflowDefinitionV1.js';
import type { WorkflowActionAdmissionContractV1 } from '../workflows/workflowRetryV1.js';
import { readDatabaseActionAutomationMetadataV1 } from './databaseActionMetadata.js';
export { ActionCatalogUnavailableError } from './actionCatalogFailure.js';
import { rankToolCatalogSearchV1 } from '../tools/toolCatalogSearchV1.js';

export { readCompleteActionSpecV1 } from './actionSpecSections.js';

export type SerializedActionSpec = ActionDefinitionSummaryV1;

export type ResolvedActionOption = Readonly<{
  value: ActionInputOptionValue;
  label: string;
  description?: string;
  disabled?: boolean;
}>;

type SearchableActionDefinition = Readonly<{
  id: string;
  title: string;
  description?: string | null;
  bindings?: ActionSpec['bindings'] | ActionDefinitionSummaryV1['bindings'];
  slash?: ActionSpec['slash'] | ActionDefinitionSummaryV1['slash'];
  inputHints?: ActionSpec['inputHints'] | ActionDefinitionSummaryV1['inputHints'];
}>;

type SearchableActionInputOption = NonNullable<ActionInputFieldHint['options']>[number];

export function actionSearchText(spec: SearchableActionDefinition): string {
  const parts: string[] = [
    spec.id,
    spec.title,
    spec.description ?? '',
    spec.inputHints?.title ?? '',
    spec.inputHints?.description ?? '',
    spec.bindings?.voiceClientToolName ?? '',
    spec.bindings?.mcpToolName ?? '',
    spec.bindings?.sdkMethod ?? '',
    spec.bindings?.rpcMethod ?? '',
  ];
  if (spec.id === SESSION_LIST_ACTION_ID_V1) {
    parts.push('is somebody already working on this here? peers in the current Project');
  }
  const rpcAliases = spec.bindings?.rpcMethodAliases;
  if (Array.isArray(rpcAliases)) {
    for (const alias of rpcAliases) {
      if (typeof alias === 'string') parts.push(alias);
    }
  }
  const slashTokens = spec.slash?.tokens;
  if (Array.isArray(slashTokens)) {
    for (const token of slashTokens) parts.push(token);
  }
  const fields = spec.inputHints?.fields;
  if (Array.isArray(fields)) {
    for (const field of fields) {
      parts.push(field.path, field.title, field.description ?? '', field.widget);
      if (Array.isArray(field.options)) {
        for (const option of field.options as readonly SearchableActionInputOption[]) {
          parts.push(
            actionInputOptionValueSearchText(option.value),
            option.label,
            option.description ?? '',
          );
        }
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function readSearchInputHints(
  spec: ActionSpec,
  surface: ActionCatalogSurfaceParams['surface'],
): ActionSpec['inputHints'] {
  const bindingSurface = resolveActionCatalogBindingSurface(surface);
  const apiBinding = bindingSurface === 'api' ? spec.surfaceBindings?.api : undefined;
  const toolBinding = bindingSurface && bindingSurface !== 'api' ? spec.surfaceBindings?.[bindingSurface] : undefined;
  for (const candidate of [toolBinding, apiBinding, spec]) {
    if (!candidate) continue;
    const descriptor = Object.getOwnPropertyDescriptor(candidate, 'inputHints');
    if (!descriptor) continue;
    if (!descriptor.get) {
      if (descriptor.value !== undefined) return descriptor.value as ActionSpec['inputHints'];
      continue;
    }
    // Avoid hydrating lazy inputHints/contextualDefaults getters (which compile
    // Zod -> JSON Schema across the entire catalog) just to build search text.
    const declaration = getCachedActionSpecDeclaration(spec.id);
    if (declaration) {
      const declApi = bindingSurface === 'api' ? declaration.surfaceBindings?.api : undefined;
      const declTool = bindingSurface && bindingSurface !== 'api' ? declaration.surfaceBindings?.[bindingSurface] : undefined;
      return declTool?.inputHints ?? declApi?.inputHints ?? declaration.inputHints;
    }
    return candidate.inputHints;
  }
  return undefined;
}

function readActionSpecSearchText(
  spec: ActionSpec,
  surface: ActionCatalogSurfaceParams['surface'],
): string {
  return actionSearchText({
    id: spec.id,
    title: spec.title,
    description: spec.description,
    bindings: spec.bindings,
    slash: spec.slash,
    inputHints: readSearchInputHints(spec, surface),
  });
}

type ActionCatalogSurfaceParams = Readonly<{
  admittedInput?: unknown;
  surface?: keyof ActionSurfaces | null;
  includeOutputSchema?: boolean;
  includeInputHints?: boolean;
}>;

function resolveActionCatalogBindingSurface(surface: ActionCatalogSurfaceParams['surface']) {
  return surface === 'api' || surface === 'agent' || surface === 'mcp' || surface === 'voice' ? surface : null;
}

export function resolveActionCatalogSurfaceProjection(
  spec: ActionSpec,
  surface: keyof ActionSurfaces | null | undefined,
): Readonly<{
  inputSchema: ActionSpec['inputSchema'];
  inputHints: ActionSpec['inputHints'];
  outputSchema: ActionSpec['outputSchema'];
}> {
  const bindingSurface = resolveActionCatalogBindingSurface(surface);
  const apiBinding = bindingSurface === 'api' ? spec.surfaceBindings?.api : undefined;
  const toolBinding = bindingSurface && bindingSurface !== 'api' ? spec.surfaceBindings?.[bindingSurface] : undefined;
  return {
    inputSchema: toolBinding?.inputSchema ?? apiBinding?.inputSchema ?? spec.inputSchema,
    inputHints: toolBinding?.inputHints ?? apiBinding?.inputHints ?? spec.inputHints,
    outputSchema: apiBinding?.outputSchema ?? spec.outputSchema,
  };
}

/** Optional output metadata must not hide otherwise discoverable Actions. */
export function projectActionOutputJsonSchema(
  schema: Parameters<typeof zodSchemaToJsonSchemaObject>[0] | undefined,
  options?: Parameters<typeof zodSchemaToJsonSchemaObject>[1],
): JsonSchemaObject | undefined {
  if (!schema) return undefined;
  try {
    return zodSchemaToJsonSchemaObject(schema, options);
  } catch (error) {
    // Omit only an unsupported output claim; input projection remains strict.
    if (!(error instanceof ActionJsonSchemaProjectionError)) throw error;
    return undefined;
  }
}

export function serializeActionSpec(
  spec: ActionSpec,
  params?: ActionCatalogSurfaceParams,
): SerializedActionSpec {
  return projectSerializedActionOutput(serializeActionSpecMetadata(spec, params), spec, params);
}

function projectSerializedActionOutput(
  metadata: SerializedActionSpec,
  spec: ActionSpec,
  params?: ActionCatalogSurfaceParams,
): SerializedActionSpec {
  if (params?.includeOutputSchema === false) return metadata;
  const projection = resolveActionCatalogSurfaceProjection(spec, params?.surface);
  const outputSchema = projectActionOutputJsonSchema(projection.outputSchema, { target: 'draft-7', reused: 'ref' });
  return { ...metadata, ...(outputSchema ? { outputSchema } : {}) };
}

export type ActionAutomationSubjectDeclaration = Readonly<{
  approvalScope?: ActionSpec['approvalScope'] | ActionDefinitionSummaryV1['approvalScope'];
  sessionTarget?: ActionSpec['sessionTarget'];
}>;

export function projectActionAutomationChoices(definition: Pick<ActionDefinitionSummaryV1,
  'id' | 'surfaces' | 'sideEffectClass' | 'executionPlacement' | 'automation'>
  & ActionAutomationSubjectDeclaration & Readonly<{ completion?: unknown }>,
  declaredSubjects?: Pick<NonNullable<ActionDefinitionSummaryV1['automation']>, 'subjectKinds' | 'primarySubject'>) {
  const before = isActionEffectHookableV1(definition.sideEffectClass);
  const subjects = declaredSubjects ?? definition.automation;
  const databaseSubjects = declaredSubjects ? undefined : readDatabaseActionAutomationMetadataV1(definition.id);
  const primarySubject = subjects?.primarySubject
    ?? databaseSubjects?.primarySubject ?? projectContributedActionPrimarySubject(definition);
  return {
    before,
    after: before,
    workflowStep: isWorkflowStepActionSpecV1(definition),
    subjectKinds: subjects?.subjectKinds ?? [...new Set([
      ...(databaseSubjects?.subjectKinds ?? []), ...projectActionSubjectKinds(definition),
    ])],
    ...(primarySubject ? { primarySubject } : {}),
  };
}

function projectActionSubjectKinds(spec: ActionAutomationSubjectDeclaration): AutomationSubjectKindV1[] {
  const kinds = new Set<AutomationSubjectKindV1>();
  if (typeof spec.approvalScope === 'string') kinds.add(spec.approvalScope);
  else if (spec.approvalScope && 'kind' in spec.approvalScope) kinds.add('plugin');
  else for (const kind of spec.approvalScope?.subjectKinds ?? []) kinds.add(kind);
  if (spec.sessionTarget) {
    kinds.add('session');
    kinds.add('project');
    kinds.add('machine');
  }
  // The admitted profile is optional context for every Action.
  kinds.add('approvalProfile');
  return [...kinds];
}

function projectNativeActionPrimarySubject(spec: ActionSpec): ActionAutomationPrimarySubjectV1 | undefined {
  if (spec.automationPrimarySubject !== undefined) return spec.automationPrimarySubject ?? undefined;
  if (spec.sessionTarget) return { kind: 'session', field: spec.sessionTarget.field };
  if (spec.approvalScope === 'machine') return { kind: 'machine', field: 'machineId' };
  if (spec.approvalScope === 'environment') return { kind: 'environment', field: 'environmentId' };
  return undefined;
}

function projectContributedActionPrimarySubject(spec: ActionAutomationSubjectDeclaration): ActionAutomationPrimarySubjectV1 | undefined {
  if (spec.sessionTarget) return { kind: 'session', field: spec.sessionTarget.field };
  if (spec.approvalScope === 'healthCheck') return { kind: 'healthCheck', field: 'checkId' };
  if (spec.approvalScope && typeof spec.approvalScope === 'object' && 'identityField' in spec.approvalScope) {
    return { kind: 'plugin', field: spec.approvalScope.identityField };
  }
  return undefined;
}

function serializeActionSpecMetadata(
  spec: ActionSpec,
  params?: ActionCatalogSurfaceParams,
): SerializedActionSpec {
  const inputHints = params?.includeInputHints === false
    ? null
    : (resolveActionCatalogSurfaceProjection(spec, params?.surface).inputHints ?? null);
  return {
    id: spec.id,
    title: spec.title,
    ...(spec.confirmVerb === undefined ? {} : { confirmVerb: spec.confirmVerb }),
    ...(spec.irreversible === undefined ? {} : { irreversible: spec.irreversible }),
    ...(resolveActionPermissionChangingV1(spec, params?.admittedInput) ? { permissionChanging: true as const } : {}),
    description: spec.description ?? null,
    safety: spec.safety,
    approval: spec.approval,
    requiredAuthority: spec.requiredAuthority,
    executionPlacement: spec.executionPlacement,
    placements: spec.placements ?? [],
    slash: spec.slash ?? null,
    bindings: spec.bindings ?? null,
    examples: spec.examples ?? null,
    surfaces: spec.surfaces,
    inputHints,
    ...(spec.toolExposure ? { toolExposure: spec.toolExposure } : {}),
    ...(spec.prompting ? { prompting: spec.prompting } : {}),
    ...(spec.contextualDefaults ? { contextualDefaults: spec.contextualDefaults } : {}),
    ...(spec.sessionTarget ? { sessionTarget: spec.sessionTarget } : {}),
    ...(typeof spec.approvalScope === 'string' ? { approvalScope: spec.approvalScope } : {}),
    ...(spec.execution ? { execution: spec.execution } : {}),
    ...(spec.sideEffectClass ? { sideEffectClass: spec.sideEffectClass } : {}),
    ...(spec.returnsContent === undefined ? {} : { returnsContent: spec.returnsContent }),
    automation: projectActionAutomationChoices(spec, { subjectKinds: projectActionSubjectKinds(spec),
      primarySubject: projectNativeActionPrimarySubject(spec) }),
    ...(spec.operation ? { operation: spec.operation } : {}),
  };
}

export function actionSpecToActionDefinitionV1(
  spec: ActionSpec,
  params?: ActionCatalogSurfaceParams,
): ActionDefinitionV1 {
  const projection = resolveActionCatalogSurfaceProjection(spec, params?.surface);
  return {
    kindVersion: 1,
    ...serializeActionSpec(spec, params),
    inputSchema: zodSchemaToJsonSchemaObject(projection.inputSchema, { target: 'draft-7', reused: 'ref' }),
    ...(params?.includeOutputSchema !== false && spec.completion
      ? { completion: freezeActionCompletionContractV1(spec.completion) } : {}),
  };
}

/** A Workflow authors the request. The private approval supplies the value at execution. */
export function resolveWorkflowActionInputV1(spec: ActionSpec): Readonly<Pick<ActionSpec, 'inputSchema' | 'inputHints'> & {
  initialInput?: Readonly<Record<string, JsonValue>>;
}> {
  if (spec.id === REPORTS_BOARD_DIGEST_ACTION_ID_V1) return {
    inputSchema: ReportsBoardDigestDeliveryInputV1Schema,
    inputHints: spec.inputHints && { ...spec.inputHints, fields: spec.inputHints.fields.filter(field => field.path !== 'pricing') },
  };
  if (spec.id === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1) return {
    inputSchema: WorkflowBrowserSecretFillInputV1Schema,
    inputHints: undefined,
  };
  if (spec.id !== SECRET_REQUEST_ACTION_ID_V1) return spec;
  const { inputSchema, inputHints } = resolveActionCatalogSurfaceProjection(spec, 'agent');
  return {
    inputSchema,
    inputHints: inputHints && { ...inputHints, fields: inputHints.fields.filter(field => field.widget !== 'secret') },
    initialInput: { delivery: { kind: SecretRequestPublicInputV1Schema.shape.delivery.shape.kind.def.values[0]! } },
  };
}

/** One projection for native and contributed Workflow Action admission. */
export function freezeWorkflowActionContractV1(
  definition: Readonly<{ id?: string; inputSchema?: unknown; outputSchema?: unknown; completion?: unknown;
    inputHints?: InputHintsDescriptor<unknown> | null; retrySafe?: boolean }>,
): WorkflowActionAdmissionContractV1 | null {
  const inputSchema = definition.id === SECRET_REQUEST_ACTION_ID_V1 || definition.id === REPORTS_BOARD_DIGEST_ACTION_ID_V1
    || definition.id === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
    ? zodSchemaToJsonSchemaObject(resolveWorkflowActionInputV1(getActionSpec(definition.id)).inputSchema, { target: 'draft-7', reused: 'ref' })
    : definition.inputSchema ?? {};
  const input = StrictJsonValueSchema.safeParse(inputSchema);
  const completion = definition.completion === undefined ? undefined
    : ActionCompletionContractV1Schema.safeParse(definition.completion);
  if (!input.success || completion && !completion.success) return null;
  const output = StrictJsonValueSchema.safeParse(completion?.success
    ? { $ref: '#/completion/terminalOutputSchema' }
    : definition.id === REPORTS_BOARD_DIGEST_ACTION_ID_V1
      ? zodSchemaToJsonSchemaObject(ReportsBoardDigestResultV1Schema, { target: 'draft-7', reused: 'ref' })
      : definition.id === MACHINES_COMMAND_RUN_ACTION_ID_V1
        ? zodSchemaToJsonSchemaObject(WorkflowMachineCommandOutputV1Schema, { target: 'draft-7', reused: 'ref' })
        : definition.outputSchema);
  if (!output.success) return null;
  const retrySafe = definition.id === undefined ? definition.retrySafe
    : findActionSpec(definition.id)?.retrySafe ?? definition.retrySafe;
  const connectionInputPaths = definition.inputHints?.fields.filter(field => field.connectedAccountOptions).map(field => field.path);
  return { inputSchema: input.data, outputSchema: output.data,
    ...(connectionInputPaths?.length ? { connectionInputPaths } : {}),
    secretInputPaths: [...readActionSecretInputPaths(definition, {}, { includeInactive: true })],
    ...(retrySafe === true ? { retrySafe } : {}),
    ...(completion?.success ? { completion: StrictJsonValueSchema.parse(completion.data) } : {}) };
}

/** Resolve the frozen terminal contract, including snapshots that stored it twice. */
export function readWorkflowActionOutputSchemaV1(
  contract: WorkflowMaterializedLeafV1['actionContract'],
): JsonValue | undefined {
  if (contract?.completion === undefined) return contract?.outputSchema;
  const completion = ActionCompletionContractV1Schema.safeParse(contract.completion);
  return completion.success ? completion.data.terminalOutputSchema : undefined;
}

function projectActionDiscoveryExamples(examples: ActionDefinitionSummaryV1['examples']) {
  if (examples === null) return null;
  return {
    ...(examples.voice === undefined
      ? {}
      : {
          voice: examples.voice === null
            ? null
            : { ...(examples.voice.argsExample === undefined ? {} : { argsExample: examples.voice.argsExample }) },
        }),
    ...(examples.mcp === undefined
      ? {}
      : {
          mcp: examples.mcp === null
            ? null
            : { ...(examples.mcp.argsExample === undefined ? {} : { argsExample: examples.mcp.argsExample }) },
        }),
    ...(examples.sdk === undefined
      ? {}
      : {
          sdk: examples.sdk === null
            ? null
            : { ...(examples.sdk.codeExample === undefined ? {} : { codeExample: examples.sdk.codeExample }) },
        }),
  };
}

function projectActionDiscoveryExecution(execution: NonNullable<ActionDefinitionSummaryV1['execution']>) {
  const handler = execution.handler;
  return {
    ...(handler === undefined
      ? {}
      : {
          handler: typeof handler === 'string'
            ? handler
            : {
                target: handler.target,
                ...(handler.exportName === undefined ? {} : { exportName: handler.exportName }),
                ...(handler.registrationId === undefined ? {} : { registrationId: handler.registrationId }),
              },
        }),
    ...(execution.transport === undefined ? {} : { transport: execution.transport }),
    ...(execution.routing === undefined ? {} : { routing: execution.routing }),
    ...(execution.approvalPolicy === undefined ? {} : { approvalPolicy: execution.approvalPolicy }),
    ...(execution.resultSchema === undefined ? {} : { resultSchema: execution.resultSchema }),
  };
}

/**
 * External Action discovery is a closed current-version DTO. The serialized
 * Action-definition readers remain compatibility-open and are normalized here
 * so their extension fields cannot leak into the external SDK contract.
 */
export function projectActionDefinitionSummaryForExternalDiscovery(
  definition: ActionDefinitionSummaryV1,
): ActionDiscoveryDefinitionSummaryV1 {
  return ActionDiscoveryDefinitionSummaryV1Schema.parse(projectActionDefinitionSummaryMetadata(definition));
}

function projectActionDefinitionSummaryMetadata(definition: ActionDefinitionSummaryV1, includeOutputSchema = true): ActionDiscoveryDefinitionSummaryV1 {
  return {
    id: definition.id,
    title: definition.title,
    ...(definition.confirmVerb === undefined ? {} : { confirmVerb: definition.confirmVerb }),
    ...(definition.irreversible === undefined ? {} : { irreversible: definition.irreversible }),
    ...(resolveActionPermissionChangingV1(definition) ? { permissionChanging: true as const } : {}),
    description: definition.description,
    safety: definition.safety,
    ...(definition.approval === undefined ? {} : { approval: definition.approval }),
    ...(definition.requiredAuthority === undefined
      ? {}
      : { requiredAuthority: definition.requiredAuthority }),
    ...(definition.executionPlacement === undefined
      ? {}
      : { executionPlacement: definition.executionPlacement }),
    placements: definition.placements,
    slash: definition.slash === null ? null : { tokens: definition.slash.tokens },
    bindings: definition.bindings === null
      ? null
      : {
          ...(definition.bindings.voiceClientToolName === undefined
            ? {}
            : { voiceClientToolName: definition.bindings.voiceClientToolName }),
          ...(definition.bindings.mcpToolName === undefined
            ? {}
            : { mcpToolName: definition.bindings.mcpToolName }),
          ...(definition.bindings.sdkMethod === undefined
            ? {}
            : { sdkMethod: definition.bindings.sdkMethod }),
          ...(definition.bindings.rpcMethod === undefined
            ? {}
            : { rpcMethod: definition.bindings.rpcMethod }),
          ...(definition.bindings.rpcMethodAliases === undefined
            ? {}
            : { rpcMethodAliases: definition.bindings.rpcMethodAliases }),
        },
    examples: projectActionDiscoveryExamples(definition.examples),
    surfaces: definition.surfaces,
    ...(definition.toolExposure === undefined ? {} : { toolExposure: definition.toolExposure }),
    ...(definition.prompting === undefined ? {} : { prompting: definition.prompting }),
    ...(definition.contextualDefaults === undefined ? {} : { contextualDefaults: definition.contextualDefaults }),
    ...(definition.sessionTarget === undefined ? {} : { sessionTarget: definition.sessionTarget }),
    ...(definition.approvalScope === undefined ? {} : { approvalScope: definition.approvalScope }),
    inputHints: definition.inputHints,
    ...(!includeOutputSchema || definition.outputSchema === undefined ? {} : { outputSchema: definition.outputSchema }),
    ...(definition.execution === undefined
      ? {}
      : { execution: projectActionDiscoveryExecution(definition.execution) }),
    ...(definition.sideEffectClass === undefined ? {} : { sideEffectClass: definition.sideEffectClass }),
    ...(definition.returnsContent === undefined ? {} : { returnsContent: definition.returnsContent }),
    ...(definition.automation === undefined ? {} : { automation: definition.automation }),
    ...(definition.operation === undefined ? {} : { operation: definition.operation }),
  };
}

export function projectActionDefinitionForExternalDiscovery(
  definition: ActionDefinitionV1,
): ActionDiscoveryDefinitionV1 {
  return ActionDiscoveryDefinitionV1Schema.parse({
    ...projectActionDefinitionSummaryMetadata({
      ...definition, automation: projectActionAutomationChoices(definition),
    }),
    kindVersion: definition.kindVersion,
    inputSchema: definition.inputSchema,
    ...(definition.completion === undefined ? {} : { completion: definition.completion }),
    ...(definition.compatibility === undefined ? {} : { compatibility: definition.compatibility }),
  });
}

export function searchSerializedActionSpecs(
  specs: readonly ActionSpec[],
  params?: Readonly<{ query?: string | null; limit?: number | null }>,
): readonly SerializedActionSpec[] {
  return searchActionDefinitionSummaryCandidates(specs.map((spec) => ({
    id: spec.id,
    title: spec.title,
    readSearchText: () => readActionSpecSearchText(spec, undefined),
    project: () => serializeActionSpec(spec),
  })), params);
}

function actionDefinitionToSummary(definition: ActionDefinitionSummaryV1, includeOutputSchema = true): ActionDefinitionSummaryV1 {
  return projectActionDefinitionSummaryMetadata({
    ...definition, automation: projectActionAutomationChoices(definition),
  }, includeOutputSchema);
}

type ActionDefinitionSearchCandidate = Readonly<{
  id?: string;
  title?: string;
  definition?: ActionDefinitionSummaryV1;
  searchText?: string;
  readSearchText?: () => string;
  project?: () => ActionDefinitionSummaryV1;
  projectSummary?: (includeOutputSchema: boolean, compact: boolean) => SerializedActionSpec;
  projectDiscovery?: (includeOutputSchema: boolean, compact: boolean) => ActionDiscoveryDefinitionSummaryV1;
}>;

function rankActionDefinitionSummaryCandidates(
  candidates: readonly ActionDefinitionSearchCandidate[],
  params?: Readonly<{ query?: string | null; limit?: number | null }>,
): readonly ActionDefinitionSearchCandidate[] {
  const query = typeof params?.query === 'string' ? params.query : '';
  const hasQuery = query.trim().length > 0;
  const limitRaw = typeof params?.limit === 'number' && Number.isFinite(params.limit) ? Math.floor(params.limit) : 20;
  const limit = params?.limit === null ? undefined : Math.max(1, Math.min(100, limitRaw));
  return rankToolCatalogSearchV1(candidates, query, candidate => ({
    id: candidate.id ?? candidate.definition!.id,
    title: candidate.title ?? candidate.definition!.title,
    searchText: !hasQuery
      ? ''
      : (candidate.searchText ?? candidate.readSearchText?.() ?? actionSearchText(candidate.definition!)),
  }), limit);
}

function searchActionDefinitionSummaryCandidates(
  candidates: readonly ActionDefinitionSearchCandidate[],
  params?: Readonly<{ query?: string | null; limit?: number | null }>,
): readonly ActionDefinitionSummaryV1[] {
  return rankActionDefinitionSummaryCandidates(candidates, params)
    .map(candidate => candidate.project?.() ?? candidate.definition!);
}

export function searchActionDefinitionSummaries(
  definitions: readonly ActionDefinitionSummaryV1[],
  params?: Readonly<{ query?: string | null; limit?: number | null }>,
): readonly ActionDefinitionSummaryV1[] {
  return searchActionDefinitionSummaryCandidates(
    definitions.map((definition) => ({ definition })),
    params,
  );
}

type ActionCatalogScope = Readonly<{
  surface?: keyof ActionSurfaces | null;
  voiceTransport?: VoiceActionTransport;
  isActionEnabled?: (id: ActionId) => boolean;
}>;

export function listActionSpecsForCatalogSurface(params: ActionCatalogScope): readonly ActionSpec[] {
  if (params.surface === 'voice') {
    const specs = listVoiceActionBlockSpecs(params.voiceTransport);
    const isActionEnabled = params.isActionEnabled;
    return isActionEnabled ? specs.filter(spec => isActionEnabled(spec.id as ActionId)) : specs;
  }
  return listActionSpecs().filter(spec => (!params.surface || isActionSpecSurfacedOn(spec, params.surface))
    && (params.isActionEnabled?.(spec.id as ActionId) ?? true));
}

type HostActionSearchSummary = Readonly<{
  id: string;
  title: string;
  readSearchText: () => string;
  projectSummary: (includeOutputSchema: boolean, compact: boolean) => SerializedActionSpec;
  projectDiscovery: (includeOutputSchema: boolean, compact: boolean) => ActionDiscoveryDefinitionSummaryV1;
}>;

/** Copy the JSON metadata so nested loose schema values cannot mutate a shared discovery row. */
function freezeDiscoveryMetadata<T>(value: T): T {
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i += 1) out[i] = freezeDiscoveryMetadata(value[i]);
    return Object.freeze(out) as T;
  }
  if (value === null || typeof value !== 'object') return value;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in src) {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = freezeDiscoveryMetadata(src[key]);
  }
  return Object.freeze(out) as T;
}

const hostActionDiscoveryDefinitions = new WeakMap<ActionSpec, Map<string, ActionDiscoveryDefinitionV1>>();

/** Project the public contract once for each immutable spec and effective schema variant. */
export function readHostActionDiscoveryDefinition(
  spec: ActionSpec,
  options: Readonly<{ surface?: keyof ActionSurfaces | null; includeOutputSchema: boolean }>,
): ActionDiscoveryDefinitionV1 {
  let definitions = hostActionDiscoveryDefinitions.get(spec);
  if (!definitions) {
    definitions = new Map();
    hostActionDiscoveryDefinitions.set(spec, definitions);
  }
  const { surface, includeOutputSchema } = options;
  const bindingSurface = resolveActionCatalogBindingSurface(surface);
  const key = `${bindingSurface ?? 'default'}/${includeOutputSchema}`;
  const cached = definitions.get(key);
  if (cached) return cached;
  const definition = freezeDiscoveryMetadata(projectActionDefinitionForExternalDiscovery(
    actionSpecToActionDefinitionV1(spec, { surface: bindingSurface, includeOutputSchema }),
  ));
  definitions.set(key, definition);
  return definition;
}

function compactDiscoverySummary(definition: ActionDefinitionSummaryV1, compact: boolean): ActionDefinitionSummaryV1 {
  return compact ? { ...definition, inputHints: null } : definition;
}

type ActionCatalogBindingSurface = ReturnType<typeof resolveActionCatalogBindingSurface>;
const hostActionSearchSummaries = new WeakMap<ActionSpec, Map<ActionCatalogBindingSurface, HostActionSearchSummary>>();

function getHostActionSearchSummary(
  spec: ActionSpec,
  requestedSurface: ActionCatalogSurfaceParams['surface'],
): HostActionSearchSummary {
  const surface = resolveActionCatalogBindingSurface(requestedSurface);
  let summaries = hostActionSearchSummaries.get(spec);
  if (!summaries) {
    summaries = new Map();
    hostActionSearchSummaries.set(spec, summaries);
  }
  const cached = summaries.get(surface);
  if (cached) return cached;
  const params = { surface };

  // Compact empty-query discovery never needs inputHints, so avoid triggering
  // lazy Zod-to-JSON-Schema derivation unless search text or full summaries demand it.
  let compactDefinition: SerializedActionSpec | undefined;
  let fullDefinition: SerializedActionSpec | undefined;
  let searchText: string | undefined;
  let projectedFull: SerializedActionSpec | undefined;
  let projectedCompact: SerializedActionSpec | undefined;
  const readCompactDefinition = () => compactDefinition ??= Object.freeze(
    serializeActionSpecMetadata(spec, { ...params, includeInputHints: false }),
  );
  const readFullDefinition = () => fullDefinition ??= Object.freeze(
    serializeActionSpecMetadata(spec, params),
  );
  const readSearchText = () => searchText ??= readActionSpecSearchText(spec, surface);
  const projectFull = () => projectedFull ??= Object.freeze(
    projectSerializedActionOutput(readFullDefinition(), spec, { ...params, includeOutputSchema: true }),
  );
  const projectCompact = () => projectedCompact ??= Object.freeze(
    projectSerializedActionOutput(readCompactDefinition(), spec, { ...params, includeOutputSchema: true }),
  );
  const projectSummary = (includeOutputSchema: boolean, compact: boolean) => compact
    ? (includeOutputSchema ? projectCompact() : readCompactDefinition())
    : (includeOutputSchema ? projectFull() : readFullDefinition());
  const discovery = new Map<number, ActionDiscoveryDefinitionSummaryV1>();
  const summary: HostActionSearchSummary = {
    id: spec.id,
    title: spec.title,
    readSearchText,
    projectSummary,
    projectDiscovery: (includeOutputSchema, compact) => {
      const variant = (includeOutputSchema ? 2 : 0) + (compact ? 1 : 0);
      const cachedDiscovery = discovery.get(variant);
      if (cachedDiscovery) return cachedDiscovery;
      const selected = projectSummary(includeOutputSchema, compact);
      const result = freezeDiscoveryMetadata(projectActionDefinitionSummaryForExternalDiscovery(selected));
      discovery.set(variant, result);
      return result;
    },
  };
  summaries.set(surface, summary);
  return summary;
}

export function readCachedActionSpecSearchText(
  spec: ActionSpec,
  surface?: keyof ActionSurfaces | null,
): string {
  return getHostActionSearchSummary(spec, surface).readSearchText();
}

type ActionCatalogSearchPurpose = 'workflow_step' | 'automation';

export function resolveActionCatalogSearchPurpose(
  surface: keyof ActionSurfaces | null | undefined,
  purpose: unknown,
): ActionCatalogSearchPurpose | undefined {
  // Voice tools can only discover Actions that their transport can invoke.
  if (surface === 'voice') return undefined;
  return purpose === 'workflow_step' || purpose === 'automation' ? purpose : undefined;
}

type ActionSurfaceSearchParams = ActionCatalogScope & Readonly<{
  purpose?: ActionCatalogSearchPurpose;
  query?: string | null;
  limit?: number | null;
  /** Tool search discovers summaries; explicit detail reads retain the full contract. */
  includeOutputSchema?: boolean;
  additionalDefinitions?: readonly ActionDefinitionSummaryV1[];
  /** A host joining catalog responses needs their complete search inputs. */
  mergeSource?: boolean;
}>;

function rankActionSpecsForSurface(params: ActionSurfaceSearchParams): readonly ActionDefinitionSearchCandidate[] {
  const catalog = params.purpose === 'automation' ? { ...params, surface: null }
    : params.purpose === 'workflow_step' ? { ...params, surface: 'agent' as const } : params;
  const specs = params.purpose === 'workflow_step'
    ? listActionSpecs().filter(spec => isWorkflowStepActionSpecV1(spec)
      && (params.isActionEnabled?.(spec.id as ActionId) ?? true))
    : listActionSpecsForCatalogSurface(catalog);
  const hostDefinitions = specs.map(spec => getHostActionSearchSummary(spec, catalog.surface));
  const hostIds = new Set(hostDefinitions.map((summary) => summary.id));
  const additionalDefinitions = (params.additionalDefinitions ?? [])
    .filter((definition) => (
      !hostIds.has(definition.id)
      && (!catalog.surface || definition.surfaces[catalog.surface] === true)
      && (params.purpose !== 'workflow_step' || isWorkflowStepActionSpecV1(definition))
    ))
    .map(definition => actionDefinitionToSummary(definition, params.includeOutputSchema));
  return rankActionDefinitionSummaryCandidates([
    ...hostDefinitions,
    ...additionalDefinitions.map((definition) => ({ definition })),
  ], params);
}

function usesCompactDiscoverySummary(params: Pick<ActionSurfaceSearchParams, 'surface' | 'purpose'>): boolean {
  // Rank with complete field hints, but fetch invocation details through
  // action.spec.get. Repeating every matching Action's fields overflowed
  // LiveKit's complete tool-result packet during ordinary model discovery.
  // UI automation discovery consumes offerability/subject metadata and
  // projects selected host Action forms on demand.
  return (params.surface === 'ui' && params.purpose === 'automation')
    || (!params.purpose && (params.surface === 'voice' || params.surface === 'agent' || params.surface === 'mcp'));
}

export function searchSerializedActionSpecsForSurface(params: ActionSurfaceSearchParams): readonly SerializedActionSpec[] {
  const purpose = resolveActionCatalogSearchPurpose(params.surface, params.purpose);
  const search = purpose === params.purpose ? params : { ...params, purpose };
  const compact = usesCompactDiscoverySummary(search);
  const includeOutputSchema = search.includeOutputSchema !== false;
  return rankActionSpecsForSurface(search).map(candidate => candidate.projectSummary?.(includeOutputSchema, compact)
    ?? compactDiscoverySummary(
      !includeOutputSchema ? candidate.definition! : candidate.project?.() ?? candidate.definition!,
      compact,
    ));
}

export function prepareActionDiscoverySearchForMerge(input: unknown, surface: ActionSurfaceSearchParams['surface']) {
  const fields = input && typeof input === 'object' ? input : {};
  const purpose = resolveActionCatalogSearchPurpose(surface, 'purpose' in fields ? fields.purpose : undefined);
  const query = 'query' in fields && typeof fields.query === 'string' ? fields.query : undefined;
  const limit = 'limit' in fields && (fields.limit === null || typeof fields.limit === 'number') ? fields.limit : undefined;
  const compact = usesCompactDiscoverySummary({ surface, purpose });
  return {
    sourceInput: compact && query?.trim() ? { ...fields, mergeSource: true } : input,
    project: (definitions: readonly ActionDefinitionSummaryV1[]) =>
      definitions.map(definition => compactDiscoverySummary(definition, compact)),
    merge: (local: readonly ActionDefinitionSummaryV1[], remote: readonly ActionDefinitionSummaryV1[]) => {
      const byId = new Map([...remote, ...local].map(definition => [definition.id, definition]));
      return searchActionDefinitionSummaries([...byId.values()], { query, limit });
    },
  };
}

export function searchActionDiscoveryDefinitionsForSurface(params: ActionSurfaceSearchParams): readonly ActionDiscoveryDefinitionSummaryV1[] {
  const purpose = resolveActionCatalogSearchPurpose(params.surface, params.purpose);
  const search = purpose === params.purpose ? params : { ...params, purpose };
  const compact = !search.mergeSource && usesCompactDiscoverySummary(search);
  const includeOutputSchema = search.includeOutputSchema !== false;
  return rankActionSpecsForSurface(search).map(candidate => candidate.projectDiscovery?.(includeOutputSchema, compact)
    ?? projectActionDefinitionSummaryForExternalDiscovery(compactDiscoverySummary(candidate.definition!, compact)));
}

export function getActionSpecForCatalogSurface(params: ActionCatalogScope & Readonly<{ id: ActionId }>): ActionSpec | null {
  const spec = params.surface === 'voice'
    ? findVoiceExecutionActionSpec(params.id, params.voiceTransport)
    : getActionSpec(params.id);
  if (!spec || (params.surface && params.surface !== 'voice' && !isActionSpecSurfacedOn(spec, params.surface))
    || params.isActionEnabled?.(params.id) === false) return null;
  return spec;
}

export function getSerializedActionSpecForSurface(params: ActionCatalogScope & Readonly<{ id: ActionId }>): SerializedActionSpec | null {
  const spec = getActionSpecForCatalogSurface(params);
  return spec ? serializeActionSpec(spec, params) : null;
}

export function listActionDefinitionsForCatalogSurface(params: ActionCatalogScope): readonly ActionDefinitionV1[] {
  return listActionSpecsForCatalogSurface(params)
    .map((spec) => actionSpecToActionDefinitionV1(spec, params));
}

export function getActionDefinitionForCatalogSurface(params: ActionCatalogScope & Readonly<{ id: ActionId }>): ActionDefinitionV1 | null {
  const spec = getActionSpecForCatalogSurface(params);
  return spec ? actionSpecToActionDefinitionV1(spec, params) : null;
}

export function findActionInputFieldHint(
  spec: Readonly<{
    inputHints?: ActionSpec['inputHints'] | ActionDefinitionSummaryV1['inputHints'];
  }>,
  fieldPath: string,
): ActionInputFieldHint | null {
  const normalizedFieldPath = typeof fieldPath === 'string' ? fieldPath.trim() : '';
  if (!normalizedFieldPath) return null;
  const fields = Array.isArray(spec.inputHints?.fields) ? spec.inputHints.fields : [];
  return fields.find((field) => field.path === normalizedFieldPath) ?? null;
}

export function serializeActionFieldOptions(field: ActionInputFieldHint): readonly ResolvedActionOption[] {
  return Array.isArray(field.options)
    ? field.options
        .map((option) => ({
          value: option.value,
          label: option.label,
          ...(typeof option.description === 'string' ? { description: option.description } : {}),
          ...(option.disabled === true ? { disabled: true as const } : {}),
        }))
        .filter((option) => (
          typeof option.value !== 'string' || option.value.trim().length > 0
        ))
    : [];
}

export function filterResolvedActionOptions(
  options: readonly ResolvedActionOption[],
  params?: Readonly<{ query?: string | null; limit?: number | null; values?: readonly JsonValue[] | null }>,
): readonly ResolvedActionOption[] {
  const query = typeof params?.query === 'string' ? params.query.trim().toLowerCase() : '';
  const limit = typeof params?.limit === 'number' && Number.isFinite(params.limit)
    ? Math.max(1, Math.floor(params.limit))
    : null;

  const valued = params?.values ? options.filter(option => params.values!.some(value => pluginJsonValuesEqual(option.value, value))) : options;
  const filtered = query
    ? valued.filter((option) =>
        [actionInputOptionValueSearchText(option.value), option.label, option.description ?? '']
          .join(' ')
          .toLowerCase()
          .includes(query))
    : [...valued];

  return limit === null ? filtered : filtered.slice(0, limit);
}

/** Page a complete choice inventory by stable operand, after the caller's search. */
export function pageResolvedStringActionOptions(
  options: readonly ResolvedActionOption[],
  params: Readonly<{ query?: string; values?: readonly JsonValue[]; limit?: number; cursor?: string }>,
  queryKey: string,
): Readonly<{ options: readonly ResolvedActionOption[]; nextCursor?: string }> | null {
  const cursor = params.cursor === undefined ? undefined : decodeKeysetCursorV1(params.cursor, queryKey);
  if (cursor !== undefined && (cursor.status !== 'ok' || cursor.parts.length !== 1 || typeof cursor.parts[0] !== 'string')) {
    return null;
  }
  const after = cursor?.parts[0];
  const remaining = filterResolvedActionOptions(options, { query: params.query, values: params.values })
    .filter((option): option is ResolvedActionOption & { value: string } =>
      typeof option.value === 'string' && (typeof after !== 'string' || option.value > after))
    .sort((left, right) => left.value < right.value ? -1 : left.value > right.value ? 1 : 0);
  const page = remaining.slice(0, params.limit ?? remaining.length);
  if (page.length >= remaining.length) return { options: page };
  return { options: page, nextCursor: encodeKeysetCursorV1({ queryKey, parts: [page[page.length - 1]!.value] }) };
}
