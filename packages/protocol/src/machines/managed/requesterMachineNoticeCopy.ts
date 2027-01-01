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
