/** Shared native boundary pieces used by focused Plugin UI tests. */
export const nativeReactNativeTestStandIn = {
    Platform: {
        OS: 'ios',
        select<T>(options: Readonly<{ ios?: T; native?: T; default?: T }>) {
            return options.ios ?? options.native ?? options.default;
        },
    },
    StyleSheet: {
        hairlineWidth: 0.5,
        create<T extends Record<string, unknown>>(styles: T): T {
            return styles;
        },
    },
} as const;
