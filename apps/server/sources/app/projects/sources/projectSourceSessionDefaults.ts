import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ProjectSessionDefaultsV1Schema } from '@happier-dev/protocol/projects/projectSessionDefaultsV1';
import type { ProjectSessionDefaultsLeafV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsStorageV1';
import type { ProjectSourcesUpdateInputV1, ProjectSourcesFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { replaceStoredSessionDefaultsV1 } from '@happier-dev/protocol/teams';
import { validateLeveledPluginChoicesInTx } from '@/app/plugins/availability/validateLeveledPluginChoices';
import { managedPlacementAudienceInTx } from '@/app/teams/managedPlacementAudience';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

const storedDefaults = createStoredReadSchema(ProjectSessionDefaultsV1Schema);
type LeafRead = Readonly<{ ok: true; sessionDefaults?: ProjectSessionDefaultsLeafV1 }>
    | Readonly<{ ok: false; error: 'source_invalid' }>;

const missingLeaf = { ok: true } as const;

function projectDefaults(row: Readonly<{ revision: number; defaults: unknown }> | undefined | null): LeafRead {
    if (!row) return missingLeaf;
    if (row.defaults === null) return { ok: true, sessionDefaults: { revision: row.revision, defaults: null } };
    const defaults = storedDefaults.safeParse(row.defaults);
    return defaults.success ? { ok: true, sessionDefaults: { revision: row.revision, defaults: defaults.data } }
        : { ok: false, error: 'source_invalid' };
}

/** Called only after Source admission; metadata lists never reach this leaf. */
export async function readProjectSourceSessionDefaultsInTx(tx: Tx, sourceId: string): Promise<LeafRead> {
    return projectDefaults(await tx.projectSourceSessionDefaults.findUnique({ where: { sourceId }, select: { revision: true, defaults: true } }));
}

export async function readProjectSourcesSessionDefaultsInTx(tx: Tx, sourceIds: readonly string[]): Promise<ReadonlyMap<string, LeafRead>> {
    const result = new Map<string, LeafRead>();
    for (const ids of portableQueryChunks({ values: sourceIds, bindingsPerValue: 1 })) {
        const rows = await tx.projectSourceSessionDefaults.findMany({ where: { sourceId: { in: [...ids] } },
            select: { sourceId: true, revision: true, defaults: true } });
        for (const row of rows) result.set(row.sourceId, projectDefaults(row));
    }
    return result;
}

/** Parent Source lock owns first insertion; prepare all refusals before either record is mutated. */
export async function prepareProjectSourceSessionDefaultsInTx(tx: Tx, input: Readonly<{
    sourceId: string;
    actorAccountId: string;
    patch: NonNullable<ProjectSourcesUpdateInputV1['patch']['sessionDefaults']>;
    audience: () => Promise<readonly string[]>;
}>): Promise<Readonly<{ ok: true; sessionDefaults: ProjectSessionDefaultsLeafV1; write: (() => Promise<void>) | null }> | ProjectSourcesFailureV1> {
    const row = await tx.projectSourceSessionDefaults.findUnique({ where: { sourceId: input.sourceId }, select: { revision: true, defaults: true } });
    const previous = projectDefaults(row);
    if (!previous.ok) return previous;
    const revision = previous.sessionDefaults?.revision ?? 'absent';
    if (revision !== input.patch.expectedRevision) return { ok: false, error: 'source_conflict' };
    const replacement = replaceStoredSessionDefaultsV1(row?.defaults, input.patch.defaults, ProjectSessionDefaultsV1Schema.shape);
    if (previous.sessionDefaults && sameStrictJsonValue(row?.defaults, replacement)) {
        return { ok: true, sessionDefaults: previous.sessionDefaults, write: null };
    }
    const error = await validateLeveledPluginChoicesInTx(tx, input.actorAccountId, [{
        place: 'project', previous: previous.sessionDefaults?.defaults?.settings, next: input.patch.defaults?.settings,
    }]);
    if (error) return { ok: false, error };
    const placement = input.patch.defaults?.placement;
    if (placement?.kind === 'machine' && !sameStrictJsonValue(previous.sessionDefaults?.defaults?.placement, placement)) {
        const accountIds = await input.audience();
        const admitted = await managedPlacementAudienceInTx(tx, { kind: 'accounts', accountIds }, placement);
        if (!admitted.ok) return admitted;
    }
    const sessionDefaults = { revision: revision === 'absent' ? 1 : revision + 1, defaults: replacement === null ? null : storedDefaults.parse(replacement) };
    return { ok: true, sessionDefaults, write: async () => {
        const defaults = replacement === null ? prismaRuntime.DbNull
            : JSON.parse(JSON.stringify(replacement)) as import('@prisma/client').Prisma.InputJsonValue;
        if (revision === 'absent') {
            await tx.projectSourceSessionDefaults.create({ data: { sourceId: input.sourceId, defaults } });
        } else {
            const written = await tx.projectSourceSessionDefaults.updateMany({
                where: { sourceId: input.sourceId, revision }, data: { defaults, revision: { increment: 1 } },
            });
            if (written.count !== 1) throw new Error('Project Session defaults CAS lost its Source lock');
        }
    } };
}
