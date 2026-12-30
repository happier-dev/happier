import { readRequesterRoleOverridesV1, readRequesterRoleSourcesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { SESSION_ROLE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/roles/roleActionIdsV1';
import { readSessionWorkspaceWritesPolicyV1, resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readSessionRolesV1, writeSessionRoleIdV1ToMetadata, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import type { SessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';

import { updateSessionMarkerRole } from '../sessionRegistry';
import type { ScopedSessionRequester } from '../spawn/scopedSessionLaunch';
import type { TrackedSession } from '../types';

/** The Role as this Machine keeps it with the start. A start with a sign-in keeps the text of all its person's Roles already. */
export function keepStartRole(role: SessionRolesV1, startValues: ScopedSessionRequester['startValues']): SessionRolesV1 {
  return startValues?.roles ? { ...role, sessionRoles: {} } : role;
}

/** Restore the person's kept Role choice with their Role sources from the original start. */
export function readKeptStartRole({ role, startValues }: Pick<ScopedSessionRequester, 'role' | 'startValues'>): SessionRolesV1 | undefined {
  if (!role) return undefined;
  let restored = role;
  if (startValues?.roles) {
    const overrides = readRequesterRoleOverridesV1(startValues.roles);
    if (overrides.status !== 'ready') return undefined;
    const sessionRoles = resolveRolesSnapshotV1({ roleSourceInventory: readRequesterRoleSourcesV1(startValues.roles),
      settingsOverrides: overrides.overrides });
    restored = { ...role, sessionRoles };
  }
  // The person can choose a Role the original start did not bring. It cannot supply policy at reopen.
  return readSessionWorkspaceWritesPolicyV1({ work: { sessionRolesV1: restored } }) === null ? undefined : restored;
}

export async function keepScopedSessionRole(tracked: TrackedSession, change: NonNullable<SessionOwnerRuntimeFacts['sessionRoles']>): Promise<boolean> {
  const { happySessionId, scopedSessionRequester } = tracked;
  if (!happySessionId || !scopedSessionRequester) return false;
  const role = await updateSessionMarkerRole({
    trackingKey: tracked.trackingKey, sessionId: happySessionId,
    update: (previous) => {
      if ('edit' in change && change.edit.actionId === SESSION_ROLE_SET_ACTION_ID_V1 && change.edit.input.roleId !== undefined) {
        const metadata = previous ? { work: { sessionRolesV1: previous } } : {};
        return readSessionRolesV1(writeSessionRoleIdV1ToMetadata(metadata, change.edit.input.roleId))!;
      }
      // The requester keeps the live text. Reopening must not bring back the prior notes, overrides or Crew.
      if (!previous) return { sessionRoles: {}, notes: '', overrides: {} };
      const { crew: _crew, startedCrewRow: _startedCrewRow, ...kept } = previous;
      return { ...kept, notes: '', overrides: {} };
    },
  });
  if (!role) return false;
  tracked.scopedSessionRequester = { ...tracked.scopedSessionRequester ?? scopedSessionRequester, role };
  return true;
}
