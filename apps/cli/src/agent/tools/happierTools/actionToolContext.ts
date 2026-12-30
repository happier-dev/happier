import { getActionContextualDefaults } from '@happier-dev/protocol/actions/actionSpecs';
import { bindContextualActionToolInput as bindActionInput, type SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import type { ActionContextualDefaults } from '@happier-dev/protocol';
import {
  isManagedWorkspaceRefV2,
  WorkspaceAddressV1Schema,
  type WorkspaceAddressV1,
  type WorkspaceRefV1,
} from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
  readWorkspacePathSpellingV1,
  resolveSessionProjectKeyV1,
  workspaceAddressFromRefV1,
} from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { z } from 'zod/mini';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { readKnownServerProfileHomeIdentityIdSync } from '@/server/serverProfiles';
import { readPluginToolCatalogLookup } from './actionToolCatalog';

export type { SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';

/**
 * Derive the canonical `WorkspaceAddressV1` for a bound session from its known
 * workspace ref, active workspace-ref census, or explicit session metadata +
 * location coordinates without introducing a second workspace address format.
 */
export function resolveSessionDefaultWorkspaceAddress(params: Readonly<{
  serverId?: string | null;
  serverIdentityId?: string | null;
  profileHomeIdentityId?: string | null;
  metadata?: unknown;
  machineId?: string | null;
  rootPath?: string | null;
  workspaceRef?: WorkspaceRefV1 | null;
  workspaceRefs?: readonly WorkspaceRefV1[] | null;
  workspaceRefsScopeKey?: string | null;
}>): WorkspaceAddressV1 | null {
  if (params.workspaceRef && !isManagedWorkspaceRefV2(params.workspaceRef)) {
    return workspaceAddressFromRefV1(params.workspaceRef);
  }
  const metadata = params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
    ? params.metadata as Readonly<Record<string, unknown>>
    : null;
  const serverId = [params.serverIdentityId, params.serverId]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    ?.trim() ?? '';
  const machineId = [params.machineId, metadata?.machineId]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    ?.trim() ?? '';
  const rootPath = readWorkspacePathSpellingV1(params.rootPath) ?? readWorkspacePathSpellingV1(metadata?.path);

  if (serverId && params.workspaceRefs && params.workspaceRefs.length > 0) {
    const mergedMetadata = {
      ...(metadata ?? {}),
      ...(machineId ? { machineId } : {}),
      ...(rootPath ? { path: rootPath } : {}),
    };
    const rawServerId = typeof params.serverId === 'string' ? params.serverId.trim() : '';
    const explicitCanonicalHome = [params.serverIdentityId, params.profileHomeIdentityId]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      ?.trim() ?? null;
    const savedProfileHomeId = !explicitCanonicalHome && rawServerId && !rawServerId.startsWith('srv_')
      ? readKnownServerProfileHomeIdentityIdSync(rawServerId)
      : null;
    const knownCanonicalHomeId = explicitCanonicalHome ?? savedProfileHomeId;
    const homeCandidates = new Set(
      [knownCanonicalHomeId, params.serverId]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .map((value) => value.trim()),
    );
    for (const homeId of homeCandidates) {
      const resolved = resolveSessionProjectKeyV1(mergedMetadata, homeId, params.workspaceRefs);
      if (resolved.kind === 'resolved' && resolved.ref && !isManagedWorkspaceRefV2(resolved.ref)) {
        return workspaceAddressFromRefV1(resolved.ref);
      }
    }
    // Before serverIdentityId hydrates from server features and before the saved profile records
    // a canonical Home identity, the session binding may carry a local profile id while
    // projectAccountRows stores canonical Home identity ids ("srv_..."). Resolve strictly when
    // no canonical Home identity is known yet, the snapshot scope does not belong to another
    // profile, and matching those canonical Homes yields one unambiguous checkout.
    if (!knownCanonicalHomeId && rawServerId && !rawServerId.startsWith('srv_')) {
      const scopeServerId = typeof params.workspaceRefsScopeKey === 'string' && params.workspaceRefsScopeKey.includes(':')
        ? params.workspaceRefsScopeKey.slice(0, params.workspaceRefsScopeKey.indexOf(':')).trim()
        : '';
      const scopeMismatchesProfile = scopeServerId.length > 0
        && !scopeServerId.startsWith('srv_')
        && scopeServerId !== rawServerId;
      if (!scopeMismatchesProfile) {
        const canonicalHomes = new Set(
          params.workspaceRefs
            .map((ref) => ref.serverId)
            .filter((id) => (
              typeof id === 'string'
              && id.startsWith('srv_')
              && !homeCandidates.has(id)
              && (!scopeServerId.startsWith('srv_') || id === scopeServerId)
            )),
        );
        let uniqueMatch: WorkspaceAddressV1 | null = null;
        let matchCount = 0;
        for (const homeId of canonicalHomes) {
          const resolved = resolveSessionProjectKeyV1(mergedMetadata, homeId, params.workspaceRefs);
          if (resolved.kind === 'resolved' && resolved.ref && !isManagedWorkspaceRefV2(resolved.ref)) {
            uniqueMatch = workspaceAddressFromRefV1(resolved.ref);
            matchCount += 1;
            if (matchCount > 1) break;
          }
        }
        if (matchCount === 1 && uniqueMatch) {
          return uniqueMatch;
        }
      }
    }
  }

  const workspaceId = typeof metadata?.workspaceId === 'string' ? metadata.workspaceId.trim() : '';
  if (!serverId || !workspaceId || !machineId || !rootPath) return null;
  const parsed = WorkspaceAddressV1Schema.safeParse({ serverId, workspaceId, machineId, rootPath });
  return parsed.success ? parsed.data : null;
}

export function normalizeActionExecuteInput(input: unknown): unknown {
  if (typeof input !== 'string') return input;

  const trimmed = input.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return input;

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return input;
  }
}

export function resolveActionToolContextualDefaults(params: Readonly<{
  actionId: string;
  input?: unknown;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): ActionContextualDefaults | null {
  const builtIn = getActionContextualDefaults(params.actionId, params.input);
  if (builtIn) return builtIn;

  const projected = params.pluginToolCatalog
    ? readPluginToolCatalogLookup(params.pluginToolCatalog).byActionId.get(params.actionId)
    : undefined;
  if (projected?.contextualDefaults) return projected.contextualDefaults;

  const identity = parseQualifiedPluginActionId(params.actionId);
  return identity
    ? params.registry?.actionsById?.get(buildQualifiedPluginContributionKey(identity))?.definition.contextualDefaults ?? null
    : null;
}

export function bindContextualActionToolInput(params: Readonly<{
  actionId: string;
  input: unknown;
  contextualDefaults?: ActionContextualDefaults | null;
  context: SessionBoundActionToolContext;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
}>): unknown {
  return bindActionInput({ ...params, contextualDefaults: params.contextualDefaults ?? resolveActionToolContextualDefaults(params) });
}

function projectSchemaWithOptionalFields(inputSchema: unknown, optionalFields: ReadonlySet<string>): unknown {
  // Each declared union arm owns its scope and refinements. Project only the
  // host-supplied fields in those existing arms, rather than flattening them.
  if (inputSchema instanceof z.core.$ZodUnion) {
    const options = inputSchema._zod.def.options.map((arm: unknown) => (
      projectSchemaWithOptionalFields(arm, optionalFields)
    ));
    return options.every((option): option is z.core.$ZodType => option instanceof z.core.$ZodType)
      ? z.core.clone(inputSchema, { ...inputSchema._zod.def, options })
      : inputSchema;
  }

  // Browser automation combines the strict request with its action-kind refinement. Project
  // both sides so host defaults are accepted without dropping either validation contract.
  if (inputSchema instanceof z.core.$ZodIntersection) {
    const left = projectSchemaWithOptionalFields(inputSchema._zod.def.left, optionalFields);
    const right = projectSchemaWithOptionalFields(inputSchema._zod.def.right, optionalFields);
    return left instanceof z.core.$ZodType && right instanceof z.core.$ZodType
      ? z.core.clone(inputSchema, { ...inputSchema._zod.def, left, right }) : inputSchema;
  }

  // Keep preprocessing and its canonical parser together while projecting
  // host-supplied operands, just as for intersections and union arms above.
  if (inputSchema instanceof z.core.$ZodPipe) {
    const input = projectSchemaWithOptionalFields(inputSchema._zod.def.in, optionalFields);
    const output = projectSchemaWithOptionalFields(inputSchema._zod.def.out, optionalFields);
    return input instanceof z.core.$ZodType && output instanceof z.core.$ZodType
      ? z.core.clone(inputSchema, { ...inputSchema._zod.def, in: input, out: output }) : inputSchema;
  }

  if (inputSchema instanceof z.core.$ZodObject) {
    const shape = inputSchema._zod.def.shape;
    let optionalShape: Record<string, z.core.$ZodType> | undefined;
    for (const field of optionalFields) {
      if (Object.prototype.hasOwnProperty.call(shape, field)) {
        optionalShape ??= {};
        optionalShape[field] = z.optional(shape[field]!);
      }
    }
    return optionalShape === undefined
      ? inputSchema
      // Preserve the original Classic/Mini constructor, checks and strictness.
      : z.core.clone(inputSchema, { ...inputSchema._zod.def, shape: { ...shape, ...optionalShape } });
  }

  if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
    return inputSchema;
  }
  const schema = inputSchema as Readonly<Record<string, unknown>>;
  let projected = schema;
  if (Array.isArray(schema.anyOf)) {
    const arms: readonly unknown[] = schema.anyOf;
    const anyOf = arms.map((arm) => projectSchemaWithOptionalFields(arm, optionalFields));
    if (anyOf.some((arm, index) => arm !== arms[index])) projected = { ...projected, anyOf };
  }
  if (schema.type !== 'object' || !Array.isArray(schema.required)) return projected;
  const required = schema.required.filter((field) => (
    typeof field !== 'string' || !optionalFields.has(field)
  ));
  return required.length === schema.required.length ? projected : { ...projected, required };
}

export function projectSessionBoundActionToolInputSchema(params: Readonly<{
  actionId: string;
  inputSchema: unknown;
  context: SessionBoundActionToolContext;
  registry?: ResolvedContributionRegistry;
  pluginToolCatalog?: readonly ProjectedPluginToolCatalogEntry[];
  contextualDefaults?: ActionContextualDefaults | null;
  optionalFieldNames?: readonly string[];
}>): unknown {
  const fieldNames = params.optionalFieldNames
    ?? Object.keys(bindContextualActionToolInput({ ...params, input: {} }) as Record<string, unknown>);
  if (fieldNames.length === 0) return params.inputSchema;
  return projectSchemaWithOptionalFields(params.inputSchema, new Set(fieldNames));
}
