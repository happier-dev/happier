

export type AddFlowsTranslation = Readonly<{
    addHome: string;
    addHomeSubtitle: string;
    addHomeDescription: string;
    newGroup: string;
    newGroupSubtitle: string;
    groupsTitle: string;
    homesInUse: string;
    thisDeviceTitle: string;
    thisDeviceSubtitle: string;
    thisDeviceDescription: string;
    newHomeDraft: string;
    homeMissingTitle: string;
    homeMissingDescription: string;
    homeManageTitle: string;
    homeAdministrationSubtitle: string;
    groupMissingTitle: string;
    groupMissingDescription: string;
    discard: string;
    sshSignInAgent: string;
    sshSignInKeyFile: string;
    sshSignInPassword: string;
    addMachineMenuSubtitle: string;
    addPresetMenuSubtitle: string;
    addPoolMenuSubtitle: string;
    addMachineDescription: string;
    machineJoinsHome: (params: Readonly<{ home: string; }>) => string;
    pathThisComputerTitle: string;
    pathThisComputerTask: string;
    pathThisComputerCommand: string;
    pathSshTitle: string;
    pathSshChip: string;
    pathSshSubtitle: string;
    pathAnotherTitle: string;
    pathAnotherSubtitle: string;
    pathAnotherLead: string;
    machinePoolPrompt: string;
    thisComputerCommandLead: (params: Readonly<{ home: string; }>) => string;
    thisComputerTaskLead: (params: Readonly<{ machine: string; home: string; }>) => string;
    setUpThisComputer: string;
    desktopAppHint: string;
    desktopAppLink: string;
    thisComputerRunningLead: (params: Readonly<{ machine: string; }>) => string;
    onAnotherHomeTitle: (params: Readonly<{ machine: string; }>) => string;
    onAnotherHomeBody: (params: Readonly<{ home: string; }>) => string;
    moveToHome: (params: Readonly<{ home: string; }>) => string;
    keepOnOtherHome: string;
    sshLeadTask: (params: Readonly<{ home: string; }>) => string;
    sshLeadCommand: (params: Readonly<{ home: string; }>) => string;
    setUpHost: (params: Readonly<{ host: string; }>) => string;
    sshSavedNote: string;
    sshRunningTitle: (params: Readonly<{ host: string; }>) => string;
    sshRunningLead: string;
    sshRunningLeadPhone: string;
    sshKeepOpen: (params: Readonly<{ host: string; }>) => string;
    hostKeyTitle: string;
    hostKeyBody: (params: Readonly<{ host: string; }>) => string;
    hostKeyFingerprint: (params: Readonly<{ type: string; }>) => string;
    hostKeyFingerprintPlain: string;
    hostKeyTrust: string;
    hostKeyChangedTitle: (params: Readonly<{ host: string; }>) => string;
    hostKeyChangedBody: string;
    anotherLead: (params: Readonly<{ home: string; }>) => string;
    certificateFilesNeeded: string;
    certificateFilesGuide: string;
    anotherTerminalAction: string;
    machineWatching: (params: Readonly<{ subject: string; home: string; }>) => string;
    subjectThisComputer: string;
    subjectAnotherComputer: string;
    machineNotSeeingTitle: (params: Readonly<{ subject: string; }>) => string;
    machineNotSeeingBody: (params: Readonly<{ home: string; }>) => string;
    machineHardenServer: string;
    machineArrived: (params: Readonly<{ machine: string; }>) => string;
    machineConnectedJustNow: string;
    machineStartSession: (params: Readonly<{ machine: string; }>) => string;
    machineAddAnother: string;
    machineUse: (params: Readonly<{ machine: string; }>) => string;
    machineOpen: (params: Readonly<{ machine: string; }>) => string;
    machineFoundServices: (params: Readonly<{ count: number; }>) => string;
    cancelSetup: string;
    detectedOs: string;
    sshSuggestionsTitle: string;
    connectingToHome: (params: Readonly<{ address: string; }>) => string;
    pathThisComputerConnected: string;
    sshConnectFromTitle: string;
    sshConnectFromSubtitle: string;
    sshConnectFromThisDevice: string;
    sshRunsAsTitle: string;
    sshRunsAsSubtitle: string;
    sshRunsAsSubtitleUser: (params: Readonly<{ user: string; }>) => string;
    sshSeparateUsersTitle: string;
    sshSeparateUsersSubtitle: string;
    sshSeparateUsersOff: string;
    sshConnectAndInstall: string;
    sshRunItYourself: string;
    sshRunItYourselfLead: (params: Readonly<{ home: string; }>) => string;
    sshNeedsAddress: string;
    homeNeedsHttpsTitle: string;
    useAnotherMachine: string;
    commandHomeReading: string;
    commandHomeUnreadable: string;
    commandCliUndeclared: string;
    commandPayloadNotShared: string;
    commandPayloadNotSharedOverSsh: string;
    commandPayloadNotForSystem: string;
    sshOnServerTitle: string;
    whereHomeTitle: string;
    whereHomeSubtitle: string;
    homeOnThisComputer: string;
    homeOverSsh: string;
    homeReady: (params: Readonly<{ home: string; }>) => string;
    homeSshNote: string;
    linkOrAddressLabel: string;
    linkOrAddressPlaceholder: string;
    homeOnThisComputerSubtitle: string;
    homeOverSshSubtitle: string;
    homeThisComputerNote: string;
    homeSignInTitle: (params: Readonly<{ home: string; }>) => string;
    homeSignInSubtitle: string;
    signInLastUsed: string;
    signInKeyTitle: string;
    signInKeySubtitle: string;
    signInKeySubmit: string;
    signInKeyNote: string;
    signInEmailTitle: string;
    signInEmailSubtitle: string;
    signInEmailSubmit: string;
    signInProviderSubtitle: (params: Readonly<{ provider: string; }>) => string;
    signInProviderSubmit: (params: Readonly<{ provider: string; }>) => string;
    signInCertificateTitle: string;
    signInCertificateSubmit: string;
    signInNewAccountTitle: string;
    signInNewAccountSubtitle: string;
    signInNewAccountSubmit: string;
    signInNewAccountNote: string;
    signInHomeUnchangedNote: string;
    resultSignedInWith: string;
    homeReadyUnnamed: string;
    homeConnectedUnnamed: string;
    /** A page that needs a machine, while the cloud machine made for it is on its way. */
    cloudMachineBeingSetUp: (params: Readonly<{ machine: string; }>) => string;
    whichMachineTitle: string;
    whichMachineSubtitle: (params: Readonly<{ home: string; }>) => string;
    whichMachineSubtitleSession: (params: Readonly<{ home: string; }>) => string;
    thisMachineConnected: (params: Readonly<{ machine: string; }>) => string;
    osUnix: string;
    osAny: string;
    free: string;
    connectHost: (params: Readonly<{ host: string; }>) => string;
    connectAnotherTitle: string;
    connectThisMachineTitle: string;
    commandLabel: string;
    commandInstallsFromHome: string;
    detectedOsNamed: (params: Readonly<{ os: string; }>) => string;
    useHomeLinkInstead: string;
    useCommandInstead: string;
    backReturnsTo: (params: Readonly<{ step: string; }>) => string;
    messageStaysInComposer: string;
    sshHostLabel: string;
    sshUserLabel: string;
    sshSignInWithLabel: string;
}>;


export const addFlowsTranslationsEnglish = { en: {
        addHome: 'Add a Home',
        addHomeSubtitle: 'Sign in, connect by address or have one hosted',
        addHomeDescription: 'Connect a Home you already use, or have one hosted for you.',
        newGroup: 'New Home set',
        newGroupSubtitle: 'See several Homes’ sessions together',
        groupsTitle: 'Home sets',
        homesInUse: 'In use here',
        thisDeviceTitle: 'This device',
        thisDeviceSubtitle: 'How it reaches its Homes',
        thisDeviceDescription: 'How this device reaches its Homes: devices waiting to join, the connection it uses and the Home it runs.',
        newHomeDraft: 'New Home',
        homeMissingTitle: 'This Home isn’t on this device',
        homeMissingDescription: 'It was removed, or it was saved on another device.',
        homeManageTitle: 'Manage',
        homeAdministrationSubtitle: 'People, sign-in, reach and data for this Home',
        groupMissingTitle: 'This group no longer exists',
        groupMissingDescription: 'It was removed. Your Homes are unchanged.',
        discard: 'Discard',
        sshSignInAgent: 'Your SSH agent on this machine',
        sshSignInKeyFile: 'A private key file on this machine',
        sshSignInPassword: 'Used once to connect; never saved',
        addMachineMenuSubtitle: 'A local or remote machine',
        addPresetMenuSubtitle: 'Reusable choices for new machines',
        addPoolMenuSubtitle: 'A preferred machine with fallbacks',
        addMachineDescription: 'Add a machine so agents can run your sessions on it.',
        machineJoinsHome: ({ home }) => `Joins ${home}`,
        pathThisComputerTitle: 'This machine',
        pathThisComputerTask: 'Set it up in one step',
        pathThisComputerCommand: 'One command in your terminal',
        pathSshTitle: 'A machine over SSH',
        pathSshChip: 'Over SSH',
        pathSshSubtitle: 'A dev box, VM or cloud machine',
        pathAnotherTitle: 'Another machine',
        pathAnotherSubtitle: 'Open a Home link on that machine, or run one command',
        pathAnotherLead: 'Run agents on another computer.',
        machinePoolPrompt: 'Want sessions to fall back between machines?',
        thisComputerCommandLead: ({ home }) => `Run this in a terminal on this machine. It installs Happier and asks to join ${home}. Approve that in Happier, and the machine shows up here.`,
        thisComputerTaskLead: ({ machine, home }) => `${machine} runs agents for ${home}. Happier installs a small background service that starts with the machine.`,
        setUpThisComputer: 'Set up this machine',
        desktopAppHint: 'Would rather click than type?',
        desktopAppLink: 'Get the desktop app — it sets this machine up by itself.',
        thisComputerRunningLead: ({ machine }) => `Setting up ${machine}. You can keep using Happier.`,
        onAnotherHomeTitle: ({ machine }) => `${machine} is connected to another Home`,
        onAnotherHomeBody: ({ home }) => `Its Happier service runs sessions for another Home. Moving it to ${home} keeps its settings; sessions already there stay there.`,
        moveToHome: ({ home }) => `Move it to ${home}`,
        keepOnOtherHome: 'Keep it where it is',
        sshLeadTask: ({ home }) => `A dev box, VM or cloud machine you can already reach with SSH. This machine connects to it, installs Happier and joins ${home}.`,
        sshLeadCommand: ({ home }) => `Run this on a machine that can reach it over SSH. It joins ${home}.`,
        setUpHost: ({ host }) => `Set up ${host}`,
        sshSavedNote: 'The host is saved to Remote hosts; passwords never are.',
        sshRunningTitle: ({ host }) => `Setting up ${host}`,
        sshRunningLead: 'Running over SSH from this machine. You can leave; the Machines list shows its progress and tells you when it’s done.',
        sshRunningLeadPhone: 'Running over SSH from this phone.',
        sshKeepOpen: ({ host }) => `Keep Happier open until ${host} joins.`,
        hostKeyTitle: 'Is this your server?',
        hostKeyBody: ({ host }) => `You haven’t connected to ${host} from here before. Compare this fingerprint with the one your server’s provider shows.`,
        hostKeyFingerprint: ({ type }) => `${type} fingerprint`,
        hostKeyFingerprintPlain: 'Fingerprint',
        hostKeyTrust: 'Trust and continue',
        hostKeyChangedTitle: ({ host }) => `${host} has a different host key`,
        hostKeyChangedBody: 'If you didn’t rebuild this server, someone may be intercepting the connection. Compare the new fingerprint with your provider before trusting it.',
        anotherLead: ({ home }) => `Run this in a terminal on that machine. It installs Happier and asks to join ${home}. Approve that in Happier, and the machine shows up here.`,
        certificateFilesNeeded: 'If this Home asks for a certificate, the new computer needs certificate files:',
        certificateFilesGuide: 'Read the guide',
        anotherTerminalAction: 'Use a terminal command instead',
        machineWatching: ({ subject, home }) => `Watching for ${subject} on ${home}…`,
        subjectThisComputer: 'this machine',
        subjectAnotherComputer: 'the machine',
        machineNotSeeingTitle: ({ subject }) => `Not seeing ${subject} yet?`,
        machineNotSeeingBody: ({ home }) => `Happier is still watching. Usually setup stopped with an error, the machine can’t reach ${home}, or it was set up for another Home.`,
        machineHardenServer: 'Harden this server',
        machineArrived: ({ machine }) => `${machine} is connected`,
        machineConnectedJustNow: 'connected just now',
        machineStartSession: ({ machine }) => `Start a session on ${machine}`,
        machineAddAnother: 'Add another',
        machineUse: ({ machine }) => `Use ${machine}`,
        machineOpen: ({ machine }) => `Open ${machine}`,
        machineFoundServices: ({ count }) => count === 0 ? 'Found no services. Nothing was restarted or changed.' : count === 1 ? 'Found 1 service. Nothing was restarted or changed.' : `Found ${count} services. Nothing was restarted or changed.`,
        cancelSetup: 'Cancel',
        detectedOs: 'Detected',
        sshSuggestionsTitle: 'From your SSH config and saved hosts',
        connectingToHome: ({ address }) => `Connecting to ${address}…`,
        pathThisComputerConnected: 'Connected · see its agents',
        sshConnectFromTitle: 'Connect from',
        sshConnectFromSubtitle: 'The SSH connection runs from here',
        sshConnectFromThisDevice: 'This device',
        sshRunsAsTitle: 'Runs as',
        sshRunsAsSubtitle: 'Happier and its agents run as the user you sign in as',
        sshRunsAsSubtitleUser: ({ user }) => `Happier and its agents run as ${user} on the server`,
        sshSeparateUsersTitle: 'Separate users',
        sshSeparateUsersSubtitle: 'Turn them on later in the machine’s Security tab',
        sshSeparateUsersOff: 'Off',
        sshConnectAndInstall: 'Connect and install',
        sshRunItYourself: 'Run it yourself',
        sshRunItYourselfLead: ({ home }) => `Run this in a terminal on a machine that can reach the server. It installs Happier and joins ${home}.`,
        sshNeedsAddress: 'Enter the server’s address to connect.',
        homeNeedsHttpsTitle: 'New machines install Happier from this Home, so it needs an HTTPS address they can reach.',
        useAnotherMachine: 'Use Another machine',
        commandHomeReading: 'Reading how this Home installs Happier…',
        commandHomeUnreadable: 'Couldn’t reach this Home to read how it installs Happier. The command appears here once it answers.',
        commandCliUndeclared: 'This Home doesn’t say which Happier version its machines install, so there’s no command to copy yet.',
        commandPayloadNotShared: 'This Home can’t give other machines an install command yet. Join with a Home link instead, or add the machine over SSH from one that’s already connected.',
        commandPayloadNotSharedOverSsh: 'This Home can’t give other machines an install command yet. Join with a Home link instead.',
        commandPayloadNotForSystem: 'This Home has no install command for this system yet. Choose another system, or join with a Home link instead.',
        sshOnServerTitle: 'On the server',
        whereHomeTitle: 'Where should this Home live?',
        whereHomeSubtitle: 'A Home keeps your account, sessions and settings. You can switch between them.',
        homeOnThisComputer: 'On this computer',
        homeOverSsh: 'On a machine over SSH',
        homeReady: ({ home }) => `${home} is ready`,
        homeSshNote: 'Nothing is installed until it connects',
        linkOrAddressLabel: 'Link or address',
        linkOrAddressPlaceholder: 'Paste a pairing link or https://home.example.com',
        homeOnThisComputerSubtitle: 'Your data stays on this computer and isn’t end‑to‑end encrypted',
        homeOverSshSubtitle: 'A dev box or VPS you control, set up over SSH',
        homeThisComputerNote: 'Nothing leaves this computer',
        homeSignInTitle: ({ home }) => `How will you sign in to ${home}?`,
        homeSignInSubtitle: 'Use an account you already have there, or make a new one.',
        signInLastUsed: 'Last used',
        signInKeyTitle: 'Recovery key',
        signInKeySubtitle: 'Paste the key you saved when you made your account',
        signInKeySubmit: 'Sign in with key',
        signInKeyNote: 'Your key stays on this device',
        signInEmailTitle: 'Email and password',
        signInEmailSubtitle: 'Sign in with the email you used before',
        signInEmailSubmit: 'Sign in with email',
        signInProviderSubtitle: ({ provider }) => `Sign in on ${provider}, then come back here`,
        signInProviderSubmit: ({ provider }) => `Continue with ${provider}`,
        signInCertificateTitle: 'Certificate',
        signInCertificateSubmit: 'Sign in with certificate',
        signInNewAccountTitle: 'New account',
        signInNewAccountSubtitle: 'Starts an empty account, with its key made on this device',
        signInNewAccountSubmit: 'Create account',
        signInNewAccountNote: 'Nothing is created yet',
        signInHomeUnchangedNote: 'Your current Home won’t change',
        resultSignedInWith: 'Signed in with',
        homeReadyUnnamed: 'Your Home is ready',
        homeConnectedUnnamed: 'It’s connected to this device.',
        cloudMachineBeingSetUp: ({ machine }) => `${machine} is being set up. This page continues by itself once it’s ready.`,
        whichMachineTitle: 'Which Machine should join?',
        whichMachineSubtitle: ({ home }) => `It joins ${home}.`,
        whichMachineSubtitleSession: ({ home }) => `It joins ${home}, then this Session runs on it.`,
        thisMachineConnected: ({ machine }) => `${machine} · Connected · see its agents`,
        osUnix: 'Linux or macOS',
        osAny: 'Linux, macOS or Windows',
        free: 'Free',
        connectHost: ({ host }) => `Connect ${host}`,
        connectAnotherTitle: 'Connect another machine',
        connectThisMachineTitle: 'Connect this machine',
        commandLabel: 'Command',
        commandInstallsFromHome: 'Installs the Happier version from this Home.',
        detectedOsNamed: ({ os }) => `Detected: ${os}`,
        useHomeLinkInstead: 'Use a Home link instead',
        useCommandInstead: 'Run one command instead',
        backReturnsTo: ({ step }) => `Back returns to “${step}”`,
        messageStaysInComposer: 'your message stays in the composer',
        sshHostLabel: 'Host',
        sshUserLabel: 'User',
        sshSignInWithLabel: 'Sign in with',
    } } satisfies Pick<Readonly<Record<string, AddFlowsTranslation>>, "en">;
