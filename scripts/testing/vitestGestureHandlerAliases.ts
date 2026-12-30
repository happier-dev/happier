import { resolve } from 'node:path';

export function createVitestGestureHandlerAliases(uiDevRoot: string) {
    return [
        { find: /^react-native-gesture-handler\/ReanimatedSwipeable$/, replacement: resolve(uiDevRoot, 'reactNativeReanimatedSwipeableStub.ts') },
        { find: /^react-native-gesture-handler$/, replacement: resolve(uiDevRoot, 'reactNativeGestureHandlerStub.ts') },
        // The colour picker's build loads the gesture handler's native entry by itself, past the aliases above.
        { find: /^reanimated-color-picker$/, replacement: resolve(uiDevRoot, 'testkit/mocks/reanimatedColorPickerModule.ts') },
    ];
}
