import { WorkflowDefinitionArtifactHeaderV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { ArtifactHeader } from './artifactTypes';

const ARTIFACT_HEADER_DEFAULT_VERSION = 1;
const ARTIFACT_HEADER_MAX_VERSION = 1;
const UNSAFE_HEADER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_HEADER_KEYS = new Set(['v', 'kind', 'title', 'sessions', 'draft']);

function sanitizeArtifactHeaderPassthrough(header: Record<string, unknown>): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(header)) {
        if (UNSAFE_HEADER_KEYS.has(key) || RESERVED_HEADER_KEYS.has(key)) {
            continue;
        }
        sanitized[key] = header[key];
    }
    return sanitized;
}

function sanitizeArtifactHeaderVersion(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return ARTIFACT_HEADER_DEFAULT_VERSION;
    }
    const normalized = Math.floor(value);
    if (normalized < ARTIFACT_HEADER_DEFAULT_VERSION || normalized > ARTIFACT_HEADER_MAX_VERSION) {
        return ARTIFACT_HEADER_DEFAULT_VERSION;
    }
    return normalized;
}

/** Presentation projection only. Strict readers and storage writers consume the raw header. */
export function projectArtifactHeaderForDisplay(header: Readonly<Record<string, unknown>>): ArtifactHeader {
    // Authored titles follow each kind owner's header (Workflow metadata, Role name).
    // Project them without changing the raw header that strict readers and writes consume.
    const workflow = header.kind === 'workflow-definition.v1'
        ? WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(header)
        : null;
    const title = workflow?.success ? workflow.data.metadata.title
        : header.kind === 'role.v1' && typeof header.name === 'string' && header.name.length > 0 ? header.name
        : typeof header.title === 'string' ? header.title : null;
    const v = sanitizeArtifactHeaderVersion(header.v);
    const kindRaw = typeof header.kind === 'string' ? header.kind.trim() : '';
    const sessions = Array.isArray(header.sessions)
        ? header.sessions.map((value: unknown) => String(value ?? '').trim()).filter(Boolean)
        : undefined;
    return {
        ...sanitizeArtifactHeaderPassthrough(header), v, kind: kindRaw || 'artifact.legacy', title,
        ...(sessions ? { sessions } : {}),
        ...(typeof header.draft === 'boolean' ? { draft: header.draft } : {}),
    };
}
