

export function translated(value: typeof english): typeof english {
    return value;
}



export const english = {
    profilesPage: {
        searchPlaceholder: "Search session presets",
        emptyTitle: "No session presets yet",
        newProfileTitle: "New session preset",
        notFoundTitle: 'This preset no longer exists',
        notFoundDescription: 'It may have been deleted on another device.',
        backToProfiles: "Back to session presets",
        readFailedTitle: "Couldn't load this preset",
        readFailedDescription: "Nothing was changed. Try again, or check that your Home is online.",
        listReadFailedTitle: "Couldn't load your presets",
        discardDraft: 'Discard',
        detailDescription: 'Used when a new session starts with this preset.',
        builtInDetailDescription: 'A ready-made preset. Saving your changes creates your own copy.',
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
        saveNeedsName: 'Give the preset a name to save it.',
    },
};


export const profilesPageTranslationsEnglish = { en: english };
