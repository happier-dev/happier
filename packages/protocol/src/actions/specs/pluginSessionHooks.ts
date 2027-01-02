import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { MANAGED_SESSION_HOOKS_ACTION_ID_V1, PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1 } from '../actionIds.js';
import { PLUGIN_SESSION_HOOK_STATUS_INPUT_FIELDS, PLUGIN_SESSION_HOOK_INSTALL_INPUT_FIELDS,
  PLUGIN_SESSION_HOOK_INSTALL_PROPOSAL_INPUT_FIELDS, PLUGIN_SESSION_HOOK_MUTATION_INPUT_FIELDS } from './pluginSessionHookInputHints.js';
import { requirePluginBindingCaller } from './pluginPermissions.js';
import type { ActionSurfaceBindingContext, PreNormalizedActionSpec } from './definition.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PluginContributionLocalIdSchema } from '../../plugins/contributionIdentity.js';
import { PLUGIN_SESSION_HOOK_STATUS_INVENTORY_DEFAULT_LIMIT, PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_ROWS, PluginSessionHookInstallActionInputV1Schema, PluginSessionHookInstallInputV1Schema, PluginSessionHookInstallResponseV1Schema, PluginSessionHookInstallationMutationActionInputV1Schema, PluginSessionHookInstallationMutationInputV1Schema, PluginSessionHookStatusActionInputV1Schema, PluginSessionHookStatusInputV1Schema, PluginSessionHookStatusResponseV1Schema, PluginSessionHookToggleResponseV1Schema, PluginSessionHookUninstallResponseV1Schema } from '../../sessions/external/hookManagementV1.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from '../../rpc/methods.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { ManagedSessionHookActionInputV1Schema, ManagedSessionHookRequestV1Schema, ManagedSessionHookResultV1Schema, PluginSessionHookInstallProposalInputV1Schema, shouldListExternalSessionsAutoLinkSources } from '../../sessions/external/hookManagementV1.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { resolveSessionDriveMachineRuntimeDemandV1 } from '../executor/sessionScope.js';

function isManagedHookToggle(input: unknown): boolean {
  const parsed = ManagedSessionHookActionInputV1Schema.safeParse(input);
  return parsed.success && parsed.data.operation === 'set_enabled';
}

const installProposal = {
  inputSchema: PluginSessionHookInstallProposalInputV1Schema,
  inputHints: { fields: PLUGIN_SESSION_HOOK_INSTALL_PROPOSAL_INPUT_FIELDS },
};
export const PluginSessionHookAgentPluginInputSchema = lazyZodSchema(() => z.strictObject({
  localId: asProtocolZod(PluginContributionLocalIdSchema),
}));
export const PluginSessionHookStatusPluginInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('intent', [
  z.strictObject({
    intent: z.literal('passive_inventory'),
    agent: z.optional(PluginSessionHookAgentPluginInputSchema),
    cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(4_096))),
    limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_ROWS)), PLUGIN_SESSION_HOOK_STATUS_INVENTORY_DEFAULT_LIMIT),
  }),
  z.strictObject({
    intent: z.literal('install_preview'),
    agent: PluginSessionHookAgentPluginInputSchema,
  }),
  z.strictObject({
    intent: z.literal('installation_recheck'),
    agent: PluginSessionHookAgentPluginInputSchema,
    installationId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  }),
]));
export const PluginSessionHookInstallPluginInputV1Schema = lazyZodSchema(() => z.strictObject({
  agent: PluginSessionHookAgentPluginInputSchema,
  expectedPreviewId: z.string().check(z.regex(/^hook-install-preview:v1:[0-9a-f]{64}$/u)),
}));
export const PluginSessionHookMutationPluginInputV1Schema = lazyZodSchema(() => z.strictObject({
  agent: PluginSessionHookAgentPluginInputSchema,
  installationId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
}));

function bindPluginSessionHookAgent(
  value: unknown,
  context: ActionSurfaceBindingContext,
): unknown {
  const caller = requirePluginBindingCaller(context);
  // Both plugin invocation and approval binding supply the parsed surface operand.
  const input = value as Readonly<{ agent?: z.infer<typeof PluginSessionHookAgentPluginInputSchema> }>;
  return {
    ...input,
    ...(input.agent
      ? { agent: { pluginId: caller.pluginId, localId: input.agent.localId } }
      : {}),
  };
}

export function projectPluginSessionHookStatus(
  value: unknown,
  context: ActionSurfaceBindingContext,
): unknown {
  const caller = requirePluginBindingCaller(context);
  const response = PluginSessionHookStatusResponseV1Schema.parse(value);
  return response.ok
    ? {
        ...response,
        rows: response.rows.filter((row) => row.agent.pluginId === caller.pluginId),
      }
    : response;
}

export const PluginSessionHookRpcSurfaceBinding = {
  inputSchema: PluginSessionHookStatusInputV1Schema,
  decodeInput: (value: unknown) => value,
  outputSchema: PluginSessionHookStatusResponseV1Schema,
  encodeOutput: (value: unknown) => value,
} as const;

function createPluginSessionHookManagementActionSpecsV1() {
  return [
  {
    id: MANAGED_SESSION_HOOKS_ACTION_ID_V1,
    executionPlacement: 'session',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    originalExecution: { daemonIngressSurfaces: [] },
    title: 'Manage Session hooks',
    description: 'List the current Agent hooks for a managed Session or enable or disable one reported hook.',
    safety: 'safe',
    safetyForInput: input => isManagedHookToggle(input) ? 'danger' : 'safe',
    approval: { result: 'optional', flow: 'deferred' },
    // The person's own switch acts at once; an Agent still asks by default.
    approvalPolicy: { agentDefaultForInput: isManagedHookToggle, uiConfirmationForInput: () => false },
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: {
      mcpToolName: 'session_hooks_manage',
      rpcMethod: SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS,
    },
    surfaceBindings: {
      rpc: {
        inputSchema: ManagedSessionHookRequestV1Schema,
        decodeInput: (value: unknown) => value,
        outputSchema: ManagedSessionHookResultV1Schema,
        encodeOutput: (value: unknown) => value,
      },
    },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, api: false, cli: true, rpc: true },
    inputSchema: ManagedSessionHookActionInputV1Schema,
    outputSchema: ManagedSessionHookResultV1Schema,
    inputHints: { description: 'List the current Agent hooks for a managed Session or enable or disable one reported hook.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'operation', title: 'Operation', widget: 'select', required: true, options: [
        { value: 'list', label: 'List' }, { value: 'set_enabled', label: 'Set enabled' },
      ] },
      { path: 'hookId', title: 'Hook id', widget: 'text' },
      { path: 'enabled', title: 'Enabled', widget: 'boolean' },
    ] },
  },
  {
    id: 'plugins.sessionHooks.status.get', executionPlacement: 'machine', cli: { commands: [] }, approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: ['cli'] },
    requesterAccountContentDemandForInput: input => {
      const parsed = PluginSessionHookStatusActionInputV1Schema.safeParse(input);
      return parsed.success && shouldListExternalSessionsAutoLinkSources(parsed.data);
    },
    title: 'Get Agent Session-hook status inventory',
    description:
      'Read External Session hook installation status for a Machine. Set includeAutoLinkSources on passive_inventory to list automatic-adding sources and their exact settings.set operands, including sources that are off.',
    safety: 'safe',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_STATUS_GET },
    surfaceBindings: {
      rpc: PluginSessionHookRpcSurfaceBinding,
      plugin: {
        inputSchema: PluginSessionHookStatusPluginInputV1Schema,
        bindInput: bindPluginSessionHookAgent,
        projectOutput: projectPluginSessionHookStatus,
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    sideEffectClass: 'read',
    outputSchema: PluginSessionHookStatusResponseV1Schema,
    inputSchema: PluginSessionHookStatusActionInputV1Schema,
    inputHints: { description: 'See the status of portable Session hooks installed for Agents.', fields: PLUGIN_SESSION_HOOK_STATUS_INPUT_FIELDS },
  },
  {
    id: PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1, executionPlacement: 'machine', approval: {result: 'optional',flow: 'deferred'},
    cli: { commands: [{ path: ['plugins', 'session-hooks', 'install'], visibility: 'canonical' }] },
    confirmVerb: { key: 'common.install', fallback: 'Install' },
    approvalPolicy: { uiConfirmation: 'policy' },
    title: 'Install Agent Session hooks',
    description: 'Explicitly install External Session hooks for one qualified Agent integration.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_INSTALL },
    surfaceBindings: {
      agent: installProposal,
      mcp: installProposal,
      rpc: {
        inputSchema: PluginSessionHookInstallInputV1Schema,
        decodeInput: (value: unknown) => value,
        outputSchema: PluginSessionHookInstallResponseV1Schema,
        encodeOutput: (value: unknown) => value,
      },
      plugin: {
        inputSchema: PluginSessionHookInstallPluginInputV1Schema,
        bindInput: bindPluginSessionHookAgent,
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      api: false,
      cli: true,
      rpc: true,
    },
    sideEffectClass: 'write', changesAccount: true,
    projectObservationInput: redactObservationInputPaths('installPreview'),
    outputSchema: PluginSessionHookInstallResponseV1Schema,
    // Existing and newly changed installations can return the same state.
    sessionAllowedOutcome: false,
    inputSchema: PluginSessionHookInstallActionInputV1Schema,
    inputHints: { fields: PLUGIN_SESSION_HOOK_INSTALL_INPUT_FIELDS },
  },
  {
    id: 'plugins.sessionHooks.disable', executionPlacement: 'machine', approval: {result: 'optional',flow: 'deferred'},
    cli: { commands: [{ path: ['plugins', 'session-hooks', 'disable'], visibility: 'canonical' }] },
    approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Disable Agent Session hooks',
    description: 'Explicitly disable ingestion for one exact Agent hook installation without deleting its owned config.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_DISABLE },
    surfaceBindings: {
      rpc: {
        inputSchema: PluginSessionHookInstallationMutationInputV1Schema,
        decodeInput: (value: unknown) => value,
        outputSchema: PluginSessionHookToggleResponseV1Schema,
        encodeOutput: (value: unknown) => value,
      },
      plugin: {
        inputSchema: PluginSessionHookMutationPluginInputV1Schema,
        bindInput: bindPluginSessionHookAgent,
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      api: false,
      cli: true,
      rpc: true,
    },
    sideEffectClass: 'write', changesAccount: true,
    outputSchema: PluginSessionHookToggleResponseV1Schema,
    // Existing and newly changed installations can return the same state.
    sessionAllowedOutcome: false,
    inputSchema: PluginSessionHookInstallationMutationActionInputV1Schema,
    inputHints: { fields: PLUGIN_SESSION_HOOK_MUTATION_INPUT_FIELDS },
  },
  {
    id: 'plugins.sessionHooks.enable', executionPlacement: 'machine', approval: {result: 'optional',flow: 'deferred'},
    cli: { commands: [{ path: ['plugins', 'session-hooks', 'enable'], visibility: 'canonical' }] },
    approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Enable Agent Session hooks',
    description: 'Explicitly enable ingestion for one exact Agent hook installation.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_ENABLE },
    surfaceBindings: {
      rpc: {
        inputSchema: PluginSessionHookInstallationMutationInputV1Schema,
        decodeInput: (value: unknown) => value,
        outputSchema: PluginSessionHookToggleResponseV1Schema,
        encodeOutput: (value: unknown) => value,
      },
      plugin: {
        inputSchema: PluginSessionHookMutationPluginInputV1Schema,
        bindInput: bindPluginSessionHookAgent,
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      api: false,
      cli: true,
      rpc: true,
    },
    sideEffectClass: 'write', changesAccount: true,
    outputSchema: PluginSessionHookToggleResponseV1Schema,
    // Existing and newly changed installations can return the same state.
    sessionAllowedOutcome: false,
    inputSchema: PluginSessionHookInstallationMutationActionInputV1Schema,
    inputHints: { fields: PLUGIN_SESSION_HOOK_MUTATION_INPUT_FIELDS },
  },
  {
    id: 'plugins.sessionHooks.uninstall', executionPlacement: 'machine', approval: {result: 'optional',flow: 'deferred'},
    cli: { commands: [{ path: ['plugins', 'session-hooks', 'uninstall'], visibility: 'canonical' }] },
    confirmVerb: { key: 'settingsPlugins.uninstall', fallback: 'Uninstall' },
    approvalPolicy: { uiConfirmation: 'policy' },
    title: 'Uninstall Agent Session hooks',
    description: 'Explicitly remove only the owned entries for one exact External Session hook installation.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_UNINSTALL },
    surfaceBindings: {
      rpc: {
        inputSchema: PluginSessionHookInstallationMutationInputV1Schema,
        decodeInput: (value: unknown) => value,
        outputSchema: PluginSessionHookUninstallResponseV1Schema,
        encodeOutput: (value: unknown) => value,
      },
      plugin: {
        inputSchema: PluginSessionHookMutationPluginInputV1Schema,
        bindInput: bindPluginSessionHookAgent,
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      api: false,
      cli: true,
      rpc: true,
    },
    sideEffectClass: 'danger', changesAccount: true,
    outputSchema: PluginSessionHookUninstallResponseV1Schema,
    sessionAllowedOutcome(result) {
      if (!result.ok) return;
      const settled = PluginSessionHookUninstallResponseV1Schema.safeParse(result.result);
      if (settled.success && settled.data.ok) return 'done';
    },
    inputSchema: PluginSessionHookInstallationMutationActionInputV1Schema,
    inputHints: { fields: PLUGIN_SESSION_HOOK_MUTATION_INPUT_FIELDS },
  },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const PLUGIN_SESSION_HOOK_MANAGEMENT_ACTION_SPECS_V1: ReturnType<typeof createPluginSessionHookManagementActionSpecsV1> = lazyActionSpecArray(createPluginSessionHookManagementActionSpecsV1);
