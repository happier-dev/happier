import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectStoredAccountAutomaticUsageLimitWaitV1 } from '@happier-dev/protocol/teams/managedDefaults';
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
const speaksForPerson = ({ credentials }: Person) =>
  readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: false })?.provenance.authority === 'present_user';

/** The person's own record of their running Session. */
function readOwnRunning({ credentials }: Person, rawSession: ResolvedSessionTransportTarget['rawSession'], quotaOnly = false) {
  if (!rawSession.active) return null;
  const plain = rawSession.encryptionMode === 'plain';
  if (plain ? !quotaOnly || rawSession.effectiveAccess?.level !== 'owner' : !credentials.encryption) return null;
  const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession, accountEncryptionMode: plain ? 'plain' : 'e2ee' });
  return metadata && typeof metadata.machineId === 'string' ? { metadata, machineId: metadata.machineId } : null;
}

async function readSavedChoices({ credentials }: Person) {
  const { raw, version } = await readAccountSettingsV2Raw({ credentials });
  const settings = accountSettingsParse(raw);
  return { actionChoices: projectRequesterActionChoicesV1(settings.actionsSettingsV1, version),
    automaticUsageLimitWait: projectStoredAccountAutomaticUsageLimitWaitV1(raw) };
}

async function tell(person: Person, session: string | ResolvedSessionTransportTarget,
  readChoices: () => ReturnType<typeof readSavedChoices>, choice?: 'quotaWait' | 'permissionMode'): Promise<void> {
  const { credentials } = person;
  const target = typeof session !== 'string' ? session
    : await resolveSessionTransportContext({ reason: 'session-action', idOrPrefix: session, ...person });
  const running = target.ok ? readOwnRunning(person, target.rawSession, choice !== 'permissionMode') : null;
  if (!target.ok || !running || !await isAnotherPersonsMachine({ credentials, machineId: running.machineId,
    ...(target.mode === 'plain' ? { sessionStart: 'scoped' } : {}) })) return;
  const quotaOnly = choice === 'quotaWait' || target.mode === 'plain';
  const { metadata } = running;
  const mode = quotaOnly ? undefined : resolvePermissionIntentFromSessionMetadata(metadata);
  if (!mode && choice === 'permissionMode') return;
  const choices = choice === 'permissionMode' ? undefined : await readChoices();
  const encryption = target.mode === 'plain' ? { mode: 'plain' as const } : { mode: target.mode, ctx: target.ctx };
  await callSessionRpc({ token: credentials.token, sessionId: target.sessionId, ...encryption,
    method: SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1,
    request: { v: 1, sessionId: target.sessionId, ...(mode ? { permissionMode: { mode: mode.intent, updatedAt: mode.updatedAt } } : {}),
      ...(quotaOnly ? { automaticUsageLimitWait: choices?.automaticUsageLimitWait } : choices) } satisfies SessionPersonChoicesV1 });
}

/** The choice itself is saved. A computer that can't be reached now learns it with the person's next message. */
const notTold = (error: unknown) => logger.debug('[session] A Session on another computer was not told a saved choice', error);

/**
 * As the App does (`tellSessionsElsewhere.ts` there): another person's computer can't read this person's saved permission
 * mode, nor which Actions they switched off or want to be asked about, so their own terminal tells their Session there.
 * Callers don't wait for it: a slow Home or computer never holds up the answer to what the person did.
 */
export async function tellSessionElsewhere(person: Person, session: string | ResolvedSessionTransportTarget,
  choice?: 'permissionMode'): Promise<void> {
  if (!speaksForPerson(person)) return;
  await tell(person, session, () => readSavedChoices(person), choice).catch(notTold);
}

/** Action choices follow once per computer; a changed quota wait preference follows each scoped guest Session. */
export async function tellActionChoicesElsewhere(person: Person, choice?: 'quotaWait'): Promise<void> {
  if (!speaksForPerson(person)) return;
  try {
    const computers = new Set<string>();
    const sessions = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await fetchSessionsQueryPage({ token: person.credentials.token,
        query: { v: 1, storage: 'active', includeInactive: false, scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] },
          tagIds: { include: [], exclude: [] }, includeAttention: false, ...(cursor ? { cursor } : {}) } });
      for (const session of page.sessions) {
        const running = readOwnRunning(person, session, choice === 'quotaWait');
        if (!running || (choice !== 'quotaWait' && computers.has(running.machineId))) continue;
        sessions.add(session.id);
        computers.add(running.machineId);
      }
      cursor = page.hasNext ? page.nextCursor ?? undefined : undefined;
    } while (cursor);
    let choices: ReturnType<typeof readSavedChoices> | undefined;
    await Promise.all([...sessions].map(sessionId => tell(person, sessionId, () => choices ??= readSavedChoices(person), choice).catch(notTold)));
  } catch (error) { notTold(error); }
}
