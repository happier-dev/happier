import { afterEach, expect, it, vi } from 'vitest';

import { Modal } from '@/modal';

import { finalizeMtlsKeyedEnrollment } from './finalizeMtlsKeyedEnrollment';

const expected = { origin: 'https://policy-address.example.test', serverIdentityId: 'srv_enrollment' };

/** Enrolls through a Home that names `issued` as its own address; returns the paths it was asked. */
async function enroll(issued: string) {
    const paths: string[] = [];
    const completion = finalizeMtlsKeyedEnrollment({
        claim: { code: 'pending-code', proof: 'pending-proof' },
        home: { canonicalServerUrl: expected.origin, audience: expected },
        target: { serverId: expected.serverIdentityId, serverUrl: expected.origin },
        current: () => true,
        post: async (path) => {
            paths.push(path);
            return path === '/v1/auth/challenge' ? Response.json({
                challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { ...expected, origin: issued },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }) : Response.json({ success: true, token: 'enrolled' });
        },
    });
    return { completion, paths };
}

afterEach(() => { vi.restoreAllMocks(); });

it.each([
    { issued: expected.origin, answer: false, questions: 0, enrolled: true },
    { issued: 'https://own-address.example.test', answer: true, questions: 1, enrolled: true },
    { issued: 'https://own-address.example.test', answer: false, questions: 1, enrolled: false },
])('asks about a Home that names another address ($issued, answered $answer)', async ({ issued, answer, questions, enrolled }) => {
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(answer);
    const { completion, paths } = await enroll(issued);
    if (enrolled) expect((await completion)?.response.ok).toBe(true);
    else await expect(completion).rejects.toThrow();
    expect(confirm).toHaveBeenCalledTimes(questions);
    expect(paths).toEqual(['/v1/auth/challenge', ...(enrolled ? ['/v1/auth/mtls/claim'] : [])]);
});
