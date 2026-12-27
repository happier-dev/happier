import { describe, expect, it } from 'vitest';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import { buildRequesterSessionCreationContext, readRequesterSessionSpawnDisposition, resolveRequesterSessionSpawnDisposition, serializeRequesterAccountCredentials } from './requesterSessionSpawnPreparation';
import { encodeBase64 } from '@/encryption/base64';

describe('requester Session spawn credential disposition', () => {
    const key = (fill: number) => encodeBase64(new Uint8Array(32).fill(fill), 'base64');
    it.each([
        ['recovery key', { token: 'bob-token', secret: key(9) }],
        ['0.2 key pair', { token: 'bob-token', encryption: { publicKey: key(8), machineKey: key(7), contentRoot: key(6) } }],
        ['current content root', { token: 'bob-token', rotatedContent: { contentRoot: key(5), recoveryLocator: key(4) } }],
    ])('sends the sign-in and no Account key from a device that holds a %s', (_name, credentials) => {
        expect(buildRequesterSessionCreationContext(serializeRequesterAccountCredentials(credentials, undefined))).toEqual({
            v: 1, disposition: 'ordinary_requester', credentials: { token: 'bob-token' },
        });
    });

    it('preserves a grant read refusal and its typed cause instead of treating it as malformed access', async () => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'access_denied', error: 'access_denied',
            requestId: 'grant-read-request', effectAttempted: false, details: { reason: 'access_denied' },
            failureCause: { phase: 'machine.access', errorClass: 'RpcError', errorCode: 'access_denied', httpStatus: 403 } });
        const placement = { accountId: 'bob', machineId: 'alice-machine', publishedAccess: undefined };
        const refused = { kind: 'refused', failure };
        await expect(readRequesterSessionSpawnDisposition({
            ...placement, readAccess: async () => failure,
        })).resolves.toEqual(refused);
        await expect(readRequesterSessionSpawnDisposition({
            ...placement, readAccess: async () => { throw createActionExecuteFailureError(failure); },
        })).resolves.toEqual(refused);
    });

    it('uses ready published custody for an owned Machine without reopening the grant list', async () => {
        await expect(readRequesterSessionSpawnDisposition({
            accountId: 'alice', machineId: 'machine',
            publishedAccess: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
            readAccess: async () => { throw new Error('Addressed access unavailable'); },
        })).resolves.toEqual({ kind: 'own' });
    });

    it('uses current addressed access for cold Homes and never treats pending, refused or substituted access as custodian execution', () => {
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const access = { machineId: 'machine', custodian,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [] };
        expect(resolveRequesterSessionSpawnDisposition({ accountId: 'bob', machineId: 'machine', access })).toMatchObject({ kind: 'requester' });
        expect(resolveRequesterSessionSpawnDisposition({ accountId: 'alice', machineId: 'machine', access })).toEqual({ kind: 'own' });
        // Only the Home decides that a start carries no sign-in; the class alone never does.
        for (const effectiveAccessClass of ['full', 'restricted'] as const) for (const sessionStart of ['scoped', undefined] as const) {
            const answered = resolveRequesterSessionSpawnDisposition({ accountId: 'bob', machineId: 'machine',
                access: { ...access, access: { ...access.access, effectiveAccessClass, ...(sessionStart ? { sessionStart } : {}) } } });
            if (answered.kind !== 'requester') throw new Error('Expected a requester start');
            expect(answered.sessionStart).toBe(sessionStart);
            expect(answered.disclosure.fullSignIn).toBe(effectiveAccessClass === 'full' && sessionStart === undefined);
        }
        for (const unavailable of [
            { kind: 'refused', code: 'access_denied' },
            { ...access, machineId: 'substituted-machine' },
            { ...access, access: { ...access.access, accessState: 'key_pending' } },
        ]) expect(resolveRequesterSessionSpawnDisposition({ accountId: 'bob', machineId: 'machine', access: unavailable })).toMatchObject({ kind: 'refused' });
    });
});
