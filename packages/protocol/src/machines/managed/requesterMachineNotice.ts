import { z } from '../../zodRuntimePolicy.js';

import { ACCOUNT_JSON_KV_PREFIXES } from '../../account/accountJsonKv.js';

export const REQUESTER_MACHINE_NOTICE_PREFIX = ACCOUNT_JSON_KV_PREFIXES.workspace + 'requester-machine-notice:v1:';
export const requesterMachineNoticeKey = (machineId: string): string => REQUESTER_MACHINE_NOTICE_PREFIX + machineId;

export const requesterMachineNoticeEnglish = {
    runsOn: ({ owner, machine, nameOnly }: { owner: string; machine: string; nameOnly?: boolean }) => `${nameOnly ? "" : "Runs on "}${owner}’s ${machine}`,
    runsOnSomeoneElses: ({ machine, nameOnly }: { machine: string; nameOnly?: boolean }) => `${nameOnly ? "" : "Runs on "}someone else’s ${machine}`,
    toldOnce: 'Your Happier sign-in is stored on this machine while you work on it. Anyone with terminal or agent access could use your account and see your sessions’ files there.',
    /** A Session start the Home made scoped: no sign-in or Account key goes to that Machine. */
    scopedStart: 'They can see everything in the Sessions you start there. Starting one doesn’t give them your Happier sign-in or Account key.',
    /** The same on a Machine with Full access: the start brings the sign-in the Home made for that Machine. */
    scopedStartWithSignIn: 'They can see everything in the Sessions you start there. That machine also gets a Happier sign-in made for it and your Roles, also those shared with you, with their instructions, so the Agent can work for you there. Its owner could use the sign-in to do what you can do in your Home until you sign it out under Signed-in devices. They don’t get your Account key, so they can’t open anything else that is encrypted.',
    /** A start that names no account brings the person's default for the Agent, by the names `--auth` takes. */
    usesDefaultAccount: ({ account, service }: { account: string; service: string }) => `Uses your default account ${account} (${service}).`,
};

// Object rows mark a pending notice. Discard all fields, including old owner text.
const PendingNoticeSchema = z.object({});
/** The person was told of Session starts only, and that no sign-in goes there. `true` means the sign-in was told too. */
const TOLD_WITHOUT_SIGN_IN = 'without_sign_in';
const ToldAccountsSchema = z.strictObject({ sendsSignIn: z.boolean(), accountNames: z.array(z.string()) });
type ToldAccounts = z.infer<typeof ToldAccountsSchema>;
type CompareAndSet = (value: true | typeof TOLD_WITHOUT_SIGN_IN | Record<string, never> | ToldAccounts, version: number) => Promise<
    Readonly<{ success: true }> | Readonly<{ success: false; value: unknown; version: number }>
>;

/** Whether what the person was told covers this use. */
export function wasToldOfRequesterMachineUse(value: unknown, sendsSignIn: boolean): boolean {
    const told = ToldAccountsSchema.safeParse(value);
    return value === true || (!sendsSignIn && value === TOLD_WITHOUT_SIGN_IN)
        || (told.success && (!sendsSignIn || told.data.sendsSignIn));
}

/** A new Account row is either immediately claimed by a presenter or left for the app by its Agent. */
export async function recordRequesterMachineNotice(
    compareAndSet: CompareAndSet,
    { pending = false, sendsSignIn = true }: Readonly<{ pending?: boolean; sendsSignIn?: boolean }> = {},
): Promise<boolean> {
    const next = pending ? {} : sendsSignIn ? true : TOLD_WITHOUT_SIGN_IN;
    let result = await compareAndSet(next, -1);
    // The sign-in is news to a person who was told that none goes there.
    if (!result.success && !pending && sendsSignIn) {
        const told = ToldAccountsSchema.safeParse(result.value);
        if (result.value === TOLD_WITHOUT_SIGN_IN) result = await compareAndSet(true, result.version);
        else if (told.success && !told.data.sendsSignIn) {
            result = await compareAndSet({ ...told.data, sendsSignIn: true }, result.version);
        }
    }
    if (pending) return false;
    if (result.success) return true;
    // A pending notice is about a sign-in; a start without one leaves it for whoever can tell it.
    return sendsSignIn && await claimPendingRequesterMachineNotice(compareAndSet, result);
}

/** Only one app window or CLI can claim an outstanding notice. */
export async function claimPendingRequesterMachineNotice(
    compareAndSet: CompareAndSet,
    row: Readonly<{ value: unknown; version: number }>,
    sendsSignIn = true,
): Promise<boolean> {
    if (ToldAccountsSchema.safeParse(row.value).success || !PendingNoticeSchema.safeParse(row.value).success) return false;
    return (await compareAndSet(sendsSignIn ? true : TOLD_WITHOUT_SIGN_IN, row.version)).success;
}

/** Claim only the names that are new in this Machine's existing notice. */
export async function recordRequesterMachineAccountNames(
    compareAndSet: CompareAndSet,
    row: Readonly<{ value: unknown; version: number }>,
    accountNames: readonly string[],
): Promise<readonly string[] | null> {
    let current = row;
    for (let attempt = 0; attempt < 2; attempt++) {
        const told = ToldAccountsSchema.safeParse(current.value);
        const previous = new Set(told.success ? told.data.accountNames : []);
        const newNames = [...new Set(accountNames)].filter(name => !previous.has(name));
        if (!newNames.length) return [];
        const result = await compareAndSet({
            sendsSignIn: wasToldOfRequesterMachineUse(current.value, true),
            accountNames: [...previous, ...newNames],
        }, current.version);
        if (result.success) return newNames;
        current = result;
    }
    return null;
}
