import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { attachPrecomputedDeclarationFields, defineDeferredDeclarationField, readPrecomputedDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import { PluginIdJsonSchema } from '@happier-dev/protocol/plugins/pluginId';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { ingestCanonicalPluginManifest, type CanonicalPluginManifestIngestionResult } from '@/plugins/manifest/ingest';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import {
    SCHEMA_SECTIONS, readIndexedBundledDeclarationManifest, withIndexedBundledDeclaration,
    type DeclarationSummary, type SchemaSection, type SchemaValues,
} from './declarationAssetFormat.mjs';

type BundledManifestLocator = Readonly<{ manifestRelativePath: string }> | Readonly<{ manifest: unknown }>;

function resolveBundledPluginManifestPath(locator: Readonly<{ manifestRelativePath: string }>, runtimeRoot?: string): string {
    const ownPath = resolveCliRuntimeAssetPath(locator.manifestRelativePath);
    const path = runtimeRoot ? join(runtimeRoot, locator.manifestRelativePath) : ownPath;
    // A Stack that runs a checkout directly writes its own when the stored ones don't fit the source it loads.
    const stackRoot = process.env.HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT;
    return stackRoot && path === ownPath ? join(stackRoot, locator.manifestRelativePath) : path;
}

/** Full declaration for canonical ingress (including retained runner attestation). */
export function readBundledPluginManifestInput(locator: BundledManifestLocator, runtimeRoot?: string): unknown {
    return 'manifest' in locator
        ? locator.manifest
        : readIndexedBundledDeclarationManifest(resolveBundledPluginManifestPath(locator, runtimeRoot));
}

const EMPTY_OBJECT_SET: ReadonlySet<object> = new Set();

function encodePrimitiveKey(value: unknown): string {
    if (value === null) return 'null';
    const type = typeof value;
    if (type === 'boolean' || type === 'number') return String(value);
    if (type === 'undefined') return 'undefined';
    return JSON.stringify(value);
}

/**
 * Bundled declarations repeat the same JSON Schema subtrees across their Actions,
 * and every long-lived process retains them. Keep one object per repeated subtree
 * in this manifest; shared subtrees are frozen so a mutation cannot reach siblings.
 * Key order is part of the identity, so the parsed value stays structurally exact.
 */
function shareRepeatedJsonSubtrees(root: unknown, deferredGetterHolders?: ReadonlySet<object>): unknown {
    const canonicalByKey = new Map<string, { value: object; id: number; shared: boolean }>();
    const idOf = new Map<object, number>();
    let deferredHolders = 0;
    const freezeShared = (node: object): object => {
        if (Object.isFrozen(node)) return node;
        if (Array.isArray(node)) {
            for (let index = 0; index < node.length; index += 1) {
                const child = node[index];
                if (child !== null && typeof child === 'object') freezeShared(child);
            }
            return Object.freeze(node);
        }
        const checkGetters = deferredGetterHolders === undefined || deferredGetterHolders.has(node);
        const record = node as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            const child = checkGetters
                ? Object.getOwnPropertyDescriptor(record, key)?.value
                : record[key];
            if (child !== null && typeof child === 'object') freezeShared(child);
        }
        return Object.freeze(node);
    };
    const visit = (node: unknown): unknown => {
        if (node === null || typeof node !== 'object') return node;
        // Compact Action sections can arrive with already-shared identities.
        if (idOf.has(node)) return freezeShared(node);
        if (Array.isArray(node)) {
            let key = '[';
            for (let index = 0; index < node.length; index += 1) {
                const original = node[index];
                const child = visit(original);
                if (child !== original) node[index] = child;
                key += `${child !== null && typeof child === 'object' ? `#${idOf.get(child)}` : encodePrimitiveKey(child)},`;
            }
            const existing = canonicalByKey.get(key);
            if (existing) {
                if (!existing.shared) { existing.shared = true; Object.freeze(existing.value); }
                return existing.value;
            }
            const entry = { value: node, id: canonicalByKey.size, shared: false };
            canonicalByKey.set(key, entry);
            idOf.set(node, entry.id);
            return node;
        }
        const record = node as Record<string, unknown>;
        const checkGetters = deferredGetterHolders === undefined || deferredGetterHolders.has(record);
        let key = '{';
        for (const property of Object.keys(record)) {
            // A deferred declaration value is not part of this read: never
            // materialize it here, and never merge its holder with another.
            if (checkGetters && Object.getOwnPropertyDescriptor(record, property)?.get) {
                deferredHolders += 1;
                key = `${key}deferred#${deferredHolders},`;
                continue;
            }
            const original = record[property];
            const child = visit(original);
            if (child !== original) record[property] = child;
            key += `${property.length}:${property}:${child !== null && typeof child === 'object' ? `#${idOf.get(child)}` : encodePrimitiveKey(child)},`;
        }
        const existing = canonicalByKey.get(key);
        if (existing) {
            if (!existing.shared) { existing.shared = true; Object.freeze(existing.value); }
            return existing.value;
        }
        const entry = { value: node, id: canonicalByKey.size, shared: false };
        canonicalByKey.set(key, entry);
        idOf.set(node, entry.id);
        return node;
    };
    return visit(root);
}

/** A bundled manifest was rewritten under a running process; its admitted summary can no longer be completed. */
export class BundledPluginDeclarationChangedError extends Error {
    readonly code = 'bundled_plugin_declaration_changed';
    constructor(readonly pluginId: string) {
        super(`Bundled plugin declaration '${pluginId}' changed after admission; restart to admit it`);
        this.name = 'BundledPluginDeclarationChangedError';
    }
}

/**
 * The publisher's summary keeps each deferred Action value as `null` in its key
 * position; replace it with a deferred declaration field and attach the
 * publisher-derived input hints. Kept apart from the reader closures: an
 * accessor must not share a scope with the parsed action.
 */
function deferActionSchemaValues(
    action: Readonly<Record<string, unknown>>,
    createRead: (actionId: string, key: SchemaSection) => () => unknown,
    inputHints: Readonly<{ value: unknown }> | null,
    deferredGetterHolders: Set<object>,
): Record<string, unknown> {
    const actionId = action.id as string;
    const deferred: Record<string, unknown> = {};
    let hasDeferredField = false;
    for (const key of Object.keys(action)) {
        if ((SCHEMA_SECTIONS as readonly string[]).includes(key) && action[key] === null) {
            // The publisher defers only admitted Action JSON Schemas, which are JSON objects.
            defineDeferredDeclarationField(deferred, key, createRead(actionId, key as SchemaSection), { jsonObject: true });
            hasDeferredField = true;
        } else {
            deferred[key] = action[key];
        }
    }
    if (hasDeferredField) deferredGetterHolders.add(deferred);
    if (inputHints) attachPrecomputedDeclarationFields(deferred, { inputHints: inputHints.value });
    return deferred;
}

function deferSummaryActions(manifestPath: string, summary: DeclarationSummary, deferredGetterHolders: Set<object>): unknown {
    const manifest = summary.manifest as { id?: unknown; contributes?: { actions?: unknown } };
    const pluginId = String(manifest.id);
    const sections = new Map<SchemaSection, SchemaValues>();
    const readActionSchema = (id: string, section: SchemaSection) => {
        let values = sections.get(section);
        if (!values) {
            values = withIndexedBundledDeclaration(manifestPath, (current, readSection) => {
                if (current.declarationDigest !== summary.declarationDigest) {
                    throw new BundledPluginDeclarationChangedError(pluginId);
                }
                return shareRepeatedJsonSubtrees(readSection(section), EMPTY_OBJECT_SET) as SchemaValues;
            });
            sections.set(section, values);
        }
        return values[id];
    };
    const actions = manifest.contributes?.actions;
    if (Array.isArray(actions)) {
        for (let index = 0; index < actions.length; index += 1) {
            const action: unknown = actions[index];
            if (!action || typeof action !== 'object' || typeof (action as { id?: unknown }).id !== 'string') continue;
            const actionId = (action as { id: string }).id;
            actions[index] = deferActionSchemaValues(action as Record<string, unknown>,
                (id, section) => () => readActionSchema(id, section), Object.hasOwn(summary.inputHintsByActionId, actionId)
                    ? { value: summary.inputHintsByActionId[actionId] } : null, deferredGetterHolders);
        }
    }
    return manifest;
}

/** Read the current summary and leave Action schemas deferred until first use. */
export function readBundledPluginManifest(locator: BundledManifestLocator, runtimeRoot?: string): unknown {
    if ('manifest' in locator) return locator.manifest;
    const manifestPath = resolveBundledPluginManifestPath(locator, runtimeRoot);
    return withIndexedBundledDeclaration(manifestPath, summary => {
        const deferredGetterHolders = new Set<object>();
        const manifest = shareRepeatedJsonSubtrees(deferSummaryActions(manifestPath, summary, deferredGetterHolders), deferredGetterHolders);
        if (manifest && typeof manifest === 'object') {
            attachPrecomputedDeclarationFields(manifest, {
                canonicalDeclarationDigest: summary.canonicalDeclarationDigest,
                bundledActivationManifestPath: resolve(manifestPath),
            });
            const definitions = summary.workflowDefinitionsById;
            if (definitions) {
                for (const workflow of (manifest as CanonicalPluginManifest).contributes.workflows ?? []) {
                    attachPrecomputedDeclarationFields(workflow, { definition: definitions[workflow.id] });
                }
            }
        }
        return manifest;
    });
}

const PLUGIN_ID_REGEX = new RegExp(PluginIdJsonSchema.pattern, 'u');

export type BundledPluginActivationHeader = Readonly<{
    id: string;
    daemonEntrypoint: string | null;
}>;

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve and enforce both lexical and physical (realpath) disk containment of a
 * file-backed bundled plugin manifest inside `runtimeRoot`.
 */
export function resolveContainedBundledPluginManifestPath(
    locator: Readonly<{ manifestRelativePath: string }>,
    runtimeRoot?: string,
): string {
    if (!runtimeRoot) {
        return resolveBundledPluginManifestPath(locator);
    }
    const resolvedRuntimeRoot = resolve(runtimeRoot);
    const resolvedManifestPath = resolve(resolvedRuntimeRoot, locator.manifestRelativePath);
    if (!isCanonicalAbsolutePathInsideRoot(resolvedRuntimeRoot, resolvedManifestPath)) {
        throw new Error(`Bundled plugin manifest escapes the CLI runtime root: '${locator.manifestRelativePath}'`);
    }
    const canonicalRuntimeRoot = realpathSync(resolvedRuntimeRoot);
    const canonicalManifestPath = realpathSync(resolvedManifestPath);
    if (!isCanonicalAbsolutePathInsideRoot(canonicalRuntimeRoot, canonicalManifestPath)) {
        throw new Error(`Bundled plugin manifest escapes the CLI runtime root: '${locator.manifestRelativePath}'`);
    }
    return resolvedManifestPath;
}

function parseBundledPluginActivationHeader(rawManifest: unknown): BundledPluginActivationHeader | null {
    if (!isPlainRecord(rawManifest)) return null;
    const rawId = rawManifest.id;
    if (
        typeof rawId !== 'string'
        || rawId.length < PluginIdJsonSchema.minLength
        || rawId.length > PluginIdJsonSchema.maxLength
        || !PLUGIN_ID_REGEX.test(rawId)
    ) {
        return null;
    }

    const rawEntrypoints = rawManifest.entrypoints;
    if (rawEntrypoints === undefined) {
        return Object.freeze({ id: rawId, daemonEntrypoint: null });
    }
    if (!isPlainRecord(rawEntrypoints)) return null;
    for (const key of Object.keys(rawEntrypoints)) {
        if (key !== 'daemon' && key !== 'development') return null;
    }
    if (rawEntrypoints.development !== undefined) {
        if (typeof rawEntrypoints.development !== 'string' || rawEntrypoints.development.trim().length === 0) {
            return null;
        }
    }
    const rawDaemon = rawEntrypoints.daemon;
    if (rawDaemon === undefined) {
        return Object.freeze({ id: rawId, daemonEntrypoint: null });
    }
    if (typeof rawDaemon !== 'string') return null;
    const daemonEntrypoint = rawDaemon.trim();
    if (daemonEntrypoint.length === 0) return null;
    return Object.freeze({ id: rawId, daemonEntrypoint });
}

/**
 * Reuse the read attached to this exact build-admitted summary. Call only
 * after establishing immutable runtime custody and checking disk containment.
 */
export function readAdmittedBundledPluginActivationHeader(
    manifest: CanonicalPluginManifest | undefined,
    containedManifestPath: string,
): BundledPluginActivationHeader | null {
    if (!manifest || readPrecomputedDeclarationField(manifest, 'bundledActivationManifestPath')?.value !== containedManifestPath) {
        return null;
    }
    return parseBundledPluginActivationHeader(manifest);
}

/**
 * Read only `{ id, daemonEntrypoint }` from a build-admitted bundled declaration
 * header without deferring Action schemas, sharing repeated subtrees, or
 * normalizing contribution families.
 */
export function readBundledPluginActivationHeader(
    locator: Readonly<{ manifestRelativePath: string }>,
    runtimeRoot?: string,
): BundledPluginActivationHeader | null {
    const manifestPath = resolveContainedBundledPluginManifestPath(locator, runtimeRoot);
    return withIndexedBundledDeclaration(manifestPath, header => parseBundledPluginActivationHeader(header.manifest));
}

/** Server-compatible release-less declaration digest, without materializing schemas. */
export function readBundledPluginCanonicalDeclarationDigest(
    locator: Readonly<{ manifestRelativePath: string }>,
    runtimeRoot?: string,
): string {
    return withIndexedBundledDeclaration(resolveBundledPluginManifestPath(locator, runtimeRoot),
        header => header.canonicalDeclarationDigest);
}

/** The publisher owns file declarations; generic inline inputs still cross admission. */
export function ingestBundledPluginManifest(locator: BundledManifestLocator, manifest: unknown): CanonicalPluginManifestIngestionResult {
    const options = { purpose: 'installedRead', manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource' } as const;
    // Generated files serialize the canonical publisher's successfully admitted
    // manifest. The only assertion is at that same-build JSON decoding boundary.
    return 'manifest' in locator
        ? ingestCanonicalPluginManifest(manifest, options)
        : ingestCanonicalPluginManifest(manifest as CanonicalPluginManifest, { ...options, admission: 'build' });
}
