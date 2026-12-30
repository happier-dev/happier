import { createHash, randomBytes } from 'node:crypto';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { z } from 'zod';
import { AuthTokenAuthenticationEvidenceV1Schema } from '@happier-dev/protocol/auth/authToken';
import { resolveOauthStateAttemptTtlMsFromEnv } from '@/app/api/routes/connect/oauthExternal/oauthExternalConfig';
import { resolveProjectSourceAccessInTx } from '@/app/projects/sources/projectSourceService';
import { decryptString, encryptString } from '@/modules/encrypt';
import { deleteRepeatKeyExact, fetchRepeatKey, saveRepeatKey } from '@/storage/queue/repeatKey';
import { inReadSnapshot, type Tx } from '@/storage/inTx';

const personSchema = z.strictObject({
    accountId: z.string(),
    authenticationEvidence: z.array(AuthTokenAuthenticationEvidenceV1Schema).optional(),
});
type Person = z.infer<typeof personSchema>;
type Page = Readonly<{ environmentId: string; origin: string }>;

/** Sealed, because the website's own scripts can read what its visitor's browser keeps. The page is part of the key. */
const sealPath = ({ environmentId, origin }: Page) => ['deployment-version-team', environmentId, origin];

function openPerson(page: Page, sealed: string): Person | null {
    try {
        return personSchema.parse(JSON.parse(decryptString(sealPath(page), decodeBase64(sealed))));
    } catch {
        return null;
    }
}

function linkKey(code: string): string {
    return `deployment-version-team:${createHash('sha256').update(code).digest('hex')}`;
}

async function mayOpenProject(tx: Tx, environmentId: string, person: Person): Promise<boolean> {
    const environment = await tx.deploymentEnvironment.findFirst({
        where: { id: environmentId, deletedAt: null },
        select: { projectSourceId: true },
    });
    if (!environment) return false;
    const project = await resolveProjectSourceAccessInTx(tx, person.accountId, environment.projectSourceId, {
        authenticationAuthority: 'present_user',
        authenticationEvidence: person.authenticationEvidence,
    });
    return project.ok;
}

export async function issueDeploymentVersionTeamLinkInTx(tx: Tx, page: Page, person: Person): Promise<string | null> {
    if (!(await mayOpenProject(tx, page.environmentId, person))) return null;
    const code = randomBytes(32).toString('base64url');
    const proof = encodeBase64(encryptString(sealPath(page), JSON.stringify(person)));
    await saveRepeatKey(tx, linkKey(code), proof, new Date(Date.now() + resolveOauthStateAttemptTtlMsFromEnv(process.env)));
    return code;
}

/** One use, and only by the page it was made for. */
export async function exchangeDeploymentVersionTeamLinkInTx(tx: Tx, page: Page, code: string): Promise<string | null> {
    const key = linkKey(code);
    const now = new Date();
    const proof = await fetchRepeatKey(tx, key, now);
    if (!proof || !openPerson(page, proof)) return null;
    return await deleteRepeatKeyExact(tx, key, proof, now) ? proof : null;
}

export async function verifyDeploymentVersionTeamAccess(page: Page, proof: string): Promise<boolean> {
    const person = openPerson(page, proof);
    return person !== null && inReadSnapshot(tx => mayOpenProject(tx, page.environmentId, person));
}
