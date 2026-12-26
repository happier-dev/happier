

export type MachineAgentsTranslation = Readonly<{
    signedInWith: (params: Readonly<{ label: string }>) => string;
    signedInAs: (params: Readonly<{ label: string }>) => string;
    signedInHere: string;
    updateTo: (params: Readonly<{ version: string }>) => string;
    needsSignIn: string;
    waitingForSignIn: string;
    notInstalled: string;
    downloadSize: (params: Readonly<{ size: string }>) => string;
    installYourself: string;
    unsupportedOs: string;
    unsupportedArch: string;
    unsupported: string;
    installing: string;
    progress: (params: Readonly<{ done: string; total: string }>) => string;
    checking: string;
    offlineSignedIn: string;
    offlineSignedOut: string;
    offlineNotInstalled: string;
    offlineUnknown: string;
    /** The last-known fact alone, where the machine's offline state is already said once ("Last seen signed in"). */
    lastSeenSignedIn: string;
    lastSeenSignedOut: string;
    lastSeenNotInstalled: string;
    unknown: string;
    signInUnknown: string;

    actionInstall: string;
    actionUpdate: string;
    actionSignIn: string;
    actionRetry: string;
    actionCancel: string;
    actionShowTerminal: string;
    actionGuide: string;
    actionRemove: string;
    setupSignInTitle: string;
    setupSignInOptional: string;
    setupChangeSignIn: string;
    chooseAccountOrKey: string;
    setupCliTitle: string;
    cliByHappier: string;

    installLeadManaged: (params: Readonly<{ agent: string; machine: string }>) => string;
    installLeadVendor: (params: Readonly<{ agent: string; machine: string }>) => string;
    installAlsoDownloads: (params: Readonly<{ what: string }>) => string;
    installThenSignIn: string;
    installAgent: (params: Readonly<{ agent: string }>) => string;
    stepDownload: (params: Readonly<{ what: string }>) => string;
    installMyself: string;
    manualLead: (params: Readonly<{ agent: string; machine: string }>) => string;
    checkAgain: string;
    closeNote: (params: Readonly<{ machine: string }>) => string;
    stepCheck: string;
    stepSignIn: string;
    failedKept: string;
    signInHow: (params: Readonly<{ agent: string }>) => string;
    useService: (params: Readonly<{ service: string }>) => string;
    recommended: string;
    serviceConnected: (params: Readonly<{ profile: string }>) => string;
    serviceNotConnected: string;
    connect: string;
    signInOn: (params: Readonly<{ machine: string }>) => string;
    signInOnDetail: (params: Readonly<{ agent: string }>) => string;
    noNativeLogin: (params: Readonly<{ agent: string }>) => string;
    openSignInTerminal: string;
    useDeviceCode: string;
    useDeviceCodeDetail: (params: Readonly<{ machine: string }>) => string;
    useThisAccount: string;
    waitingLead: (params: Readonly<{ agent: string; machine: string }>) => string;
    readyLine: (params: Readonly<{ agent: string; machine: string }>) => string;
    startSessionWith: (params: Readonly<{ agent: string }>) => string;
    setUpAnother: string;
    unsupportedLead: (params: Readonly<{ agent: string; machine: string }>) => string;
    setupTitle: (params: Readonly<{ agent: string }>) => string;
    signInTitle: (params: Readonly<{ agent: string }>) => string;
    readyTitle: (params: Readonly<{ agent: string }>) => string;
    notOnMachineYet: (params: Readonly<{ machine: string }>) => string;
    notOnThisMachineYet: string;
    onMachine: (params: Readonly<{ machine: string }>) => string;
    installingOn: (params: Readonly<{ machine: string }>) => string;
    cantRunOn: (params: Readonly<{ machine: string }>) => string;
    cantRunOnThisMachine: string;

    terminalTab: (params: Readonly<{ agent: string }>) => string;
    panelLead: string;
    deviceCodeLead: string;
    open: string;
    openSignInPage: string;
    waitingEllipsis: string;
    signedInAlready: string;
    closeTerminal: string;
    showTheTerminal: string;
    phoneLead: (params: Readonly<{ agent: string; machine: string }>) => string;
    panelSignedInAs: (params: Readonly<{ account: string }>) => string;
    panelChecked: string;
    signInUnavailable: string;
    signInChanged: string;
    signInCancelled: string;
    signInServiceUnsupported: string;

    sectionTitle: string;
    sectionDescription: string;
    addTitle: string;
    addMore: (params: Readonly<{ count: number }>) => string;
    showAll: string;
    showFewer: string;
    emptyInstalled: string;
    offlineNote: (params: Readonly<{ machine: string }>) => string;
    checkingAgents: string;

    firstTitle: string;
    firstLead: (params: Readonly<{ machine: string }>) => string;
    firstMore: (params: Readonly<{ count: number }>) => string;
    allAgents: string;
    setUp: string;
    choiceUsesService: (params: Readonly<{ service: string; profile: string }>) => string;
    choiceSignsInOn: string;
    dismissFirst: string;
    dismissTooltip: string;
    chooseAgent: string;

    blockNotInstalled: (params: Readonly<{ agent: string; machine: string }>) => string;
    blockNotInstalledShort: (params: Readonly<{ agent: string }>) => string;
    cannotRunInPlace: (params: Readonly<{ agent: string; place: string }>) => string;
    cannotRunInSandbox: (params: Readonly<{ agent: string }>) => string;
    cannotRunHere: string;
    blockSetUpToStart: string;
    blockSignedOut: (params: Readonly<{ agent: string; machine: string }>) => string;
    blockSignedOutShort: (params: Readonly<{ agent: string }>) => string;
    useConnectedAccount: (params: Readonly<{ account: string }>) => string;
    spawnCliMissing: (params: Readonly<{ agent: string; machine: string }>) => string;
    spawnCliNotReady: (params: Readonly<{ agent: string; machine: string }>) => string;
    spawnSignedOut: (params: Readonly<{ agent: string; machine: string }>) => string;
    requesterCredentialRequired: (params: Readonly<{ agent: string; machine: string }>) => string;
    sharedSignInRecovery: (params: Readonly<{ agent: string }>) => string;
    signInOrSwitchMachine: (params: Readonly<{ agent: string }>) => string;
    agentNotReady: string;
    setupOwner: (params: Readonly<{ owner: string }>) => string;
    setupMachineOwner: string;
    updatePendingNotice: (params: Readonly<{ agent: string }>) => string;
    updateFailedNotice: (params: Readonly<{ agent: string }>) => string;
    sessionStartedWithInstalledVersion: (params: Readonly<{ machine: string }>) => string;
    draftKept: string;
    alreadySetUp: (params: Readonly<{ machine: string; home: string }>) => string;
    startSession: string;
    openMachine: (params: Readonly<{ machine: string }>) => string;
}>;



export const en: MachineAgentsTranslation = {
    signedInWith: ({ label }) => `Signed in with ${label}`,
    signedInAs: ({ label }) => `Signed in as ${label}`,
    signedInHere: 'Signed in on this machine',
    updateTo: ({ version }) => `Update to ${version}`,
    needsSignIn: 'Needs sign-in',
    waitingForSignIn: 'Waiting for sign-in in the terminal…',
    notInstalled: 'Not installed',
    downloadSize: ({ size }) => `${size} download`,
    installYourself: 'Install it yourself',
    unsupportedOs: 'Doesn’t run on this system',
    unsupportedArch: 'No build for this processor',
    unsupported: 'Can’t run here',
    installing: 'Installing…',
    progress: ({ done, total }) => `${done} of ${total}`,
    checking: 'Checking…',
    offlineSignedIn: 'Last seen signed in · machine offline',
    offlineSignedOut: 'Last seen signed out · machine offline',
    offlineNotInstalled: 'Not installed when last seen · machine offline',
    offlineUnknown: 'Machine offline',
    lastSeenSignedIn: 'Last seen signed in',
    lastSeenSignedOut: 'Last seen signed out',
    lastSeenNotInstalled: 'Not installed when last seen',
    unknown: 'Couldn’t check this machine',
    signInUnknown: 'Installed',

    actionInstall: 'Install',
    actionUpdate: 'Update',
    actionSignIn: 'Sign in',
    actionRetry: 'Try again',
    actionCancel: 'Cancel',
    actionShowTerminal: 'Show terminal',
    actionGuide: 'Setup guide',
    actionRemove: 'Remove',
    setupSignInTitle: 'Sign-in',
    setupSignInOptional: 'Works without one. You can connect an account.',
    setupChangeSignIn: 'Change',
    chooseAccountOrKey: 'Choose account or key',
    setupCliTitle: 'Command line',
    cliByHappier: 'Installed by Happier',

    installLeadManaged: ({ agent, machine }) => `Happier installs ${agent} on ${machine} for Happier only. Your own terminal setup isn’t changed.`,
    installLeadVendor: ({ agent, machine }) => `Happier runs ${agent}’s own installer on ${machine}.`,
    installAlsoDownloads: ({ what }) => `It also downloads the ${what} that sessions run.`,
    installThenSignIn: 'Then you sign in, if it needs that.',
    installAgent: ({ agent }) => `Install ${agent}`,
    stepDownload: ({ what }) => `Download ${what}`,
    installMyself: 'I’ll install it myself',
    manualLead: ({ agent, machine }) => `Happier can’t install ${agent} for you. Install it on ${machine} with its setup guide, then check again.`,
    checkAgain: 'Check again',
    closeNote: ({ machine }) => `You can close this; it keeps going on ${machine}.`,
    stepCheck: 'Check that it runs',
    stepSignIn: 'Sign in',
    failedKept: 'Files created by the installer may remain on this machine.',
    signInHow: ({ agent }) => `How ${agent} signs in`,
    useService: ({ service }) => `Use your ${service}`,
    recommended: 'Recommended',
    serviceConnected: ({ profile }) => `${profile} · already connected · works on every machine`,
    serviceNotConnected: 'Connect it once; every machine can use it.',
    connect: 'Connect',
    signInOn: ({ machine }) => `Sign in on ${machine}`,
    signInOnDetail: ({ agent }) => `Runs ${agent}’s own sign-in in a terminal there. Only this machine uses it.`,
    noNativeLogin: ({ agent }) => `${agent} has no sign-in of its own: it uses an API key or a connected account. Connect one once and every machine can use it.`,
    openSignInTerminal: 'Open sign-in in terminal',
    useDeviceCode: 'Use device code',
    useDeviceCodeDetail: ({ machine }) => `Not at ${machine}? Use a device code: open a link on any device and enter the code.`,
    useThisAccount: 'Use this account',
    waitingLead: ({ agent, machine }) => `${agent}’s own sign-in is open in the terminal on ${machine}. This turns ready as soon as it reports you’re signed in.`,
    readyLine: ({ agent, machine }) => `${agent} is ready on ${machine}`,
    startSessionWith: ({ agent }) => `Start a session with ${agent}`,
    setUpAnother: 'Set up another agent',
    unsupportedLead: ({ agent, machine }) => `${agent} has no build for ${machine}, so it can’t run there.`,
    setupTitle: ({ agent }) => `Set up ${agent}`,
    signInTitle: ({ agent }) => `Sign in to ${agent}`,
    readyTitle: ({ agent }) => `${agent} is ready`,
    notOnMachineYet: ({ machine }) => `Not on ${machine} yet`,
    notOnThisMachineYet: 'Not on this machine yet',
    onMachine: ({ machine }) => `On ${machine}`,
    installingOn: ({ machine }) => `Installing on ${machine}`,
    cantRunOn: ({ machine }) => `Can’t run on ${machine}`,
    cantRunOnThisMachine: 'Can’t run on this machine',

    terminalTab: ({ agent }) => `Sign in · ${agent}`,
    panelLead: 'Finish in the browser that opened. On a different device? Open the link from there.',
    deviceCodeLead: 'Open the link on any device and enter the code.',
    open: 'Open',
    openSignInPage: 'Open the sign-in page',
    waitingEllipsis: 'Waiting for sign-in…',
    signedInAlready: 'Signed in already?',
    closeTerminal: 'Close terminal',
    showTheTerminal: 'Show the terminal',
    phoneLead: ({ agent, machine }) => `${agent} is asking you to sign in. Open the page here, finish, and ${machine} picks it up.`,
    panelSignedInAs: ({ account }) => `Signed in as ${account}.`,
    panelChecked: 'Happier checked it a moment ago.',
    signInUnavailable: "Sign-in could not be checked. Reconnect to this machine, then check again.",
    signInChanged: "This sign-in terminal changed. Close it and open sign-in again.",
    signInCancelled: "Sign-in was cancelled. You can open it again when ready.",
    signInServiceUnsupported: "This service cannot sign in to this agent. Choose another sign-in method.",

    sectionTitle: 'Agents',
    sectionDescription: 'What sessions here can run',
    addTitle: 'Add an agent',
    addMore: ({ count }) => (count === 1 ? '1 more runs here' : `${count} more run here`),
    showAll: 'Show all',
    showFewer: 'Show fewer',
    emptyInstalled: 'No coding agent on this machine yet. Pick one below; Happier installs it and signs you in.',
    offlineNote: ({ machine }) => `${machine} is offline. This is what it last reported.`,
    checkingAgents: 'Checking agents…',

    firstTitle: 'Set up your first agent',
    firstLead: ({ machine }) => `${machine} is connected, but has no coding agent yet. Pick one; Happier installs it and signs you in.`,
    firstMore: ({ count }) => `Or choose from ${count} more agents.`,
    allAgents: 'All agents',
    setUp: 'Set up',
    choiceUsesService: ({ service, profile }) => `Uses your ${service}. Connected: ${profile}.`,
    choiceSignsInOn: 'Signs in on the machine.',
    dismissFirst: 'Hide “Set up your first agent”',
    dismissTooltip: 'Hide · restore from Customize',
    chooseAgent: 'Choose an agent',

    blockNotInstalled: ({ agent, machine }) => `${agent} isn’t on ${machine} yet.`,
    blockNotInstalledShort: ({ agent }) => `${agent} isn’t set up.`,
    cannotRunInPlace: ({ agent, place }) => `${agent} can’t run in ${place}`,
    cannotRunInSandbox: ({ agent }) => `${agent} can’t run in a sandbox`,
    cannotRunHere: 'Can’t run here',
    blockSetUpToStart: 'Set it up to start.',
    blockSignedOut: ({ agent, machine }) => `${agent} needs sign-in on ${machine}.`,
    blockSignedOutShort: ({ agent }) => `${agent} needs sign-in.`,
    useConnectedAccount: ({ account }) => `Use ${account}`,
    spawnCliMissing: ({ agent, machine }) => `${agent} isn’t installed on ${machine}.`,
    spawnCliNotReady: ({ agent, machine }) => `${agent} needs setup on ${machine}.`,
    spawnSignedOut: ({ agent, machine }) => `${agent} is signed out on ${machine}.`,
    requesterCredentialRequired: ({ agent, machine }) => `To start ${agent} on ${machine}, choose your own credential or pick another Machine.`,
    sharedSignInRecovery: ({ agent }) => `Ask the Machine’s owner to sign in to ${agent}, or choose another Machine.`,
    signInOrSwitchMachine: ({ agent }) => `Sign in to ${agent} on this Machine, or choose another Machine.`,
    agentNotReady: "The Agent isn’t ready on this Machine. Open the Machine’s Agents page, sign in or set it up, then try again.",
    setupOwner: ({ owner }) => `Ask ${owner} to set it up.`,
    setupMachineOwner: 'Ask this Machine’s owner to set it up.',
    updatePendingNotice: ({ agent }) => `${agent} update is pending`,
    updateFailedNotice: ({ agent }) => `${agent} could not be updated`,
    sessionStartedWithInstalledVersion: ({ machine }) => `Your Session started on ${machine} with the installed version.`,
    draftKept: 'Your message is kept.',
    alreadySetUp: ({ machine, home }) => `${machine} is already connected to ${home}`,
    startSession: 'Start a session',
    openMachine: ({ machine }) => `Open ${machine}`,
};


export const machineAgentsTranslationsEnglish = { en } satisfies Pick<Readonly<Record<string, MachineAgentsTranslation>>, "en">;
