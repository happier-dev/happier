import {
    normalizeSessionAttachmentUploadPath,
    readStructuredInputMentionSourcesV1,
    sanitizeHappierStructuredInputV1,
    type HappierStructuredInputV1,
} from '@happier-dev/plugin-sdk/sessions';
import {
    assertAgentModelAcceptsImageInput,
    readAgentInputImageReferences,
    resolveVerifiedAgentInputImages,
    type AgentModelImageInput,
    type AgentSessionInputFilesService,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { listCodexAppServerSkills, type CodexAppServerCatalogClient } from './catalog/index.js';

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

/**
 * Verify managed uploads and resolve images the host handed over before the native codec.
 * An image given by address belongs to the sender and passes through.
 */
export async function resolveCodexBrowserImageStructuredInput(
    value: unknown,
    inputFiles: AgentSessionInputFilesService | undefined,
    options: Readonly<{ signal?: AbortSignal; modelImageInput?: AgentModelImageInput }>,
): Promise<unknown> {
    const envelope = asRecord(value);
    const listedImages = asRecordArray(envelope?.imageInputs);
    if (listedImages.length === 0 && asRecordArray(envelope?.attachments).length === 0) return value;

    // Use the codec's normalization for managed uploads, including the legacy attachments alias.
    const normalizedImages = readStructuredInput(envelope)?.imageInputs ?? [];
    const localImages = normalizedImages.filter((image) => image.kind === 'localImage');
    const isBrowserImage = (image: unknown) =>
        asRecord(asRecord(image)?.provenance)?.kind === 'browserSessionMedia';
    const references = listedImages.some(isBrowserImage) ? readAgentInputImageReferences(envelope) : normalizedImages;
    assertAgentModelAcceptsImageInput(references, { modelImageInput: options.modelImageInput });
    const { signal } = options;
    const browserImages = references?.filter(isBrowserImage);
    const verifiedImages = await resolveVerifiedAgentInputImages(
        browserImages ? [...browserImages, ...localImages] : null, inputFiles, { signal },
    );

    let browserIndex = 0;
    let resolved = false;
    const imageInputs = [];
    for (const image of references ?? []) {
        // The host recognizes only the images a Workflow step handed over.
        const verified = isBrowserImage(image) ? verifiedImages[browserIndex++]!
            : image.kind === 'image' ? await inputFiles?.readVerifiedImage(image, { signal }) : null;
        if (verified) resolved = true;
        // The App Server's URL input carries the pixels. Upload references
        // retain their local-image transport.
        imageInputs.push(verified ? { id: image.id, kind: 'image' as const, url: verified.url, mimeType: verified.mimeType } : image);
    }
    return resolved ? { ...envelope, imageInputs } : value;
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

export class CodexSteerSkillUnavailableError extends Error {}

export async function expandCodexSteerSkills(
    input: CodexAppServerTurnInputItem[],
    { client, cwd, signal }: Readonly<{ client: CodexAppServerCatalogClient; cwd: string; signal?: AbortSignal }>,
): Promise<CodexAppServerTurnInputItem[]> {
    const mentions = input.filter(item => item.type === 'skill');

    // Managed Codex expands native Skill items on turn/start. On turn/steer
    // they reach the native user message but their bodies never reach the model.
    try {
        const { skills } = await listCodexAppServerSkills({ client, cwd });
        const enabledByPath = new Map(skills.filter(skill => skill.enabled).map(skill => [skill.path, skill]));
        const selected = new Map<string, { name: string; path: string }>();
        for (const mention of mentions) {
            // The input can contain legacy mention records. Only the running
            // Codex catalog authorizes a path for the native file reader.
            const skill = enabledByPath.get(mention.path);
            if (!skill || skill.name !== mention.name) throw new CodexSteerSkillUnavailableError();
            selected.set(skill.path, skill);
        }
        const skillText = await Promise.all([...selected.values()].map(async ({ name, path }) => {
            const response = asRecord(await client.request('fs/readFile', { path }));
            const encoded = readString(response?.dataBase64);
            if (!encoded) throw new CodexSteerSkillUnavailableError();
            const body = Buffer.from(encoded, 'base64').toString('utf8');
            return { type: 'text' as const, text: `<skill>\n<name>${name}</name>\n<path>${path}</path>\n${body}\n</skill>` };
        }));
        return [...input.filter(item => item.type !== 'skill'), ...skillText];
    } catch {
        signal?.throwIfAborted();
        throw new CodexSteerSkillUnavailableError();
    }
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
