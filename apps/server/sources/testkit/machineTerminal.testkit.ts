import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { inTx } from '@/storage/inTx';

/** Issue a fresh terminal sign-in for the fixture's installed Machine. */
export function createMachineTerminalTokenForTests(input: Readonly<{ accountId: string; machineId: string }>): Promise<string> {
    return inTx(async tx => {
        const { accountId, machineId } = input;
        const signInId = await createAccountSignInInTx(tx, { accountId, kind: 'terminal' });
        await tx.machine.update({ where: { id: machineId, accountId }, data: { signInId } });
        return auth.createTokenInTx(tx, accountId, undefined, {
            signIn: { existing: signInId }, kind: 'terminal', authority: 'account_automation',
        });
    });
}
