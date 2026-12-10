import { isRecord, PluginMediaSourceAcquireResultV1Schema, type JsonValue } from '@happier-dev/plugin-sdk';
import { ArtifactDocumentV1Schema } from '@happier-dev/plugin-sdk/resources';

import type { DesignArtifactBinary, DesignArtifactExecute } from './designArtifactReads.js';
import type {
    DesignCommentExpressionHost,
    DesignCommentExpressionOption,
} from './editor/designCollaboration.js';

const ASSET_PACK_ARTIFACT_KIND = 'asset_pack.v1';
const ALLOWED_ASSET_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);
const PICKER_ITEM_TYPES = new Set(['emoji', 'sticker']);

type ParsedAssetPackMember = Readonly<{
    id: string;
    label: string;
    mediaType: string;
    contentBase64: string;
}>;

type ParsedAssetPack = Readonly<{
    version: string;
    itemType: string;
    items: readonly ParsedAssetPackMember[];
}>;

function parseArtifactBodyVersion(version: string): number | null {
    if (!/^[1-9]\d*$/u.test(version)) return null;
    const numeric = Number(version);
    return Number.isSafeInteger(numeric) && numeric >= 1 && numeric <= 0x7fffffff ? numeric : null;
}

function parseAssetPackPayload(raw: unknown): ParsedAssetPack | null {
    if (!isRecord(raw) || raw.kind !== 'asset') return null;
    if (typeof raw.version !== 'string' || !raw.version.trim()) return null;
    if (typeof raw.itemType !== 'string' || !raw.itemType.trim()) return null;
    if (!Array.isArray(raw.items) || raw.items.length === 0) return null;
    const items: ParsedAssetPackMember[] = [];
    const seenIds = new Set<string>();
    for (const item of raw.items) {
        if (!isRecord(item)) return null;
        if (typeof item.id !== 'string' || !item.id.trim() || seenIds.has(item.id)) return null;
        if (typeof item.label !== 'string' || !item.label.trim()) return null;
        if (typeof item.mediaType !== 'string' || !ALLOWED_ASSET_MEDIA_TYPES.has(item.mediaType)) return null;
        if (typeof item.contentBase64 !== 'string' || !item.contentBase64.trim()) return null;
        seenIds.add(item.id);
        items.push({
            id: item.id,
            label: item.label.trim(),
            mediaType: item.mediaType,
            contentBase64: item.contentBase64,
        });
    }
    return { version: raw.version, itemType: raw.itemType, items };
}

function memberDataUrl(member: ParsedAssetPackMember): string {
    return `data:${member.mediaType};base64,${member.contentBase64}`;
}

export type DesignPublicPackAssetReader = (
    ref: Readonly<{ packId: string; assetId: string; version: string; label: string }>,
    options: Readonly<{ signal: AbortSignal }>,
) => Promise<Readonly<{ mediaType: string; dataUrl: string }> | null>;

export type DesignMediaSourceResolver = (
    providerId: string,
) => Readonly<{ acquireActionId: string }> | null;

/**
 * Production expression host for the hosted Design page:
 * - Resolves pinned pack assets strictly by exact Artifact `bodyVersion` + payload `version` match,
 *   or via the canonical `readPublicPackAsset` seam for published semver packs (never falling back to latest).
 * - Resolves linked GIFs strictly through the canonical consent decision (`askBeforeLoadingExternalGifs`,
 *   defaulting to fail-closed `true`) and declared `mediaSource` acquire action (never guessing `${pluginId}/acquire`).
 * - Loads installed `asset_pack.v1` picker options lazily on demand (zero mount-time RPCs).
 */
export function createDesignExpressionHost(input: Readonly<{
    executeAction: DesignArtifactExecute;
    binary?: DesignArtifactBinary;
    signal: AbortSignal;
    readPublicPackAsset?: DesignPublicPackAssetReader;
    resolveMediaSource?: DesignMediaSourceResolver;
    resolveLinkedGif?: DesignCommentExpressionHost['resolveLinkedGif'];
    askBeforeLoadingExternalGifs?: boolean | (() => boolean);
}>): DesignCommentExpressionHost {
    const {
        executeAction,
        binary,
        signal,
        readPublicPackAsset,
        resolveMediaSource,
        resolveLinkedGif: canonicalResolveLinkedGif,
        askBeforeLoadingExternalGifs = true,
    } = input;
    const packCache = new Map<string, Promise<ParsedAssetPack | null>>();

    function shouldAskBeforeLoadingExternalGifs(): boolean {
        return typeof askBeforeLoadingExternalGifs === 'function'
            ? askBeforeLoadingExternalGifs()
            : askBeforeLoadingExternalGifs;
    }

    async function readAssetPack(packId: string, version?: string): Promise<ParsedAssetPack | null> {
        const exactBodyVersion = version !== undefined ? parseArtifactBodyVersion(version) : null;
        if (version !== undefined && exactBodyVersion === null) {
            return null;
        }
        const result = await executeAction(
            'artifact.get',
            {
                artifactId: packId,
                ...(exactBodyVersion !== null ? { revision: { bodyVersion: exactBodyVersion } } : {}),
            } as JsonValue,
            { signal },
        );
        if (signal.aborted) return null;
        const parsedArtifact = ArtifactDocumentV1Schema.safeParse(isRecord(result) ? result.artifact : undefined);
        if (!parsedArtifact.success) return null;
        const artifact = parsedArtifact.data;
        if (artifact.header.kind !== ASSET_PACK_ARTIFACT_KIND) return null;
        if (exactBodyVersion !== null && artifact.revision.bodyVersion !== exactBodyVersion) return null;
        let text: string | null = null;
        if (typeof artifact.body === 'string') {
            text = artifact.body;
        } else if (binary) {
            const bytes = await binary.read({ artifactId: artifact.artifactId, revision: artifact.revision }, { signal });
            if (signal.aborted) return null;
            text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        }
        if (!text) return null;
        try {
            const parsed = parseAssetPackPayload(JSON.parse(text));
            if (!parsed) return null;
            if (version !== undefined && parsed.version !== version) return null;
            return parsed;
        } catch {
            return null;
        }
    }

    function readCachedAssetPack(packId: string, version: string): Promise<ParsedAssetPack | null> {
        const cacheKey = `${packId}\u0000${version}`;
        let pending = packCache.get(cacheKey);
        if (!pending) {
            pending = readAssetPack(packId, version).catch(() => null);
            packCache.set(cacheKey, pending);
        }
        return pending;
    }

    return {
        async resolvePackAsset(ref) {
            if (signal.aborted) return null;
            const exactBodyVersion = parseArtifactBodyVersion(ref.version);
            if (exactBodyVersion === null) {
                if (!readPublicPackAsset) return null;
                try {
                    const resolved = await readPublicPackAsset(ref, { signal });
                    return signal.aborted ? null : resolved;
                } catch {
                    return null;
                }
            }
            const pack = await readCachedAssetPack(ref.packId, ref.version);
            if (!pack || signal.aborted) return null;
            const member = pack.items.find((item) => item.id === ref.assetId);
            if (!member) return null;
            return { mediaType: member.mediaType, dataUrl: memberDataUrl(member) };
        },
        async resolveLinkedGif(ref, options) {
            if (signal.aborted) return { unavailable: true };
            if (canonicalResolveLinkedGif) {
                return canonicalResolveLinkedGif(ref, options);
            }
            const source = resolveMediaSource?.(ref.providerId) ?? null;
            if (!source) return { unavailable: true };
            if (shouldAskBeforeLoadingExternalGifs() && options?.consent !== true) {
                return { consentRequired: true };
            }
            try {
                const raw = await executeAction(
                    source.acquireActionId,
                    { itemRef: ref.vendorId } as JsonValue,
                    { signal },
                );
                if (signal.aborted) return { unavailable: true };
                const parsed = PluginMediaSourceAcquireResultV1Schema.safeParse(raw);
                if (!parsed.success || parsed.data.kind !== 'link') return { unavailable: true };
                return { url: parsed.data.url, alt: ref.label, attribution: ref.attribution };
            } catch {
                return { unavailable: true };
            }
        },
        async loadAvailableExpressions() {
            if (signal.aborted) return [];
            try {
                const options: DesignCommentExpressionOption[] = [];
                const seenCursors = new Set<string>();
                let cursor: string | undefined;
                for (;;) {
                    if (signal.aborted) break;
                    const listed = await executeAction(
                        'artifact.list',
                        {
                            kind: ASSET_PACK_ARTIFACT_KIND,
                            ...(cursor !== undefined ? { cursor } : {}),
                        } as JsonValue,
                        { signal },
                    );
                    if (signal.aborted || !isRecord(listed) || !Array.isArray(listed.items)) break;
                    const artifactIds: string[] = [];
                    for (const entry of listed.items) {
                        const artifactId = isRecord(entry) && typeof entry.artifactId === 'string'
                            ? entry.artifactId
                            : isRecord(entry) && typeof entry.id === 'string'
                                ? entry.id
                                : null;
                        if (artifactId) artifactIds.push(artifactId);
                    }
                    const packs = await Promise.all(
                        artifactIds.map((artifactId) => readAssetPack(artifactId).catch(() => null)),
                    );
                    if (signal.aborted) break;
                    for (let index = 0; index < artifactIds.length; index += 1) {
                        const artifactId = artifactIds[index]!;
                        const pack = packs[index];
                        if (!pack || !PICKER_ITEM_TYPES.has(pack.itemType)) continue;
                        for (const member of pack.items) {
                            options.push({
                                label: member.label,
                                expression: {
                                    kind: 'pack_asset',
                                    packId: artifactId,
                                    assetId: member.id,
                                    version: pack.version,
                                    label: member.label,
                                },
                                previewUrl: memberDataUrl(member),
                            });
                        }
                    }
                    const nextCursor = typeof listed.nextCursor === 'string' && listed.nextCursor.length > 0
                        ? listed.nextCursor
                        : undefined;
                    if (!nextCursor || seenCursors.has(nextCursor)) break;
                    seenCursors.add(nextCursor);
                    cursor = nextCursor;
                }
                return options;
            } catch {
                return [];
            }
        },
    };
}
