import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { CapabilitySupportSchema, ProviderWireProtocolSchema, type ProviderWireProtocol } from '../providers/capabilities/v1.js';
import { NonBlankOpaqueIdentifierSchema } from '../strings/opaqueIdentifier.js';
import { ProviderModelIdSchema } from '../providers/ids.js';

export const AgentModelOptionValueIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
export type AgentModelOptionValueId = string;

/** A model option whose Session choice is cleared when the person changes models. */
export const MODEL_BOUND_SESSION_CONFIG_OPTION_CATEGORY = 'model-bound';

/**
 * @experimental
 *
 * Declared by a boolean model option whose ON state overrides other options on the same
 * model: while it is effectively on, `optionIds` are not user-controllable, and — when
 * `forcedValue` is given — the agent actually runs those options at that value regardless
 * of what the user stored. The producing agent owns this fact because only it knows what
 * its own toggle does (e.g. Claude's `ultracode` runs `reasoning_effort` at `xhigh`).
 */
export type AgentModelOptionOverrideRule = Readonly<{
  optionIds: readonly string[];
  forcedValue?: AgentModelOptionValueId;
}>;

export type AgentModelOption = Readonly<{
  id: string;
  name: string;
  description?: string;
  type: string;
  currentValue: AgentModelOptionValueId;
  options?: readonly Readonly<{
    value: AgentModelOptionValueId;
    name: string;
    description?: string;
  }>[];
  /** @experimental See {@link AgentModelOptionOverrideRule}. Boolean options only. */
  overridesWhenOn?: AgentModelOptionOverrideRule;
}>;

/**
 * The producer contract for {@link AgentModelOptionOverrideRule} — the WRITE side. It is
 * `.strict()` because an agent must not author an undeclared field: the owner-metadata envelopes
 * are strict too, and would reject the entire session metadata rather than strip it.
 */
export const AgentModelOptionOverrideRuleSchema = z.strictObject({
  optionIds: z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(128))).check(z.minLength(1), z.maxLength(32)),
  forcedValue: z.optional(AgentModelOptionValueIdSchema),
}) satisfies z.ZodMiniType<AgentModelOptionOverrideRule>;

/**
 * The READ side of the same rule, and the single owner of the unknown-key policy for reading one
 * back out of persisted metadata.
 *
 * Every reader of an already-persisted rule uses this — the UI's session-control parse and the
 * CLI's fork/spawn catalog inheritance — because a reader that rejects on an unrecognized nested
 * key makes a NEWER producer's added field destroy the rule (and, inside a strict parent, the whole
 * parse) in an OLDER client. Readers degrade to the fields they know instead. Bounds are shared
 * with the strict schema above, so a reader can never accept a rule the producer contract forbids.
 */
export const AgentModelOptionOverrideRuleReadSchema = z.object(
  AgentModelOptionOverrideRuleSchema.shape,
) satisfies z.ZodMiniType<AgentModelOptionOverrideRule>;

export const AgentModelOptionSchema = z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  description: z.optional(z.string().check(z.maxLength(1024))),
  type: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  currentValue: AgentModelOptionValueIdSchema,
  options: z.optional(z.array(z.strictObject({
    value: AgentModelOptionValueIdSchema,
    name: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    description: z.optional(z.string().check(z.maxLength(1024))),
  })).check(z.maxLength(128))),
  overridesWhenOn: z.optional(AgentModelOptionOverrideRuleSchema),
}) satisfies z.ZodMiniType<AgentModelOption>;

/** Exact model/template evidence; chat compatibility alone never grants this operation. */
export const ProviderModelInlineCompletionV1Schema = z.strictObject({
  operationId: z.string().check(z.trim(), z.minLength(1)),
  tokenAccounting: z.literal('utf8-bytes'),
  outputTokens: z.optional(z.number().check(z.int(), z.positive())),
  maxOutputTokens: z.optional(z.number().check(z.int(), z.positive())),
  promptOverheadTokens: z.number().check(z.int(), z.nonnegative()),
  rawFimTemplate: z.optional(z.strictObject({ prefix: z.string(), suffix: z.string(), middle: z.string() })),
});
export type ProviderModelInlineCompletionV1 = z.infer<typeof ProviderModelInlineCompletionV1Schema>;
export const ProviderModelNextEditV1Schema = z.omit(ProviderModelInlineCompletionV1Schema, { rawFimTemplate: true });
export type ProviderModelNextEditV1 = z.infer<typeof ProviderModelNextEditV1Schema>;

export const ProviderModelUpstreamRefV1Schema = z.strictObject({
  vendor: NonBlankOpaqueIdentifierSchema,
  vendorModelId: NonBlankOpaqueIdentifierSchema,
});

const ProviderModelApiCapabilitiesV1Schema = z.strictObject({
  // Catalog evidence applies to this wire protocol even when the descriptor is shared by other templates.
  openaiResponses: z.optional(z.strictObject({ structuredOutput: z.literal('supported') })),
  anthropic: z.optional(z.union([
    z.strictObject({
      systemPromptUpdate: z.enum(['leading-only', 'in-history']),
      toolUpdate: z.enum(['leading-only', 'addition-only']),
      structuredOutput: z.optional(z.literal('supported')),
    }),
    z.strictObject({ structuredOutput: z.literal('supported') }),
  ])),
});

export type ProviderModelDescriptorV1 = Readonly<{
  id: string;
  name: string;
  /** Catalog-produced display equivalence; each source still owns its exact selection. */
  upstreamRef?: Readonly<z.infer<typeof ProviderModelUpstreamRefV1Schema>>;
  /** Catalog-owned relative cost class; absence never implies a low-cost model. */
  costTier?: 'low' | 'standard' | 'premium';
  /** Provider/source-owned request spellings for this exact canonical model. */
  aliases?: readonly string[];
  description?: string;
  contextWindowTokens?: number;
  /** Reported by the source for one response, independently of the context window. */
  maxOutputTokens?: number;
  apiCapabilities?: Readonly<z.infer<typeof ProviderModelApiCapabilitiesV1Schema>>;
  inlineCompletion?: ProviderModelInlineCompletionV1;
  nextEdit?: ProviderModelNextEditV1;
  extendedContextModelId?: string;
  /** Request formats advertised by the model's catalog source. */
  requestProtocols?: readonly ProviderWireProtocol[];
  modelOptions?: readonly AgentModelOption[];
  /** How the model's binary thinking choice is serialized on Chat Completions. */
  thinkingControl?: 'thinking-type' | 'reasoning-enabled';
  capabilities?: Readonly<{
    imageInput?: z.infer<typeof CapabilitySupportSchema>;
    toolRoundTrips?: z.infer<typeof CapabilitySupportSchema>;
    reasoningControls?: z.infer<typeof CapabilitySupportSchema>;
    structuredOutput?: z.infer<typeof CapabilitySupportSchema>;
  }>;
}>;

const ProviderModelNameSchema = z.string().check(z.trim(), z.minLength(1));

/** Source observations can supply model facts before a display name is known. */
export const ProviderModelSourceDescriptorV1Schema = z.strictObject({
  id: ProviderModelIdSchema,
  name: z.optional(ProviderModelNameSchema),
  upstreamRef: z.optional(ProviderModelUpstreamRefV1Schema),
  costTier: z.optional(z.enum(['low', 'standard', 'premium'])),
  aliases: z.optional(z.array(ProviderModelIdSchema)),
  description: z.optional(z.string()),
  contextWindowTokens: z.optional(z.number().check(z.int(), z.positive(), z.maximum(100_000_000))),
  maxOutputTokens: z.optional(z.number().check(z.int(), z.positive())),
  apiCapabilities: z.optional(ProviderModelApiCapabilitiesV1Schema),
  inlineCompletion: z.optional(ProviderModelInlineCompletionV1Schema),
  nextEdit: z.optional(ProviderModelNextEditV1Schema),
  extendedContextModelId: z.optional(ProviderModelIdSchema),
  requestProtocols: z.optional(z.array(ProviderWireProtocolSchema)),
  modelOptions: z.optional(z.array(AgentModelOptionSchema)),
  thinkingControl: z.optional(z.enum(['thinking-type', 'reasoning-enabled'])),
  capabilities: z.optional(z.strictObject({
    imageInput: z.optional(CapabilitySupportSchema),
    toolRoundTrips: z.optional(CapabilitySupportSchema),
    reasoningControls: z.optional(CapabilitySupportSchema),
    structuredOutput: z.optional(CapabilitySupportSchema),
  })),
}).check(z.superRefine((value, context) => {
  if (value.aliases) {
    if (new Set(value.aliases).size !== value.aliases.length) {
      context.addIssue({ code: 'custom', path: ['aliases'], message: 'Model aliases must be unique' });
    }
    if (value.aliases.includes(value.id)) {
      context.addIssue({ code: 'custom', path: ['aliases'], message: 'A canonical model id cannot alias itself' });
    }
  }
}));

export const ProviderModelDescriptorV1Schema = z.safeExtend(ProviderModelSourceDescriptorV1Schema, {
  name: ProviderModelNameSchema,
}) satisfies z.ZodMiniType<ProviderModelDescriptorV1>;

/** Byte-level BPE cannot produce more tokens than UTF-8 bytes. Only a model
 * producer that has proved that tokenizer may declare this conservative bound.
 * This allocates context, not a guessed characters-per-token approximation. */
export function budgetInlineCompletionContext(
  model: ProviderModelDescriptorV1,
  context: Readonly<{ prefix: string; suffix: string }>,
  outputTokens = model.inlineCompletion?.outputTokens,
): Readonly<{ prefix: string; suffix: string }> | null {
  const operation = model.inlineCompletion;
  const capacity = model.contextWindowTokens;
  if (!operation || !capacity || !outputTokens || !Number.isSafeInteger(outputTokens) || outputTokens <= 0
    || operation.maxOutputTokens !== undefined && outputTokens > operation.maxOutputTokens) return null;
  const budget = capacity - outputTokens - operation.promptOverheadTokens;
  if (budget <= 0) return null;
  const take = (value: string, bytes: number, end: boolean) => {
    let used = 0;
    let boundary = end ? value.length : 0;
    while (end ? boundary > 0 : boundary < value.length) {
      const offset = end ? boundary - 1 : boundary;
      const low = value.charCodeAt(offset);
      const width = end
        ? low >= 0xdc00 && low <= 0xdfff && offset > 0 && value.charCodeAt(offset - 1) >= 0xd800 && value.charCodeAt(offset - 1) <= 0xdbff ? 2 : 1
        : (value.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
      const next = end ? value.slice(boundary - width, boundary) : value.slice(boundary, boundary + width);
      const point = next.codePointAt(0) ?? 0;
      let cost = 0;
      for (const character of next) {
        const value = character.codePointAt(0) ?? point;
        cost += value <= 0x7f ? 1 : value <= 0x7ff ? 2 : value <= 0xffff ? 3 : 4;
      }
      if (used + cost > bytes) break;
      used += cost;
      boundary += end ? -width : width;
    }
    return { text: end ? value.slice(boundary) : value.slice(0, boundary), bytes: used };
  };
  let prefix = take(context.prefix, Math.ceil(budget / 2), true);
  const suffix = take(context.suffix, budget - prefix.bytes, false);
  prefix = take(context.prefix, budget - suffix.bytes, true);
  return { prefix: prefix.text, suffix: suffix.text };
}

/** Connection generation preferences specialize the same descriptor consumed by
 * source pickers and runtime inference; callers do not reconstruct this fact. */
export function projectProviderModelGenerationSettings(
  model: ProviderModelDescriptorV1,
  settings: Readonly<{ maxTokens?: number | null }> | undefined,
): ProviderModelDescriptorV1 {
  if ((!model.inlineCompletion && !model.nextEdit) || settings?.maxTokens == null) return model;
  // Nonpositive retained settings are valid stored intent, but unusable for
  // inference: do not publish an invalid descriptor or silently use a default.
  if (settings.maxTokens <= 0) return { ...model, inlineCompletion: undefined, nextEdit: undefined };
  return { ...model,
    ...(model.inlineCompletion ? { inlineCompletion: { ...model.inlineCompletion, outputTokens: settings.maxTokens } } : {}),
    ...(model.nextEdit ? { nextEdit: { ...model.nextEdit, outputTokens: settings.maxTokens } } : {}),
  };
}

/** Whole-file prediction cannot silently become a near-caret capability. Reuse
 * the tokenizer/context owner, but admit the complete serialized input or none. */
export function fitsNextEditContext(model: ProviderModelDescriptorV1, prompt: string): boolean {
  if (!model.nextEdit) return false;
  const context = budgetInlineCompletionContext({ ...model, inlineCompletion: model.nextEdit }, { prefix: prompt, suffix: '' });
  return context?.prefix === prompt;
}

/** Optional Agent-owned priority for equally relevant search results. Lower values sort first. */
export const AgentModelSearchRankSchema = z.optional(z.number());
export type AgentModelDescriptor = ProviderModelDescriptorV1 & Readonly<{
  searchRank?: number;
}>;

/** Display-only lookup over contributed facts and provider-qualified ids; the request id stays exact. */
export function resolveModelDisplayName(
  model: Readonly<{ id: string; name?: string }>,
  catalog: readonly Pick<ProviderModelDescriptorV1, 'id' | 'name' | 'aliases'>[],
): string {
  const supplied = model.name?.trim();
  if (supplied && supplied !== model.id) return supplied;
  const leaf = model.id.slice(model.id.lastIndexOf('/') + 1) || model.id;
  const lookup = (id: string): string | null | undefined => {
    let name: string | undefined;
    for (const candidate of catalog) {
      if (candidate.id !== id && !candidate.aliases?.includes(id)) continue;
      if (name !== undefined && name !== candidate.name) return null;
      name = candidate.name;
    }
    return name;
  };
  const exact = lookup(model.id);
  if (exact !== undefined) return exact ?? model.id;
  return (leaf === model.id ? undefined : lookup(leaf)) ?? leaf;
}

/** Catalog membership and the exact Agent's declared JSON contract establish support.
 * A freeform id never borrows that contract; explicit model evidence always wins.
 * This describes JSON publication with host validation/repair, not native schema enforcement.
 */
export function resolveModelStructuredOutputSupport(params: Readonly<{
  model?: Pick<ProviderModelDescriptorV1, 'capabilities' | 'apiCapabilities'> | null;
  endpointProtocol: string | null;
  catalogModel: boolean;
  agentFormats?: readonly string[] | null;
}>): z.infer<typeof CapabilitySupportSchema> {
  const apiCapabilities = params.model?.apiCapabilities;
  const protocolSupport = params.endpointProtocol === 'openai-responses'
    ? apiCapabilities?.openaiResponses?.structuredOutput
    : params.endpointProtocol === 'anthropic' ? apiCapabilities?.anthropic?.structuredOutput : undefined;
  const explicit = protocolSupport ?? params.model?.capabilities?.structuredOutput;
  if (explicit !== undefined) return explicit;
  return params.catalogModel && params.agentFormats?.includes('json') === true ? 'supported' : 'unknown';
}
