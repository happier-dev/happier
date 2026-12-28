import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import * as z from 'zod/mini';

import type { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';

import { reserveHostedSandboxLease } from './sandboxLedger';

const signedForegroundResponseSchema = z.looseObject({
    foregroundManagedPairing: z.looseObject({ managedId: z.string(), terminalAuthRequestId: z.string() }),
});

/** Use the App's actual signed response, varying one allocation or approval authority at a time. */
export async function expectHostedForegroundPairingRefusals(input: Readonly<{
    app: ReturnType<typeof createAuthenticatedTestApp>;
    body: string;
    headers: HeadersInit | undefined;
    requestingAccountId: string;
}>): Promise<void> {
    const body = signedForegroundResponseSchema.parse(JSON.parse(input.body));
    const foreground = body.foregroundManagedPairing;
    const original = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: foreground.managedId } });
    expect(original.accountId).toBe(input.requestingAccountId);
    const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const otherToken = await auth.createToken(otherAccount.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const other = await reserveHostedSandboxLease({ accountId: input.requestingAccountId, managedMachineId: randomUUID(),
        provider: original.provider, resourceTier: 'standard_2vcpu_4gb', now: new Date() });
    const headers = new Headers(input.headers);
    const otherHeaders = new Headers(headers);
    otherHeaders.set('Authorization', `Bearer ${otherToken}`);

    const cases = [
        { name: 'generic approval', headers, body: { ...body, foregroundManagedPairing: undefined } },
        { name: 'another allocation', headers, body: { ...body, foregroundManagedPairing: { ...foreground, managedId: other.managedMachineId } } },
        { name: 'Full approval', headers, body: { ...body, accessClass: 'full', responseKind: 'dataKey', authorizeUnattendedTeamAccess: true } },
        { name: 'another Account', headers: otherHeaders, body },
    ];
    for (const candidate of cases) {
        const response = await input.app.inject({ method: 'POST', url: '/v1/auth/response',
            headers: Object.fromEntries(candidate.headers), payload: JSON.stringify(candidate.body) });
        expect(response.statusCode, candidate.name).toBe(409);
        expect(response.json(), candidate.name).toEqual({ error: 'enrollment_unavailable' });
    }
    expect(await db.terminalAuthRequest.findUniqueOrThrow({ where: { id: foreground.terminalAuthRequestId } }))
        .toMatchObject({ response: null, responseAccountId: null, claimedAt: null });
}
