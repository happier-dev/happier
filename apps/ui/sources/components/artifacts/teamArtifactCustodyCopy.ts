import {
    ARTIFACT_KEY_HANDOFF_REQUIRED_V1, readArtifactKeyHandoffItemsV1, TeamArtifactCustodyReviewV1Schema, type TeamArtifactCustodyLossV1,
} from '@happier-dev/protocol/artifacts/artifactOwnerV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** Titles this App can already open. Items it can't open stay in the count, never as ids. */
function readableTitles(items: readonly TeamArtifactCustodyLossV1[]): string | null {
    const { artifacts } = storage.getState();
    const titles = items.flatMap(({ artifactId }) => {
        const artifact = artifacts[artifactId];
        return artifact?.isDecrypted && artifact.title ? [artifact.title] : [];
    });
    return titles.length > 0 ? joinList(titles) : null;
}

/** Why a step that would lock encrypted Team items was refused, and what to do. */
export function describeKeyHandoffRefusal(code: unknown, body: unknown): string | null {
    if (code !== ARTIFACT_KEY_HANDOFF_REQUIRED_V1) return null;
    const items = readArtifactKeyHandoffItemsV1(code, body);
    return formatKeyHandoffRefusal(items, readableTitles(items));
}

function formatKeyHandoffRefusal(items: readonly TeamArtifactCustodyLossV1[], names: string | null): string {
    return t('teams.members.keyHandoffRequired', { count: Math.max(items.length, 1), names });
}

/** Read the named headers through the exact Home and Account that received the refusal. */
export async function describeScopedKeyHandoffRefusal(
    scope: ServerAccountScope, code: unknown, body: unknown,
): Promise<string | null> {
    if (code !== ARTIFACT_KEY_HANDOFF_REQUIRED_V1) return null;
    const items = readArtifactKeyHandoffItemsV1(code, body);
    if (items.length === 0) return formatKeyHandoffRefusal(items, null);
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try {
            const ids = [...new Set(items.map(item => item.artifactId))];
            const titles = await account.readArtifactTitles(ids);
            const names = items.flatMap(({ artifactId }) => {
                const title = titles.get(artifactId);
                return title ? [title] : [];
            });
            return formatKeyHandoffRefusal(items, names.length > 0 ? joinList(names) : null);
        } finally {
            account.dispose();
        }
    } catch {
        return formatKeyHandoffRefusal(items, null);
    }
}

/** What locks after someone is removed, one sentence per Team. Empty when nothing does. */
export function describeTeamItemsLockedAfter(review: unknown): readonly string[] {
    const parsed = TeamArtifactCustodyReviewV1Schema.safeParse(review).data;
    if (!parsed) return [];
    if (parsed.status === 'unavailable') return [t('homeGovernance.teamItemsLockUnknown')];
    return [...new Set(parsed.items.map(item => item.teamId))].map(teamId => {
        const items = parsed.items.filter(item => item.teamId === teamId);
        return t('homeGovernance.teamItemsLockAfter', { count: items.length, team: parsed.teamNames[teamId] ?? null, names: readableTitles(items) });
    });
}
