import type { TeamArtifactCustodyReviewV1 } from '../../artifacts/artifactOwnerV1.js';
import { HomeAccountDetailV1Schema } from '../../home/governance/accounts.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { TeamDirectorySourceRemovalPreflightV1Schema } from '../../teams/directory/v1.js';
import type { ActionId } from '../actionIds.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';

/**
 * Encrypted Team items that nobody who manages the Team could open after this step. Home decides them; a person reads
 * them before the step proceeds. Null where the step strands nothing. A failed read never blocks offboarding: the
 * review says it could not check.
 */
export async function readTeamArtifactCustodyReview(deps: Pick<ActionExecutorDeps, 'homeDomainAction'>, actionId: ActionId,
  input: unknown, context: ActionExecutorContext): Promise<TeamArtifactCustodyReviewV1 | null> {
  if (actionId !== 'home.accounts.disable' && actionId !== 'teams.directory.sources.remove' || !deps.homeDomainAction) return null;
  const read = async (readId: 'home.accounts.get' | 'teams.directory.sources.remove.preview', readInput: unknown) =>
    await deps.homeDomainAction!({ actionId: readId, input: readInput, context, ...(context.signal ? { signal: context.signal } : {}) });
  try {
    if (actionId === 'home.accounts.disable') {
      const detail = HomeAccountDetailV1Schema.parse(await read('home.accounts.get',
        { accountId: readRecord(input).accountId, includeDisableImpact: true }));
      const items = detail.teamArtifactCustodyLoss ?? [];
      return items.length === 0 ? null : { status: 'known', items,
        teamNames: Object.fromEntries(detail.teams.filter(team => items.some(item => item.teamId === team.teamId)).map(team => [team.teamId, team.name])) };
    }
    const preview = TeamDirectorySourceRemovalPreflightV1Schema.parse(await read('teams.directory.sources.remove.preview', input));
    const items = preview.teamArtifactCustodyLoss ?? [];
    return items.length === 0 ? null : { status: 'known', items, teamNames: {} };
  } catch {
    context.signal?.throwIfAborted();
    return { status: 'unavailable' };
  }
}
