import { resolve } from 'node:path';

import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { AgentDispatchStructuredInputV1Schema, readStructuredInputMentionSourcesV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { buildComposerAttachmentDedupeKeyV1, ComposerAttachmentInputV1Schema, readComposerExpressionV1, ResolvedComposerAttachmentDispatchV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { formatExpressionFallbackV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import { COMPOSER_REFERENCE_MENTION_KIND_V1, readComposerReferenceMentionV1 } from '@happier-dev/protocol/runtime/input/composerReferenceProviderV1';
import { MENTION_KIND_V1, readMentionRefOpaqueForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { resolveSkillCatalogItemIdentityV1 } from '@happier-dev/protocol/runtime/catalog/skills';
import type { ComposerAttachmentResolveRequestV1, ComposerAttachmentResolveRequestV2, ComposerAttachmentContextBlockEntryV1, ComposerAttachmentInputV1, ComposerAttachmentResolveResultV1, ComposerAttachmentValueV1, ComposerReferenceContextBlockEntryV1, ComposerReferenceResolutionV1, HappierStructuredInputV1, BrowserScreenshotMediaReferenceV1, MentionRefV1, PluginContributionIdentityV1, PluginExecutionScopeV1, ResolvedComposerAttachmentDispatchV1, SessionMediaItemV1, StructuredInputDispatchContextV1 } from '@happier-dev/protocol';
import { ComposerAttachmentResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/composerAttachmentRuntimeV1';
import { SessionSkillCatalogListResponseV1Schema, SessionVendorPluginCatalogListResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND } from '@happier-dev/protocol/runtime/input/imageInputV1';
import type { SessionAttachmentDescriptorV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { WorkflowDefinitionGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { resolveWidgetMentionReferences, type WidgetMentionReference, type WidgetMentionResolution } from './resolveWidgetMentionReferences';
import type { SessionInputReferencesV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { browserMediaToStructuredImageInput, resolveSessionAttachmentImagesForNativeDispatch } from '@/session/attachments/resolveTrustedSessionAttachmentLocalImagePaths';
import { sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { logger } from '@/ui/logger';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH, type RunnerDaemonPluginServicesPreparationCauseV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/**
 * The send-time provider resolver (D-3, INV-9, R-10).
 *
 * `MentionRefV1` carries identity only, but providers need more: Codex drops any skill item
 * lacking BOTH `name` and `path`, and OpenCode uses `vendorPluginRef` verbatim as an agent
 * name and the skill's `name` in its prompt text. So provider context is reconstructed here
 * from the live session catalogs at dispatch — never from a snapshot frozen into the
 * reference when the composer wrote it, which is what INV-9 forbids.
 *
 * It is agent-neutral on purpose: one resolver produces the resolved envelope and every
 * plugin consumes it unchanged through the public `AgentSessionInput.structuredInput`
 * contract, so Codex and OpenCode can never drift into two policies (EU-D0 §4). Resolving
 * inside a plugin would additionally require publishing a resolver contract (INV-8).
 */

type MetadataRecord = Record<string, unknown>;

export type StructuredInputCatalogReaders = Readonly<{
  listSkills?: () => Promise<unknown>;
  /** Undefined defers to the native catalog. Null means the indexed skill could not be opened. */
  readIndexedSkill?: (skillId: string, signal?: AbortSignal) => string | null | undefined | Promise<string | null | undefined>;
  listVendorPlugins?: () => Promise<unknown>;
  readWidgetMentions?: (references: readonly WidgetMentionReference[], signal?: AbortSignal) => Promise<readonly WidgetMentionResolution[]>;
  readReferenceAction?: (actionId: 'workflow.definition.get' | 'widgets.item.list' | 'widgets.catalog.list', input: unknown, signal?: AbortSignal) => Promise<unknown>;
}>;

export type StructuredInputResolutionDiagnostic = Readonly<{
  catalog: 'skills' | 'vendorPlugins';
  reason: 'unsupported' | 'failed' | 'malformed';
  referenceCount: number;
}>;

/** The current-generation target registry resolves only this qualified identity. */
export type StructuredInputComposerReferenceResolver = Readonly<{
  resolve(input: Readonly<{
    reference: PluginContributionIdentityV1;
    candidateId: string;
    signal: AbortSignal;
  }>): Promise<ComposerReferenceResolutionV1>;
}>;

/**
 * The durable envelope is still identity-only. This transient block is appended
 * to the current Provider prompt at the dispatch choke point and is never
 * written back to `structuredInput`.
 */
export type StructuredInputProviderDispatchContext = StructuredInputDispatchContextV1 & Readonly<{
  indexedSkillInstructions?: readonly string[];
}>;

export class StructuredInputComposerReferenceUnavailableError extends Error {
  readonly code = 'composer_reference_unavailable';

  constructor(readonly retryable = true, readonly preparationCause?: RunnerDaemonPluginServicesPreparationCauseV1) {
    super('Composer reference resolution is unavailable');
    this.name = 'StructuredInputComposerReferenceUnavailableError';
  }
}

/** The current-generation target registry resolves one qualified attachment group at a time. */
export type StructuredInputComposerAttachmentResolver = Readonly<{
  resolve(input: Readonly<{
    attachment: PluginContributionIdentityV1;
    request:
      | ComposerAttachmentResolveRequestV1<ComposerAttachmentValueV1>
      | ComposerAttachmentResolveRequestV2<ComposerAttachmentValueV1>;
    signal: AbortSignal;
  }>): Promise<ComposerAttachmentResolveResultV1>;
}>;

type StructuredInputComposerAttachmentResolutionErrorCode =
  | 'composer_attachment_resolution_unavailable'
  | 'composer_attachment_resolution_not_found'
  | 'composer_attachment_resolution_invalid'
  | 'composer_attachment_resolution_failed'
  | 'composer_attachment_resolution_result_invalid';

/**
 * A dispatch-only attachment failure. The queue owner consumes its retryability;
 * this owner never retires or mutates the already-admitted Message.
 */
export class StructuredInputComposerAttachmentResolutionError extends Error {
  readonly failureCause?: SessionRuntimeIssueV1['failureCause'];
  readonly #transcriptPreview?: string;

  constructor(
    readonly code: StructuredInputComposerAttachmentResolutionErrorCode,
    readonly retryable: boolean,
    message: string,
    readonly preparationCause?: RunnerDaemonPluginServicesPreparationCauseV1,
    transcriptPreview?: string,
  ) {
    super(message);
    this.name = 'StructuredInputComposerAttachmentResolutionError';
    this.#transcriptPreview = transcriptPreview;
    this.failureCause = {
      phase: 'turn_start', failureReason: 'unknown', code, retryable,
      ...(preparationCause ? { preparationCause } : {}),
    };
  }

  get status(): 'preparation_pending' | undefined {
    return this.retryable ? 'preparation_pending' : undefined;
  }

  get transcriptPreview(): string | undefined { return this.#transcriptPreview; }
}

export class StructuredInputComposerAttachmentUnavailableError
  extends StructuredInputComposerAttachmentResolutionError {
  constructor() {
    super(
      'composer_attachment_resolution_unavailable',
      false,
      'Composer attachment resolution is unavailable for this target',
    );
    this.name = 'StructuredInputComposerAttachmentUnavailableError';
  }
}

type StructuredInputSessionMediaProjectionErrorCode =
  | 'session_media_reference_invalid'
  | 'session_media_scope_unavailable';

/**
 * SessionMedia is durable and renderable independently of Agent input support.
 * This error only rejects the pre-turn Agent projection; it never mutates or
 * degrades the already-admitted SessionMedia envelope.
 */
export class StructuredInputSessionMediaProjectionError extends Error {
  constructor(
    readonly code: StructuredInputSessionMediaProjectionErrorCode,
    readonly retryable: false,
    message: string,
  ) {
    super(message);
    this.name = 'StructuredInputSessionMediaProjectionError';
  }
}

/**
 * D-27: a known skill or vendor reference the catalog positively does not contain rejects the
 * send rather than silently sending a message whose references vanished. It is deliberately
 * NOT raised when the catalog could not be read at all — D-27 forbids reporting a resolver
 * failure as "reference not found".
 */
export class StructuredInputMentionResolutionError extends Error {
  readonly code = 'mention_reference_unresolved';
  readonly unresolvedRefs: readonly string[];

  constructor(unresolvedRefs: readonly string[]) {
    super(`Unresolved composer reference(s): ${unresolvedRefs.join(', ')}`);
    this.name = 'StructuredInputMentionResolutionError';
    this.unresolvedRefs = unresolvedRefs;
  }
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type CatalogRead<TItem> =
  | Readonly<{ ok: true; items: readonly TItem[] }>
  | Readonly<{ ok: false; reason: StructuredInputResolutionDiagnostic['reason'] }>;

async function readCatalog<TItem>(
  read: (() => Promise<unknown>) | undefined,
  parse: (value: unknown) => Readonly<{ items: readonly TItem[]; unsupported: boolean }> | null,
): Promise<CatalogRead<TItem>> {
  if (typeof read !== 'function') return { ok: false, reason: 'unsupported' };
  let raw: unknown;
  try {
    raw = await read();
  } catch {
    return { ok: false, reason: 'failed' };
  }
  const parsed = parse(raw);
  if (!parsed) return { ok: false, reason: 'malformed' };
  if (parsed.unsupported) return { ok: false, reason: 'unsupported' };
  return { ok: true, items: parsed.items };
}

/**
 * Backends report "this catalog does not exist here" as either `unsupported: true` or
 * `supported: false`. Reading the latter as an empty catalog would make every reference look
 * positively absent and reject the send (D-27).
 */
function readCatalogUnsupported(value: Readonly<{ unsupported?: unknown; supported?: unknown }>): boolean {
  return value.unsupported === true || value.supported === false;
}

function parseSkillCatalog(value: unknown) {
  const parsed = SessionSkillCatalogListResponseV1Schema.safeParse(value);
  if (!parsed.success) return null;
  return { items: parsed.data.skills, unsupported: readCatalogUnsupported(parsed.data) };
}

function parseVendorPluginCatalog(value: unknown) {
  const parsed = SessionVendorPluginCatalogListResponseV1Schema.safeParse(value);
  if (!parsed.success) return null;
  return { items: parsed.data.vendorPlugins, unsupported: readCatalogUnsupported(parsed.data) };
}

/**
 * The legacy per-kind record the composer writes for this catalog item, reproduced field for
 * field (`apps/ui/.../structuredInputMentions.ts` `canonicalizeSkillMentionForWrite` /
 * `buildEnvelope`). R-10's bar is behavioural identity for every consumer, and a consumer
 * reading a field the resolver dropped would diverge silently.
 */
function buildSkillMentionRecord(item: MetadataRecord): MetadataRecord {
  const name = readString(item.name);
  const origin = readString(item.origin);
  if (!name) return {};
  const id = readNonBlankOpaqueIdentifier(item.id);
  const path = readString(item.path);
  const displayName = readString(item.displayName);
  const description = readString(item.description);
  const projectionKind = readString(item.projectionKind);
  const projectionRef = readString(item.projectionRef);
  const backendId = readString(item.backendId);
  const agentId = readString(item.agentId);
  return {
    name,
    ...(id ? { id } : {}),
    ...(item.idSource === 'generated' ? { idSource: 'generated' } : {}),
    ...(path ? { path } : {}),
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
    ...(origin ? { origin } : {}),
    ...(projectionKind ? { projectionKind } : {}),
    ...(projectionRef ? { projectionRef } : {}),
    ...(backendId ? { backendId } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

function buildVendorPluginMentionRecord(item: MetadataRecord): MetadataRecord {
  const vendorPluginRef = readString(item.vendorPluginRef);
  if (!vendorPluginRef) return {};
  // The composer's row label, reproduced exactly: Codex displays `label ?? displayName ??
  // name ?? path`, so a resolver that skipped `label` would change the displayed name.
  const label = readString(item.displayName) ?? readString(item.name);
  const backendId = readString(item.backendId);
  const agentId = readString(item.agentId);
  return {
    vendorPluginRef,
    ...(label ? { label } : {}),
    ...(backendId ? { backendId } : {}),
    ...(agentId ? { agentId } : {}),
  };
}

/**
 * D-26: every textual occurrence stays in `mentions[]` because range reconciliation needs it,
 * but provider context is deduplicated by `{kind, ref}` and ordered by first occurrence — the
 * same order and multiplicity the legacy per-kind arrays had.
 */
function collectReferencedOpaques(
  mentions: readonly MentionRefV1[],
  kind: typeof MENTION_KIND_V1.skill | typeof MENTION_KIND_V1.vendorPlugin | typeof MENTION_KIND_V1.workflow | typeof MENTION_KIND_V1.widget,
): ReadonlyArray<Readonly<{ ref: string; opaque: string }>> {
  const out: Array<Readonly<{ ref: string; opaque: string }>> = [];
  const seen = new Set<string>();
  for (const mention of mentions) {
    if (mention.kind !== kind) continue;
    if (seen.has(mention.ref)) continue;
    const opaque = readMentionRefOpaqueForKindV1(kind, mention.ref);
    if (opaque === null) continue;
    seen.add(mention.ref);
    out.push({ ref: mention.ref, opaque });
  }
  return out;
}

async function resolveEntityMentions(params: Readonly<{
  mentions: readonly MentionRefV1[];
  read: StructuredInputCatalogReaders['readReferenceAction'];
  readWidgetMentions: StructuredInputCatalogReaders['readWidgetMentions'];
  signal?: AbortSignal;
}>): Promise<NonNullable<SessionInputReferencesV1['resolvedMentions']>> {
  const read = async (actionId: Parameters<NonNullable<StructuredInputCatalogReaders['readReferenceAction']>>[0], input: unknown) => {
    params.signal?.throwIfAborted();
    try {
      const result = params.read ? await params.read(actionId, input, params.signal) : null;
      params.signal?.throwIfAborted();
      return result;
    } catch {
      params.signal?.throwIfAborted();
      logger.infoFile(`[PromptDispatch] ${actionId} reference lookup unavailable`);
      return null;
    }
  };
  const workflows = collectReferencedOpaques(params.mentions, MENTION_KIND_V1.workflow).map(async reference => {
    const definition = await read('workflow.definition.get', { definitionId: reference.opaque });
    // The protected host can keep the author's label without resolving a private definition.
    if (definition === undefined) return undefined;
    const result = WorkflowDefinitionGetResultV1Schema.safeParse(definition);
    return result.success && result.data.definitionId === reference.opaque
      ? { ref: reference.ref, available: true, label: result.data.metadata.title, readAction: 'workflow.definition.get' }
      : { ref: reference.ref, available: false };
  });
  const references = collectReferencedOpaques(params.mentions, MENTION_KIND_V1.widget);
  const widgets = references.length === 0 ? [] : params.readWidgetMentions
    ? params.readWidgetMentions(references, params.signal)
    : resolveWidgetMentionReferences(references, read);
  const [workflowMentions, widgetMentions] = await Promise.all([Promise.all(workflows), widgets]);
  return [...workflowMentions.filter(result => result !== undefined), ...widgetMentions];
}

async function resolveKind(params: Readonly<{
  references: ReadonlyArray<Readonly<{ ref: string; opaque: string }>>;
  read: (() => Promise<unknown>) | undefined;
  parse: (value: unknown) => Readonly<{ items: readonly unknown[]; unsupported: boolean }> | null;
  indexBy: (item: MetadataRecord) => string | null;
  build: (item: MetadataRecord) => MetadataRecord;
  catalog: StructuredInputResolutionDiagnostic['catalog'];
  unresolved: string[];
  onDiagnostic?: (diagnostic: StructuredInputResolutionDiagnostic) => void;
}>): Promise<MetadataRecord[]> {
  if (params.references.length === 0) return [];
  const catalog = await readCatalog(params.read, params.parse);
  if (!catalog.ok) {
    logger.infoFile(
      `[PromptDispatch] ${params.catalog} catalog ${catalog.reason}; `
      + `${params.references.length} composer reference(s) contributed no provider item`,
    );
    params.onDiagnostic?.({ catalog: params.catalog, reason: catalog.reason, referenceCount: params.references.length });
    return [];
  }

  const byIdentity = new Map<string, MetadataRecord>();
  for (const item of catalog.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as MetadataRecord;
    const identity = params.indexBy(record);
    if (!identity || byIdentity.has(identity)) continue;
    byIdentity.set(identity, record);
  }

  const resolved: MetadataRecord[] = [];
  for (const reference of params.references) {
    const item = byIdentity.get(reference.opaque);
    const record = item ? params.build(item) : {};
    if (Object.keys(record).length === 0) {
      params.unresolved.push(reference.ref);
      continue;
    }
    resolved.push(record);
  }
  return resolved;
}

type ComposerReferenceForDispatch = Readonly<{
  ref: string;
  reference: PluginContributionIdentityV1;
  candidateId: string;
}>;

/**
 * The reserved Host kind has one interpretation. A malformed item with that
 * kind must fail the send rather than become an inert, silently omitted
 * current-context request. Unknown non-Host kinds keep the incumbent inert
 * compatibility behavior.
 */
function collectComposerReferences(
  mentions: readonly MentionRefV1[],
  unresolved: string[],
): readonly ComposerReferenceForDispatch[] {
  const references: ComposerReferenceForDispatch[] = [];
  const seen = new Set<string>();
  for (const mention of mentions) {
    if (mention.kind !== COMPOSER_REFERENCE_MENTION_KIND_V1) continue;
    const parsed = readComposerReferenceMentionV1(mention);
    if (!parsed) {
      unresolved.push(mention.ref);
      continue;
    }
    const key = JSON.stringify([
      parsed.reference.pluginId,
      parsed.reference.localId,
      parsed.candidateId,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(Object.freeze({
      ref: mention.ref,
      reference: parsed.reference,
      candidateId: parsed.candidateId,
    }));
  }
  return Object.freeze(references);
}

async function resolveComposerReferences(params: Readonly<{
  references: readonly ComposerReferenceForDispatch[];
  resolver?: StructuredInputComposerReferenceResolver;
  signal?: AbortSignal;
}>): Promise<readonly ComposerReferenceContextBlockEntryV1[]> {
  if (params.references.length === 0) return Object.freeze([]);
  if (!params.resolver || !params.signal) {
    throw new StructuredInputComposerReferenceUnavailableError();
  }

  const resolver = params.resolver;
  const signal = params.signal;
  signal.throwIfAborted();
  const entries = await Promise.all(params.references.map(async (reference) => {
    signal.throwIfAborted();
    const resolution = await resolver.resolve(Object.freeze({
      reference: reference.reference,
      candidateId: reference.candidateId,
      signal,
    }));
    signal.throwIfAborted();
    return Object.freeze({
      reference: reference.reference,
      candidateId: reference.candidateId,
      resolution,
    });
  }));
  signal.throwIfAborted();
  return Object.freeze(entries);
}

type ComposerAttachmentResolutionGroup = Readonly<{
  attachment: PluginContributionIdentityV1;
  attachments: readonly ComposerAttachmentInputV1[];
}>;

type ResolvedComposerAttachmentProjection = Readonly<{
  attachments: readonly ResolvedComposerAttachmentDispatchV1[];
  contextEntries: readonly ComposerAttachmentContextBlockEntryV1[];
}>;

function composerAttachmentResolutionError(params: Readonly<{
  code: StructuredInputComposerAttachmentResolutionErrorCode;
  retryable: boolean;
  message: string;
}>): StructuredInputComposerAttachmentResolutionError {
  return new StructuredInputComposerAttachmentResolutionError(
    params.code,
    params.retryable,
    params.message,
  );
}

/**
 * Persisted structured input normally arrives from the canonical admission owner, but this
 * dispatch boundary still rejects malformed or duplicate raw records rather than silently
 * dropping one and dispatching its sibling.
 */
function readComposerAttachmentsForDispatch(
  envelope: HappierStructuredInputV1,
): readonly ComposerAttachmentInputV1[] {
  const record = envelope as unknown as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, 'composerAttachments')) {
    return Object.freeze([]);
  }
  if (!Array.isArray(record.composerAttachments)) {
    throw composerAttachmentResolutionError({
      code: 'composer_attachment_resolution_invalid',
      retryable: false,
      message: 'Composer attachment input is invalid',
    });
  }
  const attachments: ComposerAttachmentInputV1[] = [];
  const instanceIds = new Set<string>();
  const semanticAttachmentKeys = new Set<string>();
  for (const rawAttachment of record.composerAttachments) {
    const parsed = ComposerAttachmentInputV1Schema.safeParse(rawAttachment);
    if (!parsed.success) {
      throw composerAttachmentResolutionError({
        code: 'composer_attachment_resolution_invalid',
        retryable: false,
        message: 'Composer attachment input is invalid',
      });
    }
    const semanticKey = buildComposerAttachmentDedupeKeyV1(parsed.data.attachment, parsed.data.key, parsed.data.instanceId);
    if (instanceIds.has(parsed.data.instanceId) || semanticAttachmentKeys.has(semanticKey)) {
      throw composerAttachmentResolutionError({
        code: 'composer_attachment_resolution_invalid',
        retryable: false,
        message: 'Composer attachment input is invalid',
      });
    }
    instanceIds.add(parsed.data.instanceId);
    semanticAttachmentKeys.add(semanticKey);
    attachments.push(parsed.data);
  }
  return Object.freeze(attachments);
}

function groupComposerAttachmentsForDispatch(
  attachments: readonly ComposerAttachmentInputV1[],
): readonly ComposerAttachmentResolutionGroup[] {
  const groups = new Map<string, {
    attachment: PluginContributionIdentityV1;
    attachments: ComposerAttachmentInputV1[];
  }>();
  for (const attachment of attachments) {
    const key = `${attachment.attachment.pluginId}\u0000${attachment.attachment.localId}`;
    const group = groups.get(key);
    if (group) {
      group.attachments.push(attachment);
      continue;
    }
    groups.set(key, {
      attachment: attachment.attachment,
      attachments: [attachment],
    });
  }
  return Object.freeze([...groups.values()].map((group) => Object.freeze({
    attachment: group.attachment,
    attachments: Object.freeze(group.attachments),
  })));
}

function correlateComposerAttachmentResolution(params: Readonly<{
  attachment: PluginContributionIdentityV1;
  requested: readonly ComposerAttachmentInputV1[];
  result: unknown;
}>): readonly ComposerAttachmentResolveResultV1['attachments'][number][] {
  const parsed = ComposerAttachmentResolveResultV1Schema.safeParse(params.result);
  if (!parsed.success || parsed.data.attachments.length !== params.requested.length) {
    throw composerAttachmentResolutionError({
      code: 'composer_attachment_resolution_result_invalid',
      retryable: false,
      message: `Composer attachment '${params.attachment.pluginId}/${params.attachment.localId}' returned an invalid resolution`,
    });
  }
  const requestedIds = new Set(params.requested.map((attachment) => attachment.instanceId));
  const byInstanceId = new Map<string, ComposerAttachmentResolveResultV1['attachments'][number]>();
  for (const outcome of parsed.data.attachments) {
    if (!requestedIds.has(outcome.instanceId) || byInstanceId.has(outcome.instanceId)) {
      throw composerAttachmentResolutionError({
        code: 'composer_attachment_resolution_result_invalid',
        retryable: false,
        message: `Composer attachment '${params.attachment.pluginId}/${params.attachment.localId}' returned an invalid resolution`,
      });
    }
    byInstanceId.set(outcome.instanceId, outcome);
  }
  const ordered: ComposerAttachmentResolveResultV1['attachments'][number][] = [];
  for (const requested of params.requested) {
    const outcome = byInstanceId.get(requested.instanceId);
    if (!outcome) {
      throw composerAttachmentResolutionError({
        code: 'composer_attachment_resolution_result_invalid',
        retryable: false,
        message: `Composer attachment '${params.attachment.pluginId}/${params.attachment.localId}' returned an invalid resolution`,
      });
    }
    ordered.push(outcome);
  }
  return Object.freeze(ordered);
}

function nonReadyComposerAttachmentResolutionError(
  attachment: ComposerAttachmentInputV1,
  outcome: Exclude<ComposerAttachmentResolveResultV1['attachments'][number], Readonly<{ status: 'ready' }>>,
): StructuredInputComposerAttachmentResolutionError {
  const code = outcome.status === 'notFound'
    ? 'composer_attachment_resolution_not_found'
    : `composer_attachment_resolution_${outcome.status}` as const;
  const { description, label } = attachment.presentation;
  const name = [description, label].filter(Boolean).join(' · ');
  const message = `Composer attachment resolution is ${outcome.status}`;
  const preview = redactBugReportSensitiveText(`${name}: ${outcome.message ?? message}`)
    .slice(0, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH);
  return new StructuredInputComposerAttachmentResolutionError(code, outcome.retryable, message, undefined, preview);
}

type ComposerAttachmentDispatchRequest = Readonly<{
  attachments: readonly ComposerAttachmentInputV1[];
  resolver?: StructuredInputComposerAttachmentResolver;
  scope?: PluginExecutionScopeV1;
  localId?: string;
  signal?: AbortSignal;
}>;

async function resolvePluginComposerAttachmentGroups(
  attachments: readonly ComposerAttachmentInputV1[],
  params: Omit<ComposerAttachmentDispatchRequest, 'attachments'>,
): Promise<readonly Readonly<{ group: ComposerAttachmentResolutionGroup; result: ComposerAttachmentResolveResultV1 }>[]> {
  if (attachments.length === 0) return [];
  if (!params.resolver || !params.scope || !params.localId || !params.signal) {
    throw new StructuredInputComposerAttachmentUnavailableError();
  }

  const resolver = params.resolver;
  const scope = params.scope;
  const localId = params.localId;
  const signal = params.signal;
  signal.throwIfAborted();
  const groups = groupComposerAttachmentsForDispatch(attachments);
  const resolvedGroups = await Promise.all(groups.map(async (group) => {
    signal.throwIfAborted();
    const result = await resolver.resolve({
      attachment: group.attachment,
      request: Object.freeze({
        ...(scope.kind === 'session'
          ? { sessionId: scope.sessionId }
          : { scope }),
        localId,
        attachments: Object.freeze(group.attachments.map((attachment) => Object.freeze({
          instanceId: attachment.instanceId,
          key: attachment.key,
          value: attachment.value,
        }))),
      }),
      signal,
    });
    signal.throwIfAborted();
    return { group, result };
  }));
  signal.throwIfAborted();
  return resolvedGroups;
}

async function resolveComposerAttachments(params: ComposerAttachmentDispatchRequest): Promise<ResolvedComposerAttachmentProjection> {
  if (params.attachments.length === 0) {
    return Object.freeze({ attachments: Object.freeze([]), contextEntries: Object.freeze([]) });
  }
  params.signal?.throwIfAborted();
  const pluginAttachments: ComposerAttachmentInputV1[] = [];
  const contextByInstanceId = new Map<string, ComposerAttachmentContextBlockEntryV1>();
  for (const attachment of params.attachments) {
    const dispatchContext = attachment.presentation.dispatchContext;
    if (dispatchContext !== undefined) {
      const { content: _content, ...portableAttachment } = attachment;
      contextByInstanceId.set(attachment.instanceId, Object.freeze({
        attachment: portableAttachment,
        context: dispatchContext,
      }));
      continue;
    }
    const expression = readComposerExpressionV1(attachment);
    if (!expression) {
      pluginAttachments.push(attachment);
      continue;
    }
    // The portable expression already carries the display label. Agent input
    // needs no asset lookup or attributed plugin invocation to describe it.
    const { content: _content, ...portableAttachment } = attachment;
    contextByInstanceId.set(attachment.instanceId, Object.freeze({
      attachment: portableAttachment,
      context: formatExpressionFallbackV1(expression),
    }));
  }

  const resolvedGroups = await resolvePluginComposerAttachmentGroups(pluginAttachments, params);
  for (const { group, result } of resolvedGroups) {
    const outcomes = correlateComposerAttachmentResolution({
      attachment: group.attachment,
      requested: group.attachments,
      result,
    });
    outcomes.forEach((outcome, index) => {
      const attachment = group.attachments[index]!;
      if (outcome.status !== 'ready') {
        throw nonReadyComposerAttachmentResolutionError(attachment, outcome);
      }
      const { content: _content, ...contentlessAttachment } = attachment;
      const resolved = ResolvedComposerAttachmentDispatchV1Schema.parse({
        ...contentlessAttachment,
        ...(outcome.data === undefined ? {} : { data: outcome.data }),
        ...(outcome.forgeEvidence === undefined ? {} : { forgeEvidence: outcome.forgeEvidence }),
      });
      contextByInstanceId.set(attachment.instanceId, Object.freeze({
        attachment: resolved,
        ...(outcome.context === undefined ? {} : { context: outcome.context }),
        ...(outcome.instruction === undefined ? {} : { instruction: outcome.instruction }),
      }));
    });
  }

  const contextEntries = params.attachments.map((attachment) => {
    const entry = contextByInstanceId.get(attachment.instanceId);
    if (!entry) {
      throw composerAttachmentResolutionError({
        code: 'composer_attachment_resolution_result_invalid',
        retryable: false,
        message: 'Composer attachment resolution omitted a selected attachment',
      });
    }
    return entry;
  });
  return Object.freeze({
    attachments: Object.freeze(contextEntries.map((entry) => entry.attachment)),
    contextEntries: Object.freeze(contextEntries),
  });
}

function sessionMediaProjectionError(
  code: StructuredInputSessionMediaProjectionErrorCode,
  message: string,
): StructuredInputSessionMediaProjectionError {
  return new StructuredInputSessionMediaProjectionError(code, false, message);
}

/**
 * The queue carries only the exact SessionMedia items validated against its
 * admitted Composer refs. This dispatch owner re-checks that relationship so
 * direct callers cannot promote arbitrary workspace paths into Agent input.
 */
function projectSessionMediaInputs(params: Readonly<{
  attachments: readonly ComposerAttachmentInputV1[];
  sessionMedia: readonly SessionMediaItemV1[];
  scope?: PluginExecutionScopeV1;
}>): Readonly<{ images: readonly Record<string, unknown>[]; files: readonly SessionAttachmentDescriptorV1[] }> {
  const references = params.attachments.flatMap((attachment) => (
    attachment.content?.kind === 'sessionMedia' ? [{ mediaId: attachment.content.mediaId, instanceId: attachment.instanceId }] : []
  ));
  if (references.length === 0) return { images: [], files: [] };
  if (params.scope?.kind !== 'session') {
    throw sessionMediaProjectionError(
      'session_media_scope_unavailable',
      'Composer SessionMedia requires an exact Happier Session scope',
    );
  }

  const referencedIds = new Set<string>();
  for (const { mediaId } of references) {
    if (referencedIds.has(mediaId)) {
      throw sessionMediaProjectionError(
        'session_media_reference_invalid',
        'Composer SessionMedia references must be unique',
      );
    }
    referencedIds.add(mediaId);
  }

  const mediaById = new Map<string, SessionMediaItemV1>();
  for (const media of params.sessionMedia) {
    if (
      mediaById.has(media.id)
      || media.role !== 'input'
      || media.category !== 'attachment'
      || media.origin.source !== 'user-upload'
      || typeof media.sha256 !== 'string'
    ) {
      throw sessionMediaProjectionError(
        'session_media_reference_invalid',
        'Composer SessionMedia projection is not backed by an exact admitted input item',
      );
    }
    mediaById.set(media.id, media);
  }
  if (mediaById.size !== referencedIds.size) {
    throw sessionMediaProjectionError(
      'session_media_reference_invalid',
      'Composer SessionMedia projection does not exactly match its admitted references',
    );
  }

  const images: Record<string, unknown>[] = [];
  const files: SessionAttachmentDescriptorV1[] = [];
  for (const { mediaId, instanceId } of references) {
    const media = mediaById.get(mediaId);
    if (!media) {
      throw sessionMediaProjectionError(
        'session_media_reference_invalid',
        'Composer SessionMedia projection is missing an admitted media item',
      );
    }
    if (media.mediaKind === 'video') {
      // The movie is an ordinary readable Session file, not native model-video input.
      files.push({ id: instanceId,
        path: media.path, name: media.name, mimeType: media.mimeType, sizeBytes: media.sizeBytes, sha256: media.sha256 });
      continue;
    }
    if (media.mediaKind !== 'image' || !media.mimeType.startsWith('image/')) {
      throw sessionMediaProjectionError(
        'session_media_reference_invalid',
        'Composer SessionMedia image projection has an invalid media type',
      );
    }
    images.push(Object.freeze({
      id: `session-media:${media.id}`,
      kind: 'localImage',
      path: media.path,
      mimeType: media.mimeType,
      label: media.name,
      sha256: media.sha256,
      sizeBytes: media.sizeBytes,
      provenance: { kind: SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND },
    }));
  }
  return { images: Object.freeze(images), files: Object.freeze(files) };
}

function projectUploadReferences(uploads: readonly SessionAttachmentDescriptorV1[], workspace?: string) {
  return {
    uploads,
    ...(workspace && uploads.length ? {
      absoluteUploadPaths: new Map(uploads.map(upload => [upload.path, resolve(workspace, upload.path)])),
    } : {}),
  };
}

/**
 * Rewrites the envelope so what reaches a plugin is the RESOLVED model.
 *
 * `mentions[]` is removed and the per-kind arrays carry the resolved context. That is forced
 * by D-4's precedence rule, whose single owner is `readStructuredInputMentionSourcesV1`: a
 * consumer that finds `mentions` ignores the per-kind arrays entirely, so leaving `mentions`
 * in place would make the resolved arrays invisible. Removing it in the same step keeps
 * exactly one enumeration in the envelope a provider ever sees.
 *
 * An envelope with no `mentions[]` still passes through this owner: raw Composer attachment
 * selections must be resolved immediately before dispatch, then removed from the Agent-facing
 * projection. Catalog calls remain zero when there are no catalog-backed mentions.
 */
export async function resolveStructuredInputProviderDispatchContext(params: Readonly<{
  structuredInput: HappierStructuredInputV1 | null | undefined;
  attachments?: readonly SessionAttachmentDescriptorV1[];
  discussionAttachments?: readonly SessionAttachmentDescriptorV1[];
  uploadWorkspace?: string;
  /** Exact durable items read from the canonical SessionMedia message envelope. */
  sessionMedia?: readonly SessionMediaItemV1[];
  catalogs?: StructuredInputCatalogReaders;
  signal?: AbortSignal;
  composerReferences?: Readonly<{
    resolve: StructuredInputComposerReferenceResolver['resolve'];
    signal: AbortSignal;
  }>;
  composerAttachments?: Readonly<{
    scope: PluginExecutionScopeV1;
    localId: string;
    resolve: StructuredInputComposerAttachmentResolver['resolve'];
    signal: AbortSignal;
  }>;
  onDiagnostic?: (diagnostic: StructuredInputResolutionDiagnostic) => void;
}>): Promise<StructuredInputProviderDispatchContext> {
  const envelope = params.structuredInput;
  const originalAttachments = params.attachments ?? [];
  const uploadedAttachments = params.discussionAttachments?.length
    ? [...originalAttachments, ...params.discussionAttachments]
    : originalAttachments;
  if (!envelope) {
    return Object.freeze({
      structuredInput: envelope,
      promptContext: Object.freeze({
        references: Object.freeze(projectUploadReferences(uploadedAttachments, params.uploadWorkspace)),
      }),
    });
  }

  const attachments = readComposerAttachmentsForDispatch(envelope);
  const sessionMediaInputs = projectSessionMediaInputs({
    attachments,
    sessionMedia: params.sessionMedia ?? [],
    ...(params.composerAttachments ? { scope: params.composerAttachments.scope } : {}),
  });
  const sources = readStructuredInputMentionSourcesV1(envelope);
  const catalogs = params.catalogs ?? {};
  const unresolved: string[] = [];
  const composerReferences = collectComposerReferences(sources.mentions, unresolved);
  const skillReferences = collectReferencedOpaques(sources.mentions, MENTION_KIND_V1.skill);
  const indexedSkillInstructions: string[] = [];
  const resolveSkillMentions = async () => {
    const readIndexedSkill = catalogs.readIndexedSkill;
    let nativeReferences = skillReferences;
    if (readIndexedSkill && skillReferences.length > 0) {
      params.signal?.throwIfAborted();
      const indexed = await Promise.all(skillReferences.map(({ opaque }) => readIndexedSkill(opaque, params.signal)));
      params.signal?.throwIfAborted();
      nativeReferences = skillReferences.filter(({ ref }, index) => {
        const instructions = indexed[index];
        if (instructions === undefined) return true;
        if (instructions === null) unresolved.push(ref);
        else indexedSkillInstructions.push(instructions);
        return false;
      });
    }
    return await resolveKind({
      references: nativeReferences,
      read: catalogs.listSkills,
      parse: parseSkillCatalog,
      indexBy: (item) => resolveSkillCatalogItemIdentityV1(item)?.id ?? null,
      build: buildSkillMentionRecord,
      catalog: 'skills',
      unresolved,
      ...(params.onDiagnostic ? { onDiagnostic: params.onDiagnostic } : {}),
    });
  };
  const [skillMentions, vendorPluginMentions, composerContextEntries, attachmentProjection, resolvedMentions] = await Promise.all([
    resolveSkillMentions(),
    resolveKind({
      references: collectReferencedOpaques(sources.mentions, MENTION_KIND_V1.vendorPlugin),
      read: catalogs.listVendorPlugins,
      parse: parseVendorPluginCatalog,
      indexBy: (item) => readString(item.vendorPluginRef),
      build: buildVendorPluginMentionRecord,
      catalog: 'vendorPlugins',
      unresolved,
      ...(params.onDiagnostic ? { onDiagnostic: params.onDiagnostic } : {}),
    }),
    resolveComposerReferences({
      references: composerReferences,
      ...(params.composerReferences
        ? {
            resolver: Object.freeze({
              resolve: params.composerReferences.resolve,
            }),
            signal: params.composerReferences.signal,
          }
        : {}),
    }),
    resolveComposerAttachments({
      attachments,
      signal: params.composerAttachments?.signal ?? params.signal,
      ...(params.composerAttachments
        ? {
            resolver: Object.freeze({
              resolve: params.composerAttachments.resolve,
            }),
            scope: params.composerAttachments.scope,
            localId: params.composerAttachments.localId,
          }
        : {}),
    }),
    resolveEntityMentions({ mentions: sources.mentions, read: catalogs.readReferenceAction, readWidgetMentions: catalogs.readWidgetMentions, signal: params.signal }),
  ]);

  if (unresolved.length > 0) throw new StructuredInputMentionResolutionError(unresolved);

  const resolvedEnvelope: MetadataRecord = { ...envelope };
  // This is the only owner permitted to publish an Agent-facing resolved projection. A
  // persisted/raw envelope may be additive, so discard both the raw selection and any forged
  // pre-existing dispatch projection before parsing the exact final schema.
  delete resolvedEnvelope.composerAttachments;
  delete resolvedEnvelope.resolvedComposerAttachments;
  if (sources.mentions.length > 0) {
    // D-4's precedence owner says mentions[] wins when it is populated. Replace that raw
    // enumeration with the dispatch projection, while legacy-only envelopes remain legible
    // without a needless catalog round-trip.
    delete resolvedEnvelope.mentions;
    if (skillMentions.length > 0) {
      resolvedEnvelope.skillMentions = skillMentions;
    } else {
      delete resolvedEnvelope.skillMentions;
    }
    if (vendorPluginMentions.length > 0) {
      resolvedEnvelope.vendorPluginMentions = vendorPluginMentions;
    } else {
      delete resolvedEnvelope.vendorPluginMentions;
    }
  }
  if (attachmentProjection.attachments.length > 0) {
    resolvedEnvelope.resolvedComposerAttachments = attachmentProjection.attachments;
  }
  const browserMedia = new Map<string, BrowserScreenshotMediaReferenceV1>();
  for (const item of envelope.browserContext?.contexts ?? []) {
    if (item.kind === 'browserScreenshot') browserMedia.set(item.media.mediaId, item.media);
  }
  const browserImageInputs = [...browserMedia.values()].map(browserMediaToStructuredImageInput);
  const projectedImages = [...sessionMediaInputs.images, ...browserImageInputs];
  const imageInputs = await resolveSessionAttachmentImagesForNativeDispatch({
    cwd: sessionWorkingDirectory(),
    images: envelope.imageInputs,
    attachments: originalAttachments,
    signal: params.signal,
  });
  if (imageInputs !== envelope.imageInputs) resolvedEnvelope.imageInputs = imageInputs;
  if (projectedImages.length > 0) {
    const existingImageIds = new Set((envelope.imageInputs ?? []).map((image) => image.id));
    if (projectedImages.some((image) => existingImageIds.has(image.id as string))) {
      throw sessionMediaProjectionError(
        'session_media_reference_invalid',
        'Composer SessionMedia image projection conflicts with an existing image input',
      );
    }
    resolvedEnvelope.imageInputs = [...(imageInputs ?? []), ...projectedImages];
  }
  const structuredInput = AgentDispatchStructuredInputV1Schema.parse(resolvedEnvelope);
  const references = Object.freeze({
    mentions: sources.mentions,
    resolvedMentions,
    composerReferences: composerContextEntries,
    composerAttachments: attachmentProjection.contextEntries,
    composerAttachmentInputs: attachments,
    ...projectUploadReferences([...uploadedAttachments, ...sessionMediaInputs.files], params.uploadWorkspace),
    imageInputs: structuredInput.imageInputs ?? [],
    skillMentions: structuredInput.skillMentions ?? [],
    vendorPluginMentions: structuredInput.vendorPluginMentions ?? [],
  });
  const promptContext = Object.freeze({
    references,
    ...(envelope.browserContext ? { browserContext: envelope.browserContext } : {}),
    ...(envelope.pageEditorDraft ? { pageEditorDraft: envelope.pageEditorDraft } : {}),
  });
  return Object.freeze({
    structuredInput,
    promptContext,
    ...(indexedSkillInstructions.length ? { indexedSkillInstructions } : {}),
  });
}
