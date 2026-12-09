import type { ActionSpec, ExternalActionTargetV1 } from '@happier-dev/protocol/actions';

export type ActionSchemaParser = Readonly<{
  safeParse(value: unknown):
    | Readonly<{ success: true; data: unknown }>
    | Readonly<{ success: false; error: Readonly<{
        issues: readonly Readonly<{ path: readonly PropertyKey[]; code: string }>[];
      }> }>;
}>;

let asyncLoaderModulePromise: Promise<typeof import('@happier-dev/protocol/actions/actionSpecsAsync')> | undefined;
const resolvedActionSpecs = new Map<string, ActionSpec | null>();
const pendingActionSpecs = new Map<string, Promise<ActionSpec | undefined>>();

function loadAsyncSpecLoaderModule() {
  asyncLoaderModulePromise ??= import('@happier-dev/protocol/actions/actionSpecsAsync');
  return asyncLoaderModulePromise;
}

/**
 * Loads one canonical ActionSpec lazily by dynamically importing only its
 * declaring family through Protocol's shared normalization cache.
 */
export async function loadSdkActionSpec(actionId: string): Promise<ActionSpec | undefined> {
  const cached = resolvedActionSpecs.get(actionId);
  if (cached !== undefined) return cached ?? undefined;

  const existing = pendingActionSpecs.get(actionId);
  if (existing !== undefined) return existing;

  const loadPromise = (async (): Promise<ActionSpec | undefined> => {
    try {
      const { loadActionSpecAsync } = await loadAsyncSpecLoaderModule();
      const spec = await loadActionSpecAsync(actionId);
      if (spec) {
        resolvedActionSpecs.set(actionId, spec);
        return spec;
      }

      const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
      if (!ActionIdSchema.safeParse(actionId).success) {
        resolvedActionSpecs.set(actionId, null);
        return undefined;
      }

      // Fallback only when a valid ActionId is not yet routed by the async family index.
      const { findActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
      const fallback = findActionSpec(actionId);
      resolvedActionSpecs.set(actionId, fallback ?? null);
      return fallback;
    } finally {
      pendingActionSpecs.delete(actionId);
    }
  })();
  pendingActionSpecs.set(actionId, loadPromise);
  return loadPromise;
}

/** Matches Protocol's `PUBLIC_ACTION_SPECS` projection (`surfaces.api === true` with an output schema). */
export function isPublicActionSpec(
  spec: ActionSpec | undefined,
): spec is ActionSpec & Readonly<{ outputSchema: NonNullable<ActionSpec['outputSchema']> }> {
  return spec !== undefined && spec.surfaces.api === true && spec.outputSchema !== undefined;
}

export function getPublicActionInputSchema(spec: ActionSpec): ActionSchemaParser {
  const apiBinding = spec.surfaceBindings?.api;
  return (apiBinding && 'inputSchema' in apiBinding && apiBinding.inputSchema
    ? apiBinding.inputSchema
    : spec.inputSchema) as unknown as ActionSchemaParser;
}

export function getPublicActionOutputSchema(
  spec: ActionSpec & Readonly<{ outputSchema: NonNullable<ActionSpec['outputSchema']> }>,
): ActionSchemaParser {
  const apiBinding = spec.surfaceBindings?.api;
  return (apiBinding && 'outputSchema' in apiBinding && apiBinding.outputSchema
    ? apiBinding.outputSchema
    : spec.outputSchema) as unknown as ActionSchemaParser;
}

/** Matches `doesExternalActionConsumeRequesterAccountContentV1` for a single loaded ActionSpec. */
export function doesActionSpecConsumeRequesterAccountContent(
  spec: ActionSpec | undefined,
  input: unknown,
  target?: ExternalActionTargetV1,
): boolean {
  if (!isPublicActionSpec(spec) || !spec.requesterAccountContentDemandForInput) return false;
  const parsed = getPublicActionInputSchema(spec).safeParse(input);
  if (!parsed.success) return false;
  return spec.requesterAccountContentDemandForInput(parsed.data, {
    ...(target ? { externalActionTarget: target } : {}),
    ...(target?.kind === 'session' ? { defaultSessionId: target.sessionId } : {}),
  }) === true;
}

/** Matches `projectExternalActionMachineRuntimeDemandV1` for a single loaded ActionSpec. */
export function projectActionSpecMachineRuntimeDemand(
  spec: ActionSpec | undefined,
  input: unknown,
  target: ExternalActionTargetV1 | undefined,
): 'required' | undefined {
  if (!spec) return undefined;
  const demand = spec.machineRuntimeDemandForInput?.(input, {
    ...(target ? { externalActionTarget: target } : {}),
    ...(target?.kind === 'session' ? { defaultSessionId: target.sessionId } : {}),
  });
  return demand && demand.target.kind !== 'managed-machine' ? 'required' : undefined;
}
