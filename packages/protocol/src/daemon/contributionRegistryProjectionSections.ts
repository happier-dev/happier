import { z } from '../zodRuntimePolicy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
import type { DaemonContributionRegistryProjectionDescribeResponse } from './contributionRegistryProjection.js';

/**
 * A section index: literal JSON text plus references to content-addressed
 * bodies, which travel separately as section reads. Reassembly still requires
 * the complete describe schema.
 *
 * Reader web tabs outlive daemon updates, so the section envelopes
 * (manifest, index, page) are additive-open: unknown fields are dropped and
 * known discriminators stay closed. The parsed describe still owns admission.
 */
export const DaemonContributionRegistryProjectionSectionsResponseSchema = lazyZodSchema(() => z.object({
  protocolVersion: z.literal(1),
  sectioned: z.literal(true),
  /**
   * Distinct Machine-field values of this index, each once. Parts reference
   * them by position. Absent from older indexes, whose parts carry the text.
   */
  values: z.optional(z.array(z.string())),
  /** Distinct plugin ids of this index's parts, each once. Absent from older indexes. */
  plugins: z.optional(z.array(z.string())),
  parts: z.array(z.union([z.string(), z.object({
    digest: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
    values: z.union([z.array(z.string()), z.array(z.number().check(z.int(), z.minimum(0)))]),
    /**
     * UTF-8 bytes this body occupies when a section read includes it beside its
     * carrier. It lets a reader name only the peers one frame can carry; the
     * answering Machine still decides inclusion. Absent from older indexes.
     */
    peerBytes: z.optional(z.number().check(z.int(), z.minimum(1))),
    /**
     * The plugin whose adjacent entries this body groups, as a position in
     * `plugins`. A reader selecting
     * plugins fetches only their bodies. Absent from older indexes, whose
     * parts every reader then reads.
     */
    plugin: z.optional(z.number().check(z.int(), z.minimum(0))),
  })])),
}));
export type DaemonContributionRegistryProjectionSectionsResponse = z.infer<typeof DaemonContributionRegistryProjectionSectionsResponseSchema>;
export type DaemonContributionRegistryProjectionSection = Exclude<DaemonContributionRegistryProjectionSectionsResponse['parts'][number], string>;

// These facts always travel with the answering Machine, even when their current
// values happen to match another Machine. This is byte sharing, not admission.
// Targeted contribution graphs recurse: their occurrence/custody fields stay
// Machine-specific while their declared points and operation layouts share.
const MACHINE_FIELDS = new Set(['executionOrigin', 'availability', 'available',
  'authorization', 'occurrenceId', 'sourceCustody', 'projectionGeneration', 'generation', 'diagnostics',
  'contributionIntrospection', 'targetGeneration', 'desiredGeneration']);

/** SHA-256 over bytes. Hosts inject their native engine; noble is the portable default. */
export type DaemonProjectionSectionSha256 = (bytes: Uint8Array) => Uint8Array;
export type DaemonProjectionSectionSha256Async = (bytes: Uint8Array) => Promise<Uint8Array>;

/**
 * The section content address: lowercase hex SHA-256 of the body's JSON array
 * text encoded as UTF-8. Only the hashing engine varies by platform.
 */
export function computeDaemonProjectionSectionDigest(
  body: readonly string[],
  hash: DaemonProjectionSectionSha256 = sha256,
): string {
  return digestSectionText(JSON.stringify(body), hash);
}

export async function computeDaemonProjectionSectionDigestAsync(
  body: readonly string[],
  hash: DaemonProjectionSectionSha256Async,
): Promise<string> {
  return bytesToHex(await hash(utf8ToBytes(JSON.stringify(body))));
}

function digestSectionText(text: string, hash: DaemonProjectionSectionSha256): string {
  return bytesToHex(hash(utf8ToBytes(text)));
}

/** Exact UTF-8 byte length matching TextEncoder / utf8ToBytes without allocating a Uint8Array. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pluginKey(key: string, value: unknown): string {
  const row = record(value);
  const identity = record(row?.identity) ?? record(row?.contribution) ?? record(record(row?.event)?.identity);
  return typeof row?.pluginId === 'string' ? row.pluginId
    : typeof identity?.pluginId === 'string' ? identity.pluginId : key.split('/')[0]!;
}

function frameProjectionFields(
  response: Record<string, unknown>,
  hash: DaemonProjectionSectionSha256,
  /** Records the body and returns its included-peer byte length. */
  onBody: (digest: string, spans: readonly string[], text: string) => number,
  separateBindings: boolean,
): DaemonContributionRegistryProjectionSectionsResponse {
  const parts: DaemonContributionRegistryProjectionSectionsResponse['parts'] = [];
  // Machine values repeat per entry (one availability per plugin, shared by
  // its Actions): carry each distinct value once and reference it by position.
  const valueTable: string[] = [];
  const valuePositions = new Map<string, number>();
  const valueRef = (text: string) => {
    let position = valuePositions.get(text);
    if (position === undefined) {
      position = valueTable.length;
      valueTable.push(text);
      valuePositions.set(text, position);
    }
    return position;
  };
  const pluginTable: string[] = [];
  const pluginPositions = new Map<string, number>();
  const pluginRef = (pluginId: string) => {
    let position = pluginPositions.get(pluginId);
    if (position === undefined) {
      position = pluginTable.length;
      pluginTable.push(pluginId);
      pluginPositions.set(pluginId, position);
    }
    return position;
  };
  const literal = (text: string) => {
    const last = parts.length - 1;
    if (typeof parts[last] === 'string') parts[last] += text;
    else parts.push(text);
  };
  const section = (entries: readonly (readonly [string, unknown])[], array: boolean, pluginId: string) => {
    const body: string[] = [];
    const spanChunks: string[] = [];
    const values: number[] = [];
    const flushSpan = () => {
      body.push(spanChunks.length === 0 ? '' : spanChunks.length === 1 ? spanChunks[0]! : spanChunks.join(''));
      spanChunks.length = 0;
    };
    const write = (value: unknown): void => {
      if (value === null) {
        spanChunks.push('null');
        return;
      }
      const kind = typeof value;
      if (kind === 'string') {
        spanChunks.push(JSON.stringify(value));
        return;
      }
      if (kind === 'boolean') {
        spanChunks.push(value ? 'true' : 'false');
        return;
      }
      if (kind === 'number') {
        spanChunks.push(Number.isFinite(value as number) ? String(value) : 'null');
        return;
      }
      if (Array.isArray(value)) {
        spanChunks.push('[');
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) spanChunks.push(',');
          write(value[index] ?? null);
        }
        spanChunks.push(']');
        return;
      }
      if (kind !== 'object') {
        spanChunks.push(JSON.stringify(value) ?? 'null');
        return;
      }
      const object = value as Record<string, unknown>;
      spanChunks.push('{');
      let first = true;
      for (const key in object) {
        if (!Object.hasOwn(object, key)) continue;
        const child = object[key];
        if (child === undefined) continue;
        if (!first) spanChunks.push(',');
        first = false;
        spanChunks.push(`${JSON.stringify(key)}:`);
        if (MACHINE_FIELDS.has(key) || (separateBindings && (key === 'machineId'
          || (key === 'locator' && (object.kind === 'path' || object.kind === 'local'))))) {
          values.push(valueRef(JSON.stringify(child)));
          flushSpan();
        } else {
          write(child);
        }
      }
      spanChunks.push('}');
    };
    for (let index = 0; index < entries.length; index += 1) {
      const [key, value] = entries[index]!;
      if (index > 0) spanChunks.push(',');
      if (!array) spanChunks.push(`${JSON.stringify(key)}:`);
      write(value);
    }
    flushSpan();
    const text = JSON.stringify(body);
    const digest = digestSectionText(text, hash);
    parts.push({ digest, values, peerBytes: onBody(digest, body, text), plugin: pluginRef(pluginId) });
  };
  const groups = (value: unknown, array = false) => {
    const entries = array && Array.isArray(value) ? value.map((entry, index) => [String(index), entry] as const)
      : Object.entries(record(value) ?? {});
    literal(array ? '[' : '{');
    if (!array) {
      // Keyed maps (*ById) have no cross-plugin array order; grouping by pluginId
      // emits one section part per plugin instead of fragmenting interleaved
      // declarations across hundreds of micro-parts and multi-frame indexes.
      const byPlugin = new Map<string, (readonly [string, unknown])[]>();
      for (const [key, entry] of entries) {
        const plugin = pluginKey(key, entry);
        let pluginEntries = byPlugin.get(plugin);
        if (!pluginEntries) { pluginEntries = []; byPlugin.set(plugin, pluginEntries); }
        pluginEntries.push([key, entry]);
      }
      let first = true;
      for (const [plugin, pluginEntries] of byPlugin) {
        if (!first) literal(',');
        first = false;
        section(pluginEntries, false, plugin);
      }
      literal('}');
      return;
    }
    // Keep source order for ordered Composer/Event arrays. Adjacent
    // entries of one plugin form one section; no presentation ordering changes.
    let group: (readonly [string, unknown])[] = [];
    let previous: string | undefined;
    for (const [key, entry] of entries) {
      const plugin = pluginKey(key, entry);
      if (group.length && plugin !== previous) { section(group, true, previous!); literal(','); group = []; }
      group.push([key, entry]);
      previous = plugin;
    }
    if (group.length) section(group, true, previous!);
    literal(']');
  };
  const object = (value: Record<string, unknown>, visit: (key: string, child: unknown) => void) => {
    literal('{');
    let first = true;
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      if (!first) literal(',');
      first = false;
      literal(`${JSON.stringify(key)}:`);
      visit(key, child);
    }
    literal('}');
  };
  object(response, (key, value) => {
    if (key === 'projection') object(record(value)!, (field, child) => {
      if (field === 'familiesById') object(record(child)!, (_family, family) => object(record(family)!, (field, child) => {
        if (field === 'entriesById') groups(child);
        else literal(JSON.stringify(child));
      }));
      else if (field.endsWith('ById')) groups(child);
      else literal(JSON.stringify(child));
    });
    else if (key === 'composerSurfaceCatalog' || key === 'automationEligibleEvents') groups(value, true);
    else literal(JSON.stringify(value));
  });
  return { protocolVersion: 1, sectioned: true, ...(valueTable.length ? { values: valueTable } : {}),
    ...(pluginTable.length ? { plugins: pluginTable } : {}), parts };
}

// ORC's loaded first ACK was 3,148,652 encrypted bytes / 34.4 s. At that
// observed rate, 48 KiB JSON (~64 KiB encrypted) occupies <1 s of the ordered
// path, inside the requested 1–2 s heartbeat acceptance. This bounds a frame,
// never the declaration or operation: larger valid sections page to completion.
export const DAEMON_PROJECTION_SECTION_FRAME_BYTES = 48 * 1024;
/** The current immutable build cannot serve a previously advertised section. */
export const DAEMON_PROJECTION_SECTION_STALE_CODE = 'plugin_projection_section_stale';
export const DAEMON_PROJECTION_LIST_EXTENSIONS = 'listExtensions';
export const DAEMON_PROJECTION_SESSION_ACTIONS = 'sessionActions';
export const DAEMON_PROJECTION_SESSION_PLUGIN_UI = 'sessionPluginUi';
export const DAEMON_PROJECTION_SESSION_INBOX_RESOURCES = 'sessionInboxResources';
const sectionDigest = () => z.string().check(z.regex(/^[a-f0-9]{64}$/u));
const INCLUDED_BODIES_FIELD_BYTES = utf8ToBytes(',"bodies":[]').length;
export const DaemonProjectionDeferredSectionsResponseSchema = lazyZodSchema(() => z.object({
  protocolVersion: z.literal(1), deferredSections: z.literal(true), projectionDigest: sectionDigest(),
  /** Section index frames travel as their raw index text, not wrapped in a JSON array. */
  sectionFrameVersion: z.literal(2),
  sections: z.record(z.string(), sectionDigest()),
  /** Opt-in narrow sections. Older readers enumerate every entry in sections. */
  listExtensions: z.optional(sectionDigest()),
  sessionActions: z.optional(sectionDigest()),
  sessionPluginUi: z.optional(sectionDigest()),
  sessionInboxResources: z.optional(sectionDigest()),
  /** Values from the answering Machine, retrieved only for demanded sections. */
  bindingSections: z.optional(z.record(z.string(), sectionDigest())),
  /**
   * Plugins with a Session-facing contribution (Session, message or Composer
   * Action placement, Session surfaces, header/info/activity rows, Composer,
   * drag/drop and Browser families, and the Actions behind Browser controls).
   * A Session reads only these plugins' selectable
   * sections. Absent from older daemons: a Session then reads whole sections.
   */
  sessionPluginIds: z.optional(z.array(z.string())),
  /** Whole digest-addressed bodies for the caller's exact initial demand. */
  bodies: z.optional(z.array(z.object({ digest: sectionDigest(), body: z.readonly(z.array(z.string())) }))),
}));
export type DaemonProjectionDeferredSectionsResponse = z.infer<typeof DaemonProjectionDeferredSectionsResponseSchema>;
export const DaemonProjectionSectionBodyResponseSchema = lazyZodSchema(() => z.object({
  protocolVersion: z.literal(1), sectionBody: z.literal(true), digest: sectionDigest(),
  offset: z.number().check(z.int(), z.minimum(0)), chunk: z.string(),
  nextOffset: z.nullable(z.number().check(z.int(), z.minimum(1))),
  bodies: z.optional(z.array(z.object({ digest: sectionDigest(), body: z.array(z.string()) }))),
}));

/** Same immutable build and same section bodies as round-7 framing; no second registry/store. */
export function buildDeferredDaemonProjectionSections(
  response: DaemonContributionRegistryProjectionDescribeResponse,
  options: Readonly<{ sha256?: DaemonProjectionSectionSha256; bindingOverlay?: boolean }> = {},
) {
  const hash = options.sha256 ?? sha256;
  const bodies = new Map<string, Readonly<{
    spans: readonly string[]; frame: boolean; text: string; peerByteLength: number;
  }>>();
  const addBody = (digest: string, spans: readonly string[], text: string, frame: boolean) => {
    // Replace the empty [] in the peer envelope with this body's prepared
    // encoding. Rejected peer candidates never need serialization per page.
    const peerByteLength = utf8ByteLength(JSON.stringify({ digest, body: [] })) - 2 + utf8ByteLength(text);
    bodies.set(digest, { spans, frame, text, peerByteLength });
    return peerByteLength;
  };
  const sections: Record<string, string> = {};
  const bindingSections: Record<string, string> = {};
  const indexes = new Map<string, DaemonContributionRegistryProjectionSectionsResponse>();
  const add = (id: string, fields: Record<string, unknown>) => {
    const { values, parts, ...layout } = frameProjectionFields(fields, hash,
      (digest, spans, text) => addBody(digest, spans, text, false), options.bindingOverlay === true);
    let indexParts = parts;
    if (options.bindingOverlay && values) {
      const refs = parts.flatMap(part => typeof part === 'string' ? [] : [part.values]);
      const overlay = [JSON.stringify({ values, refs })];
      const text = JSON.stringify(overlay);
      const digest = digestSectionText(text, hash);
      addBody(digest, overlay, text, false);
      // The binding table's interning pattern is Machine-specific too.
      indexParts = parts.map(part => typeof part === 'string' ? part : { ...part, values: [] });
      bindingSections[id] = digest;
    }
    // Preserve the original key order for legacy readers and their held digests.
    const { protocolVersion, sectioned, ...rest } = layout;
    const index = { protocolVersion, sectioned, ...(!options.bindingOverlay && values ? { values } : {}), ...rest, parts: indexParts };
    indexes.set(id, index);
    const body = [JSON.stringify(index)];
    const text = JSON.stringify(body);
    const digest = digestSectionText(text, hash);
    addBody(digest, body, text, true);
    sections[id] = digest;
  };
  const { projection, ...siblings } = response;
  add('base', { protocolVersion: response.protocolVersion, projectionDigest: response.projectionDigest,
    projection: { v: projection.v, generation: projection.generation, diagnostics: projection.diagnostics } });
  for (const [field, value] of Object.entries(projection)) {
    if (field === 'v' || field === 'generation' || field === 'diagnostics') continue;
    if (field === 'familiesById') {
      for (const [family, value] of Object.entries(projection.familiesById)) {
        add(`familiesById.${family}`, { projection: { familiesById: { [family]: value } } });
      }
    } else add(field, { projection: { [field]: value } });
  }
  for (const [field, value] of Object.entries(siblings)) {
    if (field !== 'protocolVersion' && field !== 'projectionDigest') add(field, { [field]: value });
  }
  // Narrow Search: the search providers plus exactly the Actions they reference.
  const entriesById = Object.fromEntries(Object.entries(projection.familiesById.pluginUi?.entriesById ?? {})
    .filter(([, entry]) => entry.contributionKind === 'searchProvider'));
  // Select bodies by the providers' exact qualified Action references. Do
  // not hydrate or scan the Action/UI inventories in the consuming client.
  const actionsById: typeof projection.actionsById = {};
  for (const entry of Object.values(entriesById)) {
    // The closed search-provider arm already admitted this qualified reference.
    const { action } = entry as Extract<typeof entry, { contributionKind: 'searchProvider' }>;
    const key = buildQualifiedPluginContributionKey(action);
    if (projection.actionsById[key]) actionsById[key] = projection.actionsById[key]!;
  }
  add('searchProviders', { projection: { actionsById,
    familiesById: { pluginUi: { family: 'pluginUi', entriesById } } } });
  const listExtensions = Object.fromEntries(Object.entries(projection.familiesById.pluginUi?.entriesById ?? {})
    .filter(([, entry]) => entry.contributionKind === 'listExtension'));
  add(DAEMON_PROJECTION_LIST_EXTENSIONS, { projection: { familiesById: {
    pluginUi: { family: 'pluginUi', entriesById: listExtensions },
  } } });
  const sessionPluginIdSet = new Set(sessionFacingPluginIds(response));
  const pluginUiEntries = projection.familiesById.pluginUi?.entriesById ?? {};
  const viewerDestinationKeys = collectOpenableContentViewerDestinationKeys(pluginUiEntries);
  const preliminarySessionPluginUiEntries = Object.fromEntries(Object.entries(pluginUiEntries)
    .filter(([key, entry]) => isSessionOpenPluginUiEntry(key, entry, sessionPluginIdSet, viewerDestinationKeys)));
  const sessionActions = collectSessionOpenActions(response, preliminarySessionPluginUiEntries);
  for (const [key, action] of Object.entries(sessionActions)) {
    sessionPluginIdSet.add(pluginKey(key, action));
  }
  const sessionPluginIds = [...sessionPluginIdSet].sort();
  const sessionPluginUiEntries = Object.fromEntries(Object.entries(pluginUiEntries)
    .filter(([key, entry]) => isSessionOpenPluginUiEntry(key, entry, sessionPluginIdSet, viewerDestinationKeys)));
  add(DAEMON_PROJECTION_SESSION_PLUGIN_UI, { projection: { familiesById: {
    pluginUi: { family: 'pluginUi', entriesById: sessionPluginUiEntries },
  } } });
  add(DAEMON_PROJECTION_SESSION_ACTIONS, { projection: { actionsById: sessionActions } });
  const sessionInboxResources = Object.fromEntries(Object.entries(projection.resourcesById ?? {})
    .filter(([, entry]) => record(entry)?.sessionInbox !== undefined));
  add(DAEMON_PROJECTION_SESSION_INBOX_RESOURCES, { projection: { resourcesById: sessionInboxResources } });
  const {
    [DAEMON_PROJECTION_LIST_EXTENSIONS]: listExtensionsDigest,
    [DAEMON_PROJECTION_SESSION_ACTIONS]: sessionActionsDigest,
    [DAEMON_PROJECTION_SESSION_PLUGIN_UI]: sessionPluginUiDigest,
    [DAEMON_PROJECTION_SESSION_INBOX_RESOURCES]: sessionInboxResourcesDigest,
    ...catalogSections
  } = sections;
  const manifest: DaemonProjectionDeferredSectionsResponse = {
    protocolVersion: 1, deferredSections: true, projectionDigest: response.projectionDigest!, sectionFrameVersion: 2, sections: catalogSections,
    listExtensions: listExtensionsDigest,
    sessionActions: sessionActionsDigest,
    sessionPluginUi: sessionPluginUiDigest,
    sessionInboxResources: sessionInboxResourcesDigest,
    sessionPluginIds,
    ...(Object.keys(bindingSections).length ? { bindingSections } : {}),
  };
  const manifestBytes = utf8ByteLength(JSON.stringify(manifest));
  const packBodies = (digests: Iterable<string>, baseBytes: number, excluded?: string) => {
    const included: NonNullable<DaemonProjectionDeferredSectionsResponse['bodies']> = [];
    let bytes = 0;
    const seen = new Set<string>();
    for (const digest of digests) {
      if (digest === excluded || seen.has(digest)) continue;
      seen.add(digest);
      const body = bodies.get(digest);
      if (!body) continue;
      const nextBytes = bytes + body.peerByteLength + (included.length ? 1 : 0);
      if (baseBytes + INCLUDED_BODIES_FIELD_BYTES + nextBytes > DAEMON_PROJECTION_SECTION_FRAME_BYTES) continue;
      included.push({ digest, body: body.spans });
      bytes = nextBytes;
    }
    return { included, bytes: included.length ? INCLUDED_BODIES_FIELD_BYTES + bytes : 0 };
  };
  return { manifest, describe(requested?: readonly string[]): DaemonProjectionDeferredSectionsResponse {
    if (requested === undefined || manifestBytes + INCLUDED_BODIES_FIELD_BYTES >= DAEMON_PROJECTION_SECTION_FRAME_BYTES) return manifest;
    const demand = groupDaemonProjectionSectionDemand(demandedDaemonProjectionSections(manifest, requested));
    const digests: string[] = [];
    // Put demanded indexes and bindings first so any remaining pages can
    // hydrate directly from their addresses.
    for (const section of demand.keys()) {
      digests.push(sections[section]!);
      const binding = bindingSections[section];
      if (binding) digests.push(binding);
    }
    for (const [section, plugins] of demand) {
      const index = indexes.get(section)!;
      for (const part of index.parts) {
        if (typeof part !== 'string' && isDaemonProjectionSectionPartDemanded(index, part, plugins)) digests.push(part.digest);
      }
    }
    const { included } = packBodies(digests, manifestBytes);
    return included.length ? { ...manifest, bodies: included } : manifest;
  }, read(digest: string, offset: number, includeDigests: readonly string[] = []) {
    const body = bodies.get(digest);
    if (!body) return null;
    // An index frame travels as its raw index text; its digest still covers the one-span array.
    const text = body.frame ? body.spans[0]! : body.text;
    if (offset < 0 || offset >= text.length) return null;
    const reply = (end: number) => ({ protocolVersion: 1 as const, sectionBody: true as const, digest, offset,
      chunk: text.slice(offset, end), nextOffset: end < text.length ? end : null });
    // Keep a carrier whole whenever it fits. Reserve only forward progress
    // for a multi-page carrier so it cannot crowd every whole peer out.
    const fullReplyBytes = text.length - offset <= DAEMON_PROJECTION_SECTION_FRAME_BYTES
      ? utf8ByteLength(JSON.stringify(reply(text.length)))
      : DAEMON_PROJECTION_SECTION_FRAME_BYTES + 1;
    const carrierEnd = fullReplyBytes <= DAEMON_PROJECTION_SECTION_FRAME_BYTES
      ? text.length : offset + 1;
    // Whole peers take space before a multi-page carrier fills the frame.
    const carrierBaseBytes = carrierEnd === text.length
      ? fullReplyBytes
      : utf8ByteLength(JSON.stringify(reply(carrierEnd)));
    const { included, bytes: includedBodiesBytes } = packBodies(
      includeDigests, carrierBaseBytes, digest);
    const framedReply = (end: number) => included.length ? { ...reply(end), bodies: included } : reply(end);
    // Fast path: when the whole remaining carrier already fits alongside packed peers,
    // skip the 16-iteration binary search completely.
    if (carrierEnd === text.length && fullReplyBytes + includedBodiesBytes <= DAEMON_PROJECTION_SECTION_FRAME_BYTES) {
      return framedReply(text.length);
    }
    let low = offset + 1;
    let high = Math.min(text.length, offset + DAEMON_PROJECTION_SECTION_FRAME_BYTES);
    if (utf8ByteLength(JSON.stringify(reply(high))) + includedBodiesBytes <= DAEMON_PROJECTION_SECTION_FRAME_BYTES) {
      return framedReply(high);
    }
    high -= 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (utf8ByteLength(JSON.stringify(reply(mid))) + includedBodiesBytes <= DAEMON_PROJECTION_SECTION_FRAME_BYTES) low = mid + 1;
      else high = mid - 1;
    }
    return framedReply(high);
  } };
}

/** Sections a reader may read for selected plugins only: `${section}#${pluginId}`. */
export const DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS = ['agentsById', 'actionsById', 'resourcesById', 'familiesById.pluginUi', 'familiesById.machineProvisioners'] as const;
/** Plugin token resolved against the manifest's `sessionPluginIds`. Never a plugin id (they start with a letter). */
export const DAEMON_PROJECTION_SESSION_PLUGINS = '@session';
export function daemonProjectionPluginSectionId(section: (typeof DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS)[number], pluginId: string): string {
  return `${section}#${pluginId}`;
}
function parsePluginSectionId(id: string): Readonly<{ section: string; pluginId: string | null }> {
  const at = id.indexOf('#');
  return at < 0 ? { section: id, pluginId: null } : { section: id.slice(0, at), pluginId: id.slice(at + 1) };
}

// Input types and workItems are not Session-facing by themselves: an open picker or board reads its own catalogue.
const SESSION_FAMILIES = ['composerControls', 'composerRegions', 'composerAttachments',
  'dropTargets', 'dragSources'] as const;
const SESSION_UI_KINDS = new Set(['sessionHeaderAction', 'sessionInfoSection', 'transcriptActivity']);

function isSessionOpenAction(
  action: DaemonContributionRegistryProjectionDescribeResponse['projection']['actionsById'][string],
): boolean {
  if (action.slash !== undefined) return true;
  if (!action.surfaces.includes('ui')) return false;
  const bindings = action.placementBindings ?? [];
  // An explicit empty placementBindings list declares mounted-UI-only reachability
  // (PluginActionPlacementBindingsV2Schema), not an eagerly presented Session Action.
  if (bindings.length === 0) return false;
  return action.scopes.some(scope => scope === 'session' || scope === 'message')
    || bindings.some(binding => binding.startsWith('composer.') || binding.startsWith('message.'));
}
const SESSION_OPEN_UI_KINDS = new Set(['sessionHeaderAction', 'sessionInfoSection', 'transcriptActivity', 'openableContentViewer']);
const SESSION_OPEN_SURFACE_TARGET_KINDS = new Set(['session', 'browser', 'services']);

function readDestinationKey(value: unknown): string | null {
  const destination = record(value);
  return typeof destination?.pluginId === 'string' && typeof destination?.localId === 'string'
    ? `${destination.pluginId}\0${destination.localId}` : null;
}

function collectOpenableContentViewerDestinationKeys(entries: Readonly<Record<string, unknown>>): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const entry of Object.values(entries)) {
    const row = record(entry);
    if (row?.contributionKind !== 'openableContentViewer') continue;
    const key = readDestinationKey(row.destination);
    if (key) keys.add(key);
  }
  return keys;
}

function isSessionOpenPluginUiEntry(
  key: string,
  entry: unknown,
  sessionPluginIds: ReadonlySet<string>,
  viewerDestinationKeys: ReadonlySet<string>,
): boolean {
  const row = record(entry);
  const kind = String(row?.contributionKind ?? '');
  if (SESSION_OPEN_UI_KINDS.has(kind)) return true;
  if (kind === 'translations') return sessionPluginIds.has(pluginKey(key, entry));
  if (kind === 'surfacePlacement') {
    const binding = record(row?.binding);
    if (SESSION_OPEN_SURFACE_TARGET_KINDS.has(String(binding?.targetKind ?? ''))) return true;
    const destinationKey = readDestinationKey(binding?.destination);
    return destinationKey !== null && viewerDestinationKeys.has(destinationKey);
  }
  return false;
}

function collectReferencedActionKeys(
  value: unknown,
  actionsById: Readonly<Record<string, unknown>>,
  out: Set<string>,
  defaultPluginId?: string,
  seen: Set<unknown> = new Set(),
): void {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedActionKeys(item, actionsById, out, defaultPluginId, seen);
    return;
  }
  const obj = value as Record<string, unknown>;
  const pluginId = typeof obj.pluginId === 'string' && obj.pluginId.length > 0 ? obj.pluginId : defaultPluginId;
  if (typeof obj.pluginId === 'string' && typeof obj.localId === 'string') {
    const key = buildQualifiedPluginContributionKey({ pluginId: obj.pluginId, localId: obj.localId });
    if (Object.hasOwn(actionsById, key)) out.add(key);
  }
  if (typeof obj.qualifiedActionId === 'string' && Object.hasOwn(actionsById, obj.qualifiedActionId)) {
    out.add(obj.qualifiedActionId);
  }
  if (typeof obj.action === 'string' && pluginId) {
    const key = buildQualifiedPluginContributionKey({ pluginId, localId: obj.action });
    if (Object.hasOwn(actionsById, key)) out.add(key);
  }
  if (typeof obj.actionId === 'string') {
    if (Object.hasOwn(actionsById, obj.actionId)) out.add(obj.actionId);
    else if (pluginId) {
      const key = buildQualifiedPluginContributionKey({ pluginId, localId: obj.actionId });
      if (Object.hasOwn(actionsById, key)) out.add(key);
    }
  }
  for (const child of Object.values(obj)) {
    if (child && typeof child === 'object') collectReferencedActionKeys(child, actionsById, out, pluginId, seen);
  }
}

function collectSessionOpenActions(
  response: DaemonContributionRegistryProjectionDescribeResponse,
  sessionPluginUiEntries: Readonly<Record<string, unknown>>,
): DaemonContributionRegistryProjectionDescribeResponse['projection']['actionsById'] {
  const allActions = response.projection.actionsById;
  const keys = new Set<string>();
  for (const [key, action] of Object.entries(allActions)) {
    if (isSessionOpenAction(action)) {
      keys.add(key);
    }
  }
  for (const [key, entry] of Object.entries(sessionPluginUiEntries)) {
    collectReferencedActionKeys(entry, allActions, keys, pluginKey(key, entry));
  }
  for (const [key, entry] of Object.entries(response.projection.familiesById.pluginBrowser?.entriesById ?? {})) {
    collectReferencedActionKeys(entry, allActions, keys, pluginKey(key, entry));
  }
  for (const family of SESSION_FAMILIES) {
    for (const [key, entry] of Object.entries(record(record(record(response.projection.familiesById)?.[family])?.entriesById) ?? {})) {
      collectReferencedActionKeys(entry, allActions, keys, pluginKey(key, entry));
    }
  }
  for (const [index, entry] of (response.composerSurfaceCatalog ?? []).entries()) {
    collectReferencedActionKeys(entry, allActions, keys, pluginKey(String(index), entry));
  }
  const selected: DaemonContributionRegistryProjectionDescribeResponse['projection']['actionsById'] = {};
  for (const key of keys) {
    if (Object.hasOwn(allActions, key)) selected[key] = allActions[key]!;
  }
  return selected;
}

/** The one producer rule for which plugins a Session presents. */
function sessionFacingPluginIds(response: DaemonContributionRegistryProjectionDescribeResponse): string[] {
  const plugins = new Set<string>();
  for (const [key, action] of Object.entries(response.projection.actionsById)) {
    if (isSessionOpenAction(action)) {
      plugins.add(pluginKey(key, action));
    }
  }
  for (const [key, entry] of Object.entries(response.projection.familiesById.pluginUi?.entriesById ?? {})) {
    const row = record(entry);
    const binding = record(row?.binding);
    if (SESSION_UI_KINDS.has(String(row?.contributionKind))
      || SESSION_OPEN_UI_KINDS.has(String(row?.contributionKind))
      || (row?.contributionKind === 'surfacePlacement' && SESSION_OPEN_SURFACE_TARGET_KINDS.has(String(binding?.targetKind ?? '')))) {
      plugins.add(pluginKey(key, entry));
    }
  }
  for (const family of SESSION_FAMILIES) {
    for (const [key, entry] of Object.entries(record(record(record(response.projection.familiesById)?.[family])?.entriesById) ?? {})) {
      plugins.add(pluginKey(key, entry));
    }
  }
  for (const [key, entry] of Object.entries(response.projection.familiesById.pluginBrowser?.entriesById ?? {})) {
    plugins.add(pluginKey(key, entry));
    if (entry.contributionKind === 'browserAction' && typeof entry.qualifiedActionId === 'string') {
      const action = response.projection.actionsById[entry.qualifiedActionId];
      if (action) plugins.add(action.pluginId);
    }
  }
  for (const [index, entry] of (response.composerSurfaceCatalog ?? []).entries()) plugins.add(pluginKey(String(index), entry));
  return [...plugins].sort();
}

export function readDaemonProjectionSectionIndexDigest(
  manifest: DaemonProjectionDeferredSectionsResponse,
  section: string,
): string | undefined {
  if (section === DAEMON_PROJECTION_LIST_EXTENSIONS) return manifest.listExtensions;
  if (section === DAEMON_PROJECTION_SESSION_ACTIONS) return manifest.sessionActions;
  if (section === DAEMON_PROJECTION_SESSION_PLUGIN_UI) return manifest.sessionPluginUi;
  if (section === DAEMON_PROJECTION_SESSION_INBOX_RESOURCES) return manifest.sessionInboxResources;
  return Object.hasOwn(manifest.sections, section) ? manifest.sections[section] : undefined;
}

/** Demand is explicit; absent declarations are never advertised as complete. */
export function demandedDaemonProjectionSections(manifest: DaemonProjectionDeferredSectionsResponse, sections?: readonly string[]): readonly string[] {
  const requested = sections === undefined ? Object.keys(manifest.sections).filter(id => id !== 'searchProviders') : sections;
  const expandSessionToken = (section: string) =>
    manifest.sessionPluginIds ? manifest.sessionPluginIds.map(plugin => `${section}#${plugin}`) : [section];
  // A Session token or opt-in narrow section falls back to whole/plugin-sliced sections on older manifests.
  const demand = requested.flatMap(id => {
    if (id === DAEMON_PROJECTION_LIST_EXTENSIONS && manifest.listExtensions === undefined) return ['familiesById.pluginUi'];
    if (id === DAEMON_PROJECTION_SESSION_ACTIONS || id === DAEMON_PROJECTION_SESSION_PLUGIN_UI) {
      // The producer lists the owners of the Session contributions. An explicitly
      // empty list needs no Action or UI body, including on narrow-section manifests.
      if (manifest.sessionPluginIds?.length === 0) return [];
      if (readDaemonProjectionSectionIndexDigest(manifest, id) === undefined) {
        return expandSessionToken(id === DAEMON_PROJECTION_SESSION_ACTIONS ? 'actionsById' : 'familiesById.pluginUi');
      }
    }
    if (id === DAEMON_PROJECTION_SESSION_INBOX_RESOURCES && manifest.sessionInboxResources === undefined) return ['resourcesById'];
    const { section, pluginId } = parsePluginSectionId(id);
    if (pluginId !== DAEMON_PROJECTION_SESSION_PLUGINS) return [id];
    return expandSessionToken(section);
  });
  const whole = new Set(demand.filter(id => parsePluginSectionId(id).pluginId === null
    && readDaemonProjectionSectionIndexDigest(manifest, id) !== undefined));
  // Overlapping narrow fragments assemble first so a combined demand keeps
  // the complete Action/UI catalogues, regardless of the caller's order.
  return [...new Set(['base', 'installedPackagesById',
    ...(demand.includes('searchProviders') ? ['searchProviders'] : []), ...demand])].filter(id => {
    const { section, pluginId } = parsePluginSectionId(id);
    return readDaemonProjectionSectionIndexDigest(manifest, section) !== undefined && (pluginId === null || !whole.has(section))
      && (id !== DAEMON_PROJECTION_LIST_EXTENSIONS || !whole.has('familiesById.pluginUi'))
      && (id !== DAEMON_PROJECTION_SESSION_ACTIONS || !whole.has('actionsById'))
      && (id !== DAEMON_PROJECTION_SESSION_PLUGIN_UI || !whole.has('familiesById.pluginUi'))
      && (id !== DAEMON_PROJECTION_SESSION_INBOX_RESOURCES || !whole.has('resourcesById'));
  });
}

/** Complete catalogues cover narrow Search and every plugin slice; a slice never claims the whole section. */
export function daemonProjectionSectionsCover(
  manifest: DaemonProjectionDeferredSectionsResponse,
  loaded: readonly string[],
  requested?: readonly string[],
): boolean {
  return demandedDaemonProjectionSections(manifest, requested).every(id => loaded.includes(id)
    || (parsePluginSectionId(id).pluginId !== null && loaded.includes(parsePluginSectionId(id).section))
    || (id === DAEMON_PROJECTION_LIST_EXTENSIONS && loaded.includes('familiesById.pluginUi'))
    || (id === DAEMON_PROJECTION_SESSION_ACTIONS && (loaded.includes('actionsById')
      || (Array.isArray(manifest.sessionPluginIds) && manifest.sessionPluginIds.length > 0
        && manifest.sessionPluginIds.every(plugin => loaded.includes(`actionsById#${plugin}`)))))
    || (id === DAEMON_PROJECTION_SESSION_PLUGIN_UI && (loaded.includes('familiesById.pluginUi')
      || (Array.isArray(manifest.sessionPluginIds) && manifest.sessionPluginIds.length > 0
        && manifest.sessionPluginIds.every(plugin => loaded.includes(`familiesById.pluginUi#${plugin}`)))))
    || (id === DAEMON_PROJECTION_SESSION_INBOX_RESOURCES && loaded.includes('resourcesById'))
    || (id === 'searchProviders' && loaded.includes('actionsById') && loaded.includes('familiesById.pluginUi')));
}

/**
 * Which plugins a loaded answer holds for one selectable section: `'all'`,
 * the loaded plugin slices, or null when the section was not read. A plugin
 * outside a slice set is not loaded, never absent.
 */
export function readDaemonProjectionSectionPlugins(loaded: readonly string[], section: string): 'all' | ReadonlySet<string> | null {
  if (loaded.includes(section)) return 'all';
  const plugins = loaded.flatMap(id => {
    const parsed = parsePluginSectionId(id);
    return parsed.section === section && parsed.pluginId !== null ? [parsed.pluginId] : [];
  });
  return plugins.length ? new Set(plugins) : null;
}

/** The plugin whose bodies an index part groups; undefined for an older untagged part. */
export function readDaemonProjectionSectionPartPlugin(
  index: DaemonContributionRegistryProjectionSectionsResponse,
  part: DaemonContributionRegistryProjectionSection,
): string | undefined {
  return part.plugin === undefined ? undefined : index.plugins?.[part.plugin];
}

/** The section a (possibly plugin-sliced) demand id reads, and the plugin it selects. */
export function readDaemonProjectionSectionDemand(id: string): Readonly<{ section: string; pluginId: string | null }> {
  return parsePluginSectionId(id);
}

/** Whole sections and selected plugin slices share one demand classification. */
export function groupDaemonProjectionSectionDemand(ids: readonly string[]): ReadonlyMap<string, ReadonlySet<string> | null> {
  const bySection = new Map<string, Set<string> | null>();
  for (const id of ids) {
    const { section, pluginId } = parsePluginSectionId(id);
    if (pluginId === null) bySection.set(section, null);
    else {
      const plugins = bySection.get(section);
      if (plugins) plugins.add(pluginId);
      else if (plugins === undefined) bySection.set(section, new Set([pluginId]));
    }
  }
  return bySection;
}

export function isDaemonProjectionSectionPartDemanded(
  index: DaemonContributionRegistryProjectionSectionsResponse,
  part: DaemonContributionRegistryProjectionSection,
  plugins?: ReadonlySet<string> | null,
): boolean {
  if (!plugins || part.plugin === undefined) return true;
  const plugin = readDaemonProjectionSectionPartPlugin(index, part);
  return plugin !== undefined && plugins.has(plugin);
}

const DaemonProjectionSectionBindingsSchema = lazyZodSchema(() => z.strictObject({
  values: z.array(z.string()),
  refs: z.array(z.array(z.number().check(z.int(), z.minimum(0)))),
}));

/** Reattach a demanded section's separately verified binding table before admission. */
export function applyDaemonProjectionSectionBindings(
  index: DaemonContributionRegistryProjectionSectionsResponse,
  binding: readonly string[],
): DaemonContributionRegistryProjectionSectionsResponse | null {
  if (binding.length !== 1 || index.values !== undefined) return null;
  let raw: unknown;
  try { raw = JSON.parse(binding[0]!); } catch { return null; }
  const parsed = DaemonProjectionSectionBindingsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { refs, values } = parsed.data;
  const parts: DaemonContributionRegistryProjectionSectionsResponse['parts'] = [];
  let position = 0;
  for (const part of index.parts) {
    if (typeof part === 'string') parts.push(part);
    else {
      const partRefs = refs[position++];
      if (part.values.length || !partRefs || partRefs.some(ref => ref >= values.length)) return null;
      parts.push({ ...part, values: partRefs });
    }
  }
  return position === refs.length ? { ...index, parts, values } : null;
}

/**
 * Bodies come only from the caller's digest-verified holdings. No property
 * writes or evaluation: the canonical describe parser admits the result.
 */
export function reassembleDaemonProjectionSections(
  response: DaemonContributionRegistryProjectionSectionsResponse,
  held: ReadonlyMap<string, readonly string[]>,
  /** Assemble only these plugins' bodies; untagged (older) parts always assemble. */
  pluginIds?: ReadonlySet<string>,
): Readonly<{ response: unknown }> | null {
  const text: string[] = [];
  // Adjacent plugin bodies are separated by exactly one "," literal. A
  // selected run re-joins its kept bodies so dropped plugins leave no gap.
  let run: string[] | null = null;
  const flush = () => { if (run) { text.push(run.join(',')); run = null; } };
  const parts = response.parts;
  for (let at = 0; at < parts.length; at += 1) {
    const part = parts[at]!;
    if (typeof part === 'string') {
      const next = parts[at + 1];
      if (part === ',' && run && next !== undefined && typeof next !== 'string') continue;
      flush();
      text.push(part);
      continue;
    }
    run ??= [];
    if (!isDaemonProjectionSectionPartDemanded(response, part, pluginIds)) continue;
    const body = held.get(part.digest);
    if (!body || body.length !== part.values.length + 1) return null;
    const assembled: string[] = [];
    for (let index = 0; index < body.length; index += 1) {
      assembled.push(body[index]!);
      if (index === part.values.length) break;
      const value = part.values[index]!;
      const resolved = typeof value === 'number' ? response.values?.[value] : value;
      if (resolved === undefined) return null;
      assembled.push(resolved);
    }
    run.push(assembled.join(''));
  }
  flush();
  try { return { response: JSON.parse(text.join('')) }; } catch { return null; }
}
