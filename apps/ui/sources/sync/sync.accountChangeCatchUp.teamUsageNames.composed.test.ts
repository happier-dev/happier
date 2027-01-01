// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeCatchUpHarness, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { projectPrivateLabelForRecipientV1, type PrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectAccountWorkspaceRefV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { TEAM_USAGE_NAMES_PATH_V1, TeamUsageNamesWriteV1Schema, teamUsageNamesBindingV1, type TeamUsageNamesWriteV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import type { TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createSealingLegacyAccountEncryptionCurrentnessFixture, PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPrivateLabelClientForAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';

const HOME_ID = 'srv_team_usage_names';
const TEAM_ID = 'team-usage-names';
const MEMBERSHIP_ID = 'membership-of-the-member';
const MEMBER_SECRET = new Uint8Array(32).fill(81);
const ADMIN_SECRET = new Uint8Array(32).fill(82);
const repositoryIdentity = { kind: 'github', deployment: 'https://github.com', repository: 'invented/harbor' } as const;
const otherRepository = { ...repositoryIdentity, repository: 'invented/beacon' } as const;
const PROJECTS: ProjectAccountWorkspaceRefV1[] = [
    { id: 'harbor', serverId: HOME_ID, machineId: 'laptop', rootPath: '/home/nora/private-folder/harbor', createdAtMs: 1, label: 'Harbor', repositoryIdentity },
    { id: 'lantern', serverId: HOME_ID, machineId: 'laptop', rootPath: '/home/nora/private-folder/lantern', createdAtMs: 1, label: 'Lantern' },
    { id: 'unnamed', serverId: HOME_ID, machineId: 'laptop', rootPath: '/home/nora/private-folder/secret-client', createdAtMs: 1, repositoryIdentity: otherRepository },
];

/** The member's App on a Home that keeps what the App writes, and an admin who opens it with their own key. */
async function memberApp(input: Readonly<{ mode: 'plain' | 'e2ee'; sharing: TeamUsageSharingV1; refuseWrite?: true; olderHome?: true }>) {
    const credentials = input.mode === 'e2ee' ? { token: ACCOUNT_TOKEN, secret: encodeBase64(MEMBER_SECRET, 'base64url') } : { token: ACCOUNT_TOKEN };
    const people = await Promise.all(([[ACCOUNT_ID, MEMBER_SECRET], ['admin', ADMIN_SECRET]] as const).map(async ([accountId, secret]) => ({
        accountId, encryption: await createEncryptionFromAuthCredentials({ token: `${accountId}-fixture`, secret: encodeBase64(secret, 'base64url') }),
        currentness: await createSealingLegacyAccountEncryptionCurrentnessFixture({ homeId: HOME_ID, accountId, secret }),
    })));
    const recipients = people.map(({ accountId, encryption, currentness }) => ({
        account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
        envelopeStatus: 'missing', recipientEd25519Pk: currentness.recipientEd25519Pk, signedXWingRecipient: currentness.signedXWingRecipient,
    }));
    const titles: Record<string, { title?: string; version: number; metadata?: Record<string, unknown> }> = { named: { title: 'Repair the harbor lights', version: 3 }, untitled: { version: 1 } };
    const home = { requests: [] as string[], sessionReads: [] as string[], written: null as TeamUsageNamesWriteV1 | null, owed: true, titles };
    const own = (label: PrivateLabelStoredV1 | undefined) => label ? projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: ACCOUNT_ID }) : null;
    const listed = createPlainProjectAccountRowListFixture({ workspaceRefs: PROJECTS, organizations: [
        // Usage read from an Agent's own history: nobody opened this folder as a Project, the computer wrote its folder's name.
        { key: { kind: 'project-organization', serverId: HOME_ID, projectKey: 'history-only' }, revision: 0, value: { label: 'secret-prototype' } },
    ] });
    const rowCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
        material: { type: 'legacy', secret: MEMBER_SECRET }, randomBytes: length => new Uint8Array(length).fill(5) });
    const rows = input.mode === 'plain' ? listed : { ...listed, rows: listed.rows.map(row => {
        if (row.content?.t !== 'plain') throw new Error('Expected a plain Project row fixture');
        return { ...row, content: rowCipher.seal(row.content.v) };
    }) };
    domainHttp.mockImplementation(async ({ url }) => {
        const id = /^\/v2\/sessions\/([^/]+)$/.exec(new URL(url).pathname)?.[1];
        if (!id || !home.titles[id]) return Response.json({ error: 'not_found' }, { status: 404 });
        home.sessionReads.push(id);
        const session = createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: home.titles[id].version,
            metadata: { path: '/home/nora/private-folder/harbor', host: 'laptop', machineId: 'laptop',
                ...home.titles[id].metadata,
                ...(home.titles[id].title ? { summary: { text: home.titles[id].title, updatedAt: 1 } } : {}) } });
        if (input.mode === 'plain') return jsonResponse({ session });
        if (session.ownerMetadata?.t !== 'plain') throw new Error('Expected a plain owner fixture');
        return jsonResponse({ session: { ...session, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
            material: { type: 'legacy', secret: MEMBER_SECRET }, ownerMetadata: session.ownerMetadata.v, randomBytes: length => new Uint8Array(length).fill(7) }) } });
    });
    await restoreTestAccount({ credentials, accountMode: input.mode, serverIdentityId: HOME_ID, physicalRequest: (rawUrl, init) => {
        const url = new URL(rawUrl);
        if (url.pathname === '/v1/account/encryption/currentness' && input.mode === 'e2ee') return Promise.resolve(jsonResponse(people[0]!.currentness));
        if (url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Promise.resolve(jsonResponse(rows));
        if (url.pathname === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) {
            expect(JSON.parse(String(init?.body))).toEqual({ owner: { kind: 'team_managers', teamId: TEAM_ID } });
            return Promise.resolve(jsonResponse({ contentEncryptionMode: input.mode, recipients: input.mode === 'e2ee' ? recipients : [] }));
        }
        if (url.pathname === '/v2/teams/label-envelopes') {
            const asked = url.searchParams.get('usageNames') === '1' && !input.olderHome;
            return Promise.resolve(jsonResponse({ teams: [], ...(asked ? { usageNames: home.owed ? [TEAM_ID] : [] } : {}) }));
        }
        if (url.pathname !== TEAM_USAGE_NAMES_PATH_V1) return undefined;
        home.requests.push(init?.method ?? 'GET');
        if (init?.method === 'PUT') {
            const write = TeamUsageNamesWriteV1Schema.parse(JSON.parse(String(init.body)));
            if (input.refuseWrite) return Promise.resolve(Response.json({ error: 'team_conflict' }, { status: 409 }));
            home.written = write;
            home.owed = false;
            return Promise.resolve(jsonResponse({ ok: true }));
        }
        expect(url.searchParams.get('teamId')).toBe(TEAM_ID);
        return Promise.resolve(jsonResponse({ membershipId: MEMBERSHIP_ID, sharing: input.sharing,
            projects: { label: own(home.written?.projects), keys: ['harbor', 'unnamed', 'history-only', 'gone'] },
            ...(input.sharing.level === 'sessions' ? { sessions: { label: own(home.written?.sessions),
                versions: Object.fromEntries(Object.entries(home.titles).map(([id, { version }]) => [id, version])) } } : {}) }));
    } });
    const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness & { teamLabelEnvelopeSync: { awaitQueue(): Promise<void> } };
    let cursor = 0;
    const [, admin] = people;
    const adminLabels = createPrivateLabelClientForAccountContext({ accountId: 'admin', isCurrent: () => true,
        resolveContentEncryptionMode: async () => 'e2ee', request: async () => null,
        decryptEncryptionKey: key => admin!.encryption.decryptEncryptionKey(key, { serverId: HOME_ID, accountId: 'admin', dataKeyPurpose: 'private-label' }) });
    return {
        home,
        /** Something about the member's Teams changed, such as their own choice. */
        async wake() {
            cursor++;
            changesResponse.mockResolvedValueOnce({ changes: [{ cursor, changedAt: cursor, kind: 'account',
                entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: cursor });
            await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
            await runtime.teamLabelEnvelopeSync.awaitQueue();
        },
        async adminReads(list: 'projects' | 'sessions') {
            const stored = home.written?.[list];
            const value = stored && await adminLabels.open({ binding: teamUsageNamesBindingV1(MEMBERSHIP_ID, list),
                label: projectPrivateLabelForRecipientV1({ stored, recipientAccountId: 'admin' }), readPolicy: { kind: 'team-resource' } });
            return value ? JSON.parse(value) as unknown : null;
        },
    };
}

describe('sync AccountChange catch-up projection · names behind shared Team usage', () => {
    it.each(['e2ee', 'plain'] as const)('writes the Projects and titles a member chose to share, for the admins to open (%s)', async mode => {
        const app = await memberApp({ mode, sharing: { level: 'sessions', includeOutside: false } });
        await app.wake();

        expect(app.home.requests).toEqual(['GET', 'PUT']);
        await expect(app.adminReads('projects')).resolves.toEqual({
            harbor: { name: 'Harbor', anchor: 'harbor', repository: repositoryIdentity },
            // A Project without a name of its own is not called after its folder.
            unnamed: { name: null, anchor: 'unnamed', repository: otherRepository },
            'history-only': { name: null, anchor: 'history-only' },
            gone: { name: null, anchor: 'gone' },
        });
        await expect(app.adminReads('sessions')).resolves.toEqual({
            named: { title: 'Repair the harbor lights', version: 3 }, untitled: { title: null, version: 1 },
        });
        const stored = JSON.stringify(app.home.written);
        // Neither the folder nor a Project the Team has no usage of leaves the App.
        expect(stored).not.toMatch(/private-folder|secret-client|secret-prototype|lantern/iu);
        if (mode === 'e2ee') expect(stored).not.toMatch(/harbor/iu);
    });

    it('reads only the titles that changed since they were written', async () => {
        const app = await memberApp({ mode: 'e2ee', sharing: { level: 'sessions', includeOutside: false } });
        await app.wake();
        app.home.sessionReads.length = 0;
        app.home.titles.untitled = { title: 'Paint the pier', version: 2 };
        app.home.owed = true;
        await app.wake();

        expect(app.home.sessionReads).toEqual(['untitled']);
        await expect(app.adminReads('sessions')).resolves.toEqual({
            named: { title: 'Repair the harbor lights', version: 3 }, untitled: { title: 'Paint the pier', version: 2 },
        });
    });

    it('leaves a Session without a title nameless, whatever this App calls it for the member', async () => {
        const app = await memberApp({ mode: 'plain', sharing: { level: 'sessions', includeOutside: false } });
        app.home.titles.noFolder = { version: 1, metadata: { sessionDirectoryV1: { v: 1, kind: 'managed' } } };
        app.home.titles.voice = { version: 1, metadata: { systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } } };
        app.home.owed = true;
        await app.wake();

        await expect(app.adminReads('sessions')).resolves.toMatchObject({ noFolder: { title: null }, voice: { title: null } });
    });

    it('shares no title with a Team that was given Projects only', async () => {
        const app = await memberApp({ mode: 'plain', sharing: { level: 'projects', includeOutside: false } });
        await app.wake();

        expect(app.home.written).toMatchObject({ sharing: { level: 'projects', includeOutside: false } });
        expect(app.home.written?.sessions).toBeUndefined();
        expect(app.home.sessionReads).toEqual([]);
    });

    it('asks a refusing Home once per Team change and no more', async () => {
        const app = await memberApp({ mode: 'e2ee', sharing: { level: 'projects', includeOutside: false }, refuseWrite: true });
        // The App's start asked too.
        await app.wake();
        app.home.requests.length = 0;
        await app.wake();
        expect(app.home.requests).toEqual(['GET', 'PUT']);
    });

    it('writes nothing on a Home from before these names', async () => {
        const app = await memberApp({ mode: 'plain', sharing: { level: 'totals', includeOutside: false }, olderHome: true });
        await app.wake();
        expect(app.home.requests).toEqual([]);
    });
});
