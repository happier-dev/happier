type SettingsPagePresentation = typeof import('./settingsPageDeclarations');

let loadedPresentation: SettingsPagePresentation | undefined;
const presentationListeners = new Set<() => void>();

export function readSettingsPagePresentation(): SettingsPagePresentation | undefined {
    return loadedPresentation;
}

export function subscribeSettingsPagePresentation(listener: () => void): () => void {
    presentationListeners.add(listener);
    return () => {
        presentationListeners.delete(listener);
    };
}

export async function loadSettingsPagePresentation(): Promise<SettingsPagePresentation> {
    if (loadedPresentation) return loadedPresentation;
    const loaded = await import('./settingsPageDeclarations');
    if (!loadedPresentation) {
        loadedPresentation = loaded;
        for (const listener of [...presentationListeners]) listener();
    }
    return loadedPresentation;
}
