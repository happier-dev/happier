import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

import { resolveProjectedLocalizedText } from '@/components/plugins/surfaces/resolvePluginDisplayString';
import { t } from '@/text';

/**
 * The name of one way to sign in to a service. A mode the plugin titled keeps its title; an untitled
 * one is named by what it asks of the user. A mode id ("oauth", "device") is never shown.
 */
export function resolveConnectedAccountModeTitle(
    mode: Pick<PluginConnectedAccountAuthenticationModeV2, 'kind' | 'title'>,
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string,
): string {
    const projected = resolveProjectedLocalizedText(mode.title, localize);
    if (projected) return projected;
    if (mode.kind === 'manual') return t('connectedServicesSettings.modeManual');
    if (mode.kind === 'oauthDeviceCode') return t('connectedServicesSettings.modeDeviceCode');
    return t('connectedServicesSettings.modeBrowser');
}

/**
 * The same choice in a setup picker, where an untitled sign-in reads as how it happens ("With a browser").
 * A declared title always wins, so two browser modes of one service never read the same.
 */
export function resolveConnectedAccountSetupMethodTitle(
    mode: Pick<PluginConnectedAccountAuthenticationModeV2, 'kind' | 'title'> & Readonly<{ apiKey?: true }>,
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string,
): string {
    const projected = resolveProjectedLocalizedText(mode.title, localize);
    if (projected) return projected;
    if (mode.kind === 'manual' && mode.apiKey === true) return t('connectedServicesSettings.methodApiKey');
    if (mode.kind === 'oauthAuthorizationCode') return t('connectedServicesSettings.methodBrowser');
    if (mode.kind === 'oauthDeviceCode') return t('connectedServicesSettings.methodCode');
    return resolveConnectedAccountModeTitle(mode, localize);
}

/**
 * How a setup method works, in one sentence under its name: a browser sign-in goes to the service's site, a code
 * sign-in is finished on another device, a native import reads a computer's saved login, a key or token form says
 * where what you paste comes from. `needed`: the name alone does not tell the method apart (a code sign-in, whose
 * code goes somewhere its title does not say), so the choice lists every method with its sentence
 * (`ConnectedServiceSetupFlowBody`; UI SYSTEM ORCH ruling 12-04: ChatGPT as rows, Claude and Gemini segmented).
 */
export function resolveConnectedAccountSetupMethodDescription(
    mode: PluginConnectedAccountAuthenticationModeV2,
    service: string,
): Readonly<{ text: string; needed: boolean }> | undefined {
    if (mode.kind === 'oauthAuthorizationCode') {
        return { text: t(mode.allowRawAuthorizationCode === true
            ? 'connectedServicesSettings.methodBrowserPasteDescription' : 'connectedServicesSettings.methodBrowserDescription', { service }), needed: false };
    }
    if (mode.kind === 'oauthDeviceCode') return { text: t('connectedServicesSettings.methodCodeDescription'), needed: true };
    if (mode.credentialOrigin === 'native_import') return { text: t('connectedServicesSettings.methodImportDescription'), needed: false };
    return {
        text: t(mode.apiKey === true ? 'connectedServicesSettings.methodApiKeyDescription' : 'connectedServicesSettings.methodPasteDescription', { service }),
        needed: false,
    };
}

type SetupMethodSwitchMode = Pick<PluginConnectedAccountAuthenticationModeV2, 'kind' | 'title'>
    & Readonly<{ apiKey?: true; credentialOrigin?: string }>;

/** A credential the person pastes (a key or token), as opposed to a sign-in elsewhere or a login read from a computer. */
function isPastedCredential(mode: SetupMethodSwitchMode): boolean {
    return mode.kind === 'manual' && mode.credentialOrigin !== 'native_import';
}

/**
 * Each of exactly two setup methods named as the other one's quiet alternative ("Paste a token instead", "Sign in with
 * Vercel instead"; Providers ORCH ruling 5, lab credentials crConnect triageWait). Only a pair that is one method and its
 * fallback reads that way: two pasted credentials (Gemini's API key and service account) stay peers in one choice, and
 * three or more methods are a choice too, so every label is undefined then (`ConnectedServiceSetupFlowBody`).
 */
export function resolveConnectedAccountSetupMethodSwitchLabels(
    modes: readonly SetupMethodSwitchMode[],
    service: string,
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string,
): readonly (string | undefined)[] {
    if (modes.length !== 2 || modes.every(isPastedCredential)) return modes.map(() => undefined);
    return modes.map((mode) => {
        if (mode.kind === 'oauthDeviceCode') return t('connectedServicesSettings.methodInsteadCode');
        if (mode.kind === 'oauthAuthorizationCode') {
            const declared = resolveProjectedLocalizedText(mode.title, localize);
            return declared ? t('connectedServicesSettings.methodInstead', { method: declared })
                : t('connectedServicesSettings.methodInsteadBrowser', { service });
        }
        if (mode.credentialOrigin === 'native_import') return t('connectedServicesSettings.methodInsteadImport');
        return t(mode.apiKey === true ? 'connectedServicesSettings.methodInsteadApiKey' : 'connectedServicesSettings.methodInsteadToken');
    });
}

/** A setup method's glyph in its choice row (lab connect-oauth): where the sign-in goes, or what it reads. */
export function resolveConnectedAccountSetupMethodIcon(mode: PluginConnectedAccountAuthenticationModeV2): 'arrow-up-right' | 'key' | 'laptop' {
    if (mode.kind === 'oauthAuthorizationCode') return 'arrow-up-right';
    if (mode.kind === 'manual' && mode.credentialOrigin === 'native_import') return 'laptop';
    return 'key';
}
