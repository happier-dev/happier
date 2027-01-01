import { probeMachineSessionCatalogs, type MachineSessionCatalogProbeParams } from '@/sync/ops/sessionCatalogs';
import type { CommandItem } from '@/sync/domains/input/suggestionCommands';
import { log } from '@/log';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { resolveSkillCatalogOriginV1 } from '@happier-dev/protocol/runtime/catalog/skills';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { FileItem } from '@/sync/domains/input/suggestionFile';
import type { ComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import { storage } from '@/sync/domains/state/storage';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

/**
 * Session catalog snapshots the composer suggestion kinds read from.
 *
 * Normalization lives here — not in the kinds — because the snapshot is an
 * external daemon payload, and parsing an external shape belongs at its
 * boundary rather than in every consumer.
 */

export type ComposerSuggestionVendorPluginItem = Readonly<{
    name: string;
    displayName?: string;
    description?: string;
    vendorPluginRef: string;
    marketplace?: string;
    source?: string;
    installed?: boolean;
    enabled?: boolean;
    /**
     * Server-computed "may be mentioned". When absent the reader falls back to
     * `installed && enabled`; when present it WINS, because a daemon can enable a
     * plugin for execution while withholding it from the mention picker.
     */
    mentionable?: boolean;
    backendId?: string;
    agentId?: string;
}>;

export type ComposerSuggestionSkillItem = Readonly<{
    id?: string;
    name: string;
    displayName?: string;
    description?: string;
    path?: string;
    enabled?: boolean;
    origin?: string;
    source?: string;
    projectionKind?: string;
    projectionRef?: string;
    backendId?: string;
    agentId?: string;
}>;

export type ComposerSuggestionCatalogs = Readonly<{
    commands?: readonly Pick<CommandItem, 'command' | 'description'>[];
    files?: readonly FileItem[];
    sessions?: readonly ComposerSessionSuggestionDisplay[];
    vendorPlugins?: readonly ComposerSuggestionVendorPluginItem[];
    skills?: readonly ComposerSuggestionSkillItem[];
}>;

/**
 * A mounted pre-session selection owns one successful native catalog snapshot per
 * current launch inputs. Query changes share it; actual discovery intent re-reads
 * lazy inputs before reusing it. Failed discovery leaves the next
 * query free to retry. The lazy params keep unopened controls from decrypting secrets.
 */
export type PreflightComposerSuggestionCatalogSource = (() => Promise<ComposerSuggestionCatalogs>) & Readonly<{
    /** Starts discovery while returning the current snapshot immediately. */
    read: () => Promise<ComposerSuggestionCatalogs>;
    getSnapshot: () => ComposerSuggestionCatalogs | undefined;
    subscribe: (listener: () => void) => () => void;
}>;

const EMPTY_PREFLIGHT_CATALOGS: ComposerSuggestionCatalogs = Object.freeze({});
const EMPTY_VENDOR_PLUGINS: readonly ComposerSuggestionVendorPluginItem[] = Object.freeze([]);
const EMPTY_SKILLS: readonly ComposerSuggestionSkillItem[] = Object.freeze([]);
const normalizedVendorPluginsByRawCatalog = new WeakMap<object, readonly ComposerSuggestionVendorPluginItem[]>();
const normalizedSkillsByRawCatalog = new WeakMap<object, readonly ComposerSuggestionSkillItem[]>();

function readNormalizedVendorPlugins(rawCatalog: unknown): readonly ComposerSuggestionVendorPluginItem[] {
    if (!rawCatalog || typeof rawCatalog !== 'object') return EMPTY_VENDOR_PLUGINS;
    const cached = normalizedVendorPluginsByRawCatalog.get(rawCatalog);
    if (cached !== undefined) return cached;
    const normalized = readArray(rawCatalog, ['vendorPlugins', 'plugins', 'items'])
        .map(normalizeVendorPlugin)
        .filter((item): item is ComposerSuggestionVendorPluginItem => item !== null);
    const result = normalized.length > 0 ? Object.freeze(normalized) : EMPTY_VENDOR_PLUGINS;
    normalizedVendorPluginsByRawCatalog.set(rawCatalog, result);
    return result;
}

function readNormalizedSkills(rawCatalog: unknown): readonly ComposerSuggestionSkillItem[] {
    if (!rawCatalog || typeof rawCatalog !== 'object') return EMPTY_SKILLS;
    const cached = normalizedSkillsByRawCatalog.get(rawCatalog);
    if (cached !== undefined) return cached;
    const normalized = readArray(rawCatalog, ['skills', 'items'])
        .map(normalizeSkill)
        .filter((item): item is ComposerSuggestionSkillItem => item !== null);
    const result = normalized.length > 0 ? Object.freeze(normalized) : EMPTY_SKILLS;
    normalizedSkillsByRawCatalog.set(rawCatalog, result);
    return result;
}

export function createPreflightComposerSuggestionCatalogSource(
    params: Omit<MachineSessionCatalogProbeParams, 'capabilityParams'> & Readonly<{
        capabilityParams: MachineSessionCatalogProbeParams['capabilityParams'] | (() => MachineSessionCatalogProbeParams['capabilityParams']);
    }>,
): PreflightComposerSuggestionCatalogSource {
    let snapshot: Promise<ComposerSuggestionCatalogs> | null = null;
    let snapshotKey: string | null = null;
    let current: ComposerSuggestionCatalogs | undefined;
    const listeners = new Set<() => void>();
    const withdrawCurrent = () => {
        if (current === undefined) return;
        current = undefined;
        listeners.forEach((listener) => listener());
    };
    const load = () => {
        let capabilityParams: MachineSessionCatalogProbeParams['capabilityParams'];
        try {
            capabilityParams = typeof params.capabilityParams === 'function' ? params.capabilityParams() : params.capabilityParams;
        } catch (error: unknown) {
            snapshot = null;
            snapshotKey = null;
            withdrawCurrent();
            return Promise.reject<ComposerSuggestionCatalogs>(error);
        }
        const key = stableJsonStringify(capabilityParams);
        if (!snapshot || snapshotKey !== key) {
            const inputsChanged = snapshotKey !== key;
            snapshotKey = key;
            const pending: Promise<ComposerSuggestionCatalogs> = Promise.resolve().then(async () => {
                const catalogs = await probeMachineSessionCatalogs({
                    ...params,
                    capabilityParams,
                });
                if (!catalogs) return {};
                for (const [kind, catalog] of Object.entries(catalogs)) {
                    if (catalog.diagnostic) log.log(`[composer-suggestions] pre-session ${kind}: ${catalog.diagnostic}`);
                }
                return {
                    commands: catalogs.commands.supported ? catalogs.commands.items : [],
                    skills: catalogs.skills.supported
                        ? catalogs.skills.items.map(normalizeSkill).filter((item): item is ComposerSuggestionSkillItem => item !== null)
                        : [],
                };
            }).then((catalogs) => {
                if (snapshot === pending) {
                    current = catalogs;
                    listeners.forEach((listener) => listener());
                }
                return catalogs;
            }).catch((error: unknown) => {
                if (snapshot === pending) snapshot = null;
                throw error;
            });
            snapshot = pending;
            if (inputsChanged) withdrawCurrent();
        }
        return snapshot;
    };
    return Object.assign(load, {
        getSnapshot: () => current,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        read: () => {
            void load().catch((error: unknown) => {
                const reason = error instanceof Error ? error.message : 'unknown error';
                log.log(`[composer-suggestions] pre-session catalog discovery unavailable: ${reason}`);
            });
            return Promise.resolve(current ?? EMPTY_PREFLIGHT_CATALOGS);
        },
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `catalog.items` is read first because it is the shape the protocol response
 * actually carries (`SessionSkillCatalogListResponseV1Schema` /
 * `SessionVendorPluginCatalogListResponseV1Schema` keep `catalog` alongside the
 * transformed array). The remaining nested aliases mirror
 * `sessionCatalogs.ts#hasCatalogSnapshot`, which accepts
 * `vendorPlugins` / `plugins` / `items` as proof a snapshot exists — reading
 * fewer shapes than that check accepts would make `ensure` skip the RPC while
 * the reader found nothing.
 */
function readArray(value: unknown, keys: readonly string[]): readonly unknown[] {
    if (Array.isArray(value)) return value;
    if (!isRecord(value)) return [];
    const catalog = value.catalog;
    if (isRecord(catalog) && Array.isArray(catalog.items)) return catalog.items;
    for (const key of keys) {
        const child = value[key];
        if (Array.isArray(child)) return child;
    }
    return [];
}

function readString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
}

function deriveVendorPluginName(vendorPluginRef: string): string {
    const withoutScheme = vendorPluginRef.replace(/^plugin:\/\//, '');
    const markerIndex = withoutScheme.indexOf('@');
    return markerIndex > 0 ? withoutScheme.slice(0, markerIndex) : withoutScheme;
}

function normalizeVendorPlugin(value: unknown): ComposerSuggestionVendorPluginItem | null {
    if (!isRecord(value)) return null;
    const vendorPluginRef = readString(value.vendorPluginRef)
        ?? readString(value.mentionPath)
        ?? readString(value.path)
        ?? readString(value.ref);
    if (!vendorPluginRef) return null;
    const displayName = readString(value.displayName);
    const name = readString(value.name) ?? deriveVendorPluginName(vendorPluginRef);
    const description = readString(value.description);
    const marketplace = readString(value.marketplace ?? value.marketplaceId);
    const source = readString(value.source);
    const backendId = readString(value.backendId);
    const agentId = readString(value.agentId);
    const installed = readBoolean(value.installed);
    const enabled = readBoolean(value.enabled);
    const mentionable = readBoolean(value.mentionable);
    return {
        name,
        vendorPluginRef,
        ...(displayName ? { displayName } : {}),
        ...(description ? { description } : {}),
        ...(marketplace ? { marketplace } : {}),
        ...(source ? { source } : {}),
        ...(installed !== undefined ? { installed } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
        ...(mentionable !== undefined ? { mentionable } : {}),
        ...(backendId ? { backendId } : {}),
        ...(agentId ? { agentId } : {}),
    };
}

function normalizeSkill(value: unknown): ComposerSuggestionSkillItem | null {
    if (!isRecord(value)) return null;
    const id = readNonBlankOpaqueIdentifier(value.id);
    const name = readString(value.name);
    if (!name) return null;
    const displayName = readString(value.displayName);
    const description = readString(value.description);
    const path = readString(value.path);
    // The legacy per-backend origin fold is owned by the skill catalog schema
    // (`packages/protocol/src/runtime/catalog/skills.ts`), which produces the
    // canonical `(origin, backendId, projectionRef)` triple. The picker keeps
    // a path-aware row identity for legacy catalog ambiguity, while the
    // outbound reference separately uses the Protocol catalog identity; both
    // consume this one origin normalization owner.
    const originMetadata = resolveSkillCatalogOriginV1(
        readString(value.origin) ?? readString(value.source) ?? readString(value.projectionKind),
    );
    const source = readString(value.source);
    const projectionKind = readString(value.projectionKind);
    const projectionRef = readString(value.projectionRef) ?? originMetadata.projectionRef;
    const backendId = readString(value.backendId) ?? originMetadata.backendId;
    const agentId = readString(value.agentId);
    return {
        ...(id ? { id } : {}),
        name,
        ...(displayName ? { displayName } : {}),
        ...(description ? { description } : {}),
        ...(path ? { path } : {}),
        ...(value.enabled === false ? { enabled: false } : {}),
        ...(originMetadata.origin ? { origin: originMetadata.origin } : {}),
        ...(source ? { source } : {}),
        ...(projectionKind ? { projectionKind } : {}),
        ...(projectionRef ? { projectionRef } : {}),
        ...(backendId ? { backendId } : {}),
        ...(agentId ? { agentId } : {}),
    };
}

/**
 * Reads the catalog snapshots `sync/ops/sessionCatalogs.ts` writes into session
 * metadata, through the canonical owner-view reader so a layout-1 session reads
 * its owner projection instead of the shared metadata (which may legitimately
 * carry a different, non-owner catalog).
 *
 * Those two keys are the ONLY produced ones — the former `vendorPluginCatalogV1`
 * / `vendorPlugins` / `skillCatalogV1` / `skills` top-level aliases have no
 * producer anywhere in the repository and no matching presence check in
 * `hasCatalogSnapshot`, so they were removed (SB-8).
 */
export function readComposerSuggestionCatalogs(sessionId: string): ComposerSuggestionCatalogs {
    const session = storage.getState().sessions[sessionId];
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    if (!metadata || typeof metadata !== 'object') return {};
    const record = metadata as Record<string, unknown>;
    return {
        vendorPlugins: readNormalizedVendorPlugins(record.sessionVendorPluginCatalogV1),
        skills: readNormalizedSkills(record.sessionSkillCatalogV1),
    };
}

export function matchesComposerSuggestionQuery(value: string, query: string): boolean {
    const haystack = value.trim().normalize('NFC').toLowerCase();
    const needle = query.trim().normalize('NFC').toLowerCase();
    return needle.length === 0 || haystack.includes(needle);
}

/**
 * The stable identity of a skill catalog entry, and the suggestion key derived
 * from it.
 *
 * A picker row is identified by the tuple the catalog display needs —
 * `(id, origin/source, backendId, agentId, projectionRef/projectionKind, path, name)` —
 * including `path` so legacy same-name catalog rows do not collapse. This is
 * intentionally distinct from `resolveSkillCatalogItemIdentityV1`, the
 * Protocol-owned durable reference identity that excludes machine-local paths.
 * `id` wins for the row key when the daemon supplied one, so a rename of a
 * projected skill keeps its row identity across a keystroke.
 */
export function resolveComposerSuggestionSkillIdentity(
    skill: ComposerSuggestionSkillItem,
): Readonly<{ identity: string; suggestionKey: string }> {
    const suppliedId = readNonBlankOpaqueIdentifier(skill.id);
    const displayIdentity = [
        skill.origin ?? skill.source,
        skill.backendId,
        skill.agentId,
        skill.projectionRef ?? skill.projectionKind,
        skill.path,
        skill.name,
    ]
        .map((value) => typeof value === 'string' ? value.trim() : '')
        .filter((value) => value.length > 0)
        .join(':')
        .toLowerCase();
    const identity = suppliedId ? `${suppliedId}:${displayIdentity}` : displayIdentity;
    const suggestionKey = suppliedId ?? identity;
    return { identity, suggestionKey };
}
