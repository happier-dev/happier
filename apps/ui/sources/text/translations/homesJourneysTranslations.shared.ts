

export type Service = Readonly<{ service: string }>;



export type Home = Readonly<{ home: string }>;



export type HomesJourneysTranslation = Readonly<{
    phone: Readonly<{
        reconcileTitle: string;
        reconcileLead: string;
        showMySessions: string;
        scanComputerCode: string;
        serviceLead: string;
        serviceAsHomeLead: (params: Service) => string;
        factAlwaysOnDetail: string;
        factAgents: string;
        factAgentsDetail: string;
        fromDeviceHelp: string;
        scan: string;
    }>;
    /** The portable identity on the default service. */
    happierAccount: string;
    /** …and on any other sign-in service. */
    serviceAccount: (params: Service) => string;
    /** An unnamed service's account; the service fallback name already carries the possessive. */
    signInServiceAccount: string;

    // "Already use Happier?" at rest.
    alreadyUseTitle: string;
    alreadyUseDescription: string;
    signIn: string;
    /** Get set up's "Already use Happier?" action: what signing in there does (Capacity's "Sign in" is for agents). */
    findHomes: string;
    /** The service beside Sign in; pressing it changes the service. */
    withService: (params: Service) => string;
    changeServiceLabel: (params: Service) => string;
    connectToHome: string;
    hostedPrompt: string;
    useServiceAsAHome: (params: Service) => string;
    dismiss: string;

    // The three paths.
    pathServiceTitle: (params: Service) => string;
    pathServiceSubtitle: string;
    pathOtherServiceTitle: string;
    pathOtherServiceSubtitle: string;
    pathDirectTitle: string;
    pathDirectSubtitle: string;

    // (a) the configured service.
    serviceLead: string;
    defaultServiceFact: string;
    serviceMethodsHelp: (params: Service) => string;

    // (b) another service.
    otherServiceLead: string;
    serviceAddressLabel: string;
    serviceFound: string;
    useThisService: (params: Service) => string;
    useThisHome: string;
    addressIsNotAService: string;
    connectAsHome: string;
    backToService: (params: Service) => string;

    // (c) a Home directly.
    directLead: string;
    fromDeviceLabel: string;
    fromDeviceHelp: string;
    homeLinkLabel: string;
    homeLinkPlaceholder: string;
    useCamera: string;
    openLink: string;
    byAddressLabel: string;
    homeAddressPlaceholder: string;
    connect: string;
    byAddressHelp: string;
    notAHomeLink: string;
    homeUnreachable: string;

    // (d) the Home's own sign-in.
    anotherWay: string;
    homeReachable: string;
    connected: string;
    signInToHomeTitle: string;
    signInToHomeLead: string;

    // Reconcile after a sign-in finds Homes.
    reconcileTitle: string;
    reconcileLead: (params: Readonly<{ count: number }>) => string;
    reconcileFound: string;
    reconcileThisComputer: string;
    runSessionsIn: string;
    runSessionsInDescription: string;
    removeEmptyPersonalHome: string;
    removeEmptyPersonalHomeDescription: string;
    changeLater: string;
    keepBoth: string;
    useHome: (params: Home) => string;
    reconcileSetupTitle: string;
    reconcileSetupSubtitle: (params: Home) => string;
    reconcileSetupAction: string;

    // Using the configured service as the Home.
    serviceAsHomeTitle: (params: Service) => string;
    serviceAsHomeLead: (params: Service) => string;
    factAlwaysOn: string;
    factAlwaysOnDetail: string;
    factAgents: string;
    factAgentsDetail: string;
    storageE2ee: string;
    storageE2eeDetail: (params: Service) => string;
    storagePlain: (params: Service) => string;
    storagePlainDetail: string;
    storageE2eeByDefault: string;
    storagePlainByDefault: (params: Service) => string;
    storageChoiceDetail: string;
    removeEmptyOfferedDetail: string;
    signInOrCreate: (params: Readonly<{ account: string }>) => string;
    alreadyUseServiceAsHome: (params: Service) => string;

    // Add a Home.
    addHomeTitle: string;
    addHomeDescription: string;
    addSignIn: (params: Readonly<{ account: string }>) => string;
    addSignInSubtitle: string;
    addServiceAsHomeSubtitle: string;
    addLinkOrQr: string;
    addLinkOrQrSubtitle: string;
    addServerHome: string;
    addServerHomeSubtitle: string;
    addServerHomeCardSubtitle: string;
    haveHomeAddress: string;
    enterIt: string;

    // Where a Home lives.
    livesOnThisComputer: string;
    availableWhileAwake: string;
    /** The Personal Home while this computer is still starting it. */
    gettingReady: string;
    /** The phone welcome's quiet row for someone with no computer set up. */
    noComputerYet: string;
    aboutYourHome: string;

    // The laptop nudge.
    nudgeTitle: (params: Readonly<{ count: number }>) => string;
    nudgeBody: string;
    nudgeDismiss: string;
    moveHome: string;
    useService: (params: Service) => string;
    /** A client certificate on the Home address step: chosen on this device, carried by Connect. */
    certificate: Readonly<{
        use: string;
        unnamed: string;
        validUntil: (params: Readonly<{ date: string }>) => string;
        forAddress: (params: Readonly<{ address: string }>) => string;
        gatewayQuestion: string;
        gatewayQuestionBody: (params: Readonly<{ address: string }>) => string;
        gatewayElsewhere: (params: Readonly<{ address: string }>) => string;
        chooseOtherCertificate: string;
        about: (params: Readonly<{ host: string }>) => string;
        aboutIssuer: (params: Readonly<{ issuer: string; host: string }>) => string;
        options: string;
        replace: string;
        remove: string;
        importCertificate: string;
        chooseAnother: string;
        passwordTitle: string;
        passwordBody: string;
        passwordLabel: string;
        import: string;
        requiredTitle: string;
        requiredBody: string;
        rejectedTitle: string;
        rejectedBody: string;
        expiredTitle: string;
        expiredBody: string;
        /** The file just chosen, while the certificate already in use is still valid. */
        chosenExpiredTitle: string;
        chosenExpiredBody: string;
        unavailableTitle: string;
        unavailableBody: string;
        lockedTitle: string;
        lockedBody: string;
        revokedTitle: string;
        revokedBody: string;
        managedUnavailableBody: string;
        unsupportedTitle: string;
        unsupportedBody: string;
        unreadableTitle: string;
        unreadableBody: string;
        noKeyTitle: string;
        noKeyBody: string;
        /** Where the person picks key files on a computer. */
        noKeyFileBody: string;
        wrongPasswordTitle: string;
        wrongPasswordBody: string;
        proxyTitle: string;
        proxyBody: string;
        untrustedTitle: string;
        untrustedBody: string;
        untrustedIssuerBody: (params: Readonly<{ issuer: string }>) => string;
        installBody: string;
        rejectedInstallBody: string;
        /** The same facts said of an Account Service, which need not be a Home. */
        service: Readonly<{
            gatewayQuestionBody: (params: Readonly<{ address: string }>) => string;
            gatewayElsewhere: (params: Readonly<{ address: string }>) => string;
            offBody: string;
            encryptionRequiredBody: string;
            requiredTitle: string;
            requiredBody: string;
            rejectedBody: string;
            revokedBody: string;
            untrustedTitle: string;
            untrustedBody: string;
            untrustedIssuerBody: (params: Readonly<{ issuer: string }>) => string;
        }>;
        checking: string;
        expiredOn: (params: Readonly<{ date: string }>) => string;
        managed: string;
        removeTitle: string;
        removeBody: (params: Readonly<{ host: string }>) => string;
    }>;
}>;



export function ruTimes(count: number): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'раза';
    return 'раз';
}



export const en: HomesJourneysTranslation = {
    phone: {
        reconcileTitle: "Your Homes are here",
        reconcileLead: "This phone now follows your Homes together.",
        showMySessions: "Show my sessions",
        scanComputerCode: "Scan the code on your computer",
        serviceLead: "Your Homes are found after you sign in. This phone then follows them all.",
        serviceAsHomeLead: ({ service }) => `Your sessions live on ${service}, always reachable. Add a computer to run agents whenever you’re ready.`,
        factAlwaysOnDetail: "Reach your sessions any time.",
        factAgents: "Your computers run the agents",
        factAgentsDetail: "Add one later with a QR code.",
        fromDeviceHelp: "On it, open Settings → Add your phone, then scan its code with this phone’s camera or paste its pairing link. This phone joins the same Home, signed in as you.",
        scan: "Scan",
    },
    happierAccount: 'Happier account',
    serviceAccount: ({ service }) => `${service} account`,
    signInServiceAccount: 'sign-in service account',

    alreadyUseTitle: 'Already use Happier?',
    alreadyUseDescription: 'Find your Homes with your account, or connect straight to a Home you run. Nothing on this computer changes until you choose.',
    signIn: 'Sign in',
    findHomes: 'Find your Homes',
    withService: ({ service }) => `with ${service}`,
    changeServiceLabel: ({ service }) => `Sign-in service: ${service}. Change`,
    connectToHome: 'Connect to a Home…',
    hostedPrompt: 'Rather have it hosted?',
    useServiceAsAHome: ({ service }) => `Use ${service} as a Home`,
    dismiss: 'Dismiss',

    pathServiceTitle: ({ service }) => `Sign in with ${service}`,
    pathServiceSubtitle: 'Find the Homes linked to your account',
    pathOtherServiceTitle: 'Sign in with another service',
    pathOtherServiceSubtitle: 'Your own or your company’s sign-in',
    pathDirectTitle: 'Connect to a Home directly',
    pathDirectSubtitle: "A pairing link or the Home's address",

    serviceLead: 'Your Homes are found after you sign in and show up together. This computer’s Personal Home stays until you decide.',
    defaultServiceFact: 'the default sign-in service',
    serviceMethodsHelp: ({ service }) => `Only the methods ${service} offers are shown. New here? The same buttons create your account.`,

    otherServiceLead: 'If you or your team run your own sign-in service, enter its address. Happier checks what it offers before anything else.',
    serviceAddressLabel: 'Sign-in service address',
    serviceFound: 'Found',
    useThisService: ({ service }) => `Sign in with ${service}`,
    useThisHome: 'Sign in with this Home',
    addressIsNotAService: 'This address doesn’t offer account sign-in. If it’s a Home, connect to it directly instead.',
    connectAsHome: 'Connect to it as a Home',
    backToService: ({ service }) => `Back to ${service}`,

    directLead: 'For a Home you run yourself, with or without an account service. No Happier account needed.',
    fromDeviceLabel: "From a device you already use",
    fromDeviceHelp: "On it, open Settings → Add your phone, then scan its code with this computer’s camera or paste its pairing link. This device joins the same Home, signed in as you.",
    homeLinkLabel: "Pairing link",
    homeLinkPlaceholder: "Paste a pairing link",
    useCamera: 'Use camera',
    openLink: 'Open',
    byAddressLabel: "By the Home's address",
    homeAddressPlaceholder: 'https://home.example.com',
    connect: 'Connect',
    byAddressHelp: 'Happier checks the Home answers, then you sign in with that Home’s own methods.',
    notAHomeLink: "That isn’t a pairing link. Copy it again from the other device.",
    homeUnreachable: 'Happier couldn’t reach a Home at that address. Check the address and that the Home is running. In a browser, a company’s Home may only open at its own address.',

    anotherWay: 'Another way',
    homeReachable: 'Reachable',
    connected: 'Connected',
    signInToHomeTitle: 'Sign in to this Home',
    signInToHomeLead: 'These are the ways this Home offers.',

    reconcileTitle: 'Your Homes are connected',
    reconcileLead: ({ count }) => count === 1
        ? 'This computer now has two Homes. They show together under All Homes.'
        : `This computer now has ${count + 1} Homes. They show together under All Homes.`,
    reconcileFound: 'Found',
    reconcileThisComputer: 'This computer',
    runSessionsIn: 'Run this computer’s sessions in',
    runSessionsInDescription: 'New sessions started here are saved in this Home.',
    removeEmptyPersonalHome: 'Remove the empty Personal Home',
    removeEmptyPersonalHomeDescription: 'It was created when you installed Happier and holds nothing yet — no sessions, people, Teams or invitations.',
    changeLater: 'Change this later in Settings → Homes.',
    keepBoth: 'Keep both',
    useHome: ({ home }) => `Use ${home}`,
    reconcileSetupTitle: 'Choose where this computer’s sessions go',
    reconcileSetupSubtitle: ({ home }) => `You connected ${home}. Keep both Homes, or run this computer’s sessions there.`,
    reconcileSetupAction: 'Choose…',

    serviceAsHomeTitle: ({ service }) => `Use ${service} as your Home`,
    serviceAsHomeLead: ({ service }) => `Your sessions and settings live on ${service} instead of this computer.`,
    factAlwaysOn: 'Always on',
    factAlwaysOnDetail: 'Your phone reaches your sessions while this computer sleeps.',
    factAgents: 'This computer keeps running your agents',
    factAgentsDetail: 'Nothing changes about where code runs.',
    storageE2ee: 'End-to-end encrypted',
    storageE2eeDetail: ({ service }) => `${service} stores your sessions but can’t read them.`,
    storagePlain: ({ service }) => `Stored by ${service}`,
    storagePlainDetail: 'Not end-to-end encrypted: the service can read what it stores.',
    storageE2eeByDefault: 'End-to-end encrypted by default',
    storagePlainByDefault: ({ service }) => `Stored by ${service}, readable by default`,
    storageChoiceDetail: 'You choose when you create your account.',
    removeEmptyOfferedDetail: 'It holds nothing yet. Only offered because it’s empty.',
    signInOrCreate: ({ account }) => `Sign in or create your ${account}`,
    alreadyUseServiceAsHome: ({ service }) => `Already use ${service} as your Home? Signing in connects it directly.`,

    addHomeTitle: 'Add a Home',
    addHomeDescription: 'A Home keeps your sessions and settings. Connect one you already use, or start one somewhere new.',
    addSignIn: ({ account }) => `Sign in with your ${account}`,
    addSignInSubtitle: 'Find the Homes you already use and connect them.',
    addServiceAsHomeSubtitle: 'Hosted for you and always on.',
    addLinkOrQr: 'Connect with a link or QR code',
    addLinkOrQrSubtitle: 'No account needed. Get it from a device that’s already connected.',
    addServerHome: 'Set up a Home on a server',
    addServerHomeSubtitle: 'A dev box or VPS you control, set up over SSH.',
    addServerHomeCardSubtitle: 'Runs on a computer you control.',
    haveHomeAddress: 'Have a Home address?',
    enterIt: 'Enter it',

    livesOnThisComputer: 'Lives on this computer',
    availableWhileAwake: 'available while it’s awake',
    gettingReady: 'getting ready',
    noComputerYet: 'No computer yet?',
    aboutYourHome: 'About your Home',

    nudgeTitle: ({ count }) => `Home unreachable ${count} times this week — move Home?`,
    nudgeBody: 'If this Home runs on a computer that sleeps, moving it to an always-on host can help.',
    nudgeDismiss: 'Dismiss forever on this device',
    moveHome: 'Move Home…',
    useService: ({ service }) => `Use ${service}`,
    certificate: {
        use: 'Choose a certificate',
        unnamed: 'Client certificate',
        validUntil: ({ date }) => `Valid until ${date}`,
        forAddress: ({ address }) => `For ${address}`,
        gatewayQuestion: 'Use your certificate at this address?',
        gatewayQuestionBody: ({ address }) => `This Home accepts certificates at ${address}. Your saved address stays the same.`,
        gatewayElsewhere: ({ address }) => `This Home accepts certificates at ${address}, not at the address you use. Connect there to continue.`,
        chooseOtherCertificate: "Choose another certificate",
        about: ({ host }) => `Used only for ${host}. It stays on this device.`,
        aboutIssuer: ({ issuer, host }) => `Issued by ${issuer}. Used only for ${host}. It stays on this device.`,
        options: 'Certificate options',
        replace: 'Replace certificate',
        remove: 'Remove certificate',
        importCertificate: 'Import certificate',
        chooseAnother: 'Choose another file',
        passwordTitle: 'Certificate password',
        passwordBody: 'Enter the password that came with this certificate.',
        passwordLabel: 'Certificate password',
        import: 'Import',
        requiredTitle: 'This Home needs a certificate',
        requiredBody: 'Use the certificate provided for this Home. It stays on this device.',
        rejectedTitle: 'Your certificate wasn’t accepted',
        rejectedBody: 'Check it’s the one for this Home, or ask for a new one.',
        expiredTitle: 'Your certificate has expired',
        expiredBody: 'Ask for a new one, then replace it here.',
        chosenExpiredTitle: 'The certificate you chose has expired',
        chosenExpiredBody: 'Your current certificate stays in use.',
        unavailableTitle: 'The certificate couldn’t be used',
        unavailableBody: 'Choose it again to carry on.',
        lockedTitle: 'The client certificate is locked',
        lockedBody: 'Unlock this device or work profile. If the certificate is still locked, ask your IT administrator for help.',
        revokedTitle: 'Your organization withdrew the certificate',
        revokedBody: 'Ask your IT administrator to restore certificate access for this Home.',
        managedUnavailableBody: 'Ask your IT administrator to check the certificate assigned to this Home.',
        unsupportedTitle: 'This certificate can’t be used here',
        unsupportedBody: 'Ask for a certificate this device supports.',
        unreadableTitle: 'That file can’t be opened',
        unreadableBody: 'Choose the certificate file provided for this Home.',
        noKeyTitle: 'This file has no private key',
        noKeyBody: 'Ask for the file that includes its key.',
        noKeyFileBody: 'Ask for the file that includes its key. The key file can’t have a password.',
        wrongPasswordTitle: 'That password didn’t open it',
        wrongPasswordBody: 'Use the password that came with this file.',
        proxyTitle: 'A proxy is in the way',
        proxyBody: 'Happier couldn’t connect through this network’s proxy. Ask your IT administrator for help, or try another network you’re allowed to use.',
        untrustedTitle: 'This Home can’t be verified',
        untrustedBody: 'This device doesn’t trust the Home’s own certificate. Ask the person who runs it.',
        untrustedIssuerBody: ({ issuer }) => `This device doesn’t trust “${issuer}”, which issued the Home’s own certificate. Ask the person who runs it.`,
        installBody: 'Install the certificate provided for this Home on this device, then try again.',
        rejectedInstallBody: 'It may have expired. Ask for a new one, install it on this device, then try again.',
        service: {
            gatewayQuestionBody: ({ address }) => `This sign-in service accepts certificates at ${address}. Your saved address stays the same.`,
            gatewayElsewhere: ({ address }) => `This sign-in service accepts certificates at ${address}, not at the address you use. Connect there to continue.`,
            offBody: 'This sign-in service doesn’t accept certificates right now. Go back and sign in another way.',
            encryptionRequiredBody: 'This sign-in service requires end-to-end encryption.',
            requiredTitle: 'This sign-in service needs a certificate',
            requiredBody: 'Choose or install the certificate provided for this sign-in service, then try again. If you already did, ask the person who runs it.',
            rejectedBody: 'Check it’s the one for this sign-in service, or ask for a new one.',
            revokedBody: 'Ask your IT administrator to restore certificate access for this sign-in service.',
            untrustedTitle: 'This sign-in service can’t be verified',
            untrustedBody: 'This device doesn’t trust the sign-in service’s own certificate. Ask the person who runs it.',
            untrustedIssuerBody: ({ issuer }) => `This device doesn’t trust “${issuer}”, which issued the sign-in service’s own certificate. Ask the person who runs it.`,
        },
        checking: 'Checking it with the Home…',
        expiredOn: ({ date }) => `Expired ${date}`,
        managed: 'Managed by your organization',
        removeTitle: 'Remove this certificate?',
        removeBody: ({ host }) => `Happier stops using it for ${host}. To connect again, you’ll need to choose a certificate.`,
    },
};


export const homesJourneysTranslationsEnglish = { en } satisfies Pick<Readonly<Record<string, HomesJourneysTranslation>>, "en">;