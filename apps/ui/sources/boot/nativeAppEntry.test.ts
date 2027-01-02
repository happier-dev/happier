import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const entry = ts.transpileModule(readFileSync(new URL('../../index.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
}).outputText;

describe('native app entry', () => {
    it.each(['ios', 'android'])('registers the %s root before native can start the app', (platform) => {
        const startup: string[] = [];
        const noop = () => {};
        const pendingNativePolicy = new Promise<void>(() => {});
        // Evaluate the real Metro entry in one synchronous turn. The host bindings
        // represent the native modules, the pending device read, and Expo registration.
        const nativeModules: Record<string, unknown> = {
            './sources/boot/installAbortSignalThrowIfAborted': { installAbortSignalThrowIfAborted: noop },
            './sources/boot/installPluralRules': { installPluralRules: noop },
            './sources/boot/installUtf8TextDecoder': { installUtf8TextDecoder: noop },
            './sources/components/appShell/workspace/workspaceBrowserHistory': { installWorkspaceBrowserHistory: noop },
            './sources/sync/ops/connectedAccounts/connectedAccountOAuthCallbackUrl': { captureConnectedAccountOAuthCallbackUrl: noop },
            './sources/sync/runtime/syncPerformanceTelemetry': { syncPerformanceTelemetry: { captureAppJsStart: noop } },
            './sources/sync/domains/organizationPolicy/organizationPolicy': { initializeMobileOrganizationPolicy: () => pendingNativePolicy },
            './sources/activity/notifications/runtime/iosNotificationBackgroundResponses': {
                initializeIOSNotificationBackgroundResponses: async () => false,
            },
        };
        runInNewContext(entry, {
            exports: {},
            process: { env: { EXPO_OS: platform } },
            require: (id: string) => {
                if (id === './sources/sync/syncEngine') startup.push('sync runtime');
                if (id === './sources/activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask') startup.push('notification task');
                if (id === 'expo-router/entry') startup.push('registered root');
                return nativeModules[id];
            },
        });

        expect(startup).toEqual(['sync runtime', 'notification task', 'registered root']);
    });
});
