

export function translated(value: typeof english): typeof english {
    return value;
}



export const english = {
    settingsProfilesPage: {
        pageDescription: 'Launch settings a new session can start with: the agent, model, environment variables and where it runs.',
        favoritesDescription: 'Shown first when you pick a preset.',
        customDescription: 'Presets you made. Editing a built-in preset saves your own copy here.',
        builtInDescription: 'Come with Happier. Duplicate one to make it yours.',
    },
    settingsRemoteHostsPage: {
        pageDescription: 'SSH hosts this machine can set up as machines, use folders on, connect to, or run a Home on.',
        savedHostsSection: 'Saved hosts',
        savedHostsDescription: "Most recently used first. Open a host to use or change it.",
        hostPageDescription: "An SSH host this machine can set up as a machine, use folders on, connect to, or run a Home on.",
        newHostTitle: "New remote host",
        newHostDescription: "Name the host and say how to reach it over SSH.",
        useSection: "Use this host",
        useSectionDescription: "What this device can do with it.",
        useFoldersHere: "Use folders here without installing Happier",
        foldersNeedSavedCredential: "To use folders here, save a password or private key with this host.",
        maintenanceSection: "Happier on this host",
        maintenanceSectionDescription: "Install, update and run Happier's command line, background service and Home there.",
        discard: "Discard",
        accessTitle: "Keys and connections",
        accessRowSubtitle: "Trusted host keys and open tunnels",
        accessPageDescription: "Host keys this device trusts, and the tunnels and access routes open to your hosts.",
        hostNotFound: "This host is no longer saved.",
        unavailableDescription: 'Saved SSH hosts can be set up as machines or used to host a Home.',
        trustedHostKeysDescription: 'Keys this device accepted when connecting. Remove one to be asked again next time.',
        trustedHostKeysDesktopDescription: ({ setupAction }: { setupAction: string }) => `After removing a key, desktop Connect stops working for that host. Use “${setupAction}” on the saved host to verify its key again.`,
        trustedHostKeysEmpty: 'No trusted host keys yet. Keys appear here once you accept one while connecting.',
        sshTunnelsDescription: 'Tunnels open from this device to a saved host.',
    },
};


export const settingsProfilesRemoteHostsPageTranslationsEnglish = { en: english };
