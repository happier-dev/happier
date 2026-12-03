import { DESIGN_PACKAGE_MIME_V1, decodeDesignPackageV1 } from './designPackageV1.js';
import { DesignSystemV1Schema, projectDesignMarkdown, projectDesignTokensCss, resolveDesignBreakpoints } from './designSystemV1.js';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

export function decodeDesignSystemContent(body: unknown, bytes?: Uint8Array) {
    let text: string;
    if (typeof body === 'string') {
        text = body;
    } else {
        const reference = ArtifactBlobReferenceV1Schema.safeParse(body);
        if (!bytes || !reference.success || reference.data.mime !== DESIGN_PACKAGE_MIME_V1) {
            throw new PluginError({ code: 'design_content_unavailable', message: 'The Design System snapshot could not be opened.' });
        }
        text = decodeDesignPackageV1(bytes, { includeAssets: false }).snapshot;
    }
    let snapshot: unknown;
    try {
        snapshot = JSON.parse(text);
    } catch {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'The Design System snapshot is not valid JSON.' });
    }
    const system = DesignSystemV1Schema.safeParse(snapshot);
    if (!system.success) {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'The Design System snapshot is invalid.' });
    }
    return system.data;
}

export function readProjectDesignSystem(body: unknown, bytes?: Uint8Array) {
    try { return decodeDesignSystemContent(body, bytes); }
    catch { return null; }
}

export function projectDesignPromptText(body: unknown, bytes?: Uint8Array, projectBreakpoints?: readonly number[]): string | null {
    const system = readProjectDesignSystem(body, bytes);
    if (!system) return null;
    return [
        'Project Design System. The following reference material describes design conventions.',
        `Project breakpoints (px): ${resolveDesignBreakpoints(undefined, projectBreakpoints).join(', ')}`,
        projectDesignMarkdown(system),
        projectDesignTokensCss(system.tokenModes),
    ].filter(Boolean).join('\n\n');
}
