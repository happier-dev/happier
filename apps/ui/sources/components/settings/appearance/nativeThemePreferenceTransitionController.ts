export interface NativeThemePreferenceTransitionControllerDependencies {
    captureSurface: () => Promise<string | null>;
    showOverlay: (uri: string) => void;
    waitForFrame: () => Promise<void>;
    animateOverlay: () => Promise<void>;
    hideOverlay: () => void;
    recordBreadcrumb?: (breadcrumb: NativeThemePreferenceTransitionBreadcrumb) => void;
}

export type NativeThemePreferenceTransitionBreadcrumb = Readonly<{
    phase: 'mutation-before-overlay' | 'overlay-shown';
}>;

export function createNativeThemePreferenceTransitionController(
    dependencies: NativeThemePreferenceTransitionControllerDependencies,
) {
    return {
        async run(mutation: () => void | Promise<void>): Promise<void> {
            const uri = await dependencies.captureSurface();
            if (!uri) {
                await mutation();
                return;
            }

            dependencies.recordBreadcrumb?.({ phase: 'mutation-before-overlay' });
            await mutation();
            dependencies.recordBreadcrumb?.({ phase: 'overlay-shown' });
            dependencies.showOverlay(uri);
            try {
                await dependencies.waitForFrame();
                await dependencies.animateOverlay();
            } finally {
                dependencies.hideOverlay();
            }
        },
    };
}
