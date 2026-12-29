import { decodeBase64 } from '../../crypto/base64.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PromptBundleArtifactHeaderV1Schema, PromptBundleBodyV1Schema, validateStoredPromptBundleBodyV1AgainstSchemaId } from './promptBundleShapeV1.js';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from './promptDocV2.js';
import { MemoryDocArtifactHeaderV1StoredSchema, MemoryDocBodyV1StoredSchema, renderMemoryDocV1 } from './memoryDocV1.js';
import type { PromptStackEntryV1, PromptStacksV1 } from './promptStacksV1.js';
import type { PromptArtifactRefV1 } from './promptArtifactRefsV1.js';
import type { PromptLibraryStoredArtifact } from './promptLibraryActionOperations.js';
import { isPromptStackSystemAppendPlacementV1 } from './promptPlacementV1.js';

import {
  assertPromptStackArtifactHeaderV1,
  PromptStackPreparationError,
  type PromptStackAdmittedEntryV1,
  type PromptStackLayerV1,
  type PromptStackMemoryPreparationV1,
  type PromptStackPreparationReason,
  type PromptStackScopeV1,
} from './promptStackArtifactHeaderV1.js';
export {
  assertPromptStackArtifactHeaderV1,
  PromptStackPreparationError,
  type PromptStackAdmittedEntryV1,
  type PromptStackLayerV1,
  type PromptStackMemoryPreparationV1,
  type PromptStackPreparationReason,
  type PromptStackScopeV1,
};

export type PromptStackSystemAppendResultV1 = Readonly<{
  blocks: string[];
  admittedEntries: readonly PromptStackAdmittedEntryV1[];
}>;

export type PromptStackArtifactReadRefV1 = PromptArtifactRefV1 & Readonly<{ own?: true }>;
type PromptStackArtifactHeaderV1 = Readonly<{
  header: Readonly<Record<string, unknown>> | null;
  access?: PromptLibraryStoredArtifact['access'];
  authoredBy?: PromptLibraryStoredArtifact['authoredBy'];
}>;

export type PromptStackSystemAppendInputV1 = Readonly<{
  surface: 'coding' | 'voice';
  scope?: PromptStackScopeV1 | null;
  /** Read only after Protocol selects at least one effective entry. */
  readScope?: () => Promise<PromptStackScopeV1 | null>;
  promptStacksV1?: PromptStacksV1 | null;
  profileId?: string | null;
  accountEntries?: readonly PromptStackEntryV1[];
  profileEntries?: readonly PromptStackEntryV1[];
  /** A Workflow step's optional Role references do not prevent an otherwise runnable step. */
  omitUnavailableOptionalProfileEntries?: boolean;
  projectEntries?: readonly PromptStackEntryV1[];
  /** Text rendered by the Session's admitted Project prompt reader. */
  admittedProjectBlocks?: readonly string[];
  sessionEntries?: readonly PromptStackEntryV1[];
  memoryEnabled?: boolean;
  disabledInheritedEntryIds?: readonly string[];
  readArtifact: (ref: PromptStackArtifactReadRefV1) => Promise<PromptLibraryStoredArtifact | null>;
  readArtifactHeader?: (ref: PromptArtifactRefV1) => Promise<PromptStackArtifactHeaderV1 | null>;
  /** Optional selected-header batch reader; the caller retains Home grouping and custody. */
  readArtifactHeaders?: (refs: readonly PromptArtifactRefV1[]) => Promise<readonly PromiseSettledResult<PromptStackArtifactHeaderV1 | null>[]>;
  /** Optional selected-content batch reader; ordered by the supplied references. */
  readArtifacts?: (refs: readonly PromptStackArtifactReadRefV1[]) => Promise<readonly PromiseSettledResult<PromptLibraryStoredArtifact | null>[]>;
  signal?: AbortSignal;
  nowMs?: () => number;
}>;

function parseJson(body: string | null): unknown {
  if (body === null) return null;
  try { return JSON.parse(body); } catch { return null; }
}

/** One eligibility owner for preparation and remembered requiredness facts. */
export function selectPromptStackSystemAppendEntriesV1(args: Pick<PromptStackSystemAppendInputV1,
  'surface' | 'promptStacksV1' | 'profileId' | 'accountEntries' | 'profileEntries' | 'projectEntries' | 'sessionEntries' | 'disabledInheritedEntryIds'>):
  readonly Readonly<{ entry: PromptStackEntryV1; layer: PromptStackLayerV1 }>[] {
  const stacks = args.promptStacksV1;
  const account = args.accountEntries ?? (args.surface === 'voice' ? stacks?.surfaces.voice : stacks?.surfaces.coding) ?? [];
  const profile = args.profileEntries ?? (args.profileId ? stacks?.surfaces.profilesById?.[args.profileId.trim()] : undefined) ?? [];
  const disabled = new Set(args.disabledInheritedEntryIds ?? []);
  const layers = [
    { layer: 'account', entries: account },
    { layer: 'profile', entries: profile },
    { layer: 'project', entries: args.projectEntries ?? [] },
    { layer: 'session', entries: args.sessionEntries ?? [] },
  ] as const;
  return layers.flatMap(({ layer, entries }) => entries.filter(entry => entry.enabled
    && (layer === 'session' || !disabled.has(entry.id))
    && isPromptStackSystemAppendPlacementV1(entry.placement))
    .map(entry => ({ entry, layer })));
}

function omittedByMemoryPolicy(ref: PromptArtifactRefV1, header: Readonly<Record<string, unknown>> | null,
  entry: Readonly<{ layer: PromptStackLayerV1; entryId: string; memoryEnabled?: boolean }>): boolean {
  if (entry.memoryEnabled !== false || header?.kind !== 'memory_doc.v1') return false;
  assertPromptStackArtifactHeaderV1(ref, header, entry);
  return true;
}

/** Account → Profile → Project → Session is shared by coding and bound Voice. */
export async function resolvePromptStackSystemAppendBlocksV1(args: PromptStackSystemAppendInputV1): Promise<PromptStackSystemAppendResultV1> {
  const entries = selectPromptStackSystemAppendEntriesV1(args);
  const out: string[] = [];
  const sessionBlocks: string[] = [];
  const admittedEntries: PromptStackAdmittedEntryV1[] = [];
  const mayOmitUnavailable = ({ entry, layer }: typeof entries[number]) =>
    args.omitUnavailableOptionalProfileEntries && layer === 'profile' && !entry.required;
  if (entries.length === 0) return { blocks: [...(args.admittedProjectBlocks ?? [])], admittedEntries };
  args.signal?.throwIfAborted();
  let resolvedScope = args.scope;
  if (resolvedScope === undefined && args.readScope) {
    try { resolvedScope = await args.readScope(); }
    catch (error) {
      args.signal?.throwIfAborted();
      if (entries.every(mayOmitUnavailable)) return { blocks: [...(args.admittedProjectBlocks ?? [])], admittedEntries };
      if (!(error instanceof PromptStackPreparationError) || error.reason === 'unavailable') {
        throw new PromptStackPreparationError('unavailable', undefined, entries.map(({ entry, layer }) => ({
          entryId: entry.id, layer, scope: null, ref: { ...entry.ref },
          outcome: 'unavailable', reason: 'unavailable', revision: null,
        })));
      }
      if (error instanceof PromptStackPreparationError) throw error;
      throw new PromptStackPreparationError('unavailable');
    }
  }
  args.signal?.throwIfAborted();
  const scope = resolvedScope ? { ...resolvedScope } : null;
  const read = async <T>(ref: PromptArtifactRefV1, load: () => Promise<T>): Promise<T> => {
    args.signal?.throwIfAborted();
    try {
      const result = await load();
      args.signal?.throwIfAborted();
      return result;
    } catch (error) {
      args.signal?.throwIfAborted();
      if (error instanceof PromptStackPreparationError) throw error;
      const code = error instanceof Error && 'code' in error ? error.code : null;
      // Unobserved Account mode is unavailable admission, not a confirmed lock.
      // No unopened content enters the plan; requiredness governs omission below.
      const locked = code === 'artifact_encryption_material_unavailable' || code === 'artifact_account_mode_mismatch'
        || code === 'artifact_content_unavailable' || code === 'content_unavailable';
      throw new PromptStackPreparationError(locked ? 'locked' : 'unavailable', ref);
    }
  };
  const qualified = entries.map(({ entry, layer }) => ({ entry, layer,
    ref: { ...entry.ref, ...(entry.ref.serverId === undefined && scope ? { serverId: scope.serverId } : {}) },
    ...(entry.own ? { own: entry.own } : {}),
  }));
  const refKey = (ref: PromptArtifactRefV1) => JSON.stringify([ref.serverId ?? null, ref.artifactId]);
  const unique = [...new Map(qualified.map(({ ref }) => [refKey(ref), ref])).values()];
  const batched = <T, Ref extends PromptArtifactRefV1>(refs: readonly Ref[],
    readBatch: ((selected: readonly Ref[]) => Promise<readonly PromiseSettledResult<T>[]>) | undefined,
    readOne: ((ref: Ref) => Promise<T>) | undefined,
    keyOf: (ref: Ref) => string = refKey,
  ) => {
    const all = readBatch && refs.length > 0 ? Promise.resolve().then(() => readBatch(refs)) : null;
    return new Map(refs.map((ref, index) => [keyOf(ref), read(ref, async () => {
      if (all) {
        const values = await all;
        const result = values[index];
        if (values.length !== refs.length || !result) {
          throw Object.assign(new Error('artifact_read_invalid'), { code: 'artifact_read_invalid' });
        }
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      }
      if (!readOne) throw new PromptStackPreparationError('unavailable', ref);
      return readOne(ref);
    })] as const));
  };
  // Header admission precedes all body content reads when memory is disabled.
  // The optional batch ports retain independent per-address error translation,
  // duplicate sharing, and Account → Profile → Project → Session rendering order.
  const headerReads = args.memoryEnabled === false
    ? batched(unique, args.readArtifactHeaders, args.readArtifactHeader)
    : null;
  const headerPreparation = await Promise.allSettled(qualified.map(async ({ entry, layer, ref }) => {
    if (!headerReads) return { omitted: false as const, readBody: true as const };
    const header = await headerReads.get(refKey(ref))!;
    if (!header) return { omitted: false as const, readBody: false as const };
    return omittedByMemoryPolicy(ref, header.header, { layer, entryId: entry.id, memoryEnabled: false })
      ? { omitted: true as const, readBody: false as const }
      : { omitted: false as const, readBody: true as const };
  }));
  const bodyRefs = new Map<string, PromptStackArtifactReadRefV1>();
  const bodyKey = (ref: PromptStackArtifactReadRefV1) => JSON.stringify([ref.serverId ?? null, ref.artifactId, ref.own === true]);
  const bodyRef = ({ ref, own }: typeof qualified[number]): PromptStackArtifactReadRefV1 => own ? { ...ref, own } : ref;
  for (const [index, selected] of qualified.entries()) {
    const header = headerPreparation[index];
    if (header?.status === 'fulfilled' && header.value.readBody) {
      const ref = bodyRef(selected);
      bodyRefs.set(bodyKey(ref), ref);
    }
  }
  const bodyReads = batched([...bodyRefs.values()], args.readArtifacts, args.readArtifact, bodyKey);
  // Settle every selected content read before rendering/refusing, as before.
  const preparedReads = await Promise.allSettled(qualified.map(async (selected, index) => {
    const preparedHeader = headerPreparation[index]!;
    if (preparedHeader.status === 'rejected') throw preparedHeader.reason;
    if (preparedHeader.value.omitted) return { omitted: true as const };
    if (!preparedHeader.value.readBody) return { omitted: false as const, artifact: null };
    return { omitted: false as const, artifact: await bodyReads.get(bodyKey(bodyRef(selected)))! };
  }));
  for (const [index, { entry, layer }] of entries.entries()) {
    const ref = { ...entry.ref, ...(entry.ref.serverId === undefined && scope ? { serverId: scope.serverId } : {}) };
    const preparing = { entryId: entry.id, layer, scope, ref };
    let observedRevision: PromptLibraryStoredArtifact['revision'] | null = null;
    try {
      const prepared = preparedReads[index]!;
      if (prepared.status === 'rejected') throw prepared.reason;
      if (prepared.value.omitted) continue;
      const artifact = prepared.value.artifact;
      if (!artifact) {
        throw new PromptStackPreparationError('not_found', ref);
      }
      observedRevision = { ...artifact.revision };
      assertPromptStackArtifactHeaderV1(ref, artifact.header, { layer, entryId: entry.id });
      // Legacy skill attachments are inert. The skills owner admits their content
      // and delivers native files or an index; stack preparation never pastes it.
      if (ref.kind === 'bundle' && artifact.header?.bundleSchemaId === 'skills.skill_md_v1') continue;
      const bodyJson = parseJson(artifact.body);
      const fail = (reason: PromptStackPreparationReason): never => { throw new PromptStackPreparationError(reason, ref); };
      let text: string;
      let memoryDocument: string | null = null;
      let memory: PromptStackMemoryPreparationV1 | undefined;
      if (ref.kind === 'doc' && artifact.header?.kind === 'memory_doc.v1') {
        const header = MemoryDocArtifactHeaderV1StoredSchema.safeParse(artifact.header);
        if (!header.success) throw new PromptStackPreparationError('malformed', ref);
        memoryDocument = header.data.title;
        const parsed = MemoryDocBodyV1StoredSchema.safeParse(bodyJson);
        if (!parsed.success) throw new PromptStackPreparationError('malformed', ref);
        const rendered = renderMemoryDocV1({ body: parsed.data, nowMs: (args.nowMs ?? Date.now)(), maxChars: entry.maxChars });
        text = rendered.markdown;
        const { markdown: _markdown, ...selection } = rendered;
        memory = selection;
      } else if (ref.kind === 'doc') {
        if (artifact.header?.kind !== 'prompt_doc.v2') fail('wrong_kind');
        if (!createStoredReadSchema(PromptDocArtifactHeaderV1Schema).safeParse(artifact.header).success) fail('malformed');
        const parsed = createStoredReadSchema(PromptDocBodyV1Schema).safeParse(bodyJson);
        if (!parsed.success) throw new PromptStackPreparationError('malformed', ref);
        text = parsed.data.markdown;
      } else {
        const header = createStoredReadSchema(PromptBundleArtifactHeaderV1Schema).parse(artifact.header);
        const parsed = createStoredReadSchema(PromptBundleBodyV1Schema).safeParse(bodyJson);
        if (!parsed.success) throw new PromptStackPreparationError('malformed', ref);
        if (!validateStoredPromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: header.bundleSchemaId, body: parsed.data }).ok) fail('malformed');
        const skill = parsed.data.entries.find(candidate => candidate.path === 'SKILL.md' && candidate.contentKind === 'utf8');
        if (!skill) throw new PromptStackPreparationError('malformed', ref);
        try { text = new TextDecoder().decode(decodeBase64(skill.contentBase64, 'base64')); }
        catch { throw new PromptStackPreparationError('malformed', ref); }
      }
      const trimmed = text.trim();
      admittedEntries.push({ ...preparing, outcome: trimmed ? 'ready' : 'valid-empty', revision: observedRevision,
        ...(entry.own ? { own: entry.own } : {}),
        ...(memory ? { memory } : {}) });
      if (!trimmed) continue;
      const blocks = args.admittedProjectBlocks?.length && layer === 'session' ? sessionBlocks : out;
      blocks.push(memoryDocument !== null
        ? `Memory: ${JSON.stringify({ document: memoryDocument, layer, ref })}\n${trimmed}`
        : entry.maxChars !== undefined ? trimmed.slice(0, entry.maxChars) : trimmed);
    } catch (error) {
      args.signal?.throwIfAborted();
      if (!(error instanceof PromptStackPreparationError)) throw error;
      admittedEntries.push({ ...preparing, outcome: 'unavailable', reason: error.reason, revision: observedRevision });
      if (!entry.required && (error.reason === 'not_found' || mayOmitUnavailable({ entry, layer }))) continue;
      throw Object.assign(new PromptStackPreparationError(error.reason, error.ref, admittedEntries),
        error.cause === undefined ? {} : { cause: error.cause });
    }
  }
  return { blocks: args.admittedProjectBlocks?.length ? [...out, ...args.admittedProjectBlocks, ...sessionBlocks] : out, admittedEntries };
}
