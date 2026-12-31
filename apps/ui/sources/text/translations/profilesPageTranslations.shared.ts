

export function translated(value: typeof english): typeof english {
    return value;
}



export const english = {
    profilesPage: {
        namePlaceholder: 'Name this preset',
        createPreset: 'Create preset',
        descriptionPlaceholder: 'What is it for?',
        usesDefaults: 'Uses your defaults',
        roleOrCrew: "Role or Crew",
        toolsTitle: "MCP servers and skills",
        startsAsSection: 'Starts as',
        startsAsDescription: 'A Role for one agent, or a Crew that works together.',
        agentSection: 'Agent and model',
        agentDescription: 'What sessions from this preset run on.',
        rulesSection: 'Rules',
        permissionLimit: ({ organization, mode }: { organization: string; mode: string }) => `${organization} allows up to ${mode}. You can choose less.`,
        toolsSection: 'Tools',
        toolsDescription: 'What sessions from this preset can use, on top of your rules.',
        accountsSection: 'Accounts',
        accountsDescription: 'Whose sign-in the agent uses.',
        placeSection: 'Place',
        viewSection: 'View',
        perAgentSection: "By agent",
        perAgentDescription: "What applies when a session from this preset runs on that agent.",
        fromPreset: ({ name }: { name: string }) => `From ${name}`,
        fromInNewSession: ({ name }: { name: string }) => `From ${name} in New session`,
        folderChangedInNewSession: 'Changed in New session',
        lastUsed: 'Last used',
        startSession: 'Start session',
        searchPlaceholder: "Search presets",
        emptyTitle: "No presets yet",
        newProfileTitle: "New preset",
        notFoundTitle: 'This preset no longer exists',
        notFoundDescription: 'It may have been deleted on another device.',
        backToProfiles: "Back to presets",
        readFailedTitle: "Couldn't load this preset",
        readFailedDescription: "Nothing was changed. Try again, or check that your Home is online.",
        listReadFailedTitle: "Couldn't load your presets",
        discardDraft: 'Discard',
        detailDescription: 'Used when a new session starts with this preset.',
        builtInDetailDescription: 'A ready-made preset. Saving your changes creates your own copy.',
        builtInCodeDescription: 'The plain start for work on code. Duplicate it to make it yours.',
        builtInWorkDescription: 'For work without a code project. Starts without a folder and keeps tool calls out of sight.',
        enabledHint: 'Offered when you pick a preset for a new session.',
        showInPickers: 'Show in preset pickers',
        hideFromPickers: 'Hide from preset pickers',
        pickerSection: 'Preset picker',
        pickerSectionDescription: 'Where this choice appears when you start a session.',
        showFirst: 'Show first',
        showFirstDescription: 'Lists the machine environment among your favorites.',
        environmentDescription: 'Environment variables set when a session starts with this preset. Values can refer to the machine\'s own variables.',
        descriptionTitle: 'Description',
        descriptionHint: 'Optional. Shown when you pick this preset.',
        modelRequiresAgent: 'Choose a preferred agent first to choose its model.',
        anyAgent: 'Any agent',
        variableCount: ({ count }: { count: number }) => (count === 1 ? `${count} variable` : `${count} variables`),
        saveNoChanges: 'No changes to save.',
        offlineReadOnly: 'Presets are read-only until you reconnect.',
        saveConflictTitle: 'This preset was changed somewhere else',
        saveConflictDescription: 'What you typed is still here. Keep it on top of the new version, or discard it.',
        saveNeedsName: 'Give the preset a name to save it.',
        editedFrom: ({ name }: { name: string }) => `Edited from ${name}`,
        saveAsPreset: 'Save as preset',
    },
};


export const profilesPageTranslationsEnglish = { en: english };
