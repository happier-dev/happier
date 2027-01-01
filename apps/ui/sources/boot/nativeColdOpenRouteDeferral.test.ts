import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OPAQUE_MODULE, UI_PACKAGE_ROOT, evaluateMetroModule, transformLikeMetro } from '@/dev/testkit/performance/metroModuleEvaluation';

const SETTINGS_SUB_LAYOUT_ROUTES = [
    { file: 'sources/app/(app)/settings/account/api-tokens/_layout.tsx', navigator: 'account/api-tokens' },
    { file: 'sources/app/(app)/settings/agents/_layout.tsx', navigator: 'agents' },
    { file: 'sources/app/(app)/settings/connected-services/_layout.tsx', navigator: 'connected-services' },
    { file: 'sources/app/(app)/settings/embeds/_layout.tsx', navigator: 'embeds' },
    { file: 'sources/app/(app)/settings/home/[serverId]/_layout.tsx', navigator: 'home/[serverId]' },
    { file: 'sources/app/(app)/settings/machines/_layout.tsx', navigator: 'machines' },
    { file: 'sources/app/(app)/settings/mcp/_layout.tsx', navigator: 'mcp' },
    { file: 'sources/app/(app)/settings/profiles/_layout.tsx', navigator: 'profiles' },
    { file: 'sources/app/(app)/settings/providers/_layout.tsx', navigator: 'providers' },
    { file: 'sources/app/(app)/settings/remote-hosts/_layout.tsx', navigator: 'remote-hosts' },
    { file: 'sources/app/(app)/settings/roles/_layout.tsx', navigator: 'roles' },
    { file: 'sources/app/(app)/settings/server/_layout.tsx', navigator: 'server' },
    { file: 'sources/app/(app)/settings/skills/_layout.tsx', navigator: 'skills' },
    { file: 'sources/app/(app)/settings/teams/_layout.tsx', navigator: 'teams' },
] as const;

const FIRST_PARTY_SPECIFIER = /^(?:@\/|\.\.?\/|@happier-dev\/)/u;

function collectMetroEagerRequires(relPathFromUi: string, platform: 'ios' | 'android'): string[] {
    const file = resolve(UI_PACKAGE_ROOT, relPathFromUi);
    const code = transformLikeMetro(file, platform);
    const loaded: string[] = [];
    evaluateMetroModule(code, (specifier) => {
        loaded.push(specifier);
        if (specifier === 'react-native') {
            return {
                Platform: { OS: platform, select: (obj: Record<string, unknown>) => obj[platform] ?? obj.default },
                StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1, flatten: (s: unknown) => s },
                Dimensions: { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }) },
                PixelRatio: { get: () => 3, roundToNearestPixel: (n: number) => n },
                NativeModules: {},
                TurboModuleRegistry: { get: () => null, getEnforcing: () => OPAQUE_MODULE },
            };
        }
        return OPAQUE_MODULE;
    });
    return loaded;
}

describe('native iOS/Android cold-open route deferral (W26-G)', () => {
    it('defers all 14 settings sub-layout trees so Expo Router _ctx evaluates 0 first-party modules on cold open', () => {
        for (const platform of ['ios', 'android'] as const) {
            const eagerByRoute: Record<string, string[]> = {};
            let totalEager = 0;
            for (const { file: routeFile } of SETTINGS_SUB_LAYOUT_ROUTES) {
                const eager = collectMetroEagerRequires(routeFile, platform).filter((spec) =>
                    FIRST_PARTY_SPECIFIER.test(spec),
                );
                if (eager.length > 0) {
                    eagerByRoute[routeFile] = eager;
                    totalEager += eager.length;
                }
            }
            expect(
                totalEager,
                `${platform} cold open eagerly evaluated ${totalEager} first-party modules across settings _layout.tsx routes: ${JSON.stringify(eagerByRoute)}`,
            ).toBe(0);
        }
    });

    it('preserves exact SettingsLayoutRoute Body and navigator wiring for every deferred settings sub-layout on render', () => {
        for (const { file: routeFile, navigator } of SETTINGS_SUB_LAYOUT_ROUTES) {
            const file = resolve(UI_PACKAGE_ROOT, routeFile);
            const code = transformLikeMetro(file, 'ios');
            const sentinelRoute = Symbol('SettingsLayoutRoute');
            const sentinelBody = Symbol(`Body:${navigator}`);
            const exports = evaluateMetroModule(code, (specifier) => {
                if (specifier === 'react/jsx-runtime') {
                    return {
                        jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
                        jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
                    };
                }
                if (specifier.includes('createSettingsLayoutRoute')) {
                    return { SettingsLayoutRoute: sentinelRoute };
                }
                return new Proxy({}, { get: () => sentinelBody });
            });
            expect(typeof exports.default).toBe('function');
            const element = (exports.default as () => { type: unknown; props: Record<string, unknown> })();
            expect(element.type).toBe(sentinelRoute);
            expect(element.props).toEqual({ Body: sentinelBody, navigator });
        }
    });

    it('keeps oauth/[provider].tsx free of eager expo-web-browser evaluation on native cold open', () => {
        for (const platform of ['ios', 'android'] as const) {
            const eager = collectMetroEagerRequires('sources/app/(app)/oauth/[provider].tsx', platform);
            expect(eager, `${platform} oauth/[provider].tsx eagerly required expo-web-browser`).not.toContain('expo-web-browser');
        }
    });

    it('keeps dev/session-states.tsx free of eager session-core normalization and Zod schema parsing on native cold open', () => {
        for (const platform of ['ios', 'android'] as const) {
            const eager = collectMetroEagerRequires('sources/app/(app)/dev/session-states.tsx', platform).filter((spec) =>
                FIRST_PARTY_SPECIFIER.test(spec),
            );
            expect(
                eager,
                `${platform} dev/session-states.tsx eagerly evaluated first-party modules on cold open`,
            ).toEqual([]);
        }
    });

    it('builds and caches dev/session-states.tsx fixtures lazily on first render', () => {
        const file = resolve(UI_PACKAGE_ROOT, 'sources/app/(app)/dev/session-states.tsx');
        const code = transformLikeMetro(file, 'ios');
        let normalizeCalls = 0;
        let parseCalls = 0;
        const transcripts: unknown[] = [];
        const exports = evaluateMetroModule(code, (specifier) => {
            if (specifier === 'react/jsx-runtime') {
                return {
                    jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
                    jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
                };
            }
            if (specifier === 'expo-router') return { useLocalSearchParams: () => ({}) };
            if (specifier === 'react-native-unistyles') return { StyleSheet: { create: (s: unknown) => s } };
            if (specifier === '@happier-dev/session-core/raw') {
                return {
                    normalizeRawMessage: (...args: unknown[]) => {
                        normalizeCalls += 1;
                        return { meta: { argsCount: args.length } };
                    },
                };
            }
            if (specifier === '@happier-dev/protocol/sessions/control/runtimeIssueV1') {
                return {
                    SessionRuntimeIssueV1Schema: {
                        parse: (input: unknown) => {
                            parseCalls += 1;
                            return input;
                        },
                    },
                };
            }
            if (specifier.includes('useDemoMessages')) {
                return {
                    useDemoMessages: (messages: unknown[]) => {
                        transcripts.push(messages);
                        return { sessionId: 'demo', useMessagesById: () => ({}) };
                    },
                };
            }
            return OPAQUE_MODULE;
        });

        // Cold open did zero fixture work.
        expect(normalizeCalls).toBe(0);
        expect(parseCalls).toBe(0);

        const render = exports.default as () => unknown;
        render();
        expect(normalizeCalls).toBeGreaterThan(0);
        expect(parseCalls).toBeGreaterThan(0);
        const firstRenderCalls = { normalizeCalls, parseCalls };
        const firstRenderTranscripts = transcripts.splice(0);
        expect(firstRenderTranscripts.length).toBeGreaterThan(0);

        render();
        expect({ normalizeCalls, parseCalls }).toEqual(firstRenderCalls);
        expect(transcripts).toHaveLength(firstRenderTranscripts.length);
        for (const [index, transcript] of firstRenderTranscripts.entries()) {
            expect(transcripts[index]).toBe(transcript);
        }
    });
});
