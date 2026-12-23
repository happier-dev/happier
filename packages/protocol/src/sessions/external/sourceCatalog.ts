import { maxCodeUnits } from '../../strings/maxCodeUnits.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z, z as zodMiniCore0, ZodMiniType as ZodType, ZodMiniType as ZodTypeAny } from '../../zodRuntimePolicy.js';

import { AgentIdV1Schema } from '../../agents/agentIdV1.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import {
  GENERATED_EXTERNAL_SESSIONS_SOURCE_DECLARATIONS,
} from '../../agents/generated/externalSession/sources.js';
import { assertBackendExternalSessionSourceReferences, type BackendExternalSessionSourceReferenceDeclaration } from '../../plugins/backendExternalSessionSourceReferences.js';
import type { PluginBackendExternalSessionSourceDeclarationV1, PluginBackendExternalSessionSourceInstanceV1 } from '../../plugins/backendDefinitionV1.js';
import {
  PluginAgentExternalSessionLinkDataSchema,
  type PluginAgentExternalSessionLinkData,
} from '../../plugins/contributions/agentExternalSessions.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';

type ExternalSessionWhenDeclaration = Readonly<{ field: string; equals: string }>;
type ExternalSessionSchemaFieldDeclaration = Readonly<{
  name: string;
  kind: 'literal' | 'string' | 'enum' | 'unknown';
  value?: string;
  values?: readonly string[];
  min?: number;
  max?: number;
  optional?: boolean;
  nullish?: boolean;
}>;
type ExternalSessionSchemaRefinementDeclaration =
  | Readonly<{
    kind: 'requiresWhenEquals';
    field: string;
    when: ExternalSessionWhenDeclaration;
  }>
  | Readonly<{
    kind: 'forbidsWhenEquals';
    fields: readonly string[];
    when: ExternalSessionWhenDeclaration;
  }>;
type ExternalSessionKeySegmentDeclaration =
  | Readonly<{ kind: 'literal'; value: string }>
  | Readonly<{ kind: 'field'; field: string }>
  | Readonly<{ kind: 'homeMode'; field: string }>
  | Readonly<{ kind: 'conditionalField'; field: string; when: ExternalSessionWhenDeclaration }>
  | Readonly<{
    kind: 'connectedServiceScope';
    groupField: string;
    profileField: string;
    when: ExternalSessionWhenDeclaration;
  }>;
type ExternalSessionSourceDeclaration = Readonly<{
  sourceKind: string;
  transcriptPaging?: PluginBackendExternalSessionSourceDeclarationV1['transcriptPaging'];
  schema: Readonly<{
    fields: readonly ExternalSessionSchemaFieldDeclaration[];
    refinements?: readonly ExternalSessionSchemaRefinementDeclaration[];
  }>;
  key: Readonly<{
    segments: readonly ExternalSessionKeySegmentDeclaration[];
  }>;
  // Parsing and keys use the authored declaration; only the Account source reads a parsed instance.
  instances?: BackendExternalSessionSourceReferenceDeclaration['instances'];
}>;
type GeneratedExternalSessionSourceDeclaration =
  ExternalSessionSourceDeclaration & Readonly<{ agentId: string }>;

const EXTERNAL_SESSIONS_SOURCE_DECLARATIONS =
  GENERATED_EXTERNAL_SESSIONS_SOURCE_DECLARATIONS satisfies readonly GeneratedExternalSessionSourceDeclaration[];

type GeneratedExternalSessionsSourceDeclaration = typeof EXTERNAL_SESSIONS_SOURCE_DECLARATIONS[number];
type GeneratedExternalSessionsAgentId = GeneratedExternalSessionsSourceDeclaration['agentId'];
type GeneratedExternalSessionsSourceKind = GeneratedExternalSessionsSourceDeclaration['sourceKind'];
type ExternalSessionSourceSchemaOption = ZodTypeAny;
type ExternalSessionsAgentDefinition = Readonly<{
  agentId: GeneratedExternalSessionsAgentId;
  sourceKind: GeneratedExternalSessionsSourceKind;
  transcriptPaging?: ExternalSessionSourceDeclaration['transcriptPaging'];
  sourceSchema: ExternalSessionSourceSchemaOption;
  resolveSourceKey: (source: Record<string, unknown>) => string;
  resolveLegacySourceKey: (source: Record<string, unknown>) => string;
}>;

function normalizeNullableString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function buildExternalSessionFieldSchema(field: ExternalSessionSchemaFieldDeclaration): ZodTypeAny {
  let schema: ZodTypeAny;
  if (field.kind === 'literal') {
    schema = z.literal(field.value ?? '');
  } else if (field.kind === 'enum') {
    const values = [...(field.values ?? [])];
    if (values.length === 0) {
      throw new Error(`Invalid external-session source declaration for ${field.name}: enum requires at least one value`);
    }
    schema = z.enum(values as [string, ...string[]]);
  } else if (field.kind === 'unknown') {
    schema = z.unknown();
  } else {
    let stringSchema = z.string();
    if (typeof field.min === 'number') {
      stringSchema = stringSchema.check(z.minLength(field.min));
    }
    if (typeof field.max === 'number') {
      stringSchema = stringSchema.check(z.maxLength(field.max));
    }
    schema = stringSchema;
  }
  if (field.nullish) return z.nullish(schema);
  if (field.optional) return z.optional(schema);
  return schema;
}

function externalSessionConditionMatches(value: Record<string, unknown>, when: ExternalSessionWhenDeclaration): boolean {
  return value[when.field] === when.equals;
}

function applyExternalSessionRefinements(
  value: Record<string, unknown>,
  ctx: z.core.$RefinementCtx,
  refinements: readonly ExternalSessionSchemaRefinementDeclaration[],
): void {
  for (const refinement of refinements) {
    if (refinement.kind === 'requiresWhenEquals') {
      if (!externalSessionConditionMatches(value, refinement.when)) continue;
      if (!value[refinement.field]) {
        ctx.addIssue({
          code: 'custom',
          message: `${refinement.field} is required when ${refinement.when.field}=${refinement.when.equals}`,
          path: [refinement.field],
        });
      }
      continue;
    }
    if (!externalSessionConditionMatches(value, refinement.when)) continue;
    for (const field of refinement.fields) {
      if (!value[field]) continue;
      ctx.addIssue({
        code: 'custom',
        message: `${field} is not allowed when ${refinement.when.field}=${refinement.when.equals}`,
        path: [field],
      });
    }
  }
}

function buildExternalSessionSourceSchema(
  declaration: ExternalSessionSourceDeclaration,
): ExternalSessionSourceSchemaOption {
  const shape = Object.fromEntries(
    declaration.schema.fields.map((field) => [field.name, buildExternalSessionFieldSchema(field)]),
  ) as zodMiniCore0.core.$ZodShape;
  const schema = z.strictObject(shape);
  const refinements = declaration.schema.refinements ?? [];
  if (refinements.length === 0) {
    return schema as ExternalSessionSourceSchemaOption;
  }
  return schema.check(z.superRefine((value, ctx) => {
    applyExternalSessionRefinements(value, ctx, refinements);
  })) as ExternalSessionSourceSchemaOption;
}

function resolveExternalSessionKeySegment(
  segment: ExternalSessionKeySegmentDeclaration,
  source: Record<string, unknown>,
): string {
  if (segment.kind === 'literal') return segment.value;
  if (segment.kind === 'field') return normalizeNullableString(source[segment.field]);
  if (segment.kind === 'homeMode') {
    return source[segment.field] === 'connectedService' ? 'connectedService' : 'user';
  }
  if (segment.kind === 'conditionalField') {
    return externalSessionConditionMatches(source, segment.when)
      ? normalizeNullableString(source[segment.field])
      : '';
  }
  if (!externalSessionConditionMatches(source, segment.when)) return '';
  const group = normalizeNullableString(source[segment.groupField]);
  return group ? `group:${group}` : normalizeNullableString(source[segment.profileField]);
}

function resolveExternalSessionDeclarationSourceKey(
  declaration: ExternalSessionSourceDeclaration,
  source: Record<string, unknown>,
): string {
  return declaration.key.segments
    .map((segment) => resolveExternalSessionKeySegment(segment, source))
    .map((segment) => segment.replaceAll('%', '%25').replaceAll(':', '%3A'))
    .join(':');
}

function resolveLegacyExternalSessionDeclarationSourceKey(
  declaration: ExternalSessionSourceDeclaration,
  source: Record<string, unknown>,
): string {
  return declaration.key.segments.map((segment) => resolveExternalSessionKeySegment(segment, source)).join(':');
}

const EXTERNAL_SESSIONS_AGENT_DEFINITIONS = EXTERNAL_SESSIONS_SOURCE_DECLARATIONS.map((declaration) => {
  assertBackendExternalSessionSourceReferences(declaration);
  const { transcriptPaging }: ExternalSessionSourceDeclaration = declaration;
  return {
    agentId: declaration.agentId,
    sourceKind: declaration.sourceKind,
    transcriptPaging,
    sourceSchema: buildExternalSessionSourceSchema(declaration),
    resolveSourceKey: (source: Record<string, unknown>) => resolveExternalSessionDeclarationSourceKey(declaration, source),
    resolveLegacySourceKey: (source: Record<string, unknown>) =>
      resolveLegacyExternalSessionDeclarationSourceKey(declaration, source),
  };
}) as readonly ExternalSessionsAgentDefinition[];

const EXTERNAL_SESSIONS_AGENT_DEFINITION_BY_SOURCE_KIND = Object.freeze(
  Object.fromEntries(
    EXTERNAL_SESSIONS_AGENT_DEFINITIONS.map((definition) => [definition.sourceKind, definition] as const),
  ) as Record<ExternalSessionsAgentDefinition['sourceKind'], ExternalSessionsAgentDefinition>,
);

/** Forward-only bundled sources start at their oldest record, using the existing Page request. */
export function readBuiltInExternalSessionTranscriptInitialDirection(source: ExternalSessionsSource): 'older' | 'newer' {
  const definition = EXTERNAL_SESSIONS_AGENT_DEFINITION_BY_SOURCE_KIND[source.kind as GeneratedExternalSessionsSourceKind];
  return definition?.transcriptPaging === 'forward' ? 'newer' : 'older';
}

export const EXTERNAL_SESSIONS_AGENT_IDS_BY_SOURCE_KIND_V1 = Object.freeze(
  Object.fromEntries(
    EXTERNAL_SESSIONS_AGENT_DEFINITIONS.map((definition) => [definition.sourceKind, [definition.agentId]] as const),
  ) as Record<GeneratedExternalSessionsSourceKind, readonly [GeneratedExternalSessionsAgentId]>,
);

export const EXTERNAL_SESSIONS_AGENT_IDS = Object.freeze(
  Object.values(EXTERNAL_SESSIONS_AGENT_IDS_BY_SOURCE_KIND_V1).flat(),
) as [
  GeneratedExternalSessionsAgentId,
  ...GeneratedExternalSessionsAgentId[],
];

export const ExternalSessionAgentIdSchema = AgentIdV1Schema;
export type ExternalSessionAgentId = z.infer<typeof ExternalSessionAgentIdSchema>;

export const ExternalSessionSourceIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1), maxCodeUnits(2_000), z.refine((value) => value === value.trim(), 'External-session source id must already be trimmed.')));
export type ExternalSessionSourceId = z.infer<typeof ExternalSessionSourceIdSchema>;

/**
 * The Agent mints this id and Happier only ever hands it back, so presence is
 * decided by the opaque-identifier owner and the released 2,000-code-unit
 * bound is measured on the preserved bytes rather than on a trimmed
 * projection of them.
 */
const ExternalSessionRemoteSessionIdSchema = lazyZodSchema(() => NonBlankOpaqueIdentifierSchema.check(maxCodeUnits(2_000)));

export const ExternalSessionRefSchema = lazyZodSchema(() => z.strictObject({
  agentId: ExternalSessionAgentIdSchema,
  sourceId: ExternalSessionSourceIdSchema,
  remoteSessionId: ExternalSessionRemoteSessionIdSchema,
}));
export type ExternalSessionRef = z.infer<typeof ExternalSessionRefSchema>;

export const ExternalSessionsAgentIdSchema = ExternalSessionAgentIdSchema;
export type ExternalSessionsAgentId = z.infer<typeof ExternalSessionsAgentIdSchema>;
export type ExternalSessionsSourceKindV1 = keyof typeof EXTERNAL_SESSIONS_AGENT_IDS_BY_SOURCE_KIND_V1;

export type ExternalSessionsSource = PluginAgentExternalSessionLinkData & Readonly<{ kind: string }>;

/**
 * The one owner of the external-session source `kind` bound. Hosts and
 * wrappers read this constant instead of restating a limit that would then
 * drift from this schema.
 */
export const MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS = 128;

export const ExternalSessionsSourceSchema = z.pipe(z.unknown(), z.transform((value, ctx) => {
  const parsed = PluginAgentExternalSessionLinkDataSchema.safeParse(value);
  if (!parsed.success) {
    ctx.issues.push({ code: 'custom', message: 'External-session source must be a bounded JSON object.', input: ctx.value });
    return z.NEVER;
  }
  const kind = z.string().check(z.minLength(1), maxCodeUnits(MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS), z.refine((value) => value === value.trim(), 'External-session source kind must already be trimmed.'))
    .safeParse(parsed.data.kind);
  if (!kind.success) {
    ctx.issues.push({ code: 'custom', path: ['kind'], message: 'External-session source kind is invalid.', input: ctx.value });
    return z.NEVER;
  }
  return parsed.data as ExternalSessionsSource;
})) as ZodType<ExternalSessionsSource>;

export function parseExternalSessionsSourceForDeclaration(
  declaration: ExternalSessionSourceDeclaration,
  source: unknown,
): ExternalSessionsSource | null {
  assertBackendExternalSessionSourceReferences(declaration);
  const envelope = ExternalSessionsSourceSchema.safeParse(source);
  if (!envelope.success) return null;
  const parsed = buildExternalSessionSourceSchema(declaration).safeParse(envelope.data);
  return parsed.success ? parsed.data as ExternalSessionsSource : null;
}

export function requestsExternalSessionCloudAccountV1(input: unknown): boolean {
  return input !== null && typeof input === 'object' && 'source' in input
    && readBuiltInExternalSessionCloudAccountSource(input.source) !== null;
}

/** Source authentication is declared together with its required exact Account selector. */
export function readExternalSessionCloudAccountSource(
  declaration: Omit<ExternalSessionSourceDeclaration, 'instances'>
    & Readonly<{ instances?: readonly Readonly<PluginBackendExternalSessionSourceInstanceV1>[] }>,
  raw: unknown,
) {
  const instance = declaration.instances?.[0];
  if (instance?.kind !== 'qualifiedConnectedAccounts') return null;
  const source = parseExternalSessionsSourceForDeclaration(declaration, raw);
  if (!source) return null;
  const ref = QualifiedConnectedAccountRefSchema.safeParse({
    service: instance.service, accountId: source[instance.field],
  });
  if (!ref.success) return null;
  return { source, ref: ref.data, purpose: instance.purpose, materialization: instance.materialization };
}

/** Home has bundled declarations before the Agent runtime is activated. */
export function readBuiltInExternalSessionCloudAccountSource(raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('kind' in raw) || typeof raw.kind !== 'string') return null;
  const declaration = EXTERNAL_SESSIONS_SOURCE_DECLARATIONS.find(item => item.sourceKind === raw.kind);
  return declaration ? readExternalSessionCloudAccountSource(declaration, raw) : null;
}

export function resolveExternalSessionsSourceKeyForDeclaration(
  declaration: ExternalSessionSourceDeclaration,
  source: unknown,
): string {
  const parsed = parseExternalSessionsSourceForDeclaration(declaration, source);
  if (!parsed) {
    throw new Error(`Invalid external-session source for declaration '${declaration.sourceKind}'`);
  }
  return resolveExternalSessionDeclarationSourceKey(declaration, parsed);
}

export function resolveExternalSessionsSourceKey(source: ExternalSessionsSource): string {
  const definition = EXTERNAL_SESSIONS_AGENT_DEFINITION_BY_SOURCE_KIND[
    source.kind as GeneratedExternalSessionsSourceKind
  ];
  if (!definition) {
    throw new Error(`No built-in external-session source definition for '${source.kind}'`);
  }
  return definition.resolveSourceKey(source);
}

/** Reproduces the pre-escaping source-key join exactly. */
export function resolveLegacyExternalSessionsSourceKey(source: ExternalSessionsSource): string {
  const definition = EXTERNAL_SESSIONS_AGENT_DEFINITION_BY_SOURCE_KIND[
    source.kind as GeneratedExternalSessionsSourceKind
  ];
  if (!definition) {
    throw new Error(`No built-in external-session source definition for '${source.kind}'`);
  }
  return definition.resolveLegacySourceKey(source);
}

const LEGACY_PERSISTED_TAG_SOURCE_KINDS = new Set<string>([
  'claudeConfig',
  'codexHome',
  'opencodeServer',
]);

/**
 * Returns source keys used to look up persisted `direct:v1` tags.
 *
 * The legacy direction is limited to the Claude, Codex, and OpenCode tag
 * writers observed in CLI stable `cli-v0.2.1`, preview
 * `cli-v0.2.2-preview.1775586717.26498`, and dirty `remote-dev` predecessor
 * `17bcdb9e24479ee5fa642c53ccdcfe883eb9cc81`. Those writers joined segments
 * without escaping. They did not emit an Oh My Pi source-key tag.
 *
 * Remove the legacy result only when no supported stable/preview or inspected
 * predecessor writer can emit it and persisted tags from those writers have
 * been migrated or proven absent.
 */
export function resolveExternalSessionsSourceKeysForPersistedTagLookup(
  source: ExternalSessionsSource,
): readonly [string, ...string[]] {
  const sourceKey = resolveExternalSessionsSourceKey(source);
  if (!LEGACY_PERSISTED_TAG_SOURCE_KINDS.has(source.kind)) return [sourceKey];
  const legacySourceKey = resolveLegacyExternalSessionsSourceKey(source);
  return sourceKey === legacySourceKey ? [sourceKey] : [sourceKey, legacySourceKey];
}
