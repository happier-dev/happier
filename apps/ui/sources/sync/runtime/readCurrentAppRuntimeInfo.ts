import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Platform } from 'react-native';
import { redactBugReportSensitiveText, sanitizeBugReportUrl } from '@happier-dev/protocol';

import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';

export type AppRuntimeLaunchSource = 'embedded' | 'ota' | 'unknown';

export interface CurrentAppRuntimeInfo {
    appVersion: string | null;
    nativeApplicationVersion: string | null;
    nativeBuildVersion: string | null;
    applicationId: string | null;
    updateChannel: string | null;
    updateId: string | null;
    runtimeVersion: string | null;
    updateCreatedAt: string | null;
    launchSource: AppRuntimeLaunchSource;
}

function toTrimmedString(value: unknown): string | null {
    const text = typeof value === 'string' ? value.trim() : '';
    return text ? text : null;
}

function resolveConfiguredUpdateChannel(): string | null {
    const requestHeaders = Constants.expoConfig?.updates?.requestHeaders;
    if (!requestHeaders || typeof requestHeaders !== 'object') {
        return null;
    }

    const expoChannelName = (requestHeaders as Record<string, unknown>)['expo-channel-name'];
    return toTrimmedString(expoChannelName);
}

function resolveLaunchSource(updateId: string | null): AppRuntimeLaunchSource {
    if (Updates.isEmbeddedLaunch === true) {
        return 'embedded';
    }
    if (updateId) {
        return 'ota';
    }
    return 'unknown';
}

/** The app version this bundle was built as; the same value on native, web and desktop. */
export function readCurrentAppVersion(): string | null {
    return toTrimmedString(Constants.expoConfig?.version);
}

export function readCurrentAppRuntimeInfo(): CurrentAppRuntimeInfo {
    const updateId = toTrimmedString(Updates.updateId);
    const createdAt = Updates.createdAt instanceof Date ? Updates.createdAt.toISOString() : null;

    return {
        appVersion: readCurrentAppVersion(),
        nativeApplicationVersion: toTrimmedString(Application.nativeApplicationVersion),
        nativeBuildVersion: toTrimmedString(Application.nativeBuildVersion),
        applicationId: toTrimmedString(Application.applicationId),
        updateChannel: toTrimmedString(Updates.channel) ?? resolveConfiguredUpdateChannel(),
        updateId,
        runtimeVersion: toTrimmedString(Updates.runtimeVersion),
        updateCreatedAt: createdAt,
        launchSource: resolveLaunchSource(updateId),
    };
}

/** Capture the loaded realm before awaiting local desktop IPC or restarting the app. */
export async function captureCurrentAppRuntimeInfo(): Promise<Readonly<Record<string, string | null>>> {
    const info = {
        ...readCurrentAppRuntimeInfo(),
        osVersion: Platform.OS === 'web'
            ? (typeof navigator !== 'undefined' ? navigator.userAgent : null)
            : String(Platform.Version ?? ''),
        frontendRelease: toTrimmedString(process.env.EXPO_PUBLIC_SENTRY_RELEASE),
        // Asset URLs identify production bundles; a reused Metro URL is not a source revision.
        frontendAssets: typeof document !== 'undefined'
            ? Array.from(document.scripts, (script) => sanitizeBugReportUrl(script.src)).filter(Boolean).join('\n')
            : null,
        desktopWrapperVersion: null as string | null,
    };
    if (isTauriDesktop()) {
        try {
            info.desktopWrapperVersion = toTrimmedString(await invokeTauri<unknown>('plugin:app|version'));
            if (!info.desktopWrapperVersion) throw new Error('Desktop version was empty');
        } catch {
            console.warn('[bug-report] Desktop wrapper version is unavailable');
        }
    }
    return Object.fromEntries(Object.entries(info).map(([key, value]) => [key, value === null ? null : redactBugReportSensitiveText(value)]));
}
