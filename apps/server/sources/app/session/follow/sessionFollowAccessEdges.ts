import { evaluateCurrentSessionContextPairsInTx } from '@/app/session/access/sessionContextInjection';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { hasSessionFollowSessionSource } from './sessionFollowSourceIdentity';

export type SessionFollowAccessEdge = Readonly<{
    sourceSessionId: string;
    destinationSessionId: string;
}>;

/** Evaluate the final audience of each Session-to-Session relationship once. */
export async function readUnsafeSessionFollowAccessEdgesInTx(tx: Tx, sessionIds: readonly string[], relation?: 'follower' | 'manager') {
    const followers = new Map<string, SessionFollowAccessEdge>();
    const managers = new Map<string, SessionFollowAccessEdge>();
    for (const chunk of portableQueryChunks({ values: [...new Set(sessionIds)], bindingsPerValue: 2, fixedBindings: 3 })) {
        const ids = [...chunk];
        const rows = await tx.sessionFollowEdge.findMany({
            where: {
                relation: relation ?? { in: ['follower', 'manager'] },
                OR: [{ sourceSessionId: { in: ids } }, { destinationSessionId: { in: ids } }],
            },
            select: { relation: true, sourceSessionId: true, destinationSessionId: true },
        });
        for (const row of rows.filter(hasSessionFollowSessionSource)) {
            const edges = row.relation === 'manager' ? managers : followers;
            const { sourceSessionId, destinationSessionId } = row;
            edges.set(JSON.stringify([sourceSessionId, destinationSessionId]), { sourceSessionId, destinationSessionId });
        }
    }
    const pairs = new Map([...followers, ...managers]);
    if (pairs.size === 0) return { followers: [], managers: [] };
    const decisions = await evaluateCurrentSessionContextPairsInTx(tx, [...pairs.values()]);
    const unsafe = [...pairs.keys()].filter((_key, index) => !decisions[index]?.ok);
    return {
        followers: unsafe.flatMap(key => followers.get(key) ?? []),
        managers: unsafe.flatMap(key => managers.get(key) ?? []),
    };
}
