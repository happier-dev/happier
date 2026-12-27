import { z } from '../../zodRuntimePolicy.js';
import { ActionExecuteFailureSchema, ClientActionRpcFailureCodeV1Schema, parseActionExecuteFailure, projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1, type ActionExecuteFailure, type ActionExecuteResult } from '../../actions/actionExecutionResult.js';
import { isRpcError, readRpcErrorCode } from '../../rpc/errors.js';
import { readActionErrorCodeV1 } from '../../actions/actionErrorClassV1.js';
import { SavedSecretOperationAdmissionFailureReasonV1Schema } from '../../account/settings/savedSecretReferenceV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../../actions/executor/types.js';
import type { PluginAgentToolsCapabilityV2 } from '../../plugins/contributions/v2.js';
import { ConnectedAccountDaemonControlResponseSchema, type ConnectedAccountDaemonControlCommand } from '../../connect/connectedAccountDaemonRpcV1.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as connectedOutputs } from '../../connect/configurationActionsV1.js';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 as signInService } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { canonicalMcpOAuthResourceUrlV1 } from '../oauth/mcpOAuthResourceV1.js';
import { MCP_OAUTH_CLIENT_METADATA_URL_V1, McpOAuthClientRegistrationV1Schema } from '../oauth/mcpOAuthClientIdentityV1.js';
import { McpServerRuleV1Schema, McpServerCatalogEntryV1Schema, McpServerConfigOverrideV1Schema,
  McpServerToolPolicyV1Schema, McpServerToolSettingsPatchV1Schema, UNCHOSEN_MCP_SERVER_TOOL_DEFAULT_V1, McpServerToolsSnapshotV1Schema, McpToolSettingV1Schema, McpToolSettingsV1Schema,
  type McpPluginItemMetadataV1, type McpServerCatalogEntryV1 } from './settingsV1.js';
import { isMcpPluginItemIdV1, projectMcpToolPromptDeliveryV1, resolveMcpToolLoadingV1 } from './settingsV1.js';
import { McpServerPluginSettingsV1Schema } from './settingsV1.js';
import { resolveCreateReachV1, type ReachRulesChangeV1, type ReachRulesWriteContextV1 } from '../../reach/reachRulesChangeV1.js';
import { McpRulesSetInputV1Schema, McpRulesSetOutputV1Schema } from '../../actions/specs/capabilityRules.js';
import { McpServerCatalogSnapshotV1Schema,
  type McpServerCatalogSnapshotV1, type McpServerCatalogMutationV1 } from './catalogSchemasV1.js';
import { McpServerCatalogV1Schema, McpServerCatalogDiagnosticV1Schema, McpServerCatalogRowMutationResponseV1Schema,
  type McpServerCatalogMutationResponseV1 } from './catalogSchemasV1.js';
import type { McpServerActionIdV1 } from './serverActionIdsV1.js';
import { resolveMcpToolDecisionV1 } from './tools/resolveMcpToolDecisionV1.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../../registries/registryActionsV1.js';
import { RegistryItemPointerV1Schema } from '../../registries/registryItemsV1.js';
import { ValueRefV1Schema } from '../../valueRefs/valueRefV1.js';
import { mapMcpRegistryServerV1 } from './registry/mapMcpRegistryServerV1.js';
import { canEncodeMcpServerInstallLinkV1, encodeMcpServerInstallLinkV1, parseMcpServerImportV1 } from './import/parseMcpServerImportV1.js';
import { McpImportPreviewV1Schema, McpImportCommitV1Schema, McpImportValuesV1Schema, McpImportValueChoiceV1Schema,
  prepareMcpServerImportV1, prepareDetectedMcpServerImportV1, materializeMcpServerImportV1 } from './import/mcpServerImportV1.js';
import type { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '../../account/settings/personalSavedSecretActionsV1.js';
import { applyMcpServerCatalogMutationV1, uniqueMcpServerNameV1 } from './serverCatalogV1.js';
import { MCP_SERVER_CATALOG_SUGGESTIONS_V1 } from './catalogSuggestionsV1.js';
export { MCP_SERVER_ACTION_IDS_V1, isMcpServerActionIdV1, type McpServerActionIdV1 } from './serverActionIdsV1.js';
export { MCP_SERVER_CATALOG_SUGGESTIONS_V1 } from './catalogSuggestionsV1.js';

export { MCP_SERVER_ACTION_INPUT_SCHEMAS_V1, MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from './actionSchemasV1.js';
import { MCP_SERVER_ACTION_INPUT_SCHEMAS_V1, MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1, McpServerListEntryV1Schema } from './actionSchemasV1.js';

export type McpServerActionRequestV1 = Readonly<{ actionId: McpServerActionIdV1 | 'mcp.rules.set'; input: unknown; context: ActionExecutorContext }>;
export type McpServerToolAgentFactV1 = Readonly<{ agentId: string }>
  & Pick<PluginAgentToolsCapabilityV2, 'mcpToolControl' | 'mcpToolLoading'>;

let mcpServerListKeys: readonly string[] | undefined;
let mcpServerRuleKeys: readonly string[] | undefined;
function pickAllowedKeys(source: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

function projectMcpServerPromptDelivery(server: z.infer<typeof McpServerPluginSettingsV1Schema> | undefined) {
  const loading = resolveMcpToolLoadingV1(server?.tools);
  const tokens = server?.toolsSnapshot?.tools.reduce((sum, tool) => sum + tool.tokens, 0) ?? null;
  return { tokens, delivery: projectMcpToolPromptDeliveryV1(loading, tokens) };
}
export type McpServerActionPortsV1 = Readonly<{
  /** Application hosts supply their canonical web-app URL; plugin metadata has no installable definition. */
  resolveWebappUrl?(context: ActionExecutorContext): string | Promise<string>;
  registryActionExecute?: ActionExecutorDeps['registryActionExecute'];
  personalSavedSecretActionExecute?: ActionExecutorDeps['personalSavedSecretActionExecute'];
  readImportLink?(url: string, context: ActionExecutorContext): Promise<string>;
  readPluginItems?(context: ActionExecutorContext, selection?: Readonly<{ serverId: string; machineId?: string }>): Promise<readonly McpPluginItemMetadataV1[] | null>;
  readCatalog(context: ActionExecutorContext): Promise<McpServerCatalogSnapshotV1>;
  mutate(change: McpServerCatalogMutationV1, expectedRevision: number | 'absent', context: ActionExecutorContext): Promise<McpServerCatalogMutationResponseV1>;
  ruleWriteContext?: () => ReachRulesWriteContextV1;
  readToolAgentFacts?(context: ActionExecutorContext): Promise<Readonly<{
    agents: readonly McpServerToolAgentFactV1[]; machineId?: string;
  }> | null>;
  resolveAdministrationMachine?(context: ActionExecutorContext): Promise<string | null>;
  describeConnectedService?(machineId: string,
    command: Extract<ConnectedAccountDaemonControlCommand, { operation: 'describeService' }>,
    context: ActionExecutorContext): Promise<unknown>;
  connectedServiceAction?: ActionExecutorDeps['connectedServiceAction'];
  machine(request: Readonly<{ actionId: 'mcp.servers.test' | 'mcp.found.list'; input: unknown;
    machineId: string; context: ActionExecutorContext }>): Promise<unknown>;
}>;

export type McpSignInFailureStageV1 = 'host_admission' | 'catalog_read' | 'machine_selection' | 'service_description'
  | 'configuration_read' | 'configuration_replace' | 'begin_connect' | 'begin_reconnect' | 'continue_connect'
  | 'provider_start' | 'result_admission';

/** This code has already been admitted as a public Connected Service Action refusal. */
class ConnectedServiceActionRefusal extends Error {
  constructor(readonly refusal: ActionExecuteFailure) { super('Connected Service Action refused'); }
}

const catalogFailureCodes = new Set<string>([
  ...McpServerCatalogSnapshotV1Schema._zod.def.options[1].shape.reason.options,
  ...SavedSecretOperationAdmissionFailureReasonV1Schema.options,
  'invalid-mutation', 'reference-conflict', 'outcome_unknown', 'server_scope_mismatch',
  'not_authenticated', 'permission_denied', 'admission_unavailable', 'invalid_action_output', 'e2ee_machine_required',
  'machine_unreachable', 'mcp_catalog_unavailable', 'database_transaction_conflict_exhausted',
  'no_machine_online', 'mcp_server_not_found', 'mcp_sign_in_not_supported', 'client_refused', 'invalid_client', 'mcp_oauth_resource_requires_https', 'mcp_oauth_endpoints_require_https',
  'connected_account_configuration_target_unavailable',
  'mcp_catalog_conflict',
  'registry_unavailable', 'unsupported_entry', 'invalid_registry_input',
]);

/** Domain/transport causes can contain literal credentials; expose only owned refusal codes. */
export function projectMcpServerActionFailureV1(cause: unknown, signInStage?: McpSignInFailureStageV1): ActionExecuteFailure {
  const refusal = parseActionExecuteFailure(cause) ?? (isRpcError(cause) && cause.failureCause
    ? parseActionExecuteFailure({ ok: false, errorCode: cause.rpcErrorCode, error: cause.rpcErrorCode, failureCause: cause.failureCause,
      ...('effectAttempted' in cause && typeof cause.effectAttempted === 'boolean' ? { effectAttempted: cause.effectAttempted } : {}) })
    : null);
  // An owner's typed refusal (e.g. a Machine Action's admission, received as a returned
  // envelope or a typed RPC error) passes through with its code, phase and effect fact;
  // its prose stays behind like every other cause.
  if (refusal?.failureCause && !signInStage && readActionErrorCodeV1({ code: refusal.errorCode }) === refusal.errorCode) return { ok: false, errorCode: refusal.errorCode, error: refusal.errorCode,
    failureCause: refusal.failureCause, ...(refusal.effectAttempted === undefined ? {} : { effectAttempted: refusal.effectAttempted }) };
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  const rpcFailure = ClientActionRpcFailureCodeV1Schema.safeParse(readRpcErrorCode(cause) ?? code);
  const aborted = cause && typeof cause === 'object' && 'name' in cause && cause.name === 'AbortError';
  const projectedCode = code === 'action_account_scope_changed' ? 'scope-retired' : aborted ? 'cancelled'
    : cause instanceof ConnectedServiceActionRefusal ? cause.refusal.errorCode
    : typeof code === 'string' && catalogFailureCodes.has(code) ? code
    : rpcFailure.success ? rpcFailure.data : 'mcp_catalog_operation_failed';
  const errorCode = signInStage && projectedCode === 'mcp_catalog_operation_failed'
    ? `mcp_sign_in_${signInStage}_failed` : projectedCode;
  const error = errorCode === 'reference_unavailable' ? 'A shared Saved Secret is unavailable for this MCP change.' : errorCode;
  return { ok: false, errorCode, error,
    ...(signInStage ? { details: { stage: signInStage, errorClass: readUnexpectedActionErrorDiagnosticV1(cause).errorClass },
      failureCause: projectActionFailureCauseV1(cause instanceof ConnectedServiceActionRefusal ? cause.refusal : cause, `mcp.sign_in.${signInStage}`) } : {}) };
}

function readMcpCatalogConflictFailureV1(status: McpServerCatalogMutationResponseV1['status']): ActionExecuteFailure | null {
  return status === 'conflict' || status === 'settings-conflict'
    ? projectMcpServerActionFailureV1({ code: 'mcp_catalog_conflict' })
    : null;
}

/** The shared Action adapter selects semantic operations; catalog decisions stay at its owner. */
export function createMcpServerActionExecuteV1(ports: McpServerActionPortsV1) {
  return async ({ actionId, input, context }: McpServerActionRequestV1): Promise<ActionExecuteResult> => {
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const connected = async <TId extends keyof typeof connectedOutputs>(id: TId, operands: unknown, operationContext = context) => {
      if (!ports.connectedServiceAction) throw Object.assign(new Error('Connected Services unavailable'), { code: 'mcp_sign_in_not_supported' });
      const response = await ports.connectedServiceAction({ actionId: id, input: operands, context: operationContext, signal: operationContext.signal });
      const refusal = ActionExecuteFailureSchema.safeParse(response);
      if (refusal.success) throw new ConnectedServiceActionRefusal(refusal.data);
      return connectedOutputs[id].parse(response) as z.infer<(typeof connectedOutputs)[TId]>;
    };
    const describe = async (machineId: string, requiredOperation: 'credential_write' | 'credential_delete') => {
      if (!ports.describeConnectedService) throw Object.assign(new Error('Connected Services unavailable'), { code: 'mcp_sign_in_not_supported' });
      const description = ConnectedAccountDaemonControlResponseSchema.parse(await ports.describeConnectedService(machineId,
        { operation: 'describeService', service: signInService, requiredOperation }, context));
      if (description.status !== 'described' || description.service.pluginId !== signInService.pluginId
        || description.service.localId !== signInService.localId || description.operationTransport?.kind !== 'v4') {
        throw Object.assign(new Error('Connected Services unavailable'), { code: 'mcp_sign_in_not_supported' });
      }
      return description;
    };
    if (actionId === 'mcp.rules.set') {
      const inputRules = McpRulesSetInputV1Schema.parse(input);
      if (inputRules.change.kind === 'replace' && inputRules.items.length !== 1) {
        return { ok: true, result: { ok: false, code: 'replace_needs_one_item' } };
      }
      const snapshot = await ports.readCatalog(context);
      if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return { ok: true, result: { ok: false, code: 'catalog_unavailable' } };
      if (inputRules.expectedRevision !== undefined && inputRules.expectedRevision !== snapshot.revision) {
        return { ok: true, result: { ok: false, code: 'conflict' } };
      }
      const serverIdsInCatalog = new Set<string>();
      const serverIdByName = new Map<string, string>();
      for (const server of snapshot.catalog.servers) {
        const { id, name } = server;
        serverIdsInCatalog.add(id);
        if (!serverIdByName.has(name)) serverIdByName.set(name, id);
      }
      const ids = inputRules.items.map(item => 'serverId' in item ? item.serverId : serverIdByName.get(item.name));
      const pluginAdmissionNeeded = ids.some(id => id !== undefined && isMcpPluginItemIdV1(id) && !serverIdsInCatalog.has(id));
      const plugins = pluginAdmissionNeeded && ports.readPluginItems ? await ports.readPluginItems(context) : [];
      if (pluginAdmissionNeeded && plugins == null) return { ok: true, result: { ok: false, code: 'catalog_unavailable' } };
      const pluginIds = plugins && plugins.length > 0 ? new Set(plugins.map(item => item.id)) : null;
      if (ids.some(id => id === undefined || (!serverIdsInCatalog.has(id) && !pluginIds?.has(id)))) {
        return { ok: true, result: { ok: false, code: 'not_found' } };
      }
      const serverIds = [...new Set(ids.filter((id): id is string => id !== undefined))];
      const receipt = await ports.mutate({ kind: 'rules-change', serverIds, change: inputRules.change }, snapshot.revision, context);
      const result = receipt.status === 'updated' && receipt.items ? { ok: true, items: receipt.items, revision: receipt.revision }
        : { ok: false, code: receipt.status === 'conflict' || receipt.status === 'settings-conflict' ? 'conflict' : 'catalog_unavailable' };
      return { ok: true, result: McpRulesSetOutputV1Schema.parse(result) };
    }
    const createRules = (entryId: string, where?: ReachRulesChangeV1) => {
      const ctx = ports.ruleWriteContext?.() ?? { nowMs: Date.now(), newId: () => globalThis.crypto.randomUUID() };
      const reach = resolveCreateReachV1({ kind: 'mcp_server', caller: { surface: context.surface ?? null, sessionId: context.defaultSessionId ?? undefined }, requested: where, ctx });
      if (!reach.ok) throw new Error(reach.code);
      return reach.rules.map(rule => ({ ...rule, serverId: entryId }));
    };
    const registryEntry = async (pointer: z.infer<typeof RegistryItemPointerV1Schema>, inputs?: Readonly<Record<string, z.infer<typeof ValueRefV1Schema>>>,
      previous?: z.infer<typeof McpServerCatalogEntryV1Schema>, name?: string, oauth?: boolean,
      existingSnapshot?: Extract<McpServerCatalogSnapshotV1, { status: 'ready' }>) => {
      if (!ports.registryActionExecute) throw Object.assign(new Error('Registry Action unavailable'), { code: 'registry_unavailable' });
      const [sourcesSettled, itemSettled, snapshotSettled] = await Promise.all([
        ports.registryActionExecute({ actionId: 'registries.sources.list', input: { kind: 'mcpServer' }, context })
          .then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
        ports.registryActionExecute({ actionId: 'registries.items.read', input: { kind: 'mcpServer', ...pointer }, context })
          .then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
        existingSnapshot
          ? Promise.resolve({ ok: true as const, value: existingSnapshot })
          : ports.readCatalog(context).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
      ]);
      if (!sourcesSettled.ok) throw sourcesSettled.error;
      const sources = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(sourcesSettled.value);
      const source = sources.sources.find(source => source.id === pointer.sourceId && source.enabled);
      if (!source || 'packageContent' in source) throw Object.assign(new Error('Registry source unavailable'), { code: 'registry_unavailable' });
      if (!itemSettled.ok) throw itemSettled.error;
      const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(itemSettled.value);
      if (item.payload.kind !== 'mcpServer' || item.summary.problem || item.summary.itemId !== pointer.itemId || item.summary.version !== pointer.version)
        throw Object.assign(new Error('Unsupported registry item'), { code: 'unsupported_entry' });
      if (!snapshotSettled.ok) throw snapshotSettled.error;
      const snapshot = snapshotSettled.value;
      if (snapshot.status !== 'ready' || snapshot.authority !== 'active') throw Object.assign(new Error('Catalog unavailable'), { code: 'mcp_catalog_unavailable' });
      const ctx = ports.ruleWriteContext?.() ?? { nowMs: Date.now(), newId: () => globalThis.crypto.randomUUID() };
      const baseName = name ?? previous?.name ?? (item.payload.server.name.split('/').at(-1)!.toLowerCase().replace(/[^a-z0-9_-]/gu, '_') || 'server');
      const uniqueName = !name && !previous ? uniqueMcpServerNameV1(baseName, snapshot.catalog.servers) : baseName;
      const mapped = mapMcpRegistryServerV1({ server: item.payload.server, id: previous?.id ?? ctx.newId(), name: uniqueName,
        nowMs: ctx.nowMs, inputs, previous, oauth });
      if (!mapped.ok) return mapped;
      return { ok: true as const, entry: { ...mapped.entry, origin: { kind: 'registry' as const, provenance: {
        sourceId: pointer.sourceId, sourceUrl: source.url, format: source.format, itemId: pointer.itemId,
        ref: { kind: 'version' as const, version: pointer.version }, importedAt: ctx.nowMs,
      }, ...(item.summary.iconUrl ? { iconUrl: item.summary.iconUrl } : {}),
      ...(item.summary.iconDarkUrl ? { iconDarkUrl: item.summary.iconDarkUrl } : {}) } } };
    };
    let result: unknown;
    switch (actionId) {
      case 'mcp.servers.list': {
        const [snapshot, pluginItems] = await Promise.all([
          ports.readCatalog(context),
          ports.readPluginItems?.(context),
        ]);
        // Configuration stays private to the domain owner and explicit read.
        // Lists disclose metadata without guessing which literals are secrets.
        // Allowlist-project here so the output schema parse at the end is the single parse.
        const listKeys = (mcpServerListKeys ??= Object.keys(McpServerListEntryV1Schema.shape));
        const ruleKeys = (mcpServerRuleKeys ??= Object.keys(McpServerRuleV1Schema.shape));
        result = snapshot.status === 'ready' || snapshot.status === 'partial'
          ? { ...snapshot, catalog: { v: snapshot.catalog.v,
            servers: [...snapshot.catalog.servers.map(entry => ({
              ...pickAllowedKeys(entry, listKeys), ...projectMcpServerPromptDelivery(entry).delivery,
            })),
            ...(pluginItems ?? []).map(item => ({ ...item,
              ...projectMcpServerPromptDelivery(snapshot.catalog.pluginServers?.[item.id]).delivery }))],
            ...(ports.readPluginItems ? { pluginItemsStatus: pluginItems === null ? 'unavailable' : 'ready' } : {}),
            bindings: snapshot.catalog.bindings.map(entry => pickAllowedKeys(entry, ruleKeys)),
          } } : snapshot;
        break;
      }
      case 'mcp.servers.read': {
        const { serverId } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const snapshot = await ports.readCatalog(context);
        if (snapshot.status === 'loading' || snapshot.status === 'unavailable') { result = snapshot; break; }
        const server = snapshot.catalog.servers.find(entry => entry.id === serverId);
        const plugin = !server && isMcpPluginItemIdV1(serverId)
          && (await ports.readPluginItems?.(context, { serverId }))?.find(item => item.id === serverId);
        if (plugin) {
          const settings = snapshot.catalog.pluginServers?.[serverId];
          result = { status: 'plugin', server: plugin, bindings: snapshot.catalog.bindings.filter(rule => rule.serverId === serverId),
            settings, revision: snapshot.revision, ...projectMcpServerPromptDelivery(settings).delivery };
          break;
        }
        const webappUrl = server && canEncodeMcpServerInstallLinkV1(server) ? await ports.resolveWebappUrl?.(context) : undefined;
        result = server ? { status: 'present', server, bindings: snapshot.catalog.bindings.filter(binding => binding.serverId === serverId),
          ...projectMcpServerPromptDelivery(server).delivery,
          ...(webappUrl
            ? { installLink: encodeMcpServerInstallLinkV1(server, webappUrl) } : {}),
          revision: snapshot.revision, authority: snapshot.authority, complete: snapshot.status === 'ready', diagnostics: snapshot.diagnostics }
          : snapshot.status === 'partial' || snapshot.authority !== 'active' ? snapshot
            : { status: 'not-found', serverId, revision: snapshot.revision };
        break;
      }
      case 'mcp.servers.tools.list': {
        const { serverId } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const [catalog, factsSettled] = await Promise.all([
          ports.readCatalog(context),
          ports.readToolAgentFacts
            ? ports.readToolAgentFacts(context).then(
              value => ({ ok: true as const, value }),
              error => ({ ok: false as const, error }),
            )
            : Promise.resolve({ ok: true as const, value: undefined }),
        ]);
        if (catalog.status !== 'ready' || catalog.authority !== 'active') {
          return { ok: false, errorCode: 'mcp_catalog_unavailable', error: 'mcp_catalog_unavailable' };
        }
        const catalogServer = catalog.catalog.servers.find(entry => entry.id === serverId);
        const plugin = !catalogServer && (await ports.readPluginItems?.(context))?.find(item => item.id === serverId);
        const server: z.infer<typeof McpServerPluginSettingsV1Schema> | undefined = catalogServer
          ?? (plugin ? catalog.catalog.pluginServers?.[serverId] ?? {} : undefined);
        if (!server) return { ok: false, errorCode: 'mcp_server_not_found', error: 'mcp_server_not_found' };
        const overrides: z.infer<typeof McpToolSettingsV1Schema> = server.tools?.overrides ?? {};
        const { tokens, delivery } = projectMcpServerPromptDelivery(server);
        if (!factsSettled.ok) throw factsSettled.error;
        const facts = factsSettled.value;
        context.signal?.throwIfAborted();
        const onDemand = delivery.loading === 'on_demand';
        const visibleTokenCost = !onDemand && facts?.agents.some(agent => agent.mcpToolControl?.off === 'hidden')
          ? server.toolsSnapshot?.tools.reduce((sum, tool) => {
          const decision = resolveMcpToolDecisionV1({ policy: server.tools, toolName: tool.name,
            annotations: tool.annotations, permissionMode: 'default' });
          return sum + (decision.exposed ? tool.tokens : 0);
        }, 0) ?? null : null;
        result = { serverId, revision: catalog.revision, snapshot: server.toolsSnapshot, ...delivery,
          settings: { default: server.tools?.default ?? UNCHOSEN_MCP_SERVER_TOOL_DEFAULT_V1, tools: overrides },
          tools: (server.toolsSnapshot?.tools ?? []).map(tool => {
            const own = Object.hasOwn(overrides, tool.name);
            return { ...tool, setting: own ? overrides[tool.name] : 'inherit', source: own ? 'tool' : 'server_default' };
          }),
          tokens,
          perAgent: facts ? { status: 'ready', ...(facts.machineId ? { machineId: facts.machineId } : {}),
            agents: facts.agents.map(agent => onDemand
              ? { agentId: agent.agentId, approval: 'host', off: 'hidden', loading: delivery.loading, tokens: delivery.effectivePromptTokens }
              : { agentId: agent.agentId,
              approval: agent.mcpToolControl?.approval ?? null, off: agent.mcpToolControl?.off ?? null,
              loading: agent.mcpToolLoading ?? 'every_turn',
              tokens: agent.mcpToolControl?.off === 'hidden' ? visibleTokenCost : tokens,
            }),
          } : { status: 'unavailable', agents: [] },
        };
        break;
      }
      case 'mcp.servers.tools.set': {
        const { serverId, ...settings } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const catalog = await ports.readCatalog(context);
        if (catalog.status !== 'ready' || catalog.authority !== 'active') {
          return { ok: false, errorCode: 'mcp_catalog_unavailable', error: 'mcp_catalog_unavailable' };
        }
        const catalogServer = catalog.catalog.servers.find(entry => entry.id === serverId && !entry.id.startsWith('plugin:'));
        const plugin = !catalogServer && (await ports.readPluginItems?.(context))?.find(item => item.id === serverId);
        const server: z.infer<typeof McpServerPluginSettingsV1Schema> | undefined = catalogServer
          ?? (plugin ? catalog.catalog.pluginServers?.[serverId] ?? {} : undefined);
        if (!server) return { ok: false, errorCode: 'mcp_server_not_found', error: 'mcp_server_not_found' };
        const overrides: z.infer<typeof McpToolSettingsV1Schema> = server.tools?.overrides ?? {};
        const previous = {
          ...(settings.default === undefined ? {} : { default: server.tools?.default ?? 'inherit' }),
          ...(settings.loading === undefined ? {} : { loading: resolveMcpToolLoadingV1(server.tools) }),
          tools: Object.fromEntries(Object.keys(settings.tools ?? {}).map(name => [name,
            Object.hasOwn(overrides, name) ? overrides[name] : 'inherit'])),
        };
        const receipt = await ports.mutate({ kind: 'tools-change', serverId, settings }, catalog.revision, context);
        if (receipt.status !== 'updated') {
          return readMcpCatalogConflictFailureV1(receipt.status) ?? projectMcpServerActionFailureV1({ code: receipt.status });
        }
        result = { revision: receipt.revision, previous };
        break;
      }
      case 'mcp.servers.create': {
        const { expectedRevision, ...change } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        let mutation: McpServerCatalogMutationV1;
        if ('suggestionId' in change) {
          const suggestion = MCP_SERVER_CATALOG_SUGGESTIONS_V1.find(suggestion => suggestion.id === change.suggestionId)!;
          const snapshot = await ports.readCatalog(context);
          if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return projectMcpServerActionFailureV1({ code: 'mcp_catalog_unavailable' });
          const ctx = ports.ruleWriteContext?.() ?? { nowMs: Date.now(), newId: () => globalThis.crypto.randomUUID() };
          const entry: McpServerCatalogEntryV1 = { id: ctx.newId(),
            name: uniqueMcpServerNameV1(suggestion.id, snapshot.catalog.servers), title: suggestion.title,
            description: suggestion.description, transport: 'http', remote: { url: suggestion.url, headers: {},
              ...(suggestion.oauth ? { auth: { kind: 'oauth' } } : {}) }, env: {}, createdAt: ctx.nowMs, updatedAt: ctx.nowMs };
          mutation = { kind: 'server-create', entry, rules: createRules(entry.id, change.where) };
        } else if ('from' in change) {
          const mapped = await registryEntry(change.from.registry, change.inputs, undefined, change.name, change.remote?.auth.kind === 'oauth');
          if (!mapped.ok) return { ok: false, errorCode: 'missing_values', error: 'missing_values', details: { missingValues: mapped.missingValues } };
          mutation = { kind: 'server-create', entry: change.title ? { ...mapped.entry, title: change.title } : mapped.entry,
            rules: createRules(mapped.entry.id, change.where) };
        } else {
          mutation = 'entries' in change
            ? { kind: 'server-create-batch', entries: change.entries.map(item => ({ entry: item.entry, rules: createRules(item.entry.id, item.where) })) }
            : { kind: 'server-create', entry: change.entry, rules: createRules(change.entry.id, change.where) };
        }
        const receipt = await ports.mutate(mutation, expectedRevision, context);
        if (receipt.status !== 'updated') {
          return readMcpCatalogConflictFailureV1(receipt.status) ?? projectMcpServerActionFailureV1({ code: receipt.status });
        }
        result = { status: receipt.status, revision: receipt.revision, cursor: receipt.cursor,
          ...(mutation.kind === 'server-create' ? { serverId: mutation.entry.id }
            : { serverIds: mutation.entries.map(item => item.entry.id) }) };
        break;
      }
      case 'mcp.servers.update': {
        const request = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        let entry: McpServerCatalogEntryV1;
        if ('from' in request) {
          const snapshot = await ports.readCatalog(context);
          if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return projectMcpServerActionFailureV1({ code: 'mcp_catalog_unavailable' });
          const previous = snapshot.catalog.servers.find(server => server.id === request.serverId);
          if (!previous) return projectMcpServerActionFailureV1({ code: 'mcp_server_not_found' });
          const mapped = await registryEntry(request.from.registry, request.inputs, previous, undefined, undefined, snapshot);
          if (!mapped.ok) return { ok: false, errorCode: 'missing_values', error: 'missing_values', details: { missingValues: mapped.missingValues } };
          entry = mapped.entry;
        } else {
          entry = request.configOverrides === undefined ? request.entry : { ...request.entry, configOverrides: request.configOverrides };
        }
        const receipt = await ports.mutate({ kind: 'server-update', entry }, request.expectedRevision, context);
        const conflict = readMcpCatalogConflictFailureV1(receipt.status);
        if (conflict) return conflict;
        result = receipt;
        break;
      }
      case 'mcp.servers.import': case 'mcp.found.adopt': {
        const snapshot = await ports.readCatalog(context);
        if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return projectMcpServerActionFailureV1({ code: 'mcp_catalog_unavailable' });
        let request: z.infer<typeof MCP_SERVER_ACTION_INPUT_SCHEMAS_V1['mcp.servers.import']>
          | z.infer<typeof MCP_SERVER_ACTION_INPUT_SCHEMAS_V1['mcp.found.adopt']>;
        let parsed: ReturnType<typeof parseMcpServerImportV1>;
        if (actionId === 'mcp.servers.import') {
          const imported = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
          request = imported;
          let text = imported.source.kind === 'paste' ? imported.source.text : imported.source.url;
          // Install links decode locally; only an HTTPS config document needs host HTTP.
          if (imported.source.kind === 'link' && /^https:\/\//u.test(text) && !new URL(text).searchParams.has('install')) {
            if (!ports.readImportLink) return { ok: false, errorCode: 'import_link_unavailable', error: 'import_link_unavailable' };
            text = await ports.readImportLink(text, context);
          }
          parsed = parseMcpServerImportV1(text);
          if (imported.dryRun) { result = prepareMcpServerImportV1({ parsed, catalog: snapshot.catalog, values: imported.values }); break; }
        } else {
          const adopted = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
          request = adopted;
          parsed = prepareDetectedMcpServerImportV1(adopted.items, adopted.machineId);
        }
        const values = McpImportValuesV1Schema.safeParse(request.values);
        const flat = values.success ? values.data : request.values ? Object.fromEntries(Object.entries(request.values).flatMap(([server, entries]) =>
          Object.entries(entries).flatMap(([key, value]) => parsed.inputs.filter(input => input.inputId === `${server}:env:${key}` || input.inputId === `${server}:header:${key}`)
            .map(input => [input.inputId, McpImportValueChoiceV1Schema.parse(value)])))) : undefined;
        const ctx = ports.ruleWriteContext?.() ?? { nowMs: Date.now(), newId: () => globalThis.crypto.randomUUID() };
        const prepared = await materializeMcpServerImportV1({ parsed, catalog: snapshot.catalog, values: flat, nowMs: ctx.nowMs, newId: ctx.newId,
          createSecret: async secret => {
            if (!ports.personalSavedSecretActionExecute) throw Object.assign(new Error('Saved Secret Action unavailable'), { code: 'secret_unavailable' });
            const response = await ports.personalSavedSecretActionExecute({ actionId: 'secrets.create', input: secret, context });
            if (response && typeof response === 'object' && 'ok' in response && response.ok === false) throw response;
            return response as z.infer<typeof PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create']>;
          } });
        if (!prepared.ok) return { ok: false, errorCode: prepared.code, error: prepared.code,
          details: { missingValues: prepared.missingValues, movedSecrets: prepared.movedSecrets } };
        if (!prepared.entries.length) { result = { ok: true, revision: typeof snapshot.revision === 'number' ? snapshot.revision : 0,
          serverIds: [], duplicates: prepared.duplicates, movedSecrets: prepared.movedSecrets }; break; }
        let receipt: McpServerCatalogMutationResponseV1;
        try {
          receipt = await ports.mutate({ kind: 'server-create-batch', entries: prepared.entries.map(entry => ({ entry,
            rules: createRules(entry.id, request.where ?? prepared.defaultReachByEntryId.get(entry.id)) })) }, request.expectedRevision ?? snapshot.revision, context);
        } catch (cause) {
          return { ...projectMcpServerActionFailureV1(cause), details: { movedSecrets: prepared.movedSecrets } };
        }
        if (receipt.status !== 'updated') return {
          ...(readMcpCatalogConflictFailureV1(receipt.status) ?? projectMcpServerActionFailureV1({ code: receipt.status })),
          details: { movedSecrets: prepared.movedSecrets } };
        result = { ok: true, revision: receipt.revision, serverIds: prepared.entries.map(entry => entry.id),
          duplicates: prepared.duplicates, movedSecrets: prepared.movedSecrets }; break;
      }
      case 'mcp.servers.duplicate': {
        const { serverId } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const snapshot = await ports.readCatalog(context);
        if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return projectMcpServerActionFailureV1({ code: 'mcp_catalog_unavailable' });
        const source = snapshot.catalog.servers.find(server => server.id === serverId);
        if (!source) return projectMcpServerActionFailureV1({ code: 'mcp_server_not_found' });
        const ctx = ports.ruleWriteContext?.() ?? { nowMs: Date.now(), newId: () => globalThis.crypto.randomUUID() };
        const name = uniqueMcpServerNameV1(`${source.name}_copy`, snapshot.catalog.servers);
        // Only configuration lives on the catalog entry. OAuth grants and
        // attempts belong to Connected Accounts under the source id.
        const entry = { ...source, id: ctx.newId(), name,
          ...(source.title ? { title: `${source.title} copy` } : {}), createdAt: ctx.nowMs, updatedAt: ctx.nowMs };
        context.signal?.throwIfAborted();
        const receipt = await ports.mutate({ kind: 'server-duplicate', serverId, entry, rules: createRules(entry.id) }, snapshot.revision, context);
        if (receipt.status !== 'updated') {
          return readMcpCatalogConflictFailureV1(receipt.status) ?? projectMcpServerActionFailureV1({ code: receipt.status });
        }
        result = { serverId: entry.id }; break;
      }
      case 'mcp.servers.delete': {
        const { expectedRevision, ...change } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const snapshot = await ports.readCatalog(context);
        if (snapshot.status !== 'ready' || snapshot.authority !== 'active') return projectMcpServerActionFailureV1({ code: 'mcp_catalog_unavailable' });
        if (snapshot.revision !== expectedRevision) {
          return projectMcpServerActionFailureV1({ code: 'mcp_catalog_conflict' });
        }
        const mutation = { kind: 'server-remove', ...change } as const;
        let signOut: { status: 'not_connected' }
          | { status: 'revoked'; remoteStatus: 'remoteRevoked' | 'remoteUnsupported' | 'remoteNotAttempted' } | undefined;
        if (snapshot.catalog.servers.find(server => server.id === change.serverId)?.remote?.auth?.kind === 'oauth') {
          // Validate removal before crossing the credential boundary. Keep the server
          // and its existing retry controls until the grant owner settles sign-out.
          try { applyMcpServerCatalogMutationV1(snapshot.catalog, mutation); }
          catch { return projectMcpServerActionFailureV1({ code: 'invalid-mutation' }); }
          const machineId = await ports.resolveAdministrationMachine?.(context);
          if (!machineId) return projectMcpServerActionFailureV1({ code: 'no_machine_online' });
          const account = { service: signInService, accountId: change.serverId };
          const description = await describe(machineId, 'credential_delete');
          const profile = description.accounts.find(profile => profile.ref.accountId === change.serverId
            && profile.ref.service.pluginId === signInService.pluginId && profile.ref.service.localId === signInService.localId);
          if (!profile) signOut = { status: 'not_connected' };
          else {
            const execute = ports.connectedServiceAction;
            if (!execute) return projectMcpServerActionFailureV1({ code: 'mcp_sign_in_not_supported' });
            const input = { machineId, account, cleanupGroupReferences: true,
              ...(profile.revisionSemantics === 'revisioned' ? { expectedCredentialRevision: profile.credentialRevision } : {}) };
            const prepared = execute.prepareInput
              ? await execute.prepareInput({ actionId: 'connectedServices.accounts.revoke', input, context, signal: context.signal }) : input;
            const preparationFailure = ActionExecuteFailureSchema.safeParse(prepared);
            if (preparationFailure.success) return { ok: false, errorCode: preparationFailure.data.errorCode, error: preparationFailure.data.errorCode };
            const response = await execute({ actionId: 'connectedServices.accounts.revoke', input: prepared, context, signal: context.signal });
            const failure = ActionExecuteFailureSchema.safeParse(response);
            if (failure.success) return { ok: false, errorCode: failure.data.errorCode, error: failure.data.errorCode };
            const revoked = connectedOutputs['connectedServices.accounts.revoke'].parse(response);
            if (revoked.status !== 'revoked') {
              const errorCode = 'code' in revoked ? revoked.code : revoked.status === 'outcomeUnknown' ? 'outcome_unknown' : 'connected_account_revoke_unavailable';
              return { ok: false, errorCode, error: errorCode };
            }
            signOut = { status: 'revoked', remoteStatus: revoked.remoteStatus };
          }
        }
        // A concurrent catalog edit can still refuse removal after sign-out; the
        // final CAS remains authoritative and no deletion ACK is fabricated.
        const receipt = await ports.mutate(mutation, expectedRevision, context);
        const conflict = readMcpCatalogConflictFailureV1(receipt.status);
        if (conflict) return conflict;
        result = receipt.status === 'updated' && signOut ? { ...receipt, signOut } : receipt;
        break;
      }
      case 'mcp.servers.signIn.start': {
        const { serverId, stepUp, client, scopes } = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        // Only the existing secret configuration channel carries this one-shot
        // input. Discovery binds it to the actual issuer and stages registrations.
        const secretValues = client === undefined ? {} : { clientRegistration: JSON.stringify(client),
          ...(client === null ? { clientSecrets: '{}' } : {}) };
        const registrationValues = client === null ? { registrations: {} } : {};
        const signInValues = { ...registrationValues, serverId, stepUp: stepUp === true,
          ...(scopes === undefined ? {} : { requestedScopes: scopes ?? [] }) };
        let stage: McpSignInFailureStageV1 = 'catalog_read';
        try {
          const isPlugin = isMcpPluginItemIdV1(serverId);
          let snapshot: McpServerCatalogSnapshotV1 | null = null;
          let server: McpServerCatalogEntryV1 | undefined;
          let machineId: string | null | undefined;
          if (isPlugin) {
            stage = 'machine_selection';
            machineId = await ports.resolveAdministrationMachine?.(context);
          } else {
            const [snapshotSettled, machineSettled] = await Promise.all([
              ports.readCatalog(context).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
              ports.resolveAdministrationMachine
                ? ports.resolveAdministrationMachine(context).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }))
                : Promise.resolve({ ok: true as const, value: undefined }),
            ]);
            if (!snapshotSettled.ok) throw snapshotSettled.error;
            snapshot = snapshotSettled.value;
            if (snapshot.status !== 'ready' || snapshot.authority !== 'active') {
              return { ok: false, errorCode: 'mcp_catalog_unavailable', error: 'mcp_catalog_unavailable' };
            }
            server = snapshot.catalog.servers.find(entry => entry.id === serverId);
            if (!server) return { ok: false, errorCode: 'mcp_server_not_found', error: 'mcp_server_not_found' };
            if (!server.remote || server.transport === 'stdio') {
              return { ok: false, errorCode: 'mcp_sign_in_not_supported', error: 'mcp_sign_in_not_supported' };
            }
            stage = 'machine_selection';
            if (!machineSettled.ok) throw machineSettled.error;
            machineId = machineSettled.value;
          }
          if (!machineId) return { ok: false, errorCode: 'no_machine_online', error: 'no_machine_online' };
          let resourceUrl = server?.remote?.url;
          if (isPlugin) {
            stage = 'catalog_read';
            const items = await ports.readPluginItems?.(context, { serverId, machineId });
            if (!items) return { ok: false, errorCode: 'mcp_catalog_unavailable', error: 'mcp_catalog_unavailable' };
            const item = items.find(candidate => candidate.id === serverId);
            if (!item) return { ok: false, errorCode: 'mcp_server_not_found', error: 'mcp_server_not_found' };
            if (!item.remote) return { ok: false, errorCode: 'mcp_sign_in_not_supported', error: 'mcp_sign_in_not_supported' };
            resourceUrl = item.remote.url;
          } else if (snapshot && server?.remote && !server.remote.auth) {
            const receipt = await ports.mutate({ kind: 'server-update', entry: { ...server,
              remote: { ...server.remote, auth: { kind: 'oauth' } },
            } }, snapshot.revision, context);
            if (receipt.status !== 'updated') return projectMcpServerActionFailureV1({
              code: 'code' in receipt ? receipt.code : 'mcp_catalog_conflict',
            });
          }
          if (!resourceUrl) return { ok: false, errorCode: 'mcp_sign_in_not_supported', error: 'mcp_sign_in_not_supported' };
          const resource = canonicalMcpOAuthResourceUrlV1(resourceUrl);
          stage = 'service_description';
          const service = await describe(machineId, 'credential_write');
          const account = service.accounts.find(profile => profile.ref.accountId === serverId
            && profile.ref.service.pluginId === signInService.pluginId && profile.ref.service.localId === signInService.localId);
          let attempt;
          if (account) {
            const target = { kind: 'account' as const, account: account.ref };
            stage = 'configuration_read';
            const previous = await connected('connectedServices.configuration.get', { machineId, target });
            stage = 'configuration_replace';
            const replacement = await connected('connectedServices.configuration.replace', { machineId, target,
              expectedRevision: previous.configuration.revision, values: { ...previous.configuration.values, ...signInValues,
                resource, grantedScopes: account.scopes }, secretValues });
            stage = 'begin_reconnect';
            attempt = await connected('connectedServices.authentication.beginReconnect', { machineId, account: account.ref,
              expectedConfigurationRevision: replacement.revision });
          } else {
            stage = 'begin_connect';
            attempt = await connected('connectedServices.authentication.beginConnect', { machineId, service: signInService, modeId: 'oauth' });
            if (attempt.status === 'configurationRequired' && attempt.attemptId && attempt.target.kind === 'attempt') {
              const target = { kind: 'attempt' as const, attemptId: attempt.attemptId };
              stage = 'configuration_read';
              const previous = await connected('connectedServices.configuration.get', { target });
              stage = 'configuration_replace';
              const replacement = await connected('connectedServices.configuration.replace', { target,
                expectedRevision: previous.configuration.revision, values: { ...previous.configuration.values, ...signInValues,
                  resource }, secretValues });
              stage = 'continue_connect';
              attempt = await connected('connectedServices.authentication.continueConnect', { attemptId: attempt.attemptId,
                expectedConfigurationRevision: replacement.revision });
            }
          }
          if (attempt.status === 'starting') {
            const attemptId = attempt.attemptId;
            stage = 'provider_start';
            try {
              attempt = await connected('connectedServices.authentication.read', { attemptId, waitForProviderStart: true });
            } catch (cause) {
              if (context.signal?.aborted) {
                try {
                  // Closing this new flow removes caller cancellation only; the
                  // captured Account/Home owner still fences the cleanup Action.
                  await connected('connectedServices.authentication.cancel', { attemptId }, { ...context, signal: undefined });
                } catch { /* Preserve the interruption if cleanup is unavailable. */ }
              }
              throw cause;
            }
          }
          if (attempt.status !== 'awaitingOAuth' || !attempt.authorizationUrl || attempt.expiresAtMs === undefined) {
            const code = 'code' in attempt ? attempt.code : 'mcp_sign_in_not_supported';
            return { ok: false, errorCode: code, error: code };
          }
          stage = 'result_admission';
          return { ok: true, result: MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.signIn.start'].parse({
            attemptId: attempt.attemptId, authorizationUrl: attempt.authorizationUrl, expiresAtMs: attempt.expiresAtMs, machineId,
            ...(client && client.clientId !== MCP_OAUTH_CLIENT_METADATA_URL_V1
              && new URL(attempt.authorizationUrl).searchParams.get('client_id') === MCP_OAUTH_CLIENT_METADATA_URL_V1
              ? { clientRegistration: 'not_needed' as const } : {}) }) };
        } catch (cause) { return projectMcpServerActionFailureV1(cause, stage); }
      }
      case 'mcp.servers.test': case 'mcp.found.list': {
        const payload = MCP_SERVER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const machineId = payload.machineId ?? await ports.resolveAdministrationMachine?.(context);
        if (!machineId) return projectMcpServerActionFailureV1({ code: 'no_machine_online' });
        result = await ports.machine({ actionId, input: { ...payload, machineId }, machineId, context }); break;
      }
    }
    return { ok: true, result: MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result) };
  };
}
