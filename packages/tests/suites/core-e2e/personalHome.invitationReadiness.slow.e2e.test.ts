import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { readPersonalHomeStartupReadiness } from '@happier-dev/cli-common/firstPartyRuntime';
import { createPersonalHomeRuntimeSpec, renderPersonalHomeRuntimeEnv } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/runtimeSpec';
import { encodePasswordCredentialFieldV1, PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { TeamInvitationCreateResultV1Schema } from '@happier-dev/protocol/teams/invitation';
import { TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import { expect, it } from 'vitest';

import { createTestAuth, redeemTestHomeKey } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startLoopbackAuthEmailSmtp } from '../../src/testkit/network/loopbackAuthEmailSmtp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

it('restarts an installed Personal Home and admits its first email invitee', async () => {
    const testDir = createRunDirs({ runLabel: 'core' }).testDir('personal-home-invitation-readiness');
    const port = await reserveAvailablePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const spec = createPersonalHomeRuntimeSpec({ canonicalServerUrl: baseUrl });
    const smtp = await startLoopbackAuthEmailSmtp();
    const installedEnv = (anonymousSignupEnabled: boolean, receiptPath: string) => ({
        ...renderPersonalHomeRuntimeEnv({ spec, port, anonymousSignupEnabled }),
        HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
        HAPPIER_SERVER_STARTUP_RECEIPT_PATH: receiptPath,
        HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: randomUUID(),
    });
    let server: StartedServer | undefined;
    function post<T>(path: string, body: unknown, token?: string) {
        return fetchJson<T>(`${baseUrl}${path}`, {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        });
    }

    try {
        server = await startServerLight({
            testDir, port, dbProvider: 'sqlite',
            extraEnv: installedEnv(true, join(testDir, 'first-start.json')),
        });
        const owner = await createTestAuth(baseUrl, { allowPlain: true });
        const profile = await fetchJson<{ id: string }>(`${baseUrl}/v1/account/profile`, {
            headers: { Authorization: `Bearer ${owner.token}` },
        });
        expect(profile.status).toBe(200);
        expect(profile.data.id).toBeTruthy();
        await server.stop();
        server = undefined;

        const receiptPath = join(testDir, 'second-start.json');
        server = await startServerLight({
            testDir, port, dbProvider: 'sqlite', dataDirMode: 'reuse-existing',
            extraEnv: {
                ...installedEnv(false, receiptPath),
                // Transport for the emailed invitation to a portable Home target.
                HAPPIER_PUBLIC_SERVER_URL: baseUrl,
                HAPPIER_WEBAPP_URL: baseUrl,
                HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
                HAPPIER_AUTH_EMAIL_SMTP_PORT: String(smtp.port),
                HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'home@example.test',
            },
        });
        await expect(readPersonalHomeStartupReadiness({ path: receiptPath })).resolves.toMatchObject({
            authenticated: true, accountCount: 1, teamsBootstrapStatus: 'ready',
        });
        const ownerTeams = await post<unknown>('/v1/teams/list', { v: 1, scope: 'administered', archived: 'active' }, owner.token);
        expect(ownerTeams.status).toBe(200);
        const [team] = TeamsPageV1Schema.parse(ownerTeams.data).items;
        if (!team) throw new Error('The restarted Personal Home has no owner-administered Team');

        const email = 'invitee@example.test';
        const invitation = await post<unknown>('/v1/teams/invitations/create', {
            v: 1, teamId: team.id, role: 'member', historyAccess: 'from_membership', recipientEmail: email,
            requestKey: randomUUID(),
        }, owner.token);
        expect(invitation.status, invitation.status !== 200 ? JSON.stringify(invitation.data) : undefined).toBe(200);
        expect(TeamInvitationCreateResultV1Schema.parse(invitation.data)).toMatchObject({
            joinUrl: null, invitation: { lastEmailDelivery: { status: 'sent' } },
        });
        const token = smtp.findTeamInvitationToken(email);
        if (!token) throw new Error('The invitee did not receive the Team invitation by email');

        const account = {
            mode: 'plain',
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: encodePasswordCredentialFieldV1(randomBytes(16)) },
            authKey: encodePasswordCredentialFieldV1(randomBytes(32)),
        };
        const provision = await post<{ accountId: string; token: string; teamId: string }>('/v1/auth/email/provision', {
            v: 1, email, admission: { kind: 'team_invitation', token }, account,
        });
        expect(provision.status, provision.status !== 200 ? JSON.stringify(provision.data) : undefined).toBe(200);
        expect(provision.data.teamId).toBe(team.id);
        expect(provision.data.accountId).not.toBe(profile.data.id);
        const memberTeams = await post<unknown>('/v1/teams/list', { v: 1, scope: 'member', archived: 'active' }, provision.data.token);
        expect(memberTeams.status).toBe(200);
        expect(TeamsPageV1Schema.parse(memberTeams.data).items.map((item) => item.id)).toContain(team.id);

        const strangerEmail = 'stranger@example.test';
        const verification = await post<unknown>(NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1, { v: 1, email: strangerEmail });
        expect(verification).toMatchObject({ status: 200, data: { accepted: true } });
        expect(smtp.findVerificationUrl(strangerEmail)).toBeUndefined();
        const stranger = await post<unknown>('/v1/auth/email/provision', {
            v: 1, email: strangerEmail, admission: { kind: 'native_email_verification', token: 'z'.repeat(43) }, account,
        });
        expect(stranger).toMatchObject({ status: 401, data: { error: 'authentication_failed' } });
        expect((await redeemTestHomeKey(baseUrl, randomBytes(32))).status).toBe(403);
    } finally {
        try {
            await server?.stop();
        } finally {
            await smtp.stop();
        }
    }
});
