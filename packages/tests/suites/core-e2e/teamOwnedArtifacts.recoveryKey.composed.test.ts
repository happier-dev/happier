// @happier-test-preparation host-native
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactAccessRecipientCensusResponseV1Schema, ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { TeamMemberMutationResultV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import '@happier-tests/ui-action-client';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { authGetTokenAtEndpoint } from '../../../../apps/ui/sources/auth/flows/getToken';
import { prepareAccountRecoveryKeyRotation } from '../../../../apps/ui/sources/components/settings/account/prepareAccountRecoveryKeyRotation';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
const run = createRunDirs({ runLabel: 'team-owned-artifacts-recovery-key' });

async function invoke(account: Account, actionId: ActionId, input: unknown) {
    const reply = await account.executeReviewed(actionId, input);
    if (!reply.ok) throw new Error(`${actionId} refused: ${reply.errorCode}`);
    return reply.result;
}

it('opens Team-owned and directly shared Documents in the CLI after the recipient replaces their recovery key', async () => {
    const fixture = await startTeamSetupFFixture({
        testDir: run.testDir('home'),
        dbProvider: 'sqlite',
        daemonAuthentication: 'existing-terminal',
        serverEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
    });
    try {
        const { serverId, server: { baseUrl } } = fixture;
        const [owner, recipient] = await Promise.all([fixture.createAccount('owner'), fixture.createAccount('recipient')]);
        const ownerId = readAccountIdFromToken(owner.auth.token);
        const accountId = readAccountIdFromToken(recipient.auth.token);
        if (!ownerId || !accountId) throw new Error('Expected two signed Accounts');

        expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
        const { id: teamId } = TeamSummaryV1Schema.parse(await invoke(owner, 'teams.create', {
            v: 1, name: 'Release collaborators', requestKey: randomUUID(), initialOwnerAccountId: ownerId,
        }));
        const membership = TeamMemberMutationResultV1Schema.parse(await invoke(owner, 'teams.members.add', {
            v: 1, teamId, accountId, role: 'member', historyAccess: 'all_existing',
        }));
        expect('id' in membership).toBe(true);

        async function create(markdown: string, teamOwned: boolean) {
            const body = JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 });
            const { artifactId } = ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke(owner, 'artifact.create', {
                header: { v: 1, kind: 'prompt_doc.v2', title: markdown },
                body,
                ...(teamOwned ? { owner: { kind: 'team', teamId } } : {}),
            }));
            return { artifactId, body };
        }

        const team = await create('Team checklist', true);
        const direct = await create('Personal checklist', false);
        await invoke(owner, 'artifact.access.grants.set', {
            artifactId: direct.artifactId, principal: { kind: 'account', accountId }, accessLevel: 'view',
        });
        const documents = [{ label: 'team', ...team }, { label: 'direct', ...direct }];

        const request = (token: string, path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('authorization', `Bearer ${token}`);
            if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
            return fetch(new URL(path, baseUrl), { ...init, headers });
        };

        async function readHomeEnvelope(token: string, artifactId: string, stage: string) {
            const response = await request(token, `/v1/artifacts/${artifactId}`);
            expect.soft(response.status, stage).toBe(200);
            if (!response.ok) return null;
            const { dataEncryptionKey } = ArtifactHttpReadV1Schema.parse(await response.json());
            expect.soft(readEncryptedDataKeyEnvelopeV1Base64Tag(dataEncryptionKey), stage).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            return dataEncryptionKey;
        }

        function cli(profile: string, label: string, args: string[], stdin?: string) {
            return runCliJson({
                testDir: run.testDir(label), cliHomeDir: run.testDir(profile),
                serverUrl: baseUrl, webappUrl: baseUrl, label, args: [...args, '--json'], stdin,
                env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
                acceptedExitCodes: [1],
                launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            });
        }

        async function signIn(profile: string, recoveryKey: string) {
            const result = await cli(profile, `${profile}-sign-in`, [
                'auth', 'recovery-key', 'login', '--server-url', baseUrl, '--persist', '--secrets-json-stdin',
            ], JSON.stringify({ v: 1, secrets: { recoveryKey } }));
            expect(result.ok, profile).toBe(true);
        }

        async function expectCliDocument(profile: string, document: typeof team & { label: string }) {
            const label = `${profile}-${document.label}`;
            const result = await cli(profile, label, [
                'actions', 'invoke', 'artifact.get', '--input-json', JSON.stringify({ artifactId: document.artifactId }),
            ]);
            if (!result.ok) {
                const code = result.error && typeof result.error === 'object' && 'code' in result.error ? result.error.code : null;
                expect.soft(code, `CLI Document read: ${label}`).toBeNull();
                expect.soft(result.ok, `CLI Document read: ${label}`).toBe(true);
                return;
            }
            const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(result.data);
            expect.soft(artifact?.body, `CLI Document body: ${label}`).toBe(document.body);
        }

        const currentBackup = formatRecoveryKey(recipient.auth.accountSigningSeed);
        await signIn('original', currentBackup);
        const before = await Promise.all(documents.map(async document => {
            const envelope = await readHomeEnvelope(recipient.auth.token, document.artifactId, `Home original ${document.label}`);
            await expectCliDocument('original', document);
            return { ...document, envelope };
        }));

        const rotation = await prepareAccountRecoveryKeyRotation({
            request: (path: string, init?: RequestInit) => request(recipient.auth.token, path, init),
            accountId, homeId: serverId, homeOrigin: baseUrl, currentBackup, password: null,
        });
        expect(await rotation.commit()).toBe(true);
        expect((await request(recipient.auth.token, '/v1/account/profile')).status).toBe(401);

        const backup = parseRecoveryKey(rotation.backup);
        if (!backup.ok || !backup.locator) throw new Error('Expected a replacement recovery key with a locator');
        const { token } = await authGetTokenAtEndpoint({
            endpointUrl: baseUrl, serverId, serverIdentityId: serverId,
            secret: backup.bytes, locator: backup.locator, expectedAccountId: accountId,
        });
        await signIn('replacement', rotation.backup);
        await Promise.all(before.map(async document => {
            const envelope = await readHomeEnvelope(token, document.artifactId, `Home replacement ${document.label}`);
            expect.soft(envelope !== null && envelope === document.envelope, `Home retained envelope: ${document.label}`).toBe(true);
            await expectCliDocument('replacement', document);
        }));

        const censusResponse = await request(owner.auth.token, `/v1/artifacts/${team.artifactId}/access/recipients`);
        expect(censusResponse.status).toBe(200);
        const census = ArtifactAccessRecipientCensusResponseV1Schema.parse(await censusResponse.json());
        const recipientRow = census.recipients.find(row => row.recipientAccountId === accountId);
        expect(recipientRow?.encryptedDataKey).toBeNull();
        expect(Boolean(recipientRow?.contentPublicKeyFingerprint
            && recipientRow.contentPublicKeyFingerprint !== recipientRow.recipientContentPublicKeyFingerprint)).toBe(true);
    } finally {
        await fixture.stop();
    }
}, 480_000);
