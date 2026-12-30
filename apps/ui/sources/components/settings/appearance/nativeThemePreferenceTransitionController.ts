export type NativeThemePreferenceTransitionControllerDependencies<Surface> = {
    animateOverlay: () => Promise<void> | void;
    captureSurface: () => Promise<Surface | null> | Surface | null;
    hideOverlay: () => void;
    releaseSurface?: (surface: Surface) => void;
    showOverlay: (surface: Surface, direction?: 'sunrise' | 'night') => void;
    waitForFrame: () => Promise<void> | void;
    recordBreadcrumb?: (breadcrumb: NativeThemePreferenceTransitionBreadcrumb) => void;
};

export type NativeThemePreferenceTransitionBreadcrumb = Readonly<{
    phase: 'mutation-before-overlay' | 'overlay-shown';
}>;

export function createNativeThemePreferenceTransitionController<Surface>(
    dependencies: NativeThemePreferenceTransitionControllerDependencies<Surface>,
) {
    let active: (() => void) | null = null;
    return {
        cancel() { active?.(); },
        async run(mutation: () => void, direction?: 'sunrise' | 'night'): Promise<void> {
            active?.();
            let surface: Surface | null = null;
            let shown = false;
            const finish = () => {
                if (active !== finish) return;
                active = null;
                try {
                    if (shown) dependencies.hideOverlay();
                } finally {
                    if (surface !== null) dependencies.releaseSurface?.(surface);
                }
            };
            active = finish;
            try {
                try {
                    surface = await dependencies.captureSurface();
                } catch (error) {
                    if (active !== finish) return;
                    throw error;
                }
                if (active !== finish) {
                    if (surface !== null) dependencies.releaseSurface?.(surface);
                    return;
                }
                if (surface === null) {
                    mutation();
                    return;
                }
                dependencies.recordBreadcrumb?.({ phase: 'mutation-before-overlay' });
                mutation();
                if (active !== finish) return;
                dependencies.recordBreadcrumb?.({ phase: 'overlay-shown' });
                shown = true;
                dependencies.showOverlay(surface, direction);
                await dependencies.waitForFrame();
                if (active === finish) await dependencies.animateOverlay();
            } finally {
                finish();
            }
        },
    };
}
