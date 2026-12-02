import { z } from 'zod/v4';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { designCssCustomPropertyPattern, designId, DesignLayerTreeV1Schema, isDesignCssValue } from './designMarkup.js';

export { ProjectDesignBreakpointsV1Schema as DesignBreakpointsV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
export const DEFAULT_DESIGN_BREAKPOINTS = [1440, 390] as const;

export function resolveDesignBreakpoints(work?: readonly number[], project?: readonly number[], account?: readonly number[]): readonly number[] {
    return work ?? project ?? account ?? DEFAULT_DESIGN_BREAKPOINTS;
}

export type DesignBreakpointProjection = Readonly<{
    breakpoints: readonly number[];
    personalBreakpoints: readonly number[];
}>;

/** Personal widths are a viewer preference. They can overlay either generated or explicit Work viewports. */
export function projectDesignBreakpoints(input: Readonly<{
    work?: readonly number[]; project?: readonly number[]; account?: readonly number[]; alwaysIncludePersonal?: boolean;
}>): DesignBreakpointProjection {
    return {
        breakpoints: resolveDesignBreakpoints(input.work, input.project, input.account),
        personalBreakpoints: input.alwaysIncludePersonal ? input.account ?? [] : [],
    };
}

export const DesignTokensV1Schema = z.record(z.string().regex(designCssCustomPropertyPattern), z.string().refine(isDesignCssValue));
export const DesignTokenModeV1Schema = z.strictObject({
    id: designId, name: z.string().min(1), kind: z.enum(['light', 'dark', 'custom']), tokens: DesignTokensV1Schema,
});
export const DesignTokenModesV1Schema = z.array(DesignTokenModeV1Schema)
    .refine(modes => new Set(modes.map(mode => mode.id)).size === modes.length);
export type DesignTokenModeV1 = z.infer<typeof DesignTokenModeV1Schema>;

export const DesignSystemV1Schema = z.strictObject({
    v: z.literal(1), kind: z.literal(DESIGN_SYSTEM_ARTIFACT_KIND_V1),
    designMarkdown: z.string(), tokenModes: DesignTokenModesV1Schema,
    provenance: z.array(z.strictObject({ source: z.string(), revision: z.string(), attributes: z.array(z.string()) })),
    specimens: z.array(z.strictObject({ id: designId, title: z.string(), layerTree: DesignLayerTreeV1Schema })),
    assets: z.array(designId),
});
export type DesignSystemV1 = z.infer<typeof DesignSystemV1Schema>;

export function projectDesignTokenModeSelector(id: string): string {
    const escapedId = id.replace(/[\u0000-\u0020"\\]/gu, char => `\\${char.codePointAt(0)!.toString(16)} `);
    return `[data-design-mode="${escapedId}"]`;
}

export function projectDesignTokensCss(modes: readonly DesignTokenModeV1[]): string {
    return modes.map(mode => {
        const declarations = Object.entries(mode.tokens).sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => `  ${key}: ${value};`).join('\n');
        return `${projectDesignTokenModeSelector(mode.id)} {\n${declarations}\n}`;
    }).join('\n');
}

export function projectDesignMarkdown(system: DesignSystemV1): string {
    return system.designMarkdown;
}
