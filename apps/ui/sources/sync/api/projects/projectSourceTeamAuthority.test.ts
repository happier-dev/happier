import { describe, expect, it } from 'vitest';
import { AccountApiTokenSummaryV1Schema, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { readProjectSourceTeamApiTokens, type ProjectSourceTeamTokenAccount } from './projectSourceTeamAuthority';

const scope = { serverId: 'home-a', accountId: 'account-a' };
function token(index: number, grant: ApiTokenGrantV1) {
    return AccountApiTokenSummaryV1Schema.parse({
        tokenId: `00000000-0000-4000-8000-00000000000${index}`,
        label: projectPrivateLabelForRecipientV1({
            stored: { content: { t: 'plain', v: `Deploy ${index}` }, recipients: [] },
            recipientAccountId: scope.accountId,
        }),
        displayPrefix: 'hap_v1_00000000', createdAt: '2026-10-28T00:00:00.000Z', lastUsedAt: null,
        expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant, parentTokenId: null, activeChildCount: 2, embedConfig: null,
    });
}
function port(request: ProjectSourceTeamTokenAccount['request'], assertCurrent = () => {}): ProjectSourceTeamTokenAccount {
    return { request, assertCurrent, accountLifetime: { scope } };
}
const deployGrant = (environments: string[]): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
    targets: { environments, sessions: [], machines: [] },
});

describe('Move to Team API-token inventory', () => {
    it('returns delegated credentials for both Projects alongside their shared root', async () => {
        const root = token(1, deployGrant(['environment-a', 'environment-b']));
        const child = { ...token(2, deployGrant(['environment-a'])), parentTokenId: root.tokenId,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(), activeChildCount: 0 };
        const neighboringChild = { ...token(3, deployGrant(['environment-b'])), parentTokenId: root.tokenId,
            expiresAt: child.expiresAt, activeChildCount: 0 };
        const account = port(async (path, init) => {
            expect(path).toBe(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1);
            expect(JSON.parse(String(init?.body))).toEqual({ includeChildren: true });
            return Response.json({ tokens: [root, child, neighboringChild] });
        });
        expect(await readProjectSourceTeamApiTokens({ account, context: {} }))
            .toEqual({ kind: 'ready', tokens: [root, child, neighboringChild] });
    });

    it('does not turn an unsupported or malformed inventory into an empty ready list', async () => {
        for (const response of [Response.json({}, { status: 404 }), Response.json({ tokens: [{}] })]) {
            const result = await readProjectSourceTeamApiTokens({ account: port(async () => response),
                context: {} });
            expect(result).toMatchObject({ ok: false });
            expect(result).not.toHaveProperty('tokens');
        }
        expect(await readProjectSourceTeamApiTokens({
            account: port(async () => Response.json({ error: 'present_user_required' }, { status: 403 })),
            context: {},
        })).toEqual({ ok: false, errorCode: 'present_user_required', error: 'present_user_required' });
    });

    it('keeps an inventory read cancellable through body completion and refuses retired Account content', async () => {
        const controller = new AbortController();
        let current = true;
        const assertCurrent = () => {
            if (!current) throw Object.assign(new Error('retired'), { code: 'action_account_scope_changed' });
        };
        const account = port(async (_path, init) => {
            expect(init?.signal).toBe(controller.signal);
            current = false;
            return Response.json({ tokens: [token(1, API_TOKEN_FULL_GRANT_V1)] });
        }, assertCurrent);
        expect(await readProjectSourceTeamApiTokens({ account,
            context: { signal: controller.signal } })).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        controller.abort();
        expect(await readProjectSourceTeamApiTokens({ account: port(async () => { throw new Error('must not issue'); }),
            context: { signal: controller.signal } }))
            .toMatchObject({ ok: false, errorCode: 'cancelled' });
        const bodyLifetime = new AbortController();
        const duringBody = port(async () => {
            const response = Response.json({ tokens: [token(1, API_TOKEN_FULL_GRANT_V1)] });
            const text = response.text.bind(response);
            // The HTTP body's completion is the external boundary being cancelled.
            response.text = async () => { bodyLifetime.abort(); return text(); };
            return response;
        });
        expect(await readProjectSourceTeamApiTokens({ account: duringBody,
            context: { signal: bodyLifetime.signal } })).toMatchObject({ ok: false, errorCode: 'cancelled' });
    });
});
