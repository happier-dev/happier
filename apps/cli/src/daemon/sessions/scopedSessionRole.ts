import { readRequesterRoleOverridesV1, readRequesterRoleSourcesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { forgetSessionMarkerRole } from '../sessionRegistry';
import type { ScopedSessionRequester } from '../spawn/scopedSessionLaunch';
import type { TrackedSession } from '../types';

/** The Role as this Machine keeps it with the start. A start with a sign-in keeps the text of all its person's Roles already. */
export function keepStartRole(role: SessionRolesV1, startValues: ScopedSessionRequester['startValues']): SessionRolesV1 {
  return startValues?.roles ? { ...role, sessionRoles: {} } : role;
}

/** The Role a scoped Session starts again with: the one its person's own start brought, unless it was changed since. */
export function readKeptStartRole({ role, startValues }: Pick<ScopedSessionRequester, 'role' | 'startValues'>): SessionRolesV1 | undefined {
  if (!role || !startValues?.roles) return role;
  const overrides = readRequesterRoleOverridesV1(startValues.roles);
  if (overrides.status !== 'ready') return undefined;
  return { ...role, sessionRoles: resolveRolesSnapshotV1({ roleSourceInventory: readRequesterRoleSourcesV1(startValues.roles),
    settingsOverrides: overrides.overrides }) };
}

/**
 * The Role changed while the Session ran. Nothing here proves whose change it was, so the new text isn't kept, and the
 * old one must not come back when the Session starts again. What limits the start stays.
 */
export async function forgetStartRole(tracked: TrackedSession): Promise<void> {
  if (!tracked.scopedSessionRequester) return;
  // First here: a marker written meanwhile takes it from this Session.
  const { role: _role, ...requester } = tracked.scopedSessionRequester;
  tracked.scopedSessionRequester = requester;
  if (tracked.happySessionId) await forgetSessionMarkerRole({ trackingKey: tracked.trackingKey, sessionId: tracked.happySessionId });
}
