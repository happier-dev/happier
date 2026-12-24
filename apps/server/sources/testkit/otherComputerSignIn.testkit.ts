import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';

type InjectingApp = Readonly<{ inject(request: Readonly<{ method: 'POST'; url: string; headers: Record<string, string>; payload: { machineId: string } }>):
    PromiseLike<Readonly<{ statusCode: number; body: string }>> }>;

/** What a person's App seals for their work on somebody else's Machine: the sign-in this test's Home makes for it. */
export async function makeOtherComputerSignIn(app: InjectingApp, appSignIn: string, machineId: string): Promise<string> {
    const made = await app.inject({ method: 'POST', url: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
        headers: { authorization: `Bearer ${appSignIn}` }, payload: { machineId } });
    return readMadeSignIn(made.statusCode, made.body);
}

/** The same from a Home that listens. */
export async function fetchOtherComputerSignIn(baseUrl: string, appSignIn: string, machineId: string): Promise<string> {
    const made = await fetch(`${baseUrl}${ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1}`, { method: 'POST',
        headers: { authorization: `Bearer ${appSignIn}`, 'content-type': 'application/json' }, body: JSON.stringify({ machineId }) });
    return readMadeSignIn(made.status, await made.text());
}

function readMadeSignIn(status: number, body: string): string {
    if (status !== 200) throw new Error(`The Home made no sign-in for that Machine (${status})`);
    return AccountSignInForOtherComputerOutputSchema.parse(JSON.parse(body)).token;
}
