

export type ConnectedServicesSetupTranslation = Readonly<{
    connectMoreTitle: string;
    connectMoreDescription: string;
    connectMoreNothingNew: string;
    serviceSignInInstead: (params: Readonly<{ agents: string }>) => string;
    serviceCanUse: (params: Readonly<{ agents: string }>) => string;
    moreServicesTitle: string;
    moreServicesTools: (params: Readonly<{ names: string }>) => string;
    moreServicesAll: string;
    browse: string;
    notNow: (params: Readonly<{ service: string }>) => string;
    notNowTooltip: string;
    back: string;
    homeCatalogTitle: string;
    homeCatalogPurpose: string;
    homeNextSubtitle: (params: Readonly<{ agents: string }>) => string;
    firstRunMore: string;
    settleAddToPoolWhy: (params: Readonly<{ pool: string; agent: string; active: string }>) => string;
    settleAddToPoolShort: (params: Readonly<{ pool: string }>) => string;
    settleAddToPool: (params: Readonly<{ pool: string }>) => string;
    /** The device code's one line: where the person enters it. */
    deviceEnterAt: (params: Readonly<{ where: string }>) => string;
    deviceEnterIn: (params: Readonly<{ service: string }>) => string;
    deviceCheckNow: string;
    keyNew: string;
    keySaved: string;
    keyUse: (params: Readonly<{ name: string }>) => string;
    keyOwnerApprovesFirst: (params: Readonly<{ owner: string }>) => string;
    keyHowToAdd: string;
    keyInUseHere: string;
    keyUsedElsewhereForThis: string;
    keySearch: string;
    /** The Connect sheet's Machine chip: where the sign-in runs (the account itself works on every machine). */
    signInOn: string;
    importFrom: string;
    savedConnected: string;
    savedSignInAgain: string;
    savedReconnect: (params: Readonly<{ name: string }>) => string;
    accountNew: string;
    accountSaved: string;
    accountField: string;
    savedTeam: string;
    savedUsedBy: (params: Readonly<{ count: number }>) => string;
    /** The choice to use no account: a tool's own login on the Machine (GitHub CLI). */
    nativeSignIn: (params: Readonly<{ tool: string }>) => string;
    nativeSignInHint: string;
    keyTitle: string;
    sheetUnavailable: string;
    sheetPurposeUnavailable: string;
    sheetSelectionRequired: string;
    sheetProfileUnavailable: string;
    /** A required account choice has no account yet: what it needs, and the action that connects one. */
    accountNeededFirst: (params: Readonly<{ account: string }>) => string;
    connectAccount: (params: Readonly<{ account: string }>) => string;
    /** Connect's last block (C3): a service's sign-up link, a referral one disclosed. */
    signupQuestion: string;
    signupCreate: (params: Readonly<{ service: string }>) => string;
    signupDisclosure: string;
    signupWithoutReferral: string;
}>;


export const connectedServicesSetupTranslationsEnglish = { en: {
        signupQuestion: 'No account yet?',
        signupCreate: ({ service }) => `Create a ${service} account`,
        signupDisclosure: 'Referral link: Happier may get a small fee, at no cost to you. It helps fund Happier development.',
        signupWithoutReferral: 'Open without referral',
        connectMoreTitle: 'Connect more',
        connectMoreDescription: 'Add another account to a service you use, or connect a new one.',
        connectMoreNothingNew: 'Add another account, or a code host or tool.',
        serviceSignInInstead: ({ agents }) => `${agents} can sign in with it instead of each machine’s own login.`,
        serviceCanUse: ({ agents }) => `${agents} can use it.`,
        moreServicesTitle: 'More services',
        moreServicesTools: ({ names }) => `${names} and more, for code and tools.`,
        moreServicesAll: 'Everything your agents and tools accept.',
        browse: 'Browse',
        notNow: ({ service }) => `Not now: ${service}`,
        notNowTooltip: 'Not now · still in Browse',
        back: 'All services',
        homeCatalogTitle: 'Connect an account',
        homeCatalogPurpose: 'Your agents use it on every machine, and Home shows what’s left.',
        homeNextSubtitle: ({ agents }) => `${agents} can use it instead of each machine’s own login.`,
        firstRunMore: 'API keys, code hosts and tools',
        settleAddToPoolWhy: ({ pool, agent, active }) => `Add it to ${pool}, so ${agent} moves to it when ${active} runs out?`,
        settleAddToPoolShort: ({ pool }) => `Add it to ${pool}?`,
        settleAddToPool: ({ pool }) => `Add to ${pool}`,
        deviceEnterAt: ({ where }) => `Enter this code at ${where}`,
        deviceEnterIn: ({ service }) => `Enter this code in ${service}`,
        deviceCheckNow: 'Check now',
        keyNew: 'New key',
        keySaved: 'Saved key',
        keyUse: ({ name }) => `Use ${name}`,
        keyOwnerApprovesFirst: ({ owner }) => `${owner} approves first`,
        keyHowToAdd: 'How to add the key',
        keyInUseHere: 'In use here',
        keyUsedElsewhereForThis: 'Used elsewhere for this',
        keySearch: 'Search keys',
        signInOn: 'Sign in on',
        importFrom: 'Import from',
        savedConnected: 'Connected',
        savedSignInAgain: 'Sign in again to use it',
        savedReconnect: ({ name }) => `Reconnect ${name}`,
        accountNew: 'Add account',
        accountSaved: 'Your accounts',
        accountField: 'Account',
        savedTeam: 'Team',
        savedUsedBy: ({ count }) => count === 1 ? 'Used by 1 agent' : `Used by ${count} agents`,
        nativeSignIn: ({ tool }) => `${tool} sign-in on this machine`,
        nativeSignInHint: 'Used when no account is chosen',
        keyTitle: 'Add a key',
        sheetUnavailable: 'This sign-in belongs to another account, so it can’t be changed here.',
        sheetPurposeUnavailable: 'This plugin’s account purpose is unavailable. Reopen the source after the plugin loads.',
        sheetSelectionRequired: 'Choose this account from the machine setup that requested it.',
        sheetProfileUnavailable: 'The loaded credentials belong to a different account. Reopen Credentials in the current account.',
        accountNeededFirst: ({ account }) => `This needs a ${account}, and none is connected yet. Connect one, then open this again.`,
        connectAccount: ({ account }) => `Connect ${account}`,
    } } satisfies Pick<Readonly<Record<string, ConnectedServicesSetupTranslation>>, "en">;
