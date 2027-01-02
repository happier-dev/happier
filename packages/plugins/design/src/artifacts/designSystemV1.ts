import { z } from 'zod';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { designCssCustomPropertyPattern, designId, DesignLayerTreeV1Schema, isDesignCssValue, sameDesignLayerTree } from './designMarkup.js';

import { DesignParametersV1Schema, type DesignParameterV1 } from './designParameterSchema.js';

export { ProjectDesignBreakpointsV1Schema as DesignBreakpointsV1Schema } from '@happier-dev/plugin-sdk/actions';
export const DEFAULT_DESIGN_BREAKPOINTS = [1440, 390] as const;

export const PERSONAL_DESIGN_LIBRARY_TITLE = 'Personal library';

export function designLibraryCreationHeader(title: string) {
    return {
        kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
        title,
        ...(title === PERSONAL_DESIGN_LIBRARY_TITLE ? { designPersonalLibrary: true } : {}),
    };
}

export function isPersonalDesignLibraryHeader(header: Readonly<Record<string, unknown>>) {
    // Older Studios created Personal libraries with only the default title.
    return header.designPersonalLibrary === true || header.title === PERSONAL_DESIGN_LIBRARY_TITLE;
}

export function resolveDesignBreakpoints(work?: readonly number[], project?: readonly number[], account?: readonly number[]): readonly number[] {
    return work ?? project ?? account ?? DEFAULT_DESIGN_BREAKPOINTS;
}

export const DesignBreakpointProjectionSchema = z.strictObject({
    breakpoints: z.array(z.number().positive()), personalBreakpoints: z.array(z.number().positive()),
});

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

export const DesignTokensV1Schema = z.record(z.string().regex(designCssCustomPropertyPattern), z.string().refine(isDesignCssValue, { message: 'Use a supported CSS value.' }));
export const DesignTokenModeV1Schema = z.strictObject({
    id: designId, name: z.string().min(1), kind: z.enum(['light', 'dark', 'custom']), tokens: DesignTokensV1Schema,
});
export const DesignTokenModesV1Schema = z.array(DesignTokenModeV1Schema)
    .refine(modes => new Set(modes.map(mode => mode.id)).size === modes.length, { message: 'Theme mode IDs must be unique.' });
export type DesignTokenModeV1 = z.infer<typeof DesignTokenModeV1Schema>;

export const DesignBlockV1Schema = z.strictObject({
    id: designId, title: z.string().min(1), category: z.string().optional(), description: z.string().optional(),
    revision: z.number().int().positive(), layerTree: DesignLayerTreeV1Schema,
    parameters: DesignParametersV1Schema.optional(),
});
export type DesignBlockV1 = z.infer<typeof DesignBlockV1Schema>;

export function hasDesignBlockUpdate(placedRevision: number, currentRevision: number): boolean {
    return placedRevision !== currentRevision;
}

export function designBlockAssetIds(tree: DesignBlockV1['layerTree'], parameters?: readonly DesignParameterV1[]): string[] {
    const ids = new Set<string>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind === 'element' && layer.tag === 'img' && layer.assetId !== undefined) ids.add(layer.assetId);
    }
    for (const parameter of parameters ?? []) {
        if (parameter.kind === 'image' && parameter.defaultAssetId) ids.add(parameter.defaultAssetId);
    }
    return [...ids];
}

export const DesignSystemV1Schema = z.strictObject({
    v: z.literal(1), kind: z.literal(DESIGN_SYSTEM_ARTIFACT_KIND_V1),
    designMarkdown: z.string(), tokenModes: DesignTokenModesV1Schema,
    provenance: z.array(z.strictObject({ source: z.string(), revision: z.string(), attributes: z.array(z.string()) })),
    specimens: z.array(z.strictObject({ id: designId, title: z.string(), layerTree: DesignLayerTreeV1Schema })),
    assets: z.array(designId),
    blocks: z.array(DesignBlockV1Schema).optional(),
    assetRoles: z.record(designId, z.strictObject({
        role: z.enum(['logo-light', 'logo-dark', 'mark', 'font', 'background', 'other']),
        label: z.string().optional(),
    })).optional(),
}).superRefine((system, ctx) => {
    const assets = new Set(system.assets);
    const blockIds = new Set<string>();
    system.blocks?.forEach((block, index) => {
        if (blockIds.has(block.id)) {
            ctx.addIssue({ code: 'custom', path: ['blocks', index, 'id'], message: 'Design block IDs must be unique.' });
        }
        blockIds.add(block.id);
        if (designBlockAssetIds(block.layerTree, block.parameters).some(id => !assets.has(id))) {
            ctx.addIssue({ code: 'custom', path: ['blocks', index, 'layerTree'], message: 'Block images must reference System assets.' });
        }
    });
});
export type DesignSystemV1 = z.infer<typeof DesignSystemV1Schema>;

/** New content advances in the receiving System's history, including after a block is removed and reintroduced. */
export function nextDesignBlockRevision(nextBodyVersion: number, previousRevision = 0): number {
    return Math.max(nextBodyVersion, previousRevision + 1);
}

export function replaceDesignSystem(current: DesignSystemV1 | undefined, incoming: DesignSystemV1, nextBodyVersion: number): DesignSystemV1 {
    if (!incoming.blocks?.length) return incoming;
    const previousBlocks = new Map(current?.blocks?.map(block => [block.id, block]));
    return {
        ...incoming,
        blocks: incoming.blocks.map(block => {
            const previous = previousBlocks.get(block.id);
            if (!previous) return { ...block, revision: nextDesignBlockRevision(nextBodyVersion) };
            const { revision, layerTree, ...details } = block;
            const { revision: previousRevision, layerTree: previousTree, ...previousDetails } = previous;
            const unchanged = sameDesignLayerTree(previousTree, layerTree) && pluginJsonValuesEqual(previousDetails, details);
            return { ...block, revision: unchanged ? previousRevision : nextDesignBlockRevision(nextBodyVersion, previousRevision) };
        }),
    };
}

export function projectDesignTokenModeSelector(id: string): string {
    const escapedId = id.replace(/[\u0000-\u0020"\\]/gu, char => `\\${char.codePointAt(0)!.toString(16)} `);
    return `[data-design-mode="${escapedId}"]`;
}

export function readProjectedDesignTokenModeId(selector: string): string | undefined {
    const encoded = /^\[data-design-mode="((?:[^"\\]|\\[0-9a-f]{1,6} )+)"\]$/iu.exec(selector)?.[1];
    if (encoded === undefined) return undefined;
    const id = encoded.replace(/\\([0-9a-f]{1,6}) /giu, (_, hex: string) => {
        const code = Number.parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    });
    const parsed = designId.safeParse(id);
    return parsed.success ? parsed.data : undefined;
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
