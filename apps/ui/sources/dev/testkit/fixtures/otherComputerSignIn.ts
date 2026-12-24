import {
    ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
    AccountSignInForOtherComputerInputSchema,
    AccountSignInForOtherComputerOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';

function base64Url(value: string): string {
    return globalThis.btoa(value).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** The sign-in a Home makes for one Account's work on another person's computer; deterministic per computer. */
export function createOtherComputerSignInTokenForTests(accountId: string, machineId: string): string {
    return `e30.${base64Url(JSON.stringify({
        sub: accountId,
        sid: `other-computer-${machineId}`,
        extras: {
            provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }),
            tokenEpoch: 0,
            otherComputer: { v: 1, machineId },
        },
    }))}.signature`;
}

/**
 * The Home's answer to a request for that sign-in, or null for any other request. `accountId` is the Account the
 * request authenticated as.
 */
export function answerOtherComputerSignInForTests(url: RequestInfo | URL, init: RequestInit | undefined,
    accountId: string | null): Response | null {
    const pathname = new URL(url instanceof Request ? url.url : String(url)).pathname;
    if (pathname !== ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 || init?.method !== 'POST') return null;
    if (!accountId) return Response.json({ error: 'Not authenticated' }, { status: 401 });
    const { machineId } = AccountSignInForOtherComputerInputSchema.parse(JSON.parse(String(init.body)));
    return Response.json(AccountSignInForOtherComputerOutputSchema.parse({
        token: createOtherComputerSignInTokenForTests(accountId, machineId),
    }));
}
