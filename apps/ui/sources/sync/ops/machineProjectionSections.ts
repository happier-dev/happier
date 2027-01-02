import { DaemonContributionRegistryProjectionSectionsResponseSchema, reassembleDaemonProjectionSections,
    applyDaemonProjectionSectionBindings,
    DaemonProjectionSectionBodyResponseSchema, computeDaemonProjectionSectionDigestAsync, demandedDaemonProjectionSections, readDaemonProjectionSectionIndexDigest,
    DAEMON_PROJECTION_LIST_EXTENSIONS, DAEMON_PROJECTION_SESSION_ACTIONS, DAEMON_PROJECTION_SESSION_PLUGIN_UI, DAEMON_PROJECTION_SESSION_INBOX_RESOURCES,
    DAEMON_PROJECTION_SECTION_STALE_CODE, DAEMON_PROJECTION_SECTION_FRAME_BYTES,
    groupDaemonProjectionSectionDemand, isDaemonProjectionSectionPartDemanded,
    type DaemonProjectionDeferredSectionsResponse, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { digest as platformDigest } from '@/platform/digest';
import { parseDaemonContributionRegistryProjectionDescribeResponse } from '@/sync/api/daemon/daemonContributionRegistryProjectionProtocol';
import { yieldToEventLoop } from '@/sync/encryption/cryptoBatchYield';
import { RpcError } from '@/sync/runtime/rpcErrors';
import type { DaemonProjectionHydrationRejection } from './machineContributionRegistryProjection';
import type { DaemonProjectionSectionStore } from './machineProjectionSectionStore';

export type DeferredDaemonProjection = Readonly<{
    manifest: DaemonProjectionDeferredSectionsResponse;
    loadedSections: readonly string[];
}>;
export class InvalidDaemonProjectionSection extends Error {
    constructor(readonly reason: DaemonProjectionHydrationRejection, readonly issuePaths?: readonly string[]) {
        super(reason);
    }
}

/** Account/locale-qualified bytes only; each Machine still admits its own manifest. */
export type DaemonProjectionSectionCache = Readonly<{
    bodies: Map<string, readonly string[]>;
    pendingReads: Map<string, Promise<readonly string[] | undefined>>;
    retainVerifiedOnAbort?(projectionDigest: string, bodies: ReadonlyMap<string, readonly string[]>): void;
}>;

/**
 * Let a browser service input and paint between complete projection work units. This is a turn, not
 * an idle period: people wait on this answer, and a page that keeps drawing may not become idle.
 */
export function yieldBetweenDaemonProjectionWork(): Promise<void> | undefined {
    return typeof document === 'undefined' ? undefined : yieldToEventLoop();
}

/**
 * A section digest's bytes inside the request's `includeDigests` array: a JSON string of 64
 * lowercase hex characters. The protocol fixes that width (the request schema rejects any other
 * digest), so each admitted peer costs the same bytes and is never serialized to be sized.
 */
const DIGEST_JSON_BYTES = 2 + 64;

/**
 * Wire sizing constants derived from `contributionRegistryProjectionSections.ts`:
 * - A peer entry `{"digest":"<64 hex>","body":<spans>}` adds 85 wrapper bytes to the raw spans JSON.
 * - A carrier reply `{"protocolVersion":1,"sectionBody":true,"digest":"<64 hex>","offset":0,"chunk":"...","nextOffset":null}`
 *   plus `,"bodies":[]` adds ~160 envelope bytes, and serializing the raw spans JSON inside the
 *   `chunk` string escapes every `"` and `\` (~25% expansion on structured plugin declarations).
 * - Multi-page carriers reserve only `offset + 1` on page 1 (~176 bytes), leaving the rest of the
 *   48 KiB frame for whole peers.
 */
const PEER_ENVELOPE_BYTES = 85;
const CARRIER_REPLY_ENVELOPE_BYTES = 160;
const CARRIER_MULTIPAGE_BASE_BYTES = 176;
const CARRIER_ESCAPE_NUMERATOR = 5;
const CARRIER_ESCAPE_DENOMINATOR = 4;
/** A 4.3 MB plugin page then waits for 13 replies in a row instead of 89, with at most 384 KiB in flight. */
const PARALLEL_BODY_STRETCHES = 8;

/**
 * Packs omitted peer digests into one section-read request within the frame
 * budget: the longest candidate prefix whose complete request fits. Only the
 * digest array grows, by one fixed-width digest plus a separator per peer, so
 * the request is sized once and the fit is arithmetic. Sizing each peer made
 * every omitted-peer read of every Machine re-measure up to a frame of digests.
 */
export function packSectionReadIncludeDigests(
    requestBytes: (includeDigests: readonly string[]) => number,
    candidates: readonly string[],
    frameBytes: number,
): string[] {
    // n peers add n digests and n - 1 separators to the empty array.
    const fit = Math.floor((frameBytes - requestBytes([]) + 1) / (DIGEST_JSON_BYTES + 1));
    return candidates.slice(0, Math.max(0, fit));
}

/** The protocol content address, hashed on the platform's native SHA-256 (WebCrypto / expo-crypto). */
function computeSectionDigest(body: readonly string[]): Promise<string> {
    return computeDaemonProjectionSectionDigestAsync(body, bytes => platformDigest('SHA-256', bytes));
}

function readPluginUiEntries(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('family' in value)
        || value.family !== 'pluginUi' || !('entriesById' in value)
        || !value.entriesById || typeof value.entriesById !== 'object' || Array.isArray(value.entriesById)
        || Object.keys(value).length !== 2) throw new InvalidDaemonProjectionSection('section-projection');
    return value.entriesById as Record<string, unknown>;
}

// Narrow Search, collections and per-plugin answers share the UI family.
function mergeProjectionFamilies(previous: unknown, incoming: unknown) {
    const before = previous as Record<string, unknown>;
    const after = incoming as Record<string, unknown>;
    if (!before || !Object.hasOwn(before, 'pluginUi') || !Object.hasOwn(after, 'pluginUi')) return { ...before, ...after };
    return { ...before, ...after, pluginUi: { family: 'pluginUi',
        entriesById: { ...readPluginUiEntries(before.pluginUi), ...readPluginUiEntries(after.pluginUi) },
    } };
}

export async function readDeferredProjection(params: Readonly<{
    manifest: DaemonProjectionDeferredSectionsResponse;
    deferSectionWork?: boolean;
    sections?: readonly string[];
    held: ReadonlyMap<string, readonly string[]>;
    /** Already admitted for this exact held manifest and Account lifetime. */
    admittedInstalledPackages?: PluginProjectionV2['installedPackagesById'];
    shared?: DaemonProjectionSectionCache;
    /** Completed, digest-verified transfers. The caller may retain them if assembly is cancelled. */
    fetched?: Map<string, readonly string[]>;
    /** The Account's device copy of bodies; a reload reads only digests it lacks. */
    store?: DaemonProjectionSectionStore | null;
    signal?: AbortSignal;
    read(digest: string, offset: number, includeDigests: readonly string[]): Promise<unknown>;
}>) {
    const bodies = new Map<string, readonly string[]>(params.admittedInstalledPackages ? params.held : undefined);
    /** Bodies this hydration read from the Machine, for the device store. */
    const fetched = params.fetched ?? new Map<string, readonly string[]>();
    const pendingReads = params.shared?.pendingReads ?? new Map<string, Promise<readonly string[] | undefined>>();
    const json = (text: string): unknown => {
        try { return JSON.parse(text); } catch { throw new InvalidDaemonProjectionSection('section-json'); }
    };
    // Included-peer sizes the admitted indexes advertise. The answering Machine
    // still decides inclusion; a reader only stops naming peers that cannot fit
    // beside the others, which a cold catalogue otherwise resent every frame.
    const peerBytes = new Map<string, number>();
    const framePeers = (carrier: string, peers: readonly string[]): readonly string[] => {
        const carrierBytes = peerBytes.get(carrier);
        if (carrierBytes === undefined) return peers;
        // A carrier larger than a frame pages after its peers and reserves only progress.
        // Single-frame carriers travel inside JSON-escaped `chunk`, plus the reply envelope;
        // budgeting that overhead prevents over-packing parallel frames into staggered tail RPCs.
        let used: number;
        if (carrierBytes > DAEMON_PROJECTION_SECTION_FRAME_BYTES) {
            used = CARRIER_MULTIPAGE_BASE_BYTES;
        } else {
            const carrierTextBytes = Math.max(0, carrierBytes - PEER_ENVELOPE_BYTES);
            const estimatedCarrierWireBytes = CARRIER_REPLY_ENVELOPE_BYTES
                + Math.ceil((carrierTextBytes * CARRIER_ESCAPE_NUMERATOR) / CARRIER_ESCAPE_DENOMINATOR);
            used = Math.min(estimatedCarrierWireBytes, DAEMON_PROJECTION_SECTION_FRAME_BYTES);
        }
        // First-fit decreasing packs large bodies as unescaped `bodies[]` peers beside small
        // carriers so large bodies avoid `chunk` JSON-escaping bloat and never spill over 48 KiB.
        const orderedPeers = peers.length > 1
            ? [...peers].sort((left, right) => {
                const leftBytes = peerBytes.get(left);
                const rightBytes = peerBytes.get(right);
                if (leftBytes === rightBytes) return 0;
                if (leftBytes === undefined) return 1;
                if (rightBytes === undefined) return -1;
                return rightBytes - leftBytes;
            })
            : peers;
        const named: string[] = [];
        for (const peer of orderedPeers) {
            const bytes = peerBytes.get(peer);
            if (bytes !== undefined) {
                if (used + bytes + 1 > DAEMON_PROJECTION_SECTION_FRAME_BYTES) continue;
                used += bytes + 1;
            }
            named.push(peer);
        }
        return named;
    };
    const readBody = async (digest: string, includeDigests: readonly string[], frame: boolean,
        revealIncluded: (repack: boolean) => void): Promise<readonly string[]> => {
        const readPage = async (offset: number) => {
            const response = await params.read(digest, offset, offset === 0 ? includeDigests : []);
            if (response && typeof response === 'object' && 'errorCode' in response
                && response.errorCode === DAEMON_PROJECTION_SECTION_STALE_CODE) {
                throw new RpcError('Projection section is no longer current', DAEMON_PROJECTION_SECTION_STALE_CODE);
            }
            const admitted = DaemonProjectionSectionBodyResponseSchema.safeParse(response);
            if (!admitted.success) throw new InvalidDaemonProjectionSection('section-page');
            const page = admitted.data;
            if (page.digest !== digest || page.offset !== offset || !page.chunk.length
                || (page.nextOffset !== null && page.nextOffset !== offset + page.chunk.length)) throw new InvalidDaemonProjectionSection('section-page-position');
            const extras = page.bodies ?? [];
            if (extras.some(extra => !includeDigests.includes(extra.digest))) throw new InvalidDaemonProjectionSection('included-section');
            const extraDigests = await Promise.all(extras.map(extra => computeSectionDigest(extra.body)));
            if (extras.some((extra, index) => extraDigests[index] !== extra.digest)) throw new InvalidDaemonProjectionSection('included-section');
            for (const extra of extras) {
                bodies.set(extra.digest, extra.body);
                fetched.set(extra.digest, extra.body);
                params.shared?.bodies.set(extra.digest, extra.body);
            }
            // The first frame has answered the peer inclusion question. An
            // omitted digest can start now, independently of this body's pages.
            if (offset === 0) revealIncluded(page.nextOffset === null || Boolean(page.bodies?.length));
            return page;
        };
        // A plugin page can be a hundred frames. Frames may start anywhere, so a body of known size is read in stretches
        // side by side. Its size counts bytes, an offset characters: a stretch that starts past the end (or fails) is
        // read by the stretch before it. The digest admits the joined text.
        const starts = [0];
        const frames = (peerBytes.get(digest) ?? 0) / DAEMON_PROJECTION_SECTION_FRAME_BYTES;
        const stretch = Math.ceil(frames / PARALLEL_BODY_STRETCHES) * DAEMON_PROJECTION_SECTION_FRAME_BYTES;
        if (frames > PARALLEL_BODY_STRETCHES) {
            while (starts.length < PARALLEL_BODY_STRETCHES) starts.push(starts.length * stretch);
        }
        const heads = starts.map((start, index) => index === 0 ? readPage(start) : readPage(start).catch(() => null));
        const texts = await Promise.all(heads.map(async (head, index) => {
            let page = await head;
            let text = '';
            for (let next = index + 1; page;) {
                text += page.chunk;
                const end = page.offset + page.chunk.length;
                while (next < starts.length && end >= starts[next]! && !await heads[next]) next++;
                if (next < starts.length && end >= starts[next]!) return text.slice(0, starts[next]! - starts[index]!);
                if (page.nextOffset === null) return text;
                page = await readPage(page.nextOffset);
            }
            return text;
        }));
        // An index frame travels as its raw index text; bodies travel as their span array.
        const value = frame ? [texts.join('')] : json(texts.join(''));
        if (!Array.isArray(value) || !value.every((span): span is string => typeof span === 'string')) {
            throw new InvalidDaemonProjectionSection('section-spans');
        }
        if (await computeSectionDigest(value) !== digest) throw new InvalidDaemonProjectionSection('section-digest');
        bodies.set(digest, value);
        fetched.set(digest, value);
        params.shared?.bodies.set(digest, value);
        return value;
    };
    const getHeldBody = (digest: string) => bodies.get(digest) ?? params.shared?.bodies.get(digest) ?? params.held.get(digest);
    const isHeld = (digest: string) => bodies.has(digest) || params.held.has(digest)
        || Boolean(params.shared?.bodies.has(digest)) || pendingReads.has(digest);
    // Device-stored bodies join before any Machine read is packed, so held
    // digests are never named as peers. A body whose bytes no longer hash to
    // its digest is ignored and read from the Machine.
    const fromStore = new Set<string>();
    const restore = async (digests: readonly string[]) => {
        const store = params.store;
        const missing = store ? digests.filter(digest => !isHeld(digest)) : [];
        if (!store || !missing.length) return;
        const stored = await store.read(missing);
        await Promise.all([...stored].map(async ([digest, value]) => {
            if (isHeld(digest) || await computeSectionDigest(value) !== digest) return;
            fromStore.add(digest);
            bodies.set(digest, value);
            params.shared?.bodies.set(digest, value);
        }));
        params.signal?.throwIfAborted();
    };
    const body = async (digest: string, includeDigests: readonly string[] = [], frame = false): Promise<readonly string[]> => {
        let previous = getHeldBody(digest);
        if (previous) { bodies.set(digest, previous); return previous; }
        let pending = pendingReads.get(digest);
        while (pending) {
            try {
                previous = await pending;
                if (previous) { bodies.set(digest, previous); return previous; }
            } catch (error) {
                // A peer's failed/cancelled byte read is not this Machine's
                // authority. Its live consumer can read the same digest here.
                if (params.signal?.aborted) throw error;
            }
            previous = getHeldBody(digest);
            if (previous) { bodies.set(digest, previous); return previous; }
            const successor = pendingReads.get(digest);
            // Omitted peers wake together. Join the reader that has already
            // replaced the inclusion claim instead of dispatching a duplicate.
            if (successor === pending) break;
            pending = successor;
        }
        const candidates = framePeers(digest, includeDigests.filter(peer => peer !== digest && !isHeld(peer)));
        // Reserve only peers named in this frame. Known non-fitting bodies can
        // start their own read before the carrier's first reply.
        let revealIncluded!: (repack: boolean) => void;
        const firstPage = new Promise<boolean>(resolve => { revealIncluded = resolve; });
        const read = Promise.resolve().then(() => readBody(digest, candidates, frame, revealIncluded));
        // Failed/cancelled issuers also release peers to their own live reader.
        void read.then(() => revealIncluded(false), () => revealIncluded(false));
        const claims = new Map<string, Promise<readonly string[] | undefined>>([[digest, read]]);
        for (const peer of candidates) {
            const included = firstPage.then(repack => {
                // The first page has settled this inclusion claim. Release it
                // before omitted waiters resume so their next frame can pack
                // the remaining peers instead of dispatching one read each.
                // A completed or peer-packing frame can batch small peers
                // again. If none fit beside an unfinished carrier, keep the
                // omitted large bodies independent rather than serializing them.
                if (repack && pendingReads.get(peer) === included) pendingReads.delete(peer);
                return bodies.get(peer);
            });
            claims.set(peer, included);
        }
        for (const [key, claim] of claims) pendingReads.set(key, claim);
        try { return await read; }
        finally {
            for (const [key, claim] of claims) {
                if (pendingReads.get(key) === claim) pendingReads.delete(key);
            }
        }
    };
    const projection: Record<string, unknown> = { installedPackagesById: {}, agentsById: {}, actionsById: {},
        resourcesById: {}, settingsById: {}, familiesById: {} };
    const response: Record<string, unknown> = { projection };
    const { bodies: initialBodies, ...digestManifest } = params.manifest;
    if (initialBodies?.length) {
        const digests = await Promise.all(initialBodies.map(({ body }) => computeSectionDigest(body)));
        if (initialBodies.some(({ digest }, index) => digest !== digests[index])) throw new InvalidDaemonProjectionSection('section-digest');
        params.signal?.throwIfAborted();
        for (const { digest, body } of initialBodies) {
            bodies.set(digest, body);
            fetched.set(digest, body);
            params.shared?.bodies.set(digest, body);
        }
    }
    const loadedSections = demandedDaemonProjectionSections(params.manifest, params.sections);
    // A plugin-sliced demand reads its section's index once and only the
    // selected plugins' bodies; a whole-section demand reads every body.
    const pluginsBySection = groupDaemonProjectionSectionDemand(loadedSections);
    const indexSections = [...pluginsBySection.keys()].filter(section =>
        section !== 'installedPackagesById' || !params.admittedInstalledPackages);
    const indexDigests = indexSections.flatMap(section => {
        const binding = params.manifest.bindingSections?.[section];
        const digest = readDaemonProjectionSectionIndexDigest(params.manifest, section)!;
        return binding ? [digest, binding] : [digest];
    });
    // Without a device store hydration keeps its synchronous claim order.
    if (params.store) await restore(indexDigests);
    const frames = new Map(await Promise.all(indexSections.map(async section => {
        const digest = readDaemonProjectionSectionIndexDigest(params.manifest, section)!;
        const binding = params.manifest.bindingSections?.[section];
        const [index, values] = await Promise.all([
            body(digest, indexDigests, true),
            binding ? body(binding, indexDigests) : undefined,
        ]);
        if (index.length !== 1) throw new InvalidDaemonProjectionSection('section-index');
        const admitted = DaemonContributionRegistryProjectionSectionsResponseSchema.safeParse(json(index[0]!));
        if (!admitted.success) throw new InvalidDaemonProjectionSection('section-index-schema');
        const framed = values ? applyDaemonProjectionSectionBindings(admitted.data, values) : admitted.data;
        if (!framed) throw new InvalidDaemonProjectionSection('section-index-schema');
        return [section, framed] as const;
    })));
    // Indexes disclose the body demand. Gather across every selected section
    // before awaiting a body so the existing wire-frame owner can include peers.
    const digests = new Set<string>();
    for (const [section, frame] of frames) {
        const plugins = pluginsBySection.get(section);
        for (const part of frame.parts) {
            if (typeof part === 'string' || !isDaemonProjectionSectionPartDemanded(frame, part, plugins)) continue;
            digests.add(part.digest);
            if (part.peerBytes !== undefined) peerBytes.set(part.digest, part.peerBytes);
        }
    }
    if (params.store) await restore([...digests]);
    // Held bodies join by digest. Only missing bodies enter the read/peer claim
    // path, including live claims that may be released and needed by a new frame.
    const missingDigests: string[] = [];
    for (const digest of digests) {
        const held = getHeldBody(digest);
        if (held) bodies.set(digest, held);
        else missingDigests.push(digest);
    }
    // Dispatch multi-page carriers first (their page 1 carries ~47.8 KiB of whole peers),
    // then smallest single-frame bodies as carriers so large bodies ride as unescaped peers.
    const orderedMissingDigests = missingDigests.length > 1 && peerBytes.size > 0
        ? [...missingDigests].sort((left, right) => {
            const leftBytes = peerBytes.get(left);
            const rightBytes = peerBytes.get(right);
            const leftMulti = leftBytes !== undefined && leftBytes > DAEMON_PROJECTION_SECTION_FRAME_BYTES;
            const rightMulti = rightBytes !== undefined && rightBytes > DAEMON_PROJECTION_SECTION_FRAME_BYTES;
            if (leftMulti !== rightMulti) return leftMulti ? -1 : 1;
            if (leftBytes === rightBytes) return 0;
            if (leftBytes === undefined) return 1;
            if (rightBytes === undefined) return -1;
            return leftMulti ? rightBytes - leftBytes : leftBytes - rightBytes;
        })
        : missingDigests;
    await Promise.all(orderedMissingDigests.map(digest => body(digest, orderedMissingDigests)));
    for (const [section, framed] of frames) {
        const turn = params.deferSectionWork ? yieldBetweenDaemonProjectionWork() : undefined;
        if (turn) await turn;
        params.signal?.throwIfAborted();
        const assembled = reassembleDaemonProjectionSections(framed, bodies, pluginsBySection.get(section) ?? undefined);
        if (!assembled || !assembled.response || typeof assembled.response !== 'object' || Array.isArray(assembled.response)) throw new InvalidDaemonProjectionSection('section-assembly');
        const fragment = assembled.response as Record<string, unknown>;
        const keysAre = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => Boolean(value
            && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length
            && keys.every(key => Object.hasOwn(value, key)));
        const validFragment = section === 'searchProviders'
            ? keysAre(fragment, ['projection']) && keysAre(fragment.projection, ['actionsById', 'familiesById'])
                && keysAre(fragment.projection.familiesById, ['pluginUi'])
            : section === DAEMON_PROJECTION_LIST_EXTENSIONS || section === DAEMON_PROJECTION_SESSION_PLUGIN_UI
                ? keysAre(fragment, ['projection']) && keysAre(fragment.projection, ['familiesById'])
                    && keysAre(fragment.projection.familiesById, ['pluginUi'])
            : section === DAEMON_PROJECTION_SESSION_ACTIONS
                ? keysAre(fragment, ['projection']) && keysAre(fragment.projection, ['actionsById'])
            : section === DAEMON_PROJECTION_SESSION_INBOX_RESOURCES
                ? keysAre(fragment, ['projection']) && keysAre(fragment.projection, ['resourcesById'])
            : section === 'base'
            ? keysAre(fragment, ['protocolVersion', 'projectionDigest', 'projection'])
                && keysAre(fragment.projection, ['v', 'generation', 'diagnostics'])
            : section.startsWith('familiesById.')
                ? keysAre(fragment, ['projection']) && keysAre(fragment.projection, ['familiesById'])
                    && keysAre(fragment.projection.familiesById, [section.slice('familiesById.'.length)])
                : keysAre(fragment, ['projection']) ? keysAre(fragment.projection, [section]) : keysAre(fragment, [section]);
        if (!validFragment) throw new InvalidDaemonProjectionSection('section-identity');
        for (const [key, value] of Object.entries(fragment)) {
            if (key !== 'projection') Object.defineProperty(response, key, { value, enumerable: true, configurable: true });
            else {
                if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidDaemonProjectionSection('section-projection');
                for (const [field, child] of Object.entries(value)) Object.defineProperty(projection, field, {
                    value: field === 'familiesById'
                        ? mergeProjectionFamilies(projection.familiesById, child)
                        : (field === 'actionsById' || field === 'resourcesById')
                            && projection[field] && typeof projection[field] === 'object' && !Array.isArray(projection[field])
                            && child && typeof child === 'object' && !Array.isArray(child)
                            ? { ...(projection[field] as Record<string, unknown>), ...(child as Record<string, unknown>) }
                            : child,
                    enumerable: true, configurable: true,
                });
            }
        }
    }
    const turn = params.deferSectionWork ? yieldBetweenDaemonProjectionWork() : undefined;
    if (turn) await turn;
    params.signal?.throwIfAborted();
    let issuePaths: readonly string[] | undefined;
    const recordIssues = (paths: readonly string[]) => { issuePaths = paths; };
    let parsed = parseDaemonContributionRegistryProjectionDescribeResponse(response, recordIssues);
    if (params.admittedInstalledPackages) {
        if (!parsed) {
            // Protocol repair of a malformed optional family consults the
            // plugin's installed source to produce a typed diagnostic.
            projection.installedPackagesById = params.admittedInstalledPackages;
            parsed = parseDaemonContributionRegistryProjectionDescribeResponse(response, recordIssues);
        }
        if (parsed) parsed = Object.freeze({ ...parsed, projection: Object.freeze({
            ...parsed.projection, installedPackagesById: params.admittedInstalledPackages,
        }) });
    }
    if (!parsed) throw new InvalidDaemonProjectionSection('projection-parse', issuePaths);
    if (parsed.projectionDigest !== params.manifest.projectionDigest) {
        throw new InvalidDaemonProjectionSection('projection-digest-mismatch');
    }
    // Persist every verified body of this admitted answer that did not already come from
    // the device store (including bodies recovered from shared memory after an earlier abort).
    // `retain()` skips writing any digest already persisted in IndexedDB.
    if (params.store) {
        const toPersist = new Map<string, readonly string[]>();
        for (const [digest, bodyValue] of bodies) {
            if (!fromStore.has(digest)) toPersist.set(digest, bodyValue);
        }
        if (toPersist.size > 0) {
            void params.store.retain({ projectionDigest: params.manifest.projectionDigest, used: [...bodies.keys()], fetched: toPersist });
        }
    }
    return { ...parsed, sectionBodies: bodies, deferredProjection: {
        manifest: initialBodies === undefined ? params.manifest : digestManifest, loadedSections,
    } };
}
