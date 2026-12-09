import { resolve } from 'node:path';

/** Stub only Router's public unit-test entrypoints; SDK subpaths stay real. */
export function createVitestExpoRouterAliases(uiDevRoot: string, useRealRouter = false) {
    return [
        { find: /^expo-router\/drawer$/, replacement: resolve(uiDevRoot, 'expoRouterDrawerStub.ts') },
        ...(!useRealRouter ? [
            { find: /^expo-router\/build\/Route(?:\.js)?$/, replacement: resolve(uiDevRoot, 'expoRouterRouteStub.ts') },
            { find: /^expo-router$/, replacement: resolve(uiDevRoot, 'expoRouterStub.ts') },
        ] : []),
    ];
}
