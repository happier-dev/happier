import {
    compareSessionListSessionOrderingKeys,
    readSessionListUpdatedOrderingKey,
} from '@/sync/domains/session/listing/sessionListOrderingRules';
import { buildVisibleSessionNavigationEntries, moveSessionMruEntryToFront } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';

type OrderingCandidate = Readonly<{
    id: string;
    serverId?: string | null;
    meaningfulActivityAt?: number | null;
    updatedAt?: number | null;
    createdAt?: number | null;
}>;

export function sortSessionSelectionCandidates<T extends OrderingCandidate>(sessions: ReadonlyArray<T>, navigation?: Readonly<{
    focusedSession?: SessionAddress | null;
    mruOrder?: readonly string[];
}>): T[] {
    const decorated = sessions.map((session) => ({
        session,
        key: {
            updated: readSessionListUpdatedOrderingKey(session),
            createdAt: typeof session.createdAt === 'number' && Number.isFinite(session.createdAt) ? session.createdAt : 0,
            stableId: session.id.trim(),
        },
    }));
    decorated.sort((left, right) => compareSessionListSessionOrderingKeys(left.key, right.key, 'updated'));
    if (!navigation) return decorated.map((entry) => entry.session);

    const entries = buildVisibleSessionNavigationEntries(decorated.map(({ session }) => ({
        type: 'session', sessionId: session.id, serverId: session.serverId,
    })));
    const recentKeys = moveSessionMruEntryToFront({
        order: navigation.mruOrder ?? [],
        activeSessionKey: navigation.focusedSession ? sessionAddressKey(navigation.focusedSession) : null,
        knownSessionEntries: entries, maxEntries: decorated.length,
    });
    const rankByKey = new Map<string, number>();
    for (let index = 0; index < recentKeys.length; index += 1) {
        rankByKey.set(recentKeys[index]!, index);
    }
    const fallbackRank = recentKeys.length;
    const ranked = decorated.map(({ session }) => {
        const addressKey = session.serverId
            ? sessionAddressKey({ serverId: session.serverId, sessionId: session.id })
            : session.id;
        return { session, rank: rankByKey.get(addressKey) ?? fallbackRank };
    });
    ranked.sort((left, right) => left.rank - right.rank);
    return ranked.map((entry) => entry.session);
}
