type ReducedMotionPreferenceModule = typeof import('@/hooks/ui/useReducedMotionPreference');

/**
 * The host's reduce-motion preference, answered by `read`. Every export answers from it, so a component
 * that moves from the hook to the plain read (or back) keeps the preference its test chose. The module
 * type makes a new export a type error here instead of a missing export in each test.
 */
export function createReducedMotionPreferenceModuleMock(read: () => boolean): ReducedMotionPreferenceModule {
    let override: boolean | null = null;
    const current = () => override ?? read();
    return {
        useReducedMotionPreference: current,
        readReducedMotionPreference: current,
        setReducedMotionPreferenceOverride: (value) => { override = value; },
    };
}
