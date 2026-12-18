import { lazyZodSchema } from '../lazyZodSchema.js';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } from '../generated/agents/bundledAgentIdentitiesV1.js';
import { z } from '../zodRuntimePolicy.js';
import { buildQualifiedPluginContributionKey } from './contributionKey.js';
export { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from './contributionKey.js';

import {
  defineProtocolObject,
  defineProtocolString,
  type ProtocolComposableSchema,
} from './actions/protocolComposableSchema.js';
import type { PluginJsonSchemaV2 } from './contributions/publicTypes.js';
import {
  MAX_PLUGIN_IDENTIFIER_BYTES,
  PluginIdJsonSchema,
  PluginIdSchema,
} from './pluginId.js';

const PLUGIN_CONTRIBUTION_LOCAL_ID_PATTERN = '^[a-z0-9]+(?:[-/][a-z0-9]+)*$(?![\\s\\S])';
const PLUGIN_CONTRIBUTION_PROTOCOL_ID_V1_PATTERN = '^(?:[a-z0-9]+(?:[-/][a-z0-9]+)*|(?!(?:[a-z0-9-]+\\.)*(?:__proto__|constructor|prototype)(?:\\.|/))[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/[a-z0-9]+(?:[-/][a-z0-9]+)*)$(?![\\s\\S])';
const PluginContributionOperationRoleV1Pattern = /^[a-z0-9][A-Za-z0-9]*(?:[-/][a-z0-9][A-Za-z0-9]*)*$(?![\s\S])/u;

export const PluginContributionLocalIdSchema = defineProtocolString({
  minLength: 1,
  maxLength: MAX_PLUGIN_IDENTIFIER_BYTES,
  pattern: PLUGIN_CONTRIBUTION_LOCAL_ID_PATTERN,
});
export type PluginContributionLocalId = ReturnType<typeof PluginContributionLocalIdSchema.parse>;

/**
 * Operation roles are protocol-owned keys, not contributor-local ids. They
 * retain the established local separators while allowing lower-camel protocol
 * roles such as `connectionTest`.
 */
export const PluginContributionOperationRoleV1Schema = lazyZodSchema(() => z.string().check(z.maxLength(MAX_PLUGIN_IDENTIFIER_BYTES), z.regex(PluginContributionOperationRoleV1Pattern, 'Contribution operation roles must contain lower-camel alphanumeric segments separated by hyphens or slashes.')));
export type PluginContributionOperationRoleV1 = z.infer<typeof PluginContributionOperationRoleV1Schema>;

/**
 * Targeted protocol identifiers retain the existing local-id dialect while
 * admitting an explicitly namespaced Plugin id followed by one local id.
 */
export const PluginContributionProtocolIdV1Schema = defineProtocolString({
  minLength: 1,
  maxLength: MAX_PLUGIN_IDENTIFIER_BYTES,
  pattern: PLUGIN_CONTRIBUTION_PROTOCOL_ID_V1_PATTERN,
});
export type PluginContributionProtocolIdV1 = ReturnType<typeof PluginContributionProtocolIdV1Schema.parse>;

export const ManagedServiceLocalIdSchema = PluginContributionLocalIdSchema;
export type ManagedServiceLocalId = ReturnType<typeof ManagedServiceLocalIdSchema.parse>;

const PluginContributionLocalIdJsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: MAX_PLUGIN_IDENTIFIER_BYTES,
  pattern: PLUGIN_CONTRIBUTION_LOCAL_ID_PATTERN,
} satisfies PluginJsonSchemaV2;

/** Canonical portable JSON-schema fragment for one fully qualified contribution. */
export const PluginContributionIdentityV1JsonSchema = {
  type: 'object',
  properties: {
    pluginId: PluginIdJsonSchema,
    localId: PluginContributionLocalIdJsonSchema,
  },
  required: ['pluginId', 'localId'],
  additionalProperties: false,
} satisfies PluginJsonSchemaV2;

export const PluginContributionIdentityV1Schema: ProtocolComposableSchema<{
  pluginId: string;
  localId: string;
}> = defineProtocolObject({
  pluginId: PluginIdSchema,
  localId: PluginContributionLocalIdSchema,
}, { policy: 'closed' });
export type PluginContributionIdentityV1 = ReturnType<typeof PluginContributionIdentityV1Schema.parse>;

const LEGACY_OH_MY_PI_AGENT_ID = 'ohMyPi';
const OH_MY_PI_AGENT_IDENTITY = Object.freeze({
  pluginId: 'happier.agent.ohmypi',
  localId: 'ohmypi',
} satisfies PluginContributionIdentityV1);

export function createPluginContributionIdentity(
  input: PluginContributionIdentityV1,
): PluginContributionIdentityV1 {
  return PluginContributionIdentityV1Schema.parse(input);
}

/**
 * Parses one canonical qualified contribution key back to the exact identity
 * that owns it. Keys are routing/authority material, so non-canonical strings
 * and bare local ids fail closed rather than acquiring contribution meaning.
 */
export function parseQualifiedPluginContributionKey(
  value: unknown,
): PluginContributionIdentityV1 | null {
  if (typeof value !== 'string') return null;
  const separatorIndex = value.indexOf('/');
  if (separatorIndex <= 0) return null;
  const parsed = PluginContributionIdentityV1Schema.safeParse({
    pluginId: value.slice(0, separatorIndex),
    localId: value.slice(separatorIndex + 1),
  });
  if (!parsed.success) return null;
  return buildQualifiedPluginContributionKey(parsed.data) === value
    ? parsed.data
    : null;
}

let bundledAgentRoutingIds: ReadonlyMap<string, string> | undefined;
function readBundledAgentRoutingIdForKey(key: string): string | undefined {
  bundledAgentRoutingIds ??= new Map(
    Object.entries(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1)
      .map(([agentId, identity]) => [buildQualifiedPluginContributionKey(identity), agentId] as const),
  );
  return bundledAgentRoutingIds.get(key);
}

/** Exact generated identity; an unrelated plugin's local id cannot select a bundled Agent. */
export function resolveBundledAgentRoutingIdForContributionIdentityV1(identity: unknown): string | null {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return null;
  const record = identity as Record<string, unknown>;
  if (!Object.hasOwn(record, 'pluginId') || !Object.hasOwn(record, 'localId') || Object.keys(record).length !== 2) return null;
  const { pluginId, localId } = record;
  if (typeof pluginId !== 'string' || pluginId.includes('/') || typeof localId !== 'string') return null;
  return readBundledAgentRoutingIdForKey(buildQualifiedPluginContributionKey({ pluginId, localId })) ?? null;
}

export function normalizeBundledAgentRoutingIdV1(agentId: string): string {
  return agentId.includes('/') ? readBundledAgentRoutingIdForKey(agentId) ?? agentId : agentId;
}

export function areSameAgentRoutingIdentityV1(left: string, right: string): boolean {
  return normalizeBundledAgentRoutingIdV1(left) === normalizeBundledAgentRoutingIdV1(right);
}

/**
 * Whether one host Agent routing id can address this durable
 * `{pluginId, localId}` identity.
 *
 * A contributed Agent's routing id is a projection of its durable identity:
 * an installed Agent is routed by the qualified key above, while a bundled
 * first-party Agent keeps its unqualified released id. Records persist the
 * identity and public refs carry the routing id, so a record-level invariant
 * that compares a routing id against a bare `localId` accepts only bundled
 * Agents and makes every installed Agent's record unparseable.
 *
 * Only the host plugin registry knows which projection a given Agent received,
 * so this accepts either one. It is a record-coherence check, not an authority
 * decision: the host resolves the exact routing id through its registry before
 * admitting the operation that writes both sides.
 */
export function agentRoutingIdAddressesContributionIdentityV1(
  routingId: string,
  identity: PluginContributionIdentityV1,
): boolean {
  return routingId === identity.localId
    || routingId === buildQualifiedPluginContributionKey(identity);
}

/**
 * Exact, bounded import for the scheduled predecessor's durable Oh My Pi Agent id.
 *
 * The flat value is accepted only at persistence ingress. It is not a catalog alias,
 * and the strict writer below never emits it.
 */
export function readPersistedAgentContributionIdentityV1(
  value: unknown,
): PluginContributionIdentityV1 | null {
  if (value === LEGACY_OH_MY_PI_AGENT_ID) {
    return { ...OH_MY_PI_AGENT_IDENTITY };
  }
  const parsed = PluginContributionIdentityV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function writePersistedAgentContributionIdentityV1(
  identity: PluginContributionIdentityV1,
): PluginContributionIdentityV1 {
  return PluginContributionIdentityV1Schema.parse(identity);
}

/**
 * Resolves the current in-memory/catalog routing id for an imported durable identity.
 * Unknown plugin identities stay unresolved rather than manufacturing an alias.
 */
export function resolveAgentIdFromPersistedContributionIdentityV1(
  identity: PluginContributionIdentityV1,
): string | null {
  const parsed = PluginContributionIdentityV1Schema.safeParse(identity);
  if (!parsed.success) return null;
  return parsed.data.pluginId === OH_MY_PI_AGENT_IDENTITY.pluginId
    && parsed.data.localId === OH_MY_PI_AGENT_IDENTITY.localId
    ? LEGACY_OH_MY_PI_AGENT_ID
    : null;
}

export function resolvePersistedContributionIdentityV1FromAgentId(
  agentId: string,
): PluginContributionIdentityV1 | null {
  return agentId === LEGACY_OH_MY_PI_AGENT_ID
    ? { ...OH_MY_PI_AGENT_IDENTITY }
    : null;
}
