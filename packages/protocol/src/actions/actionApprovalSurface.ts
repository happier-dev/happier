import type { ActionExecutorContext } from './actionExecutor.js';
import type { ActionSurfaces } from './actionSpecs.js';
import { readInitiatingActionCallerV1 } from './invocationAuthority.js';

type NonAgentActionSurfaceKey = Exclude<keyof ActionSurfaces, 'agent'>;
const NON_AGENT_ACTION_SURFACE_KEY_RECORD = {
  ui: true, voice: true, mcp: true, cli: true, rpc: true, api: true, plugin: true,
} satisfies Record<NonAgentActionSurfaceKey, true>;
const NON_AGENT_ACTION_SURFACE_KEYS: ReadonlySet<string> = new Set(Object.keys(NON_AGENT_ACTION_SURFACE_KEY_RECORD));

export type ApprovalSurfaceResolution =
  | Readonly<{ kind: 'agent'; surface: 'agent' }>
  | Readonly<{ kind: 'non_agent'; surface: NonAgentActionSurfaceKey }>
  | Readonly<{ kind: 'ambiguous' }>;

export function resolveApprovalSurface(ctx?: Readonly<{ surface?: ActionExecutorContext['surface'] | null }> | null): ApprovalSurfaceResolution {
  const surface: unknown = ctx?.surface ?? null;
  if (surface === 'agent') return { kind: 'agent', surface };
  if (typeof surface === 'string' && NON_AGENT_ACTION_SURFACE_KEYS.has(surface)) return { kind: 'non_agent', surface: surface as NonAgentActionSurfaceKey };
  return { kind: 'ambiguous' };
}

export function readWorkflowTokenApprovalSurface(
  ctx: Pick<ActionExecutorContext, 'actionCaller' | 'externalActionExecutionAuthorization'> | null | undefined,
  purpose?: 'saved_approval',
): 'api' | 'mcp' | undefined {
  // A nested plugin retains the Run's policy provenance. Grant and named-token consent callers use the immediate caller.
  const caller = purpose === 'saved_approval' ? readInitiatingActionCallerV1(ctx?.actionCaller) : ctx?.actionCaller;
  const binding = ctx?.externalActionExecutionAuthorization?.binding;
  return caller?.kind === 'workflowRun' && caller.authorization.principal.kind === 'api'
    && binding && !('authentication' in binding) ? binding.patSurface ?? 'api' : undefined;
}

/** Unknown caller surfaces share the Agent trust boundary and fail closed. */
export function isAgentOrUnresolvedSurface(ctx?: Readonly<{ surface?: ActionExecutorContext['surface'] | null }> | null): boolean {
  const surface = resolveApprovalSurface(ctx);
  return surface.kind === 'agent' || surface.kind === 'ambiguous';
}

/** Agent, external MCP and unresolved surfaces share configurable Agent defaults. */
export function sharesAgentApprovalDefault(surface: ApprovalSurfaceResolution): boolean {
  return surface.kind !== 'non_agent' || surface.surface === 'mcp';
}
