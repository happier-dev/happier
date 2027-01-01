import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WORK_BOARD_ITEM_KINDS_V1 = ['session', 'workflow_run', 'workflow', 'machine', 'task'] as const;
export type WorkBoardItemKindV1 = typeof WORK_BOARD_ITEM_KINDS_V1[number];

const IdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

/** A typed reference to one item on a Home. The same id on two Homes is two items. */
export const BoardQualifiedIdV1Schema = lazyZodSchema(() => z.strictObject({
    /** The Home's portable identity (its server identity id, or its profile id when it has none). */
    serverId: IdentifierSchema,
    id: IdentifierSchema,
}));

export const BoardItemRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(['session', 'workflow_run', 'workflow', 'machine']), qualifiedId: BoardQualifiedIdV1Schema }),
    // The plugin owns item identity and all live facts. A page is routing, never identity.
    z.strictObject({ kind: z.literal('task'), qualifiedId: BoardQualifiedIdV1Schema, pluginId: IdentifierSchema }),
]));

export type BoardItemRefV1 = Readonly<{
    kind: Exclude<WorkBoardItemKindV1, 'task'>;
    qualifiedId: Readonly<{ serverId: string; id: string }>;
}> | Readonly<{
    kind: 'task';
    qualifiedId: Readonly<{ serverId: string; id: string }>;
    pluginId: string;
}>;
