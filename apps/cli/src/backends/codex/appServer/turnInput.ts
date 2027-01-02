import {
    readHappierStructuredInputV1FromMeta,
    readStructuredInputMentionSourcesV1,
    type HappierStructuredInputV1Envelope,
} from '@happier-dev/protocol';

type MetadataRecord = Record<string, unknown>;

export type CodexAppServerTurnInputItem =
    | Readonly<{ type: 'text'; text: string }>
    | Readonly<{ type: 'mention'; name: string; path: string }>
    | Readonly<{ type: 'skill'; name: string; path: string }>
    | Readonly<{ type: 'image'; url: string }>
    | Readonly<{ type: 'localImage'; path: string }>;

function asRecord(value: unknown): MetadataRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as MetadataRecord : null;
}

function asRecordArray(value: unknown): MetadataRecord[] {
    return Array.isArray(value) ? value.map(asRecord).filter((entry): entry is MetadataRecord => Boolean(entry)) : [];
}

function readString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeAttachmentPath(value: unknown): string | null {
    const path = readString(value);
    return path ? path.replace(/[\\]+/g, '/') : null;
}

function collectTrustedLocalImagePaths(
    metadata: MetadataRecord | null,
    explicitPaths: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
    const trusted = new Set<string>();
    for (const path of explicitPaths ?? []) {
        const normalized = normalizeAttachmentPath(path);
        if (normalized) trusted.add(normalized);
    }

    return trusted.size > 0 ? trusted : undefined;
}

function readAttachmentInputs(envelope: HappierStructuredInputV1Envelope | null): CodexAppServerTurnInputItem[] {
    const attachments = asRecordArray(envelope?.imageInputs).concat(asRecordArray(envelope?.attachments));
    const items: CodexAppServerTurnInputItem[] = [];
    for (const attachment of attachments) {
        const mimeType = readString(attachment.mimeType);
        const kind = readString(attachment.kind);
        if (kind !== 'image' && !mimeType?.toLowerCase().startsWith('image/')) {
            continue;
        }
        const localPath = readString(attachment.localPath ?? attachment.path);
        if (localPath) {
            items.push({ type: 'localImage', path: localPath });
            continue;
        }
        const url = readString(attachment.url);
        if (url) {
            items.push({ type: 'image', url });
        }
    }
    return items;
}

const LEGACY_ATTACHMENT_HEADER =
    'Attachments: open and analyze these files before answering. Relative paths are relative to the session working directory, not your home directory.';

function extractAttachmentBulletPath(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) return null;
    const rest = trimmed.slice(2).trim();
    const metaStart = rest.indexOf(' (');
    const rawPath = metaStart >= 0 ? rest.slice(0, metaStart) : rest;
    return normalizeAttachmentPath(rawPath);
}

function rewriteInlinedImageAttachmentPrompt(
    text: string,
    inlinedImagePaths: ReadonlySet<string>,
): string {
    if (inlinedImagePaths.size === 0 || !text.includes('[attachments]')) {
        return text;
    }

    const blockPattern = /\[attachments\]\r?\n([\s\S]*?)\r?\n\[\/attachments\]/g;
    let removedAny = false;
    let hasRemainingBullets = false;

    const rewrittenBlocks = text.replace(blockPattern, (fullMatch, body: string) => {
        const lines = body.split(/\r?\n/);
        const bulletLines = lines.filter((line) => line.trim().startsWith('- '));
        if (bulletLines.length === 0) return fullMatch;

        const keptLines = lines.filter((line) => {
            const path = extractAttachmentBulletPath(line);
            if (!path) return true;
            if (inlinedImagePaths.has(path)) {
                removedAny = true;
                return false;
            }
            return true;
        });

        const remainingBullets = keptLines.filter((line) => line.trim().startsWith('- '));
        if (remainingBullets.length > 0) {
            hasRemainingBullets = true;
            return `[attachments]\n${keptLines.join('\n')}\n[/attachments]`;
        }
        return '';
    });

    if (!removedAny) return text;

    let result = rewrittenBlocks;
    if (!hasRemainingBullets) {
        result = result.replace(
            LEGACY_ATTACHMENT_HEADER,
            'Attachments: the image attachment(s) are already included inline in this message; analyze them directly and do not call view_image or file-read tools on those paths.',
        );
    }
    return result.replace(/\n{3,}/g, '\n\n').trim();
}

export function buildCodexAppServerTurnInput(params: Readonly<{
    text: string;
    metadata?: unknown;
    trustedLocalImagePaths?: ReadonlySet<string>;
}>): CodexAppServerTurnInputItem[] {
    const metadataRecord = asRecord(params.metadata);
    const trustedLocalImagePaths = collectTrustedLocalImagePaths(metadataRecord, params.trustedLocalImagePaths);
    // The canonical meta reader owns envelope sanitization and the meta-root alias fold
    // (SB-9). It replaces this module's own re-read plus the `.concat()` that had no dedupe.
    const envelope = metadataRecord
        ? readHappierStructuredInputV1FromMeta(metadataRecord, {
            allowedLocalImagePaths: trustedLocalImagePaths,
        })
        : null;
    // D-4: `mentions[]` is the authoritative reference enumeration when present, so a
    // dual-written envelope can never produce a second turn item for the same reference.
    // The host resolver reconstructs provider context into the per-kind arrays before
    // dispatch (D-3/INV-9); an unresolved `mentions[]` contributes no native item here.
    const mentionSources = readStructuredInputMentionSourcesV1(envelope);
    const attachmentItems = readAttachmentInputs(envelope);
    const inlinedImagePaths = new Set<string>();
    for (const item of attachmentItems) {
        if (item.type !== 'localImage') continue;
        const normalized = normalizeAttachmentPath(item.path);
        if (normalized) inlinedImagePaths.add(normalized);
    }
    const text = rewriteInlinedImageAttachmentPrompt(params.text, inlinedImagePaths);
    const input: CodexAppServerTurnInputItem[] = [{ type: 'text', text }];

    for (const mention of mentionSources.vendorPluginMentions) {
        const path = readString(mention.vendorPluginRef ?? mention.mentionPath ?? mention.path);
        if (!path) continue;
        input.push({
            type: 'mention',
            name: readString(mention.label ?? mention.displayName ?? mention.name) ?? path,
            path,
        });
    }

    for (const skill of mentionSources.skillMentions) {
        const path = readString(skill.path);
        const name = readString(skill.name ?? skill.displayName);
        if (!path || !name) continue;
        input.push({ type: 'skill', name, path });
    }

    input.push(...attachmentItems);
    return input;
}
