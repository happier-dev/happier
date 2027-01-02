import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { TeamGroupCreationResultV1Schema, TeamGroupDetailV1Schema } from '@happier-dev/protocol/teams';
import { openPrivateLabelV1, type PrivateLabelBindingV1, type PrivateLabelReadV1, type PrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel, prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { admitTeamMemberInTx } from '../memberships/membershipService';
import { registerTeamGroupRoutes } from './registerTeamGroupRoutes';

describe('Team Group description privacy through HTTP and storage', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-group-description-', initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' } });
        app = createAuthenticatedTestApp();
        registerTeamGroupRoutes(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => { if (app) await app.close(); if (harness) await harness.close(); });

    async function owner(mode: 'plain' | 'e2ee') {
        const enrolled = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : null;
        const account = enrolled ? await db.account.findUniqueOrThrow({ where: { id: enrolled.id } })
            : await db.account.create({ data: { encryptionMode: mode, publicKey: crypto.randomUUID() } });
        const team = await db.team.create({ data: { name: 'Description privacy' } });
        const admitted = await inTx(tx => admitTeamMemberInTx(tx, { teamId: team.id, accountId: account.id,
            role: 'owner', historyAccess: 'all_existing' }));
        if (!admitted.ok) throw new Error('Owner fixture admission failed');
        const groupId = crypto.randomUUID();
        const seal = async (field: 'name' | 'description', value: string): Promise<PrivateLabelStoredV1> =>
            mode === 'plain' ? plainPrivateLabel(value) : await prepareCurrentE2eePrivateLabelForAccount(account.id,
                { entity: 'team_group', field, id: groupId }, value, { teamIds: [team.id] });
        const post = (operation: string, payload: Record<string, unknown>) => app.inject({ method: 'POST',
            url: `/v1/teams/groups/${operation}`, headers: { 'x-test-user-id': account.id },
            payload: { v: 1, teamId: team.id, ...(operation === 'list' ? {} : { groupId }), ...payload } });
        const openDescription = async (body: unknown, field: 'name' | 'description' = 'description') => {
            const group = TeamGroupDetailV1Schema.parse(body);
            return group.description?.kind === 'available'
                ? await openLabel({ entity: 'team_group', field, id: groupId }, group.description.label) : null;
        };
        /** Opens a label with this Account's own key, as its device does. */
        const openLabel = async (binding: PrivateLabelBindingV1, label: PrivateLabelReadV1) => {
            const dataKey = enrolled && label.recipientEnvelope
                ? await enrolled.openDataKey(decodeBase64(label.recipientEnvelope.encryptedDataKey, 'base64'), 'private-label') : null;
            return openPrivateLabelV1({ binding, label, readPolicy: { kind: 'team-resource' }, ...(dataKey ? { dataKey } : {}) });
        };
        return { account, team, groupId, seal, post, openDescription, openLabel, enrolled };
    }

    it('delivers saved encrypted descriptions after a join without editing and refuses departed recipients', async () => {
        const a = await owner('e2ee');
        const b = await owner('e2ee');
        const description = await a.seal('description', 'Saved before join');
        expect((await a.post('create', { name: await a.seal('name', 'Private'), description,
            requestKey: crypto.randomUUID() })).statusCode).toBe(200);
        const joined = await inTx(tx => admitTeamMemberInTx(tx, { teamId: a.team.id, accountId: b.account.id,
            role: 'member', historyAccess: 'all_existing' }));
        expect(joined.ok).toBe(true);
        const pending = await app.inject({ method: 'GET', url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': a.account.id } });
        expect(pending.statusCode).toBe(200);
        expect(pending.json().teams.flatMap((team: { labels: { binding: { id: string } }[] }) => team.labels)
            .some((label: { binding: { id: string } }) => label.binding.id === a.groupId)).toBe(true);
        const dataKey = await a.enrolled!.openDataKey(
            decodeBase64(description.recipients[0]!.envelope.encryptedDataKey, 'base64'), 'private-label');
        if (!dataKey) throw new Error('Fixture key unavailable');
        const sealFor = async (accountId: string, key: Uint8Array) => {
            const { recipientAccountId, ...envelope } = await sealEnrolledRecipientKey(accountId, key, 'private-label');
            return { accountId: recipientAccountId, envelope };
        };
        const recipients = await Promise.all([a, b].map(f => sealFor(f.account.id, dataKey)));
        const publish = (actor = a.account.id) => app.inject({ method: 'PATCH', url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': actor }, payload: { teamId: a.team.id,
                labels: [{ binding: { entity: 'team_group', field: 'description', id: a.groupId }, label: { ...description, recipients } }] } });
        expect((await publish()).statusCode).toBe(200);
        const read = await app.inject({ method: 'POST', url: '/v1/teams/groups/get',
            headers: { 'x-test-user-id': b.account.id }, payload: { v: 1, teamId: a.team.id, groupId: a.groupId } });
        const group = TeamGroupDetailV1Schema.parse(read.json());
        expect(group.description?.kind === 'available' ? await b.openLabel(
            { entity: 'team_group', field: 'description', id: a.groupId }, group.description.label) : null).toBe('Saved before join');
        const stored = await db.teamGroup.findUniqueOrThrow({ where: { id: a.groupId } });
        expect(JSON.parse(stored.description!).content).toEqual(description.content);
        // A current member cannot poison an already valid recipient envelope with a well-formed wrong key.
        const wrongKey = tweetnacl.randomBytes(32);
        const poisonedRecipients = await Promise.all([a, b].map(f => sealFor(f.account.id, wrongKey)));
        const poisoned = await app.inject({ method: 'PATCH', url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': b.account.id }, payload: { teamId: a.team.id,
                labels: [{ binding: { entity: 'team_group', field: 'description', id: a.groupId }, label: {
                    ...description, recipients: poisonedRecipients,
                } }] } });
        expect(poisoned.statusCode, poisoned.body).toBe(200);
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: a.groupId } })).description).toBe(stored.description);
        expect(await a.openDescription((await a.post('get', {})).json())).toBe('Saved before join');
        // The newly eligible member can help distribute existing keys, but cannot reauthor the label through repair.
        expect((await publish(b.account.id)).statusCode).toBe(200);
        const changed = await app.inject({ method: 'PATCH', url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': a.account.id }, payload: { teamId: a.team.id,
                labels: [{ binding: { entity: 'team_group', field: 'description', id: a.groupId }, label: {
                    ...description, content: (await a.seal('description', 'Changed content')).content, recipients,
                } }] } });
        expect(changed.statusCode).toBe(409);
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: a.team.id, accountId: b.account.id } } });
        expect((await publish()).statusCode).toBe(400);
        expect((await publish(b.account.id)).statusCode).toBe(403);
        expect((await app.inject({ method: 'PATCH', url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': a.account.id }, payload: { teamId: a.team.id,
                labels: [{ binding: { entity: 'team_group', field: 'description', id: a.groupId }, label: {
                    ...description, recipients: recipients.filter(row => row.accountId === a.account.id),
                } }] } })).statusCode).toBe(200);
        const afterRemoval = await db.teamGroup.findUniqueOrThrow({ where: { id: a.groupId } });
        expect(JSON.parse(afterRemoval.description!).recipients.map((row: { accountId: string }) => row.accountId)).toEqual([a.account.id]);
        expect(JSON.parse(afterRemoval.description!).content).toEqual(description.content);
    });

    it('refuses raw E2EE descriptions before plaintext reaches the stored Group', async () => {
        const fixture = await owner('e2ee');
        const raw = 'Private operational instructions';
        const created = await fixture.post('create', { name: await fixture.seal('name', 'Encrypted Group'),
            description: raw, requestKey: crypto.randomUUID() });
        const stored = await db.teamGroup.findUnique({ where: { id: fixture.groupId } });
        expect(stored?.description, 'A raw E2EE description must never reach persistence').not.toBe(raw);
        expect(created.statusCode, created.body).toBe(400);
    });

    it.each(['plain', 'e2ee'] as const)('round-trips %s descriptions while preserving omit, clear and empty creation', async mode => {
        const fixture = await owner(mode);
        const value = 'Private Group context';
        const description = await fixture.seal('description', value);
        const created = await fixture.post('create', { name: await fixture.seal('name', 'Group'), description,
            requestKey: crypto.randomUUID() });
        expect(created.statusCode, created.body).toBe(200);
        const { createdByRequest, ...createdGroup } = TeamGroupCreationResultV1Schema.parse(created.json());
        expect(createdByRequest).toBe(true);
        expect(await fixture.openDescription(createdGroup)).toBe(value);
        if (mode === 'e2ee') {
            expect(created.body).not.toContain(value);
            expect(await fixture.openDescription(createdGroup, 'name')).toBeNull();
        } else {
            expect(fixture.account.contentPublicKey).toBeNull();
            expect(created.json().description).toMatchObject({ kind: 'available',
                label: { content: { t: 'plain', v: value }, recipientEnvelope: null } });
        }
        const stored = await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } });
        expect(JSON.parse(stored.description!)).toEqual(description);
        if (mode === 'e2ee') expect(stored.description).not.toContain(value);
        const get = await fixture.post('get', {});
        expect(get.statusCode, get.body).toBe(200);
        expect(await fixture.openDescription(get.json())).toBe(value);
        const list = await fixture.post('list', { archived: 'active' });
        expect(list.statusCode, list.body).toBe(200);
        expect(await fixture.openDescription(list.json().items[0])).toBe(value);
        const renamed = await fixture.post('update', { name: await fixture.seal('name', 'Renamed') });
        expect(renamed.statusCode, renamed.body).toBe(200);
        expect(await fixture.openDescription(renamed.json())).toBe(value);
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } })).description).toBe(stored.description);
        const cleared = await fixture.post('update', { description: null });
        expect(cleared.statusCode, cleared.body).toBe(200);
        expect(cleared.json().description).toBeNull();
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } })).description).toBeNull();
        const absent = await owner(mode);
        const empty = await absent.post('create', { name: await absent.seal('name', 'No description'), requestKey: crypto.randomUUID() });
        expect(empty.statusCode, empty.body).toBe(200);
        expect(empty.json().description).toBeNull();
        const changed = await fixture.post('update', { description: await fixture.seal('description', 'Updated context') });
        expect(changed.statusCode, changed.body).toBe(200);
        expect(await fixture.openDescription(changed.json())).toBe('Updated context');
    });

    it('reads retained raw descriptions until normal save and refuses current mode mismatches and legacy write markers', async () => {
        const fixture = await owner('e2ee');
        const created = await fixture.post('create', { name: await fixture.seal('name', 'Retained Group'), requestKey: crypto.randomUUID() });
        expect(created.statusCode, created.body).toBe(200);
        await db.teamGroup.update({ where: { id: fixture.groupId }, data: { description: 'Retained context' } });
        const read = await fixture.post('get', {});
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json().description).toMatchObject({ kind: 'available', label: {
            content: { t: 'plain', v: 'Retained context' }, recipientEnvelope: null, legacyPlaintext: true } });
        expect(await fixture.openDescription(read.json())).toBe('Retained context');
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } })).description).toBe('Retained context');
        for (const description of ['Raw new text', plainPrivateLabel('Plain current content'),
            { ...plainPrivateLabel('Forged legacy write'), legacyPlaintext: true }]) {
            const refused = await fixture.post('update', { description });
            expect(refused.statusCode, refused.body).toBe(400);
        }
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } })).description).toBe('Retained context');
        const saved = await fixture.post('update', { description: await fixture.seal('description', 'Retained context') });
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json().description.label.legacyPlaintext).toBeUndefined();
        expect(await fixture.openDescription(saved.json())).toBe('Retained context');
        expect((await db.teamGroup.findUniqueOrThrow({ where: { id: fixture.groupId } })).description).not.toContain('Retained context');
        await db.teamGroup.update({ where: { id: fixture.groupId }, data: { description: '{"content":{"t":"encrypted","c":"broken"}}' } });
        const malformed = await fixture.post('get', {});
        expect(malformed.statusCode, malformed.body).toBe(200);
        expect(malformed.json().description).toEqual({ kind: 'unavailable' });
    });
});
