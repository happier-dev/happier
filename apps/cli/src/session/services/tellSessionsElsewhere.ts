import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';

import { isAnotherPersonsMachine } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionsQueryPage } from '@/session/transport/http/sessionsHttp';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { readAccountSettingsV2Raw } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { logger } from '@/ui/logger';
import { resolveSessionTransportContext, type ResolvedSessionTransportTarget } from './resolveSessionTransportContext';

type Person = Readonly<{ credentials: StoredCredentials }>;

/** Only a terminal the person signed in to speaks for them there; a Session doesn't follow a paired one. */
const speaksForPerson = ({ credentials }: Person) => !!credentials.encryption
  && readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: false })?.provenance.authority === 'present_user';

/** The person's own record of their running encrypted Session; nobody else can open it. */
function readOwnRunning({ credentials }: Person, rawSession: ResolvedSessionTransportTarget['rawSession']) {
  if (!rawSession.active || rawSession.encryptionMode === 'plain') return null;
  const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
  return metadata && typeof metadata.machineId === 'string' ? { metadata, machineId: metadata.machineId } : null;
}

async function tell({ credentials }: Person, target: ResolvedSessionTransportTarget,
  { metadata, machineId }: NonNullable<ReturnType<typeof readOwnRunning>>): Promise<void> {
  if (target.mode !== 'e2ee' || !await isAnotherPersonsMachine({ credentials, machineId })) return;
  const { raw, version } = await readAccountSettingsV2Raw({ credentials });
  const mode = resolvePermissionIntentFromSessionMetadata(metadata);
  await callSessionRpc({ token: credentials.token, sessionId: target.sessionId, mode: target.mode, ctx: target.ctx,
    method: SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1,
    request: { v: 1, sessionId: target.sessionId, ...(mode ? { permissionMode: { mode: mode.intent, updatedAt: mode.updatedAt } } : {}),
      actionChoices: projectRequesterActionChoicesV1(accountSettingsParse(raw).actionsSettingsV1, version) } satisfies SessionPersonChoicesV1 });
}

/** The choice itself is saved. A computer that can't be reached now learns it with the person's next message. */
const notTold = (error: unknown) => logger.debug('[session] A Session on another computer was not told a saved choice', error);

/**
 * As the App does (`tellSessionsElsewhere.ts` there): another person's computer can't read this person's saved permission
 * mode, nor which Actions they switched off or want to be asked about, so their own terminal tells their Session there.
 * Callers don't wait for it: a slow Home or computer never holds up the answer to what the person did.
 */
export async function tellSessionElsewhere(person: Person, session: string | ResolvedSessionTransportTarget): Promise<void> {
  if (!speaksForPerson(person)) return;
  try {
    const target = typeof session !== 'string' ? session
      : await resolveSessionTransportContext({ reason: 'session-action', idOrPrefix: session, ...person });
    const running = target.ok ? readOwnRunning(person, target.rawSession) : null;
    if (target.ok && running) await tell(person, target, running);
  } catch (error) { notTold(error); }
}

/** One running Session on each computer brings the Off and Ask choices there. */
export async function tellActionChoicesElsewhere(person: Person): Promise<void> {
  if (!speaksForPerson(person)) return;
  try {
    const byComputer = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const page = await fetchSessionsQueryPage({ token: person.credentials.token,
        query: { v: 1, storage: 'active', includeInactive: false, scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] },
          tagIds: { include: [], exclude: [] }, includeAttention: false, ...(cursor ? { cursor } : {}) } });
      for (const session of page.sessions) {
        const running = readOwnRunning(person, session);
        if (running && !byComputer.has(running.machineId)) byComputer.set(running.machineId, session.id);
      }
      cursor = page.hasNext ? page.nextCursor ?? undefined : undefined;
    } while (cursor);
    await Promise.all([...byComputer.values()].map(async sessionId => tellSessionElsewhere(person, sessionId)));
  } catch (error) { notTold(error); }
}
