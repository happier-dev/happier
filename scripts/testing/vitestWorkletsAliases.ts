import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Keep the SDK's native scheduler boundary in Vite's graph, including its ESM imports.
export const vitestWorkletsInlineDependencies = [/react-native-worklets/];

export function createVitestWorkletsAliases(uiPackageRoot: string) {
    const requireUiDependency = createRequire(resolve(uiPackageRoot, 'package.json'));
    return [
        { find: /^react-native-worklets$/, replacement: requireUiDependency.resolve('react-native-worklets/lib/module/mock.js') },
    ];
}
