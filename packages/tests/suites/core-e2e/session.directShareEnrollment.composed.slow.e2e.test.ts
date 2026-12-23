import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS } from '@happier-dev/cli-common/firstPartyRuntime';
import { SessionDataKeyEnvelopeDuePageV1Schema } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureResponseV1Schema,
} from '@happier-dev/protocol';
import { fetchCursor } from '../../src/testkit/changes';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

// Automatic delivery is off until the App can prove a person chose each recipient. Restore both cases with it.
it.skip('repairs only the remaining direct Session grant when the original App returns after retention', async () => {
    const testDir = createRunDirs({ runLabel: 'core' }).testDir(`direct-share-enrollment-${randomUUID()}`);
    const fixture = await startTeamSetupFFixture({
        testDir,
        dbProvider: 'sqlite',
        observeActionRequests: true,
        serverEnv: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
            HAPPIER_SERVER_RETENTION__ENABLED: '1',
            HAPPIER_SERVER_RETENTION__DRY_RUN: '0',
            HAPPIER_SERVER_RETENTION__INTERVAL_MS: '200',
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: '1',
        },
    });
    onTestFinished(() => fixture.stop());
    const baseUrl = fixture.server.baseUrl;
    const owner = await fixture.createAccount('owner');
    const waiting = await fixture.createAccount('waiting', { encryption: 'predecessor' });
    const [ownerId, waitingId] = await Promise.all([owner, waiting].map(person => fetchAccountId(baseUrl, person.auth.token)));
    await setUsername(baseUrl, owner.auth.token, 'direct_repair_owner');
    await setUsername(baseUrl, waiting.auth.token, 'direct_repair_recipient');
    await addFriend(baseUrl, owner.auth.token, waitingId);
    await addFriend(baseUrl, waiting.auth.token, ownerId);

    const machine = await fixture.enrollDaemon(owner);
    const marker = `Message shared before enrollment ${randomUUID()}`;
    const current = await fixture.assertKnownGoodSessionControl(owner, machine, { prompt: marker });
    const withdrawn = await fixture.assertKnownGoodSessionControl(owner, machine);
    const cli = await owner.actionsFromEnrolledCli(machine);

    const subject = { kind: 'account', accountId: waitingId } as const;
    const staleCursor = await owner.withPersonActionClient(async execute => {
        for (const { sessionId } of [current, withdrawn]) {
            expect(await execute('session.access.grant.set', {
                sessionId, subject, accessLevel: 'view', canApprovePermissions: false,
            })).toMatchObject({ ok: true });
        }
        const { captureUiActionClientChangesCursorReader } = await import('@happier-tests/ui-action-client');
        const readCursor = await captureUiActionClientChangesCursorReader(ownerId);
        await waitFor(() => readCursor() !== undefined, { context: 'original App applies its change cursor' });
        const cursor = readCursor();
        if (cursor === undefined) throw new Error('Original App lost its change cursor before closing');
        return cursor;
    });
    // The fixture closes the original App before signing in as the recipient.
    await enrollAtAppSignIn(baseUrl, waiting);
    for (const { sessionId } of [current, withdrawn]) {
        expect((await fetchSessionV2(baseUrl, waiting.auth.token, sessionId)).dataEncryptionKey).toBeNull();
    }
    // Keep the original App closed even when the enrolled CLI asks for approval.
    const { execute: reviewWhileAppClosed } = await owner.actionsFromAccountCli();
    expect(await cli.executeReviewed('session.access.grant.remove', { sessionId: withdrawn.sessionId, subject },
        {}, reviewWhileAppClosed)).toMatchObject({ ok: true, result: { changed: true, subject } });
    // Age changes on this fixture-owned SQLite Home. Its existing retention worker advances the floor.
    const sqlite = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
    try {
        sqlite.exec(`PRAGMA busy_timeout = ${DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS}`);
        sqlite.prepare('UPDATE "AccountChange" SET "changedAt" = ? WHERE "accountId" = ?').run(1704067200000, ownerId);
    } finally {
        sqlite.close();
    }
    await waitFor(async () => (await fetchCursor(baseUrl, owner.auth.token)).changesFloor > staleCursor,
        { context: 'Home retention advances the original sharer change floor' });
    fixture.takeRequestObservations();

    // Restoring the original App is the producer of the repair. The test only reads the result.
    await owner.withPersonActionClient(async () => {
        await waitFor(async () => typeof (await fetchSessionV2(baseUrl, waiting.auth.token, current.sessionId)).dataEncryptionKey === 'string',
            { context: 'direct Session key delivery on original sharer return' });
    });
    const requests = fixture.takeRequestObservations();
    const expired = requests.findIndex(row => {
        const url = new URL(row.path, baseUrl);
        return row.method === 'GET' && url.pathname === '/v2/changes'
            && url.searchParams.get('after') === String(staleCursor) && row.statusCode === 410;
    });
    const catchUp = requests.flatMap(row => {
        const url = new URL(row.path, baseUrl);
        return url.pathname === '/v2/changes' ? [{ after: url.searchParams.get('after'), statusCode: row.statusCode }] : [];
    });
    expect(expired, `stale cursor ${staleCursor}; App change reads ${JSON.stringify(catchUp)}`).toBeGreaterThanOrEqual(0);
    const due = requests.filter(row => row.method === 'GET'
        && new URL(row.path, baseUrl).pathname === '/v2/sessions/data-key/envelopes/due');
    expect(due).toEqual([expect.objectContaining({ statusCode: 200 })]);
    expect(requests.indexOf(due[0]!)).toBeGreaterThan(expired);
    const submissions = requests.filter(row => row.method === 'PATCH'
        && [current, withdrawn].some(({ sessionId }) => new URL(row.path, baseUrl).pathname === `/v2/sessions/${sessionId}/data-key/envelopes`));
    expect(submissions).toEqual([expect.objectContaining({ statusCode: 200,
        path: expect.stringContaining(`/v2/sessions/${current.sessionId}/data-key/envelopes`) })]);

    await waiting.withPersonActionClient(async execute => {
        const transcript = await execute('session.transcript.get', { sessionId: current.sessionId, roles: ['user'] });
        expect(transcript.ok).toBe(true);
        if (!transcript.ok) return;
        expect(SessionTranscriptGetSemanticSuccessSchema.parse(transcript.result).items.map(item => item.text)).toContain(marker);
    });
    const revoked = await fetchJson(`${baseUrl}/v2/sessions/${withdrawn.sessionId}`, {
        headers: { Authorization: `Bearer ${waiting.auth.token}` },
    });
    expect(revoked.status).toBe(404);
});

it.skip('delivers a waiting Session grant from the owner App after its creator retires', async () => {
    const testDir = createRunDirs({ runLabel: 'core' }).testDir(`direct-share-custody-${randomUUID()}`);
    const fixture = await startTeamSetupFFixture({
        testDir,
        dbProvider: 'sqlite',
        observeActionRequests: true,
        serverEnv: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        },
    });
    onTestFinished(() => fixture.stop());
    const baseUrl = fixture.server.baseUrl;
    const owner = await fixture.createAccount('owner');
    const sharer = await fixture.createAccount('sharer');
    const recipient = await fixture.createAccount('recipient', { encryption: 'predecessor' });
    const [ownerId, sharerId, recipientId] = await Promise.all(
        [owner, sharer, recipient].map(person => fetchAccountId(baseUrl, person.auth.token)),
    );
    await Promise.all([
        setUsername(baseUrl, owner.auth.token, 'continuing_owner'),
        setUsername(baseUrl, sharer.auth.token, 'retiring_sharer'),
        setUsername(baseUrl, recipient.auth.token, 'waiting_recipient'),
    ]);
    await addFriend(baseUrl, owner.auth.token, sharerId);
    await addFriend(baseUrl, sharer.auth.token, ownerId);
    await addFriend(baseUrl, sharer.auth.token, recipientId);
    await addFriend(baseUrl, recipient.auth.token, sharerId);

    const machine = await fixture.enrollDaemon(owner);
    const marker = `Retained direct share ${randomUUID()}`;
    const { sessionId } = await fixture.assertKnownGoodSessionControl(owner, machine, { prompt: marker });
    const cli = await owner.actionsFromEnrolledCli(machine);
    const sharerGrant = { sessionId, subject: { kind: 'account', accountId: sharerId }, canApprovePermissions: false } as const;
    await owner.withPersonActionClient(async execute => {
        expect(await execute('session.access.grant.set', { ...sharerGrant, accessLevel: 'admin' })).toMatchObject({ ok: true });
    });
    await sharer.withPersonActionClient(async execute => {
        expect(await execute('session.access.grant.set', {
            sessionId, subject: { kind: 'account', accountId: recipientId }, canApprovePermissions: false, accessLevel: 'view',
        })).toMatchObject({ ok: true });
    });
    expect(await cli.executeReviewed('session.access.grant.set', { ...sharerGrant, accessLevel: 'view' }))
        .toMatchObject({
            ok: true,
            result: { changed: true, grant: { subject: sharerGrant.subject, accessLevel: 'view' } },
        });
    expect((await fetchSessionV2(baseUrl, sharer.auth.token, sessionId)).dataEncryptionKey).toEqual(expect.any(String));
    await enrollAtAppSignIn(baseUrl, recipient);
    expect((await fetchSessionV2(baseUrl, recipient.auth.token, sessionId)).dataEncryptionKey).toBeNull();

    // The creator retained a reader envelope but lost manage access. The owner has
    // manage access but cannot deliver another active Account's current grant.
    const due = async (token: string) => await fetchJson(`${baseUrl}/v2/sessions/data-key/envelopes/due`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    for (const [role, person] of [['former manager', sharer], ['owner', owner]] as const) {
        const page = await due(person.auth.token);
        expect(page.status, `${role} due status before erasure`).toBe(200);
        const result = SessionDataKeyEnvelopeDuePageV1Schema.parse(page.data);
        expect(result.items.length, `${role} due grant count before erasure`).toBe(0);
        expect(result.nextCursor, `${role} due cursor before erasure`).toBeNull();
    }

    const erasure = await fetchJson(`${baseUrl}${ACCOUNT_ERASURE_HTTP_PATH_V1}`, {
        method: 'POST', headers: { Authorization: `Bearer ${sharer.auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
    });
    expect(erasure.status).toBe(200);
    expect(AccountErasureResponseV1Schema.parse(erasure.data)).toMatchObject({
        status: 'deleted', unconfirmedExternalSteps: [],
    });
    const noLongerSignedIn = await due(sharer.auth.token);
    expect(noLongerSignedIn.status).toBe(401);
    const ownerPage = await due(owner.auth.token);
    expect(ownerPage.status, 'surviving owner due status after erasure').toBe(200);
    expect(SessionDataKeyEnvelopeDuePageV1Schema.parse(ownerPage.data)).toMatchObject({
        items: [{ sessionId, recipient: { kind: 'account', accountId: recipientId } }], nextCursor: null,
    });
    fixture.takeRequestObservations();

    await owner.withPersonActionClient(async () => {
        await waitFor(async () => typeof (await fetchSessionV2(baseUrl, recipient.auth.token, sessionId)).dataEncryptionKey === 'string',
            { context: 'retained direct grant delivered by the surviving owner App' });
    });
    const delivered = fixture.takeRequestObservations().filter(row => row.method === 'PATCH'
        && new URL(row.path, baseUrl).pathname === `/v2/sessions/${sessionId}/data-key/envelopes`);
    expect(delivered).toEqual([expect.objectContaining({ statusCode: 200 })]);
    await recipient.withPersonActionClient(async execute => {
        const transcript = await execute('session.transcript.get', { sessionId, roles: ['user'] });
        expect(transcript.ok).toBe(true);
        if (transcript.ok) {
            expect(SessionTranscriptGetSemanticSuccessSchema.parse(transcript.result).items.map(item => item.text)).toContain(marker);
        }
    });
});
