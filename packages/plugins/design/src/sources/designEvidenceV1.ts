import { z } from 'zod/v4';
import { DesignTokenModesV1Schema } from '../artifacts/designSystemV1.js';

export const DESIGN_ASPECTS = ['voice', 'colors', 'typography', 'spacing', 'shape', 'components'] as const;
export const DesignAspectV1Schema = z.enum(DESIGN_ASPECTS);
export type DesignAspectV1 = z.infer<typeof DesignAspectV1Schema>;
export const DesignSourceKindV1Schema = z.enum(['repo', 'website', 'window', 'screenshot', 'registry']);

export const DesignEvidenceV1Schema = z.strictObject({
    v: z.literal(1),
    id: z.string().regex(/^[a-f0-9]{64}$/u),
    source: DesignSourceKindV1Schema,
    locator: z.string().min(1),
    revision: z.string().min(1),
    license: z.string().optional(),
    completeness: z.enum(['complete', 'partial']),
    aspects: z.partialRecord(DesignAspectV1Schema, z.strictObject({
        origin: z.enum(['declared', 'observed', 'inferred']),
        markdown: z.string().optional(),
        modes: DesignTokenModesV1Schema,
    })),
});

export type DesignEvidenceV1 = z.infer<typeof DesignEvidenceV1Schema>;
