import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import {
  TEAM_SHARED_USAGE_NAMES_PATH_V1,
  TEAM_USAGE_NAMES_PATH_V1,
  TeamSharedUsageNamesV1Schema,
  TeamUsageNamesV1Schema,
  TeamUsageNamesWriteV1Schema,
  TeamUsageProjectNamesV1Schema,
  TeamUsageSessionTitlesV1Schema,
  teamUsageNamesBindingV1,
  type TeamUsageNameListV1,
  type TeamUsageProjectNamesV1,
  type TeamUsageSessionTitlesV1,
} from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { projectUsageOptionFacts, resolveUsageProjectTitles } from '@happier-dev/protocol/usage/usageFilterOptions';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { createProjectAnchorOfKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { log } from '@/log';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readProjectAccountWorkspaceRefs, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { captureActionAccountTransport, captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createPrivateLabelClientForActionAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { TeamActionOutcome } from '@/sync/ops/teams/teamActionClient';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';

/**
 * The names behind a member's own shared usage. Only the member's App knows them all, so it writes them, as private
 * labels for the member and the Team's owners and admins. The page that lets them choose shows the same names.
 */

/** What owners and admins get to read about these Projects: the name and the repository, no folder and no computer. */
export function describeTeamUsageProjects(
  keys: readonly string[], rows: Pick<ProjectAccountRowsSnapshot, 'workspaceRefs' | 'organizations'>, serverId: string,
): TeamUsageProjectNamesV1 {
  const normalizeServerId = resolveServerProfileScopeIdForIdentifier;
  const anchorOf = createProjectAnchorOfKeyV1(rows.workspaceRefs, { normalizeServerId });
  const { projectGroups, hiddenProjectGroups } = projectProjectListV1({ serverId, normalizeServerId,
    workspaceRefs: rows.workspaceRefs, organizations: rows.organizations });
  const groups = [...projectGroups, ...hiddenProjectGroups];
  const facts = projectUsageOptionFacts(groups, rows.organizations);
  const repositories = new Map(groups.map((group) => {
    const known = group.items.flatMap((ref) => ref.repositoryIdentity ? [ref.repositoryIdentity] : []);
    // Checkouts of several repositories in one Project: none of them is the Project's own.
    return [group.projectKey.projectKey, known.every((one) => sameScmHostingRepositoryIdentity(one, known[0])) ? known[0] : undefined];
  }));
  return Object.fromEntries(keys.map((key) => {
    const anchor = anchorOf(serverId, key);
    const repository = repositories.get(anchor);
    // Asked one by one: together, equal names would be told apart by folder or computer, which nobody chose to share.
    // Only an opened Project's own label goes in. Everything else would be called after its folder: a Project without a
    // label here, and one known only from an Agent's history by the computer that read it.
    const label = repositories.has(anchor) ? facts.get(anchor)?.label : undefined;
    const name = resolveUsageProjectTitles(new Map([[anchor, anchor]]), label ? { projectFacts: new Map([[anchor, { label }]]) } : {}).get(anchor);
    return [key, { name: name ?? null, anchor, ...(repository ? { repository } : {}) }];
  }));
}

/** Null when this device can't read the member's Projects now: they would all be left without a name. */
export async function readTeamUsageProjectNames(
  account: LazyActionAccountContext, keys: readonly string[],
): Promise<TeamUsageProjectNamesV1 | null> {
  const rows = await createUiProjectAccountRowsClient(account).read(undefined, (held) => held.coverage === 'complete');
  account.assertCurrent();
  return readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) ? describeTeamUsageProjects(keys, rows, account.serverId) : null;
}

/** The titles of the member's own Sessions. One that can't be read now is left out and asked for again another day. */
export async function readTeamUsageSessionTitles(
  account: LazyActionAccountContext, sessionIds: readonly string[],
): Promise<TeamUsageSessionTitlesV1> {
  if (sessionIds.length === 0) return {};
  const snapshots = await runWithServerRequestAuthorityForServerAccountScope({ scope: account.accountLifetime.scope, activeRequest: account.request },
    (authority) => readSessionSnapshotsForAuthority({ authority, sessionIds, includeTurns: false, ownerMetadataOnly: true,
      includeMetadataTupleMutationSnapshot: false, isCurrent: account.accountLifetime.isCurrent }));
  account.assertCurrent();
  return Object.fromEntries([...snapshots].flatMap(([id, result]) => {
    if (!result.ok) return [];
    const { session } = result.snapshot;
    if (readableSessionDisplayTitle(session) === null) return [];
    // A Session without a title has none here either: the admin's App says so in the admin's language.
    return [[id, { title: readSessionOwnTitle(session), version: session.metadataVersion }] as const];
  }));
}

/** The acting person's own names, exactly as `writeOwnTeamUsageNames` would write them, for the page where they choose. */
export async function previewOwnTeamUsageNames(params: Readonly<{
  scope: ServerAccountScope; projectKeys: readonly string[]; sessionIds: readonly string[]; signal: AbortSignal;
}>): Promise<TeamSharedUsageNames> {
  const { scope, projectKeys, sessionIds, signal } = params;
  const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
  try {
    const [projects, sessions] = await Promise.all([readTeamUsageProjectNames(account, projectKeys), readTeamUsageSessionTitles(account, sessionIds)]);
    return { [account.accountId]: { projects: projects ?? 'waiting', sessions } };
  } finally { account.dispose(); }
}

/** Titles written before stay as long as their Session did not change; new, renamed and lost ones are read. */
async function completeSessionTitles(
  account: LazyActionAccountContext, versions: Readonly<Record<string, number>>, written: string | null,
): Promise<TeamUsageSessionTitlesV1> {
  const earlier = written === null ? {} : TeamUsageSessionTitlesV1Schema.parse(JSON.parse(written));
  const ids = Object.keys(versions);
  const kept = ids.filter((id) => earlier[id]?.version === versions[id]);
  const read = await readTeamUsageSessionTitles(account, ids.filter((id) => earlier[id]?.version !== versions[id]));
  return { ...Object.fromEntries(kept.map((id) => [id, earlier[id]!])), ...read };
}

/** Whether this Home knows the levels with names: one from before them has no such route. */
export async function isTeamUsageNamesHome(scope: ServerAccountScope, teamId: string, signal?: AbortSignal): Promise<boolean> {
  const account = await captureActionAccountTransport(scope, signal);
  try {
    const response = await account.request(namesPath(teamId), { method: 'GET', ...(signal ? { signal } : {}) }, { retry: 'none' });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`team_usage_names_read_http_${response.status}`);
    return TeamUsageNamesV1Schema.safeParse(await response.json().catch(() => null)).success;
  } finally { account.dispose(); }
}

/** `waiting`: the member's App has not written this list yet, or not for this reader's key. `unreadable`: a plain Account holds no key. */
export type TeamSharedUsageNameList<TNames> = TNames | 'waiting' | 'unreadable';
/** What owners and admins can read of each member's names, by Account. */
export type TeamSharedUsageNames = Readonly<Record<string, Readonly<{
  projects: TeamSharedUsageNameList<TeamUsageProjectNamesV1>;
  /** Only when this one member was asked for, and only when they share Session titles. */
  sessions?: TeamSharedUsageNameList<TeamUsageSessionTitlesV1>;
}>>>;

/** The names of the members who share them; Session titles for one member at a time. */
export async function readTeamSharedUsageNames(params: Readonly<{
  scope: ServerAccountScope; address: TeamAddress; accountId?: string; signal?: AbortSignal;
}>): Promise<TeamActionOutcome<TeamSharedUsageNames>> {
  const { scope, signal } = params;
  const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
  try {
    const query = new URLSearchParams({ teamId: params.address.teamId, ...(params.accountId ? { accountId: params.accountId } : {}) });
    const response = await account.request(`${TEAM_SHARED_USAGE_NAMES_PATH_V1}?${query}`, { method: 'GET', ...(signal ? { signal } : {}) }, { retry: 'none' });
    if (!response.ok) return { kind: 'failed', failure: { kind: response.status === 403 ? 'forbidden' : 'unknown', code: null, retryable: response.status !== 403, httpStatus: response.status } };
    const { members } = TeamSharedUsageNamesV1Schema.parse(await response.json());
    const labels = createPrivateLabelClientForActionAccountContext(account);
    const missing = (await account.resolveAccountEncryption()).accountMode === 'plain' ? 'unreadable' : 'waiting';
    const open = async <TNames>(membershipId: string, list: TeamUsageNameListV1, label: PrivateLabelReadV1 | null,
      schema: Readonly<{ parse(value: unknown): TNames }>): Promise<TeamSharedUsageNameList<TNames>> => {
      if (!label) return 'waiting';
      const value = await labels.open({ binding: teamUsageNamesBindingV1(membershipId, list), label, readPolicy: { kind: 'team-resource' } });
      if (value === null) return missing;
      // Another person's App wrote this; what it can't have meant is as good as not written.
      try { return schema.parse(JSON.parse(value)); } catch { return 'waiting'; }
    };
    return { kind: 'succeeded', value: Object.fromEntries(await Promise.all(members.map(async ({ accountId, membershipId, projects, sessions }) => [accountId, {
      projects: await open(membershipId, 'projects', projects, TeamUsageProjectNamesV1Schema),
      ...(sessions === undefined ? {} : { sessions: await open(membershipId, 'sessions', sessions, TeamUsageSessionTitlesV1Schema) }),
    }] as const))) };
  } finally { account.dispose(); }
}

const namesPath = (teamId: string) => `${TEAM_USAGE_NAMES_PATH_V1}?${new URLSearchParams({ teamId })}`;

/**
 * Writes the lists a Team is owed, always complete. When the Home refuses them, this App stops until the Home next says
 * that they are owed: the choice or the owners and admins changed meanwhile, or one of those has broken encryption.
 */
export async function writeOwnTeamUsageNames(account: LazyActionAccountContext, teamId: string): Promise<void> {
  const refused = (response: Response, step: string) => {
    if (response.ok) return false;
    const message = `team_usage_names_${step}_http_${response.status}`;
    // Only an unavailable Home is worth the caller's retry.
    if (response.status >= 500) throw new Error(message);
    log.log(`Team usage names not written: ${message}`);
    return true;
  };
  const answer = await account.request(namesPath(teamId), { method: 'GET' }, { retry: 'none' });
  if (refused(answer, 'read')) return;
  const own = TeamUsageNamesV1Schema.parse(await answer.json());
  if (!own.projects) return;
  const projects = await readTeamUsageProjectNames(account, own.projects.keys);
  if (!projects) return;
  const labels = createPrivateLabelClientForActionAccountContext(account);
  const values = [{ binding: teamUsageNamesBindingV1(own.membershipId, 'projects'), value: JSON.stringify(projects) }];
  if (own.sessions) {
    const binding = teamUsageNamesBindingV1(own.membershipId, 'sessions');
    const written = await labels.open({ binding, label: own.sessions.label, readPolicy: { kind: 'team-resource' } });
    values.push({ binding, value: JSON.stringify(await completeSessionTitles(account, own.sessions.versions, written)) });
  }
  const sealed = await labels.sealMany({ owner: { kind: 'team_managers', teamId }, labels: values }).catch((error: unknown) => {
    // One owner or admin has no usable key right now; asking again at once changes nothing.
    if (error instanceof AccountRecipientKeyUnavailableError) return null;
    throw error;
  });
  if (!sealed) {
    log.log('Team usage names not written: they could not be sealed');
    return;
  }
  const [sealedProjects, sealedSessions] = sealed;
  refused(await account.request(TEAM_USAGE_NAMES_PATH_V1, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(TeamUsageNamesWriteV1Schema.parse({ v: 1, teamId, sharing: own.sharing, projects: sealedProjects,
      ...(sealedSessions ? { sessions: sealedSessions } : {}) })),
  }, { retry: 'none' }), 'write');
}
