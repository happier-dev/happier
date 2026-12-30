import { ARTIFACT_ACCESS_ACTION_IDS_V1 } from '../artifacts/artifactAccessActionIdsV1.js';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import {
  PLUGIN_WEBHOOK_ACTION_IDS_V1,
  PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1,
} from '../plugins/webhooks/endpointActionIdsV1.js';
import type { z } from '../zodRuntimePolicy.js';
import {
  ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1,
  ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
  ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1,
  ACTION_ID_FAMILIES_V1,
  MCP_APP_RESOURCE_READ_ACTION_ID_V1,
  MCP_APP_TOOL_CALL_ACTION_ID_V1,
  SUPPORTER_GITHUB_LINK_ACTION_ID_V1,
  actionFamilyReturnsFileContentV1,
  isRuntimeActionIdV1,
  type ActionId,
} from './actionIds.js';
import type { SignedRootActionId } from './actionSpecs.js';
import { retainClientActionInput, withClientActionInput, withoutClientActionInputSchema } from './clientActionInput.js';
import { readDatabaseActionPermissionChangingV1 } from './databaseActionMetadata.js';
import {
  canRequestPresentUserApprovalForActionInputV1,
} from './presentUserApprovalAuthority.js';
import type {
  ActionExecutionPlacement,
  ActionRequiredAuthority,
  ActionSurfaces,
} from './metadata.js';
import {
  INTERNAL_ACTION_REASONS,
  isAppInvocationOnlyActionId,
  isHumanSecretApiExcludedActionId,
  isInternalActionId,
  isPluginSurfaceExcludedActionId,
} from './pluginActionSurface.js';
import { completeActionInputHints } from './schemaInputHints.js';
import { materializeCachedActionSpec } from './lazyActionSpecValue.js';
export { readCachedActionSpec } from './lazyActionSpecValue.js';
import { resolveActionPluginCallerPolicy } from './specs/callerPolicy.js';
import { resolveBuiltInActionContextualDefaults } from './specs/context.js';
import type {
  ActionSpec,
  ActionSurfaceBindingContext,
  ActionSurfaceBindingTransform,
  NormalizedActionSpec,
  PreNormalizedActionSpec,
} from './specs/definition.js';
import {
  MACHINE_TERMINAL_ACTION_IDS,
  isMachineTerminalOpenOrRestartActionIdV1,
} from './specs/machineTerminalActionIdsV1.js';
import { ACTION_VOICE_ARGS_EXAMPLES } from './specs/voiceExamples.js';
import { isRuntimeActionExecutorReal, resolveRuntimeActionSurfaces } from './surfaces.js';

// Coordination ruling, 2026-10-14: this plugin-originated request is not a
// user UI capability. Grant/dismiss remain human-owned approval proposals;
// list/revoke are user administration and are exposed to Agent and MCP.
export const AGENT_ACTION_EXCLUSION_REASONS = Object.freeze({
  [SUPPORTER_GITHUB_LINK_ACTION_ID_V1]: 'Linking GitHub requires interactive OAuth on the current device.',
  'github.star': 'Starring requires a direct user interaction.',
  [ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1]: 'Terminal pairing requires the person’s Approve press on an authenticated client.',
  'account.apiTokens.create': 'Token creation is human-only: the new bearer secret must never enter an Agent or MCP flow (owner ruling 2026-11-07).',
  'account.password.enroll': 'It carries the password a person types; an Agent asks with account.password.request.',
  'account.password.change': 'It carries the password a person types; an Agent asks with account.password.request.',
  'account.password.remove': 'It carries the password a person types; an Agent asks with account.password.request.',
  'identity.githubApps.create': 'Its input carries a secret a person types; it must never enter an Agent or MCP flow.',
  'identity.githubApps.update': 'Its input carries a secret a person types; it must never enter an Agent or MCP flow.',
  'plugin.webhook.endpoint.credential.configure': 'Its input carries a secret a person types; it must never enter an Agent or MCP flow.',
  'plugin.webhook.endpoint.credential.rotate': 'Its input carries a secret a person types; it must never enter an Agent or MCP flow.',
  [ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1]: 'Adding a device to an Account requires the person’s Approve press on a trusted device.',
  [ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1]: 'The approved device plan opens list, single sign-out and Sign out everywhere to agents; the older-sign-ins group is not in it (PLAN 2026-11-27 §Actions).',
  [ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1]: 'Letting a Home read encrypted Workflows requires the person’s own choice in the app.',
  'plugins.permissions.grants.request': 'Permission requests originate from host-stamped plugin provenance, not a user UI operation.',
  [MCP_APP_RESOURCE_READ_ACTION_ID_V1]: INTERNAL_ACTION_REASONS[MCP_APP_RESOURCE_READ_ACTION_ID_V1],
  [MCP_APP_TOOL_CALL_ACTION_ID_V1]: INTERNAL_ACTION_REASONS[MCP_APP_TOOL_CALL_ACTION_ID_V1],
} as const satisfies Readonly<Partial<Record<ActionId, string>>>);

/**
 * API exclusions for plugin protocol operations whose canonical input relies
 * on host-stamped provenance. Agent/MCP user administration is independently
 * declared by each Action's surfaces; this API list does not exclude it.
 */
export const PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_REASONS = Object.freeze({
  [HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1]: 'Hosted invalidation is initiated only by an admitted keyholding VIEW plugin Action.',
  'capture.view': 'Viewing requires an exact mounted plugin caller and a live viewer occurrence.',
  'automation.event.sources.list': 'Automation source identity is selected from the host-stamped plugin caller.',
  'automation.event.admit': 'Automation event admission persists the host-stamped plugin source identity.',
  'automation.event.source.status.report': 'Automation source status is attributed to the host-stamped plugin caller.',
  'automation.conversation.targets.list': 'Automation conversation targets are selected from the host-stamped plugin caller.',
  'automation.conversation.target.verify': 'Automation conversation target verification requires host-stamped plugin provenance.',
  'automation.conversation.admit': 'Automation conversation admission persists host-stamped plugin provenance.',
  'session.permission.remote.pending.list': 'The remote-permission mediator identity comes only from the host-stamped plugin caller.',
  'session.permission.remote.respond': 'The remote-permission mediator identity comes only from the host-stamped plugin caller.',
  'session.user_action.remote.answer': 'The remote user-action mediator identity comes only from the host-stamped plugin caller.',
  'plugins.permissions.grants.revoke': 'Plugin self-revocation resolves the grant owner from the host-stamped plugin caller.',
  'plugin.webhook.endpoint.checkCorrespondence': 'Endpoint correspondence verification requires the host-stamped plugin caller; a present user administers endpoints through plugin.webhook.endpoint.read.',
  'plugin.webhook.endpoint.convergeTarget': 'Endpoint target convergence authorizes the host-stamped plugin caller against its own source correspondence; a present user administers endpoints through plugin.webhook.endpoint.retarget.',
  'plugin.webhook.endpoint.discordRequest': 'The Home answers only the host-stamped plugin that owns the Discord endpoint.',
  'scm.reviewWorkspace.materializePrepared': 'Prepared review-workspace materialization is invoked only by the host-stamped source plugin.',
} as const satisfies Readonly<Partial<Record<ActionId, string>>>);

export type PluginProvenanceOnlyActionId = keyof typeof PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_REASONS;

export const PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_IDS = Object.freeze(
  Object.keys(PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_REASONS) as PluginProvenanceOnlyActionId[],
);

const PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_ID_SET = new Set<ActionId>(
  PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_IDS,
);

export function isPluginProvenanceOnlyActionId(actionId: string): actionId is PluginProvenanceOnlyActionId {
  return PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_ID_SET.has(actionId as ActionId);
}

const PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_ID_SET: ReadonlySet<string> = new Set(
  PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1,
);

type PluginWebhookPresentUserRequiredActionId = Exclude<
  typeof PLUGIN_WEBHOOK_ACTION_IDS_V1[number],
  typeof PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1[number]
    | 'plugin.webhook.delivery.replay'
    | 'plugin.webhook.delivery.discard'
>;

const PRESENT_USER_REQUIRED_ACTION_ID_VALUES = [
  ...ARTIFACT_ACCESS_ACTION_IDS_V1,
  'approval.request.decide',
  'session.user_action.answer',
  'account.plugins.data.erase',
  'account.sessions.signOutEverywhere',
  'sessions.runner.activation.create',
  'sessions.runner.activation.cancel',
  ...ACTION_ID_FAMILIES_V1.account_security.filter(
    (actionId) => actionId !== 'account.security.get'
      && actionId !== 'account.identity.connect'
      && actionId !== 'account.identity.disconnect',
  ),
  'account.apiTokens.create',
  'account.apiTokens.update',
  'account.apiTokens.revoke',
  'account.apiTokens.revokeAll',
  'discussion.second_opinion.start',
  'discussion.reaction.mutate',
  'discussion.attachment.remove',
  'discussion.create',
  'discussion.rename',
  'discussion.archive',
  'discussion.restore',
  'discussion.read_state.set',
  'discussion.leave',
  'discussion.owner.transfer',
  'execution.run.permission.respond',
  'secrets.shared.repair',
  'secrets.shared.reveal',
  ...MACHINE_TERMINAL_ACTION_IDS.filter(actionId => !isMachineTerminalOpenOrRestartActionIdV1(actionId)),
  'plugins.uninstall',
  'plugins.dev.submit',
  'plugins.dev.unregister',
  'plugins.dev.install',
  'plugins.permissions.grants.grant',
  'plugins.permissions.grants.dismissRequest',
  ...PLUGIN_WEBHOOK_ACTION_IDS_V1.filter(
    (actionId): actionId is PluginWebhookPresentUserRequiredActionId => (
      !PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_ID_SET.has(actionId)
      && actionId !== 'plugin.webhook.delivery.replay'
      && actionId !== 'plugin.webhook.delivery.discard'
    ),
  ),
] as const satisfies readonly ActionId[];

export type PresentUserRequiredActionId = typeof PRESENT_USER_REQUIRED_ACTION_ID_VALUES[number];

const PRESENT_USER_REQUIRED_ACTION_IDS = new Set<ActionId>(PRESENT_USER_REQUIRED_ACTION_ID_VALUES);

function resolveActionRequiredAuthority(
  spec: Pick<PreNormalizedActionSpec, 'id' | 'requiredAuthority'>,
): ActionRequiredAuthority {
  return spec.requiredAuthority
    ?? (PRESENT_USER_REQUIRED_ACTION_IDS.has(spec.id) ? 'present_user' : 'account_automation');
}

function resolveActionExecutionPlacement(
  spec: Pick<PreNormalizedActionSpec, 'id' | 'executionPlacement'>,
): ActionExecutionPlacement {
  if (!spec.executionPlacement) {
    throw new Error(`Action execution placement missing for: ${spec.id}`);
  }
  return spec.executionPlacement;
}

/** Disclosure from the admitted declaration/input; never execution or approval authority. */
export function resolveActionPermissionChangingV1(
  spec: Readonly<{ id?: string; permissionChanging?: true; permissionChangingForInput?: (input: unknown) => boolean }>,
  admittedInput?: unknown,
  contributedActionId?: string,
): boolean {
  const actionId = contributedActionId ?? spec.id;
  return spec.permissionChanging === true || spec.permissionChangingForInput?.(admittedInput) === true
    || (actionId !== undefined && readDatabaseActionPermissionChangingV1(actionId));
}

/** Invoke only with schema-admitted input; the spec remains the sole placement owner. */
export function resolveActionExecutionPlacementForInput(
  spec: Pick<ActionSpec, 'executionPlacement' | 'executionPlacementForInput'>,
  input: unknown,
  caller: Readonly<{ kind: string }> | undefined,
  surface: keyof ActionSurfaces,
): ActionExecutionPlacement {
  return spec.executionPlacementForInput?.(input, caller, surface) ?? spec.executionPlacement;
}

export function matchesRequesterAppReview(
  spec: Pick<ActionSpec, 'approvalPolicy'>,
  input: unknown,
  caller: Readonly<{ kind: string }> | undefined,
  surface?: keyof ActionSurfaces | null,
): boolean {
  const review = spec.approvalPolicy?.requesterAppReview;
  return review === true || review?.(input, caller, surface) === true;
}

export function canRouteRequesterAppReview(
  spec: Pick<ActionSpec, 'cli'>,
  surface: keyof ActionSurfaces | null | undefined,
): boolean {
  return surface === 'agent' || surface === 'mcp' || (surface === 'cli' && Boolean(spec.cli));
}

export function requiresRequesterAppReview(
  spec: Pick<ActionSpec, 'approvalPolicy' | 'cli'>,
  input: unknown,
  caller: Readonly<{ kind: string }> | undefined,
  surface: keyof ActionSurfaces | null | undefined,
): boolean {
  return canRouteRequesterAppReview(spec, surface) && matchesRequesterAppReview(spec, input, caller, surface);
}

export function isSignedRootActionSpec<TSpec extends Pick<NormalizedActionSpec, 'id' | 'outputSchema'>>(
  spec: TSpec,
): spec is TSpec & Readonly<{ id: SignedRootActionId; outputSchema: z.ZodMiniType }> {
  return !isInternalActionId(spec.id)
    && !isHumanSecretApiExcludedActionId(spec.id)
    && !isAppInvocationOnlyActionId(spec.id)
    && spec.outputSchema !== undefined;
}

export function normalizeActionPublicExposure(spec: PreNormalizedActionSpec): NormalizedActionSpec {
  const runtimeBacked = !isRuntimeActionIdV1(spec.id) || isRuntimeActionExecutorReal(spec.id);
  const isInternal = isInternalActionId(spec.id);
  const isPluginProvenanceOnly = isPluginProvenanceOnlyActionId(spec.id);
  const isHumanSecretApiExcluded = isHumanSecretApiExcludedActionId(spec.id);
  const isPluginSurfaceExcluded = isPluginSurfaceExcludedActionId(spec.id);
  const executionPlacement = resolveActionExecutionPlacement(spec);
  const requiredAuthority = resolveActionRequiredAuthority(spec);
  const canExposeCli = !isPluginProvenanceOnly && (executionPlacement !== 'client' || spec.cli !== undefined
    || (isRuntimeActionIdV1(spec.id) && resolveRuntimeActionSurfaces(spec.id).cli === true));
  const clientRouted = executionPlacement === 'client' || spec.executionPlacements?.includes('client');
  const routeSurface = <T extends { inputSchema?: z.ZodMiniType; bindInput?: ActionSurfaceBindingTransform }>(binding: T): T => {
    const bind = binding.bindInput;
    return { ...binding,
      ...(binding.inputSchema ? { inputSchema: withClientActionInput(binding.inputSchema, spec.requireClientId) } : {}),
      ...(bind ? { bindInput: async (input: unknown, context: ActionSurfaceBindingContext) =>
        retainClientActionInput(input, await bind(input, context)) } : {}),
    };
  };
  // Automation proposes human-owned effects through the ordinary approval owner.
  const presentUserRequestable = !isInternal
    && !Object.hasOwn(AGENT_ACTION_EXCLUSION_REASONS, spec.id)
    && canRequestPresentUserApprovalForActionInputV1({
      id: spec.id, requiredAuthority, approvalInputCustody: spec.approvalInputCustody,
    });
  return {
    ...spec,
    ...(actionFamilyReturnsFileContentV1(spec.id) ? { returnsContent: 'files' as const } : {}),
    ...(isPluginProvenanceOnly ? {
      description: [spec.description,
        'Requires a mounted plugin caller. Use the host-mounted import; standalone CLI invocation and an explicit Machine do not supply plugin provenance.',
      ].filter(Boolean).join(' '),
    } : {}),
    requiredAuthority,
    executionPlacement,
    ...(clientRouted ? {
      // The selector routes delivery; it never names the thing the person is approving.
      approvalPresentation: { ...spec.approvalPresentation,
        technicalInputPaths: [...new Set([...(spec.approvalPresentation?.technicalInputPaths ?? []), 'clientId'])],
      },
      inputSchema: withClientActionInput(spec.inputSchema, spec.requireClientId),
      clientActionDomainInputSchema: spec.inputSchema,
      ...(spec.surfaceBindings || spec.surfaces.voice ? { surfaceBindings: { ...spec.surfaceBindings,
        // A call acts on the device it runs on and learns of no other, so the model is not asked for one.
        ...(spec.surfaces.voice ? { voice: { ...spec.surfaceBindings?.voice,
          inputSchema: withoutClientActionInputSchema(spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema) } } : {}),
        ...(spec.surfaceBindings?.api ? { api: routeSurface(spec.surfaceBindings.api) } : {}),
        ...(spec.surfaceBindings?.plugin ? { plugin: routeSurface(spec.surfaceBindings.plugin) } : {}),
        ...(spec.surfaceBindings?.rpc ? { rpc: { ...spec.surfaceBindings.rpc,
          inputSchema: withClientActionInput(spec.surfaceBindings.rpc.inputSchema, spec.requireClientId),
          decodeInput: async (input, context) => retainClientActionInput(input,
            await spec.surfaceBindings!.rpc!.decodeInput(input, context)),
        } } : {}),
      } } : {}),
    } : {}),
    cli: canExposeCli && spec.cli ? { ...spec.cli,
      ...(clientRouted && spec.cli.inputSchema
        ? { inputSchema: withClientActionInput(spec.cli.inputSchema, spec.requireClientId) } : {}),
      ...(clientRouted && spec.cli.bindInput ? { bindInput: (input, context) =>
        retainClientActionInput(input, spec.cli!.bindInput!(input, context)) } : {}),
    } : undefined,
    surfaces: {
      ...spec.surfaces,
      // Explicit client commands use the mounted answering-owner transport;
      // undeclared client-owned Actions remain unavailable as CLI commands.
      cli: canExposeCli && spec.surfaces.cli,
      mcp: spec.surfaces.mcp || presentUserRequestable
        || spec.id === 'account.security.get',
      agent: spec.surfaces.agent || presentUserRequestable
        || spec.id === 'account.security.get',
      api: runtimeBacked && spec.surfaces.api !== false && !isInternal
        && !isPluginProvenanceOnly
        && !isHumanSecretApiExcluded,
      plugin: runtimeBacked && !isPluginSurfaceExcluded,
    },
  };
}

export function completeActionSpec(spec: NormalizedActionSpec): ActionSpec {
  const pluginCallerPolicy = resolveActionPluginCallerPolicy(spec);
  const argsExample = spec.examples?.voice?.argsExample ?? ACTION_VOICE_ARGS_EXAMPLES[spec.id];
  const completed = completeActionInputHints({
    ...spec,
    titleKey: spec.titleKey ?? `actionPresentation.titles.${spec.id.replaceAll('.', '_')}`,
    ...(argsExample ? { examples: { ...spec.examples, voice: { ...spec.examples?.voice, argsExample } } } : {}),
    ...(pluginCallerPolicy ? { pluginCallerPolicy } : {}),
    placements: [...spec.placements],
  });
  // Like schema-derived hints, resolve only on demand: catalog construction
  // can happen before every schema's module has finished initializing.
  Object.defineProperty(completed, 'contextualDefaults', {
    enumerable: true, configurable: true,
    get() {
      const defaults = resolveBuiltInActionContextualDefaults(spec.id, spec.inputSchema);
      const value = defaults ? { ...spec.contextualDefaults, ...defaults } : spec.contextualDefaults;
      Object.defineProperty(completed, 'contextualDefaults', { value, enumerable: true });
      return value;
    },
  });
  return completed;
}

// Single shared cache across both sync (`actionSpecs.ts`) and family-lazy async
// (`actionSpecsAsync.ts`) lookups so one Action id is normalized once and both
// entrypoints return the identical ActionSpec instance.
const ACTION_SPEC_DECLARATIONS_BY_ID = new Map<string, PreNormalizedActionSpec>();
const ACTION_SPECS_WITH_PUBLIC_EXPOSURE_BY_ID = new Map<ActionId, NormalizedActionSpec>();

export function cacheActionSpecDeclarations(declarations: readonly PreNormalizedActionSpec[]): void {
  for (const declaration of declarations) {
    if (!ACTION_SPEC_DECLARATIONS_BY_ID.has(declaration.id)) {
      ACTION_SPEC_DECLARATIONS_BY_ID.set(declaration.id, declaration);
    }
  }
}

export function getCachedActionSpecDeclaration(id: string): PreNormalizedActionSpec | undefined {
  return ACTION_SPEC_DECLARATIONS_BY_ID.get(id);
}

export function readActionSpecWithPublicExposure(spec: PreNormalizedActionSpec): NormalizedActionSpec {
  let normalized = ACTION_SPECS_WITH_PUBLIC_EXPOSURE_BY_ID.get(spec.id);
  if (!normalized) {
    normalized = normalizeActionPublicExposure(spec);
    ACTION_SPECS_WITH_PUBLIC_EXPOSURE_BY_ID.set(spec.id, normalized);
  }
  return normalized;
}

export function materializeActionSpec(declaration: PreNormalizedActionSpec): ActionSpec {
  return materializeCachedActionSpec(declaration.id, () => completeActionSpec(readActionSpecWithPublicExposure(declaration)));
}
