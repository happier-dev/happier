import { resolve } from 'node:path';

export function createVitestGestureHandlerAliases(uiDevRoot: string) {
    return [
        { find: /^react-native-gesture-handler\/ReanimatedSwipeable$/, replacement: resolve(uiDevRoot, 'reactNativeReanimatedSwipeableStub.ts') },
        { find: /^react-native-gesture-handler$/, replacement: resolve(uiDevRoot, 'reactNativeGestureHandlerStub.ts') },
    ];
}
