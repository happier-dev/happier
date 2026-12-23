import {
    normalizeSessionAttachmentUploadPath,
    readStructuredInputMentionSourcesV1,
    sanitizeHappierStructuredInputV1,
    type HappierStructuredInputV1,
} from '@happier-dev/plugin-sdk/sessions';
import { readAgentInputImageReferences, resolveVerifiedAgentInputImages, type AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';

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

/** Verify managed uploads and resolve images delivered as pixels before the native codec. */
export async function resolveCodexBrowserImageStructuredInput(
    value: unknown,
    inputFiles?: AgentSessionInputFilesService,
    signal?: AbortSignal,
): Promise<unknown> {
    const envelope = asRecord(value);
    const listedImages = asRecordArray(envelope?.imageInputs);
    if (listedImages.length === 0 && asRecordArray(envelope?.attachments).length === 0) return value;

    // Use the codec's normalization for managed uploads, including the legacy attachments alias.
    const localImages = readStructuredInput(envelope)?.imageInputs?.filter((image) => image.kind === 'localImage') ?? [];
    // Browser captures and the images of a Workflow step reach the App Server as pixels.
    const isPixelImage = (image: unknown) => asRecord(image)?.kind === 'image'
        || asRecord(asRecord(image)?.provenance)?.kind === 'browserSessionMedia';
    const references = listedImages.some(isPixelImage) ? readAgentInputImageReferences(envelope) : [];
    const pixelImages = references?.filter(isPixelImage);
    const verifiedImages = await resolveVerifiedAgentInputImages(
        pixelImages ? [...pixelImages, ...localImages] : null, inputFiles, { signal },
    );
    if (!pixelImages?.length) return value;

    let pixelIndex = 0;
    const imageInputs = references?.map((image) => {
        if (!isPixelImage(image)) return image;
        const verified = verifiedImages[pixelIndex++]!;
        // The App Server's URL input carries the pixels. Upload references
        // retain their local-image transport.
        return { id: image.id, kind: 'image' as const, url: verified.url, mimeType: verified.mimeType };
    });
    return { ...envelope, imageInputs };
}

function readString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/** Declare the candidate paths for codec normalization. The host service verifies the bytes. */
function readDeclaredLocalImagePaths(envelope: MetadataRecord): ReadonlySet<string> {
    const paths = new Set<string>();
    for (const entry of [
        ...asRecordArray(envelope.imageInputs),
        ...asRecordArray(envelope.attachments),
    ]) {
        const uploadPath = normalizeSessionAttachmentUploadPath(entry.path ?? entry.localPath);
        if (uploadPath) paths.add(uploadPath);
    }
    return paths;
}

function readStructuredInput(value: unknown): HappierStructuredInputV1 | null {
    const envelope = asRecord(value);
    if (!envelope) return null;
    try {
        return sanitizeHappierStructuredInputV1(envelope, {
            allowedLocalImagePaths: readDeclaredLocalImagePaths(envelope),
        });
    } catch {
        // `AgentSessionInput.structuredInput` also carries execution-run intent payloads
        // (see the review plugins' `request.input.structuredInput` readers), which are not Happier
        // structured input. A payload that is not a structured input envelope contributes no turn
        // items instead of failing the turn.
        return null;
    }
}

function readImageInputs(structuredInput: HappierStructuredInputV1 | null): CodexAppServerTurnInputItem[] {
    const imageInputs = asRecordArray(structuredInput?.imageInputs);
    const items: CodexAppServerTurnInputItem[] = [];
    for (const imageInput of imageInputs) {
        const kind = readString(imageInput.kind);
        const localPath = kind === 'localImage' ? readString(imageInput.path) : null;
        if (localPath) {
            items.push({ type: 'localImage', path: localPath });
            continue;
        }
        const url = kind === 'image' ? readString(imageInput.url) : null;
        if (url) {
            items.push({ type: 'image', url });
        }
    }
    return items;
}

export function buildCodexAppServerTurnInput(params: Readonly<{
    text: string;
    structuredInput?: unknown;
}>): CodexAppServerTurnInputItem[] {
    const structuredInput = readStructuredInput(params.structuredInput);
    // D-4: `mentions[]` is the authoritative reference enumeration when present, so a
    // dual-written envelope can never produce a second turn item for the same reference.
    // The host resolver reconstructs provider context into the per-kind arrays before
    // dispatch (D-3/INV-9); an unresolved `mentions[]` contributes no native item here.
    const mentionSources = readStructuredInputMentionSourcesV1(structuredInput);
    const input: CodexAppServerTurnInputItem[] = [{ type: 'text', text: params.text }];

    for (const mention of asRecordArray(mentionSources.vendorPluginMentions)) {
        const mentionPath = readString(mention.vendorPluginRef ?? mention.mentionPath ?? mention.path);
        if (!mentionPath) continue;
        input.push({
            type: 'mention',
            name: readString(mention.label ?? mention.displayName ?? mention.name) ?? mentionPath,
            path: mentionPath,
        });
    }

    for (const skill of asRecordArray(mentionSources.skillMentions)) {
        const path = readString(skill.path);
        const name = readString(skill.name ?? skill.displayName);
        if (!path || !name) continue;
        input.push({ type: 'skill', name, path });
    }

    input.push(...readImageInputs(structuredInput));
    return input;
}
