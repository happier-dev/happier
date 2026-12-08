// Vitest/node stub for `react-native`.
// This avoids Vite trying to parse the real React Native entrypoint (Flow syntax).

// Provide basic host components so tests that rely on `react-test-renderer` can render trees
// without having to mock `react-native` in every file.
export const View = 'View' as any;
export const Text = 'Text' as any;
export const Image = 'Image' as any;
export const ScrollView = 'ScrollView' as any;
export const KeyboardAvoidingView = 'KeyboardAvoidingView' as any;
export const FlatList = 'FlatList' as any;
export const SectionList = 'SectionList' as any;
export const Pressable = 'Pressable' as any;
export const TouchableOpacity = 'TouchableOpacity' as any;
export const TouchableWithoutFeedback = 'TouchableWithoutFeedback' as any;
export const RefreshControl = 'RefreshControl' as any;
export const TextInput = 'TextInput' as any;
export const ActivityIndicator = 'ActivityIndicator' as any;
export const Switch = 'Switch' as any;
export const Modal = 'Modal' as any;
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

export const Dimensions = {
    get: () => ({ width: 800, height: 600, scale: 2, fontScale: 1 }),
} as const;

export const PixelRatio = {
    get: () => 2,
    getFontScale: () => 1,
    roundToNearestPixel: (value: number) => value,
} as const;

export const Platform = {
    OS: 'node',
    select: (x: any) => x?.default ?? x?.web ?? x?.native ?? x?.ios ?? x?.android,
} as const;
export const AppState = {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} }),
} as const;
export const InteractionManager = {
    runAfterInteractions: (fn: () => void) => {
        fn();
        return { cancel: () => {} };
    },
} as const;
export const Keyboard = {
    addListener: () => ({ remove: () => {} }),
} as const;
export const Linking = {
    canOpenURL: async () => true,
    openURL: async () => {},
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
export const StyleSheet = { create: (styles: any) => styles, flatten: flattenStyle, hairlineWidth: 1 } as const;
// Many components spread this object into style definitions.
(StyleSheet as any).absoluteFillObject = {};
export const TurboModuleRegistry = {
    get: (_name: string) => ({}),
    getEnforcing: (_name: string) => ({}),
} as const;
export const registerCallableModule = () => {};

class AnimatedValue {
    // Minimal stub for tests. Consumers generally call `interpolate` and pass the object through.
    constructor(public _value: number) { }
    setValue(value: number) {
        this._value = value;
    }
    interpolate(config?: AnimatedInterpolationConfig): any {
        return new AnimatedInterpolation(this, config);
    }
    __getValue() {
        return this._value;
    }
}

type AnimatedInterpolationConfig = Readonly<{ inputRange: readonly number[]; outputRange: readonly (number | string)[] }>;

/** Reads its parent's value, and keeps what it maps so a test can see what drives a style. */
class AnimatedInterpolation extends AnimatedValue {
    constructor(readonly parent: AnimatedValue, readonly config: AnimatedInterpolationConfig | undefined) {
        super(parent._value);
    }
    override __getValue() {
        return this.parent.__getValue();
    }
}

type AnimatedOperand = AnimatedValue | number;
const readAnimatedOperand = (operand: AnimatedOperand) => (typeof operand === 'number' ? operand : operand.__getValue());

/** `Animated.add` / `subtract` / `multiply`: a node that reads its operands' current values. */
class AnimatedOperation extends AnimatedValue {
    constructor(readonly operands: readonly [AnimatedOperand, AnimatedOperand], readonly combine: (a: number, b: number) => number) {
        super(0);
    }
    override __getValue() {
        return this.combine(readAnimatedOperand(this.operands[0]), readAnimatedOperand(this.operands[1]));
    }
}

/**
 * A native-driven loop as the stub sees it. Tests never tick frames, so what they CAN observe is
 * which loops a component left running: started loops land here and stopped ones leave.
 */
export type AnimatedLoopMock = Readonly<{ animation: unknown }>;

export const animatedLoops = new Set<AnimatedLoopMock>();

type AnimationStub = { start: (cb?: (result: { finished: boolean }) => void) => void; stop: () => void };

export const Animated = {
    Value: AnimatedValue as any,
    createAnimatedComponent: (component: any) => component,
    add: (a: AnimatedOperand, b: AnimatedOperand): any => new AnimatedOperation([a, b], (x, y) => x + y),
    subtract: (a: AnimatedOperand, b: AnimatedOperand): any => new AnimatedOperation([a, b], (x, y) => x - y),
    multiply: (a: AnimatedOperand, b: AnimatedOperand): any => new AnimatedOperation([a, b], (x, y) => x * y),
    timing: (_value: any, _config: any) => ({
        start: (cb?: any) => {
            cb?.({ finished: true });
        },
        stop: () => {},
    }),
    parallel: (steps: Array<{ start?: (cb?: (result: { finished: boolean }) => void) => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const step of steps) {
                step?.start?.();
            }
            cb?.({ finished: true });
        },
    }),
    sequence: (_steps: readonly AnimationStub[]): AnimationStub => ({
        start: (cb) => cb?.({ finished: true }),
        stop: () => {},
    }),
    loop: (animation: AnimationStub): AnimationStub => {
        const handle: AnimatedLoopMock = { animation };
        return {
            start: () => { animatedLoops.add(handle); },
            stop: () => { animatedLoops.delete(handle); },
        };
    },
    View: 'Animated.View' as any,
} as const;

export const Easing = {
    linear: () => 0,
    ease: () => 0,
    bezier: () => () => 0,
    out: (fn: any) => fn,
    inOut: (fn: any) => fn,
    cubic: () => 0,
} as const;

export function useWindowDimensions() {
    return { width: 800, height: 600 };
}

export const findNodeHandle = () => null;

export function processColor(value: any) {
    return value as any;
}
