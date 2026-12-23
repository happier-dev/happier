import { DESIGN_PACKAGE_MIME_V1, decodeDesignPackageV1, type DesignPackageReadOptionsV1 } from './designPackageV1.js';
import { DesignSystemV1Schema, projectDesignMarkdown, projectDesignTokensCss, resolveDesignBreakpoints } from './designSystemV1.js';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

export function decodeDesignSystemContent(body: unknown, bytes?: Uint8Array) {
    return openDesignSystemSnapshot(body, bytes, { includeAssets: false }).system;
}

export function openDesignSystemSnapshot(body: unknown, bytes?: Uint8Array, options?: DesignPackageReadOptionsV1) {
    if (typeof body === 'string') return readDesignSystemSnapshot(body);
    const reference = ArtifactBlobReferenceV1Schema.safeParse(body);
    if (!bytes || !reference.success) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The Design System snapshot could not be opened.' });
    }
    return readDesignSystemSnapshot({ mime: reference.data.mime, bytes }, options);
}

/** Read the portable snapshot after the host has opened the Artifact body and brought its bytes. */
export function readDesignSystemSnapshot(body: string | Readonly<{ mime: string; bytes: Uint8Array }>, options?: DesignPackageReadOptionsV1) {
    if (typeof body !== 'string' && body.mime !== DESIGN_PACKAGE_MIME_V1) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The Design System snapshot could not be opened.' });
    }
    const source = typeof body === 'string' ? { snapshot: body } : decodeDesignPackageV1(body.bytes, options);
    let snapshot: unknown;
    try {
        snapshot = JSON.parse(source.snapshot);
    } catch {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'The Design System snapshot is not valid JSON.' });
    }
    const system = DesignSystemV1Schema.safeParse(snapshot);
    if (!system.success) {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'The Design System snapshot is invalid.' });
    }
    return { system: system.data, ...('assets' in source ? { media: source } : {}) };
}

export type DesignSystemSnapshot = ReturnType<typeof readDesignSystemSnapshot>;

export function readProjectDesignSystem(body: unknown, bytes?: Uint8Array) {
    try { return decodeDesignSystemContent(body, bytes); }
    catch { return null; }
}

export function projectDesignPromptText(body: unknown, bytes?: Uint8Array, projectBreakpoints?: readonly number[]): string | null {
    const system = readProjectDesignSystem(body, bytes);
    if (!system) return null;
    const blocks = system.blocks?.map(block =>
        `- ${block.title} [${block.id}]${block.category ? ` (${block.category})` : ''}${block.description ? `: ${block.description}` : ''}`);
    const assets = Object.entries(system.assetRoles ?? {}).map(([assetId, { role, label }]) =>
        `- ${role}: ${assetId}${label ? ` (${label})` : ''}`);
    return [
        'Project Design System. The following reference material describes design conventions.',
        `Project breakpoints (px): ${resolveDesignBreakpoints(undefined, projectBreakpoints).join(', ')}`,
        projectDesignMarkdown(system),
        projectDesignTokensCss(system.tokenModes),
        blocks?.length ? ['Reusable project blocks. Prefer these when composing matching sections.', ...blocks].join('\n') : '',
        assets.length ? ['Brand kit asset roles. Reuse these project assets where their roles fit.', ...assets].join('\n') : '',
    ].filter(Boolean).join('\n\n');
}
