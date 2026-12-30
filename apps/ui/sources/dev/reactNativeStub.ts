// Vitest/node stub for `react-native`.
// This avoids Vite trying to parse the real React Native entrypoint (Flow syntax).

import { Buffer } from 'node:buffer';
import * as React from 'react';
import type { AppStateStatus, StatusBarProps } from 'react-native';

// Match native ARGB normalization at the OS color boundary instead of passing
// authored strings through to consumers that receive packed colors on device.
export { processColor } from 'react-native-web';
export { codegenNativeCommands, codegenNativeComponent, NativeComponentRegistry } from './reactNativeInternalStub';

// Provide basic host components so tests that rely on `react-test-renderer` can render trees
// without having to mock `react-native` in every file.
export const View = 'View' as any;
export const Text = 'Text' as any;
export const Image = 'Image' as any;
export const ScrollView = 'ScrollView' as any;
export const KeyboardAvoidingView = 'KeyboardAvoidingView' as any;
export const FlatList = 'FlatList' as any;
export const SectionList = 'SectionList' as any;
type PressableProps = Record<string, unknown> & {
    children?: React.ReactNode | ((state: { pressed: boolean }) => React.ReactNode);
};

export const Pressable = React.forwardRef<unknown, PressableProps>(({ children, ...props }, ref) => (
    React.createElement(
        'Pressable',
        { ...props, ref },
        typeof children === 'function' ? children({ pressed: false }) : children,
    )
));
export const TouchableOpacity = 'TouchableOpacity' as any;
export const TouchableWithoutFeedback = 'TouchableWithoutFeedback' as any;
export const RefreshControl = 'RefreshControl' as any;
export const TextInput = 'TextInput' as any;
export const ActivityIndicator = 'ActivityIndicator' as any;
export const Switch = 'Switch' as any;
export const Touchable = {
    Mixin: {
        touchableHandleStartShouldSetResponder: () => true,
        touchableHandleResponderTerminationRequest: () => true,
        touchableHandleResponderGrant: () => {},
        touchableHandleResponderMove: () => {},
        touchableHandleResponderRelease: () => {},
        touchableHandleResponderTerminate: () => {},
        touchableGetInitialState: () => ({}),
    },
} as any;
export const PanResponder = { create: () => ({ panHandlers: {} }) } as any;
export const AccessibilityInfo = {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: () => {} }),
} as const;

export const Appearance = {
    getColorScheme: (): 'light' | 'dark' | null => 'light',
    addChangeListener: (_listener: (preferences: { colorScheme: 'light' | 'dark' | null }) => void) => ({ remove: () => {} }),
} as const;

export function useColorScheme() {
    return Appearance.getColorScheme();
}

// Like the installed RN-web StatusBar, this native OS surface paints no DOM.
export const StatusBar = Object.assign(function StatusBar(_props: StatusBarProps) { return null; }, {
    setBackgroundColor: (_color: string, _animated?: boolean) => {},
    setBarStyle: (_style: string, _animated?: boolean) => {},
    setHidden: (_hidden: boolean, _animation?: string) => {},
    setNetworkActivityIndicatorVisible: (_visible: boolean) => {},
    setTranslucent: (_translucent: boolean) => {},
});

export const Dimensions = {
    get: () => ({ width: 800, height: 600, scale: 2, fontScale: 1 }),
    addEventListener: (_event: 'change', _listener: () => void) => ({ remove: () => {} }),
} as const;

export const PixelRatio = {
    get: () => 2,
    getFontScale: () => 1,
    roundToNearestPixel: (value: number) => value,
} as const;

// The OS resolves these semantic names; host-renderer tests preserve its opaque color descriptor.
export const PlatformColor = (...names: string[]) => ({ semantic: names });

export const Platform = {
    OS: 'node',
    select: (x: any) => x?.default ?? x?.web ?? x?.native ?? x?.ios ?? x?.android,
} as const;
export const I18nManager = {
    isRTL: false,
    getConstants: () => ({ isRTL: false, doLeftAndRightSwapInRTL: true }),
} as const;
export const UIManager = {
    // No native view is registered here; a test that needs one says so itself.
    hasViewManagerConfig: (_name: string): boolean => false,
    getViewManagerConfig: (_name: string) => null,
} as const;
export const AppState = {
    currentState: 'active',
    addEventListener: (_eventName: string, _listener: (state: AppStateStatus) => void) => ({ remove: () => {} }),
} as const;
export const InteractionManager = {
    runAfterInteractions: (fn: () => void) => {
        fn();
        return { cancel: () => {} };
    },
} as const;
export const Keyboard = {
    addListener: () => ({ remove: () => {} }),
    dismiss: () => {},
} as const;
export const BackHandler = {
    addEventListener: (_eventName: 'hardwareBackPress', _handler: () => boolean) => ({ remove: () => {} }),
} as const;
export const Linking = {
    canOpenURL: async () => true,
    openURL: async () => {},
    getInitialURL: async (): Promise<string | null> => null,
    addEventListener: (_eventName: 'url', _listener: (event: { url: string }) => void) => ({ remove: () => {} }),
} as const;
function flattenStyle(style: any): any {
    if (style == null) return style;
    if (Array.isArray(style)) {
        return style.reduce((acc, entry) => ({ ...acc, ...(flattenStyle(entry) ?? {}) }), {});
    }
    if (typeof style === 'number') return {};
    if (typeof style === 'object') return style;
    return {};
}
// Match RN-web's callable external boundary; DOM integration tests use the real
// resolver, while host-renderer fixtures retain their uncompiled style values.
export const StyleSheet = Object.assign(
    (style: unknown) => ['', flattenStyle(style)] as const,
    { create: (styles: any) => styles, flatten: flattenStyle, hairlineWidth: 1 } as const,
);
// Many components spread this object into style definitions.
(StyleSheet as any).absoluteFill = {};
export const NativeModules = {} as const;
// The base64 package's JavaScript stays real; its two functions live in a native module.
const quickBase64Module = {
    base64FromArrayBuffer: (bytes: ArrayBuffer, urlSafe: boolean) => Buffer.from(bytes).toString(urlSafe ? 'base64url' : 'base64'),
    base64ToArrayBuffer: (value: string) => Uint8Array.from(Buffer.from(value, 'base64')).buffer,
};
const turboModule = (name: string) => name === 'QuickBase64' ? quickBase64Module : {};
export const TurboModuleRegistry = { get: turboModule, getEnforcing: turboModule } as const;
export const registerCallableModule = () => {};

class AnimatedValue {
    // Minimal stub for tests. Consumers generally call `interpolate` and pass the object through.
    private listeners = new Map<string, (state: { value: number }) => void>();
    private nextListenerId = 0;
    constructor(public _value: number) { }
    setValue(value: number) {
        this._value = value;
        for (const listener of this.listeners.values()) listener({ value });
    }
    addListener(listener: (state: { value: number }) => void) {
        const id = String(this.nextListenerId++);
        this.listeners.set(id, listener);
        return id;
    }
    removeListener(id: string) {
        this.listeners.delete(id);
    }
    removeAllListeners() {
        this.listeners.clear();
    }
    stopAnimation(callback?: (value: number) => void) {
        // Stub animations complete synchronously; RN reports their current value on stop.
        callback?.(this._value);
    }
    interpolate() {
        return this as any;
    }
    __getValue() {
        return this._value;
    }
}

export type { AnimatedValue };

export function useAnimatedValue(initialValue: number): AnimatedValue {
    return React.useRef(new AnimatedValue(initialValue)).current;
}

export const Animated = {
    Value: AnimatedValue as any,
    add: (left: number | Readonly<{ __getValue(): number }>, right: number | Readonly<{ __getValue(): number }>) => ({
        __getValue: () => (typeof left === 'number' ? left : left.__getValue())
            + (typeof right === 'number' ? right : right.__getValue()),
    }),
    subtract: (left: number | Readonly<{ __getValue(): number }>, right: number | Readonly<{ __getValue(): number }>) => ({
        __getValue: () => (typeof left === 'number' ? left : left.__getValue())
            - (typeof right === 'number' ? right : right.__getValue()),
    }),
    multiply: (left: number | Readonly<{ __getValue(): number }>, right: number | Readonly<{ __getValue(): number }>) => ({
        __getValue: () => (typeof left === 'number' ? left : left.__getValue())
            * (typeof right === 'number' ? right : right.__getValue()),
    }),
    event: (_argMapping: unknown, config?: { listener?: (...args: unknown[]) => void }) => (
        (...args: unknown[]) => config?.listener?.(...args)
    ),
    createAnimatedComponent: (component: any) => component,
    timing: (_value: any, _config: any) => ({
        start: (cb?: any) => {
            cb?.({ finished: true });
        },
        stop: () => {},
    }),
    spring: (_value: unknown, _config: unknown) => ({
        start: (callback?: (result: { finished: boolean }) => void) => {
            callback?.({ finished: true });
        },
        stop: () => {},
    }),
    sequence: (steps: Array<{ start?: (cb?: (result: { finished: boolean }) => void) => void; stop?: () => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const step of steps) {
                step?.start?.();
            }
            cb?.({ finished: true });
        },
        stop: () => {
            for (const step of steps) step?.stop?.();
        },
    }),
    parallel: (steps: Array<{ start?: (cb?: (result: { finished: boolean }) => void) => void; stop?: () => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const step of steps) {
                step?.start?.();
            }
            cb?.({ finished: true });
        },
        stop: () => {
            for (const step of steps) step?.stop?.();
        },
    }),
    stagger: (_delay: number, steps: Array<{ start?: (cb?: (result: { finished: boolean }) => void) => void; stop?: () => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const step of steps) step.start?.();
            cb?.({ finished: true });
        },
        stop: () => {
            for (const step of steps) step.stop?.();
        },
    }),
    loop: (animation: { start?: (cb?: (result: { finished: boolean }) => void) => void }) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            animation?.start?.();
            cb?.({ finished: true });
        },
        stop: () => {},
    }),
    View: 'Animated.View' as any,
} as const;

export const Alert = {
    alert: () => {},
} as const;

export const Easing = {
    linear: () => 0,
    bezier: () => () => 0,
    in: (fn: (value: number) => number) => fn,
    out: (fn: any) => fn,
    inOut: (fn: any) => fn,
    cubic: () => 0,
} as const;

export function useWindowDimensions() {
    return Dimensions.get();
}

export const findNodeHandle = () => null;
