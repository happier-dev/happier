import type { AdmittedSessionBrowserPolicyV1 } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';
import { readStoredTeamPolicyDocument } from '@/app/teams/storedPolicyDocument';
import type { Tx } from '@/storage/inTx';

/** Use the admitted Session's primary context. Machine shares and unrelated Team memberships confer no policy. */
export async function readAdmittedSessionBrowserPolicyInTx(reader: Tx, sessionId: string): Promise<AdmittedSessionBrowserPolicyV1 | null> {
    const session = await reader.session.findUnique({ where: { id: sessionId }, select: {
        id: true,
        primaryTeam: { select: { managedDefaults: true } },
    } });
    return session ? projectAdmittedSessionBrowserPolicy(session) : null;
}

export function projectAdmittedSessionBrowserPolicy(session: Readonly<{
    id: string;
    primaryTeam: Readonly<{ managedDefaults: unknown }> | null;
}>): AdmittedSessionBrowserPolicyV1 {
    const { userBrowserExtension } = readStoredTeamPolicyDocument(session.primaryTeam?.managedDefaults);
    return { sessionId: session.id, ...(userBrowserExtension === undefined ? {} : { userBrowserExtension }) };
}
