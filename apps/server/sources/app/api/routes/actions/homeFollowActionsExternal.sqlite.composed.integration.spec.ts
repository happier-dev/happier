import { randomUUID } from 'node:crypto';
import type { SessionFollowActionIdV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { normalizeAccountFollowNotificationChoiceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import Fastify from 'fastify';
import type { Server } from 'socket.io';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { registerSessionFollowRoutes } from '@/app/api/routes/session/registerSessionFollowRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

let harness: LightSqliteHarness;
let app: AppFastify;
let accountId: string;
let headers: { authorization: string };

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'home-follow-actions-', initAuth: true, initEncrypt: true,
        env: {
            HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        },
    });
    ({ accountId } = await createRotatedE2eeAccount({ seed: 56 }));
    const token = await createAccountTokenForTests(accountId, {
        kind: 'account', authority: 'present_user', signIn: 'new',
    });
    headers = { authorization: `Bearer ${token}` };
    app = Fastify({ logger: false }) as unknown as AppFastify;
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerSessionFollowRoutes(app);
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as Server }) });
    await app.ready();
}, 180_000);

afterAll(async () => {
    await app?.close();
    await harness?.close();
});

const receiver = { kind: 'account' } as const;
const policy = normalizeAccountFollowNotificationChoiceV1({ notificationLevel: 'important', includeInVoice: false });

async function native(actionId: SessionFollowActionIdV1, input: object) {
    const { method, path, body } = resolveSessionFollowActionRequest(actionId, input);
    const response = await app.inject({ method, url: path, headers, ...(body ? { payload: body } : {}) });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
}

async function invoke(actionId: SessionFollowActionIdV1, input: object) {
    expect(await db.machine.count({ where: { accountId } })).toBe(0);
    const response = await app.inject({
        method: 'POST', url: `/v1/actions/${actionId}`, headers,
        payload: { v: 1, requestId: randomUUID(), input },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
}

it.each(['follow.list', 'follow.get', 'follow.set', 'follow.remove'] as const)(
    'serves the personal %s Action on Home without a computer', async (actionId) => {
        const session = await db.session.create({
            data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const source = { kind: 'session' as const, sessionId: session.id };
        const target = { receiver, source };
        const follow = { sessionId: session.id, following: true, policy };
        if (actionId !== 'follow.set') {
            await native('follow.set', { ...target, policy });
        }
        const input = actionId === 'follow.list' ? { ...target, direction: 'following' }
            : actionId === 'follow.set' ? { ...target, policy } : target;
        const result = await invoke(actionId, input);
        expect(result).toMatchObject({ execution: { ok: true, result: actionId === 'follow.list'
            ? { follows: [expect.objectContaining(follow)], coverage: 'complete' }
            : actionId === 'follow.remove' ? { changed: true }
                : { follow } } });
        expect(await native('follow.get', target)).toMatchObject({
            follow: { sessionId: session.id, following: actionId !== 'follow.remove' },
        });
    },
);

it.each(['session.delivery.mute.set', 'session.delivery.mute.remove', 'session.delivery.mute.list'] as const)(
    'serves the personal %s Action on Home without a computer', async (actionId) => {
        const session = await db.session.create({
            data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const scope = { kind: 'sender_session', sessionId: session.id };
        const target = { receiver, scope };
        if (actionId !== 'session.delivery.mute.set') await native('session.delivery.mute.set', target);
        const result = await invoke(actionId, actionId === 'session.delivery.mute.list' ? { receiver } : target);
        expect(result).toMatchObject({ execution: { ok: true, result: actionId === 'session.delivery.mute.list'
            ? { scopes: expect.arrayContaining([scope]) }
            : { changed: true, disposition: actionId === 'session.delivery.mute.remove' ? 'unmuted' : 'muted' } } });
        const { scopes } = await native('session.delivery.mute.list', { receiver });
        if (actionId === 'session.delivery.mute.remove') expect(scopes).not.toContainEqual(scope);
        else expect(scopes).toContainEqual(scope);
    },
);

it.each(['follow.preferences.get', 'follow.preferences.set'] as const)(
    'serves the %s Action on Home without a computer', async (actionId) => {
        const before = await native('follow.preferences.get', {});
        const input = actionId === 'follow.preferences.set' ? { defaultRules: { team: !before.team } } : {};
        const result = await invoke(actionId, input);
        const expected = actionId === 'follow.preferences.set'
            ? { ...before, team: !before.team }
            : before;
        expect(result).toMatchObject({ execution: { ok: true, result: expected } });
        expect(await native('follow.preferences.get', {})).toEqual(expected);
    },
);
