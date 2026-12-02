import { DESIGN_PACKAGE_MIME_V1, decodeDesignPackageV1 } from './designPackageV1.js';
import { DesignSystemV1Schema, projectDesignMarkdown, projectDesignTokensCss, resolveDesignBreakpoints } from './designSystemV1.js';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';

export function readProjectDesignSystem(body: unknown, bytes?: Uint8Array) {
    let snapshot: unknown;
    try {
        if (typeof body === 'string') {
            snapshot = JSON.parse(body);
        } else {
            const reference = ArtifactBlobReferenceV1Schema.safeParse(body);
            if (!bytes || !reference.success || reference.data.mime !== DESIGN_PACKAGE_MIME_V1) return null;
            snapshot = JSON.parse(decodeDesignPackageV1(bytes, { includeAssets: false }).snapshot);
        }
    } catch { return null; }
    const system = DesignSystemV1Schema.safeParse(snapshot);
    return system.success ? system.data : null;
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
