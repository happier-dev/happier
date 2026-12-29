

export type HomeAddTranslation = Readonly<{
    addressIsSignInService: string;
    mixedContent: string;
    /** A public address without HTTPS, which no device may connect to. */
    publicHttp: string;
    connectedToHome: (params: Readonly<{ home: string }>) => string;
    /** Under the canonical address on the result step, once this device kept the address it entered. */
    keptAddressNote: (params: Readonly<{ address: string }>) => string;
    /** Accessible name of the copyable address on the result step when this device connects through another one. */
    sharedAddressLabel: string;
    openHome: (params: Readonly<{ home: string }>) => string;
    showAllHomes: string;
    homeOpenFailedTitle: (params: Readonly<{ home: string }>) => string;
    showAllHomesFailedTitle: string;
    otherSignInService: string;
    otherSignInServiceSubtitle: string;
    signInServiceAddress: string;
}>;



export const en: HomeAddTranslation = {
    addressIsSignInService: 'This address is a sign-in service. Sign in through it to find your Homes.',
    mixedContent: 'This browser cannot connect to an HTTP Home from an HTTPS page. Open Happier over HTTP or use an HTTPS Home address.',
    publicHttp: 'This address needs HTTPS. Only an address on your own network can use http://.',
    connectedToHome: ({ home }) => `${home} is connected to this device.`,
    keptAddressNote: ({ address }) => `Other devices use this address. This device connects through ${address}.`,
    sharedAddressLabel: 'Address for other devices',
    openHome: ({ home }) => `Open ${home}`,
    showAllHomes: 'Show all Homes',
    homeOpenFailedTitle: ({ home }) => `Couldn't open ${home}`,
    showAllHomesFailedTitle: "Couldn't show all Homes",
    otherSignInService: 'Another sign-in service',
    otherSignInServiceSubtitle: 'A self-hosted or company service',
    signInServiceAddress: 'Service address',
};


export const homeAddTranslationsEnglish = { en } satisfies Pick<Record<string, HomeAddTranslation>, "en">;