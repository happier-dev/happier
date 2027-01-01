// @vitest-environment jsdom
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installBrowserClipboardBoundary, renderScreen as renderBareScreen, standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import type { CustomModalChromeConfig } from '@/modal';

import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import type { ApiTokenSettingsController, ApiTokenSettingsState } from './apiTokenSettingsController';
import { API_TOKEN_READ_ONLY_GRANT_V1 } from './grant/apiTokenGrantDraft';

const ACCESSIBILITY_ANNOUNCEMENT = 'Copy your token now — it is shown once.';
let focusTarget: HTMLButtonElement | null = null;

function requireCardChrome(chrome: CustomModalChromeConfig | null | undefined) {
    if (chrome?.kind !== 'card') throw new Error('Expected card modal chrome');
    return chrome;
}

const runtime = vi.hoisted(() => ({
    platform: 'web' as 'web' | 'ios' | 'android',
    push: vi.fn(),
    announceAccessibilityMessage: vi.fn(),
    completeAnimationCallbacks: true,
    reducedMotion: false,
    setClipboardStringSafe: vi.fn(async (_value: string) => true),
    activeServerAccountScope: { serverId: 'home-a', accountId: 'account-a' } as Readonly<{
        serverId: string;
        accountId: string;
    }> | null,
    activeServerSnapshot: { serverId: 'home-a', serverUrl: 'https://home-a.example.test' },
}));

installSettingsViewCommonModuleMocks({
    reactNative: async () => await createReactNativeWebMock({
        Animated: {
            timing: (_value: unknown, _config: unknown) => ({
                start: (callback?: () => void) => {
                    if (runtime.completeAnimationCallbacks) callback?.();
                },
                stop: () => {},
            }),
            stagger: (_delay: number, animations: readonly { start?: (callback?: () => void) => void }[]) => ({
                start: (callback?: () => void) => {
                    for (const animation of animations) animation.start?.();
                    callback?.();
                },
                stop: () => {},
            }),
        },
        Platform: {
            get OS() {
                return runtime.platform;
            },
            select: <T,>(choices: { web?: T; default?: T; native?: T; ios?: T; android?: T }) => (
                choices[runtime.platform] ?? choices.native ?? choices.default
            ),
        },
    }),
    router: async () => createExpoRouterMock({ router: { push: runtime.push } }).module,
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return {
            ...createStorageModuleStub({}),
            useActiveServerAccountScope: () => runtime.activeServerAccountScope,
        };
    },
    text: async () => createTextModuleMock({
        translate: (key) => {
            if (key === 'settingsApiTokens.reveal.accessibilityAnnouncement') return ACCESSIBILITY_ANNOUNCEMENT;
            return key;
        },
    }),
});

vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({
    announceAccessibilityMessage: runtime.announceAccessibilityMessage,
}));

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => runtime.reducedMotion);
});

vi.mock('expo-clipboard', () => ({
    setStringAsync: (value: string) => runtime.setClipboardStringSafe(value),
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    subscribeActiveServer: () => () => {},
    getActiveServerSnapshot: () => runtime.activeServerSnapshot,
}));

// Prepare the real modal graph outside the recovery interaction's clock.
await import('./ApiTokenCreateModal');

function flattenStyle(style: unknown): Record<string, unknown> {
    if (typeof style === 'function') return flattenStyle(style({ pressed: false, focused: false }));
    if (Array.isArray(style)) return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
    return style && typeof style === 'object' ? { ...style } as Record<string, unknown> : {};
}

/** The card frame draws every modal inside the App's presentation scope (`ModalCardFrame`). */
const renderScreen: typeof renderBareScreen = async (element, options) => {
    const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
    return renderBareScreen(<CorePluginUiPresentationScope>{element}</CorePluginUiPresentationScope>, options);
};

function flattenInteractionStyle(style: unknown, focused: boolean): Record<string, unknown> {
    return flattenStyle(typeof style === 'function'
        ? style({ pressed: false, focused })
        : style);
}

const CREATED_REVEAL: NonNullable<ApiTokenSettingsState['reveal']> = {
    token: 'hap_v1_secret',
    apiToken: {
        tokenId: '11111111-1111-4111-8111-111111111111', label: 'CI', displayPrefix: 'hap_v1_11111111',
        createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
        hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
        parentTokenId: null, activeChildCount: 0, embedConfig: null,
    },
    acknowledged: false,
};

function createState(reveal: ApiTokenSettingsState['reveal']): ApiTokenSettingsState {
    return {
        phase: 'ready',
        tokens: [],
        isRefreshing: false,
        listError: null,
        createDraft: { label: '', expiryPreset: '90d' },
            encryptionAvailability: 'unchecked',
            recoveryTokenId: null,
        createPending: false,
        createError: null,
        reveal,
        operation: null,
        operationTokenId: null,
        operationError: null,
        operationNotice: null, accessEdit: null,
    };
}

function createController(state: ApiTokenSettingsState): ApiTokenSettingsController {
    return {
        getState: () => state,
        subscribe: () => () => {},
        refresh: async () => {},
        refreshAfterChange: async () => false,
        adoptUpdatedTokens: async () => false,
        refreshEncryptionAvailability: async () => {},
        setCreateDraft: () => {},
        resetCreateDraft: () => {},
        createToken: async () => {},
        adoptCreatedToken: async () => false,
        acknowledgeReveal: vi.fn(),
        clearReveal: () => {},
        requestRevealDismiss: async () => true,
        // The Account this fake controller serves stays active.
        captureDestructiveTarget: () => ({ scope: { serverId: 'server-a', accountId: 'account-a' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }),
        revokeToken: async () => true,
        revokeAllTokens: async () => 0,
        clearOperationFeedback: () => {},
        beginAccessEdit: () => true,
        setAccessEditGrant: () => {},
        saveAccessEdit: async () => true,
        updateToken: async () => null,
        cancelAccessEdit: () => {},
        retire: () => {},
    };
}

/** A saved credential the private service keeps (`secretLocation: 'broker'`), or one kept in the Account as usual. */
function savedCredentialRow(accountId: string, displayName: string, kept: 'privately' | 'inAccount' = 'privately'): QualifiedConnectedAccountProfileV4 {
    return {
        ref: { service: { pluginId: 'happier.github', localId: 'github' }, accountId }, revisionSemantics: 'revisioned', credentialRevision: 'revision-1',
        status: 'connected', kind: 'token', authenticationModeId: 'token', configurationReady: true, configurationRevision: null, scopes: [], displayName,
        ...(kept === 'privately' ? { secretLocation: 'broker' as const } : {}),
    };
}

async function saveCredentials(rows: readonly QualifiedConnectedAccountProfileV4[]) {
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const store = getStorage();
    await act(async () => store.setState({ profile: { ...store.getState().profile, connectedAccountsV4: [...rows] } }));
}

beforeEach(() => {
    installBrowserClipboardBoundary(async (value) => {
        await runtime.setClipboardStringSafe(value);
    });
});

afterEach(async () => {
    standardCleanup();
    await saveCredentials([]);
    focusTarget?.remove();
    focusTarget = null;
    runtime.platform = 'web';
    runtime.push.mockClear();
    runtime.announceAccessibilityMessage.mockClear();
    runtime.completeAnimationCallbacks = true;
    runtime.setClipboardStringSafe.mockClear();
    runtime.setClipboardStringSafe.mockResolvedValue(true);
    runtime.reducedMotion = false;
    runtime.activeServerAccountScope = { serverId: 'home-a', accountId: 'account-a' };
});

describe('ApiTokenCreateModal', () => {
    it('carries the complete create draft through recovery', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: ['session_transcripts'], ids: [] }, origins: ['https://crm.acme.dev'] } satisfies ApiTokenGrantV1;
        const draft = { label: 'Release deploy', expiryPreset: '1y' as const, encryptionAccess: true, access: 'limited' as const, grant };
        let state: ApiTokenSettingsState = { ...createState(null), createDraft: draft };
        const listeners = new Set<() => void>();
        const controller: ApiTokenSettingsController = {
            ...createController(state),
            getState: () => state,
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            createToken: async () => {
                state = { ...state, createError: 'api_token_encryption_not_ready' };
                for (const listener of listeners) listener();
            },
        };
        const onClose = vi.fn();
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(
            <ApiTokenCreateModal controller={controller} onClose={onClose} setChrome={setChrome} />,
        );
        expect(screen.findByTestId('settings-api-tokens-create-error')).toBeNull();
        await (await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>)).pressByTestIdAsync('settings-api-tokens-create-submit');
        expect(screen.findByTestId('settings-api-tokens-create-error')).toBeTruthy();

        await screen.pressByTestIdAsync('settings-api-tokens-restore-encryption');

        expect(onClose).toHaveBeenCalledOnce();
        const destination = String(runtime.push.mock.calls[0]?.[0]);
        expect(destination).toContain('/restore/manual?returnTo=');
        const resumed = new URL(destination, 'https://app.test').searchParams;
        expect(resumed.get('returnTo')).toBe('/settings/account/api-tokens');
        expect(JSON.parse(resumed.get('draft') ?? 'null')).toEqual({
            label: 'Release deploy', expiryPreset: '1y', encryptionAccess: true, access: 'limited', grant,
        });
        const { readApiTokenCreateResume } = await import('./apiTokenCreateResume');
        expect(readApiTokenCreateResume(Object.fromEntries(resumed))).toEqual({
            draft: state.createDraft,
            target: { targetServerId: 'home-a', targetServerUrl: 'https://home-a.example.test', expectedAccountId: 'account-a' },
        });
        expect(destination).toContain('targetServerId=home-a');
        expect(destination).toContain('targetServerUrl=https%3A%2F%2Fhome-a.example.test');
        expect(destination).toContain('expectedAccountId=account-a');
        expect(destination).not.toContain('token=');
        expect(destination).not.toContain('secret=');
    });

    it('offers the shared recovery continuation for a bearer-only create whose outcome is unknown', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const requestedTokenId = '11111111-1111-4111-8111-111111111111';
        const state = {
            ...createState(null),
            createDraft: { label: 'Release deploy', expiryPreset: '90d' as const },
            createError: 'outcome_unknown' as const,
            recoveryTokenId: requestedTokenId,
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(
            <ApiTokenCreateModal controller={createController(state)} onClose={vi.fn()} setChrome={setChrome} />,
        );

        expect(screen.findByTestId('settings-api-tokens-create-recovery')).toBeTruthy();
        expect(screen.getTextContent()).toContain(requestedTokenId);
        // No credential material exists for an unknown outcome, and a
        // replacement stays blocked until the list reconciles that exact row.
        expect(screen.findAllHostsByTestId('settings-api-tokens-reveal-copy')).toHaveLength(0);
        const footer = requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer;
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('settings-api-tokens-create-submit')?.props.disabled).toBe(true);
    });

    it('offers encryption consent on capable devices and preserves the selected choice', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const state = { ...createState(null), encryptionAvailability: 'ready' as const };
        const controller = createController(state);
        const update = vi.spyOn(controller, 'setCreateDraft');
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);
        await screen.pressByTestIdAsync('settings-api-tokens-more-access');
        const choice = screen.findByTestId('settings-api-tokens-encryption-access');
        await act(async () => choice!.props.onValueChange(true));
        expect(update).toHaveBeenCalledWith({ ...state.createDraft, encryptionAccess: true });
    });

    it('states what encryption access opens for full access, and offers none for limited access', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const full = { ...createState(null), encryptionAvailability: 'ready' as const, encryptionIssuesContentRoot: true };
        const fullScreen = await renderScreen(<ApiTokenCreateModal controller={createController(full)} onClose={vi.fn()} setChrome={vi.fn()} />);
        await fullScreen.pressByTestIdAsync('settings-api-tokens-more-access');
        expect(fullScreen.getTextContent()).toContain('settingsApiTokens.encryption.consequence');
        expect(fullScreen.getTextContent()).not.toContain('settingsApiTokens.encryption.originalKeyConsequence');
        // Before the Account's switch, even a full-access token is issued only the original content key.
        const beforeSwitch: ApiTokenSettingsState = { ...full, encryptionIssuesContentRoot: false };
        const beforeSwitchScreen = await renderScreen(<ApiTokenCreateModal controller={createController(beforeSwitch)} onClose={vi.fn()} setChrome={vi.fn()} />);
        await beforeSwitchScreen.pressByTestIdAsync('settings-api-tokens-more-access');
        expect(beforeSwitchScreen.getTextContent()).toContain('settingsApiTokens.encryption.originalKeyConsequence');
        expect(beforeSwitchScreen.getTextContent()).not.toContain('settingsApiTokens.encryption.consequence');
        // Only full access carries an Account key.
        const limited: ApiTokenSettingsState = { ...full,
            createDraft: { ...full.createDraft, access: 'limited', grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] } } } };
        const limitedScreen = await renderScreen(<ApiTokenCreateModal controller={createController(limited)} onClose={vi.fn()} setChrome={vi.fn()} />);
        await limitedScreen.pressByTestIdAsync('settings-api-tokens-more-access');
        expect(limitedScreen.findByTestId('settings-api-tokens-encryption-access')).toBeNull();
    });

    it('offers an independent explicit unattended Team-access choice', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const state = createState(null);
        const controller = createController(state);
        const update = vi.spyOn(controller, 'setCreateDraft');
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);
        await screen.pressByTestIdAsync('settings-api-tokens-more-access');
        const choice = screen.findByTestId('settings-api-tokens-unattended-team-access');
        await act(async () => choice!.props.onValueChange(true));
        expect(update).toHaveBeenCalledWith({ ...state.createDraft, authorizeUnattendedTeamAccess: true });
    });

    it('gives a new token the one saved credential chosen for it, and says when that could not be done', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        await saveCredentials([savedCredentialRow('work', 'Work'), savedCredentialRow('bot', 'Release bot'), savedCredentialRow('home', 'Home', 'inAccount')]);
        let state: ApiTokenSettingsState = { ...createState(null), createDraft: { label: 'CI', expiryPreset: 'none' } };
        const listeners = new Set<() => void>();
        const createToken = vi.fn<ApiTokenSettingsController['createToken']>(async () => {
            state = { ...state, createError: 'present_user_required', reveal: CREATED_REVEAL };
            for (const listener of listeners) listener();
        });
        const controller: ApiTokenSettingsController = {
            ...createController(state), createToken, getState: () => state,
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={setChrome} />);
        const field = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'settings-api-tokens-saved-credential');

        // Nothing is chosen at rest; only credentials the private service keeps are offered, by service and account name.
        expect(field()?.props.selectedId).toBe('none');
        expect(field()?.props.items.map((item: { title: string }) => item.title)).toEqual([
            'apiTokenActions.savedCredentialNone', expect.stringMatching(/ · Work$/), expect.stringMatching(/ · Release bot$/)]);

        await act(async () => { field()!.props.onSelect(field()!.props.items[2].id); });
        const footer = await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);
        await footer.pressByTestIdAsync('settings-api-tokens-create-submit');

        expect(createToken).toHaveBeenCalledExactlyOnceWith({
            draft: state.createDraft, expiresAt: null, privateCredential: { service: { pluginId: 'happier.github', localId: 'github' }, accountId: 'bot' } });
        expect(screen.findByTestId('settings-api-tokens-reveal-secret')).toBeTruthy();
        expect(screen.findByTestId('settings-api-tokens-credential-not-connected')).toBeTruthy();
    });

    it('says nothing about a credential that was picked and then left out by Read only', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        await saveCredentials([savedCredentialRow('work', 'Work')]);
        let state: ApiTokenSettingsState = { ...createState(null), createDraft: { label: 'CI', expiryPreset: 'none' } };
        const listeners = new Set<() => void>();
        const publish = (next: ApiTokenSettingsState) => { state = next; for (const listener of listeners) listener(); };
        const createToken = vi.fn<ApiTokenSettingsController['createToken']>(async () => publish({
            ...state, createError: 'present_user_required', reveal: CREATED_REVEAL }));
        const controller: ApiTokenSettingsController = {
            ...createController(state), createToken, getState: () => state,
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={setChrome} />);
        const field = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'settings-api-tokens-saved-credential');
        await act(async () => { field()!.props.onSelect(field()!.props.items[1].id); });
        await act(async () => publish({ ...state, createDraft: { ...state.createDraft, access: 'limited', grant: API_TOKEN_READ_ONLY_GRANT_V1 } }));
        expect(field()).toBeUndefined();

        const footer = await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);
        await footer.pressByTestIdAsync('settings-api-tokens-create-submit');

        expect(createToken).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(screen.findByTestId('settings-api-tokens-reveal-secret')).toBeTruthy();
        expect(screen.findByTestId('settings-api-tokens-credential-not-connected')).toBeNull();
    });

    it('offers no saved credential to a token that can run nothing with it, or to an Account without one', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const offered = async (draft: Partial<ApiTokenSettingsState['createDraft']>) => {
            const state = { ...createState(null), createDraft: { label: 'CI', expiryPreset: '90d' as const, ...draft } };
            const screen = await renderScreen(<ApiTokenCreateModal controller={createController(state)} onClose={vi.fn()} setChrome={vi.fn()} />);
            return screen.findByTestId('settings-api-tokens-saved-credential.trigger') !== null;
        };
        expect(await offered({})).toBe(false);
        await saveCredentials([savedCredentialRow('home', 'Home', 'inAccount')]);
        expect(await offered({})).toBe(false);
        await saveCredentials([savedCredentialRow('work', 'Work')]);
        expect(await offered({})).toBe(true);
        expect(await offered({ access: 'limited', grant: API_TOKEN_READ_ONLY_GRANT_V1 })).toBe(false);
        expect(await offered({ access: 'limited', grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } } })).toBe(false);
    });

    it('sets the expiry from its field', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const setCreateDraft = vi.fn();
        const controller: ApiTokenSettingsController = { ...createController(createState(null)), setCreateDraft };
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);

        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        await act(async () => { screen.findByType(DropdownMenu).props.onSelect('30d'); });

        expect(setCreateDraft).toHaveBeenCalledWith({ label: '', expiryPreset: '30d' });
    });

    it.each(['readOnly', 'limited'] as const)('keeps what Limited holds after %s, Full access, then Limited', async (first) => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const { createApiTokenSettingsController } = await import('./apiTokenSettingsController');
        const controller = createApiTokenSettingsController();
        const custom = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } };
        controller.setCreateDraft({ label: 'Dashboard', expiryPreset: '90d', ...(first === 'limited' ? { grant: custom } : {}) });
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);

        await screen.pressByTestIdAsync(`settings-api-tokens-access:${first}`);
        await screen.pressByTestIdAsync('settings-api-tokens-access:full');
        await screen.pressByTestIdAsync('settings-api-tokens-access:limited');

        expect(screen.findByTestId('api-token-grant-actions')).toBeTruthy();
        if (first === 'limited') expect(controller.getState().createDraft.grant).toEqual(custom);
    });

    it('opens a limited token\'s limits in place, and waits for an Action before it can be created', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const state: ApiTokenSettingsState = {
            ...createState(null),
            createDraft: { label: 'Leads dashboard', expiryPreset: '30d', access: 'limited', grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] } } },
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(<ApiTokenCreateModal controller={createController(state)} onClose={vi.fn()} setChrome={setChrome} />);
        const footer = async () => await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);

        expect(screen.findByTestId('api-token-grant-actions')).toBeTruthy();
        // No action is chosen yet, so the grant cannot succeed and Create stays unavailable.
        expect((await footer()).findByTestId('settings-api-tokens-create-submit')?.props.disabled).toBe(true);
    });

    it('offers encryption access where a limited token is widened to every action, machine and model', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const openDraft = async (grant: typeof API_TOKEN_FULL_GRANT_V1) => {
            const state: ApiTokenSettingsState = { ...createState(null), encryptionAvailability: 'ready',
                createDraft: { label: 'Nightly work', expiryPreset: '30d', access: 'limited', grant } };
            const controller = createController(state);
            const update = vi.spyOn(controller, 'setCreateDraft');
            const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);
            await screen.pressByTestIdAsync('settings-api-tokens-more-access');
            return { screen, state, update };
        };
        const widened = await openDraft(API_TOKEN_FULL_GRANT_V1);
        // Nothing limits this token any more, so it gets no key of its own and isn't held to its own Sessions.
        expect(widened.screen.getTextContent()).not.toContain('settingsApiTokens.detail.contentOwnSessions');
        await act(async () => widened.screen.findByTestId('settings-api-tokens-encryption-access')!.props.onValueChange(true));
        expect(widened.update).toHaveBeenCalledWith({ ...widened.state.createDraft, encryptionAccess: true });

        const limited = await openDraft({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } });
        expect(limited.screen.findByTestId('settings-api-tokens-encryption-access')).toBeNull();
    });

    it('says under its limits which Sessions a limited token opens on an encrypted Account', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] } };
        const targetsRow = async (encryptionAvailability: ApiTokenSettingsState['encryptionAvailability']) => {
            const screen = await renderScreen(<ApiTokenCreateModal controller={createController({ ...createState(null), encryptionAvailability,
                createDraft: { label: 'Leads dashboard', expiryPreset: '30d', access: 'limited', grant } })} onClose={vi.fn()} setChrome={vi.fn()} />);
            return screen.getTextContent();
        };
        expect(await targetsRow('ready')).toContain('settingsApiTokens.detail.contentOwnSessions');
        expect(await targetsRow('plain')).not.toContain('settingsApiTokens.detail.contentOwnSessions');

        // Editing asks the token itself: only a limited token with its own key is held to its own Sessions.
        const editing = async (embedSessionRecipient: Readonly<{ publicKey: string }> | null) => {
            const token = {
                tokenId: '11111111-1111-4111-8111-111111111111', label: 'Leads dashboard', displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: embedSessionRecipient !== null,
                hasUnattendedTeamAccess: false, grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
                ...(embedSessionRecipient ? { embedSessionRecipient } : {}),
            };
            return (await renderScreen(<ApiTokenCreateModal mode="editAccess" controller={createController({ ...createState(null), tokens: [token],
                accessEdit: { tokenId: token.tokenId, grant, pending: false, error: null, signsOutEmbeddedCredentials: false } })}
                onClose={vi.fn()} setChrome={vi.fn()} />)).getTextContent();
        };
        expect(await editing({ publicKey: 'recipient-key' })).toContain('settingsApiTokens.detail.contentOwnSessions');
        expect(await editing(null)).not.toContain('settingsApiTokens.detail.contentOwnSessions');
    });

    it('makes the open step\'s Done the footer action, returning to the same draft', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const state: ApiTokenSettingsState = {
            ...createState(null),
            createDraft: { label: 'Leads dashboard', expiryPreset: '30d', access: 'limited', grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] } } },
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(<ApiTokenCreateModal controller={createController(state)} onClose={vi.fn()} setChrome={setChrome} />);
        const footer = async () => await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);

        await screen.pressByTestIdAsync('api-token-grant-actions');
        const pickerFooter = await footer();
        // While a step is open its Done is the footer, and Create waits for the form.
        expect(pickerFooter.findByTestId('settings-api-tokens-create-submit')).toBeNull();
        const done = pickerFooter.findByTestId('api-token-grant-picker-done');
        expect(done).toBeTruthy();

        await act(async () => { done?.props.onPress(); });
        expect(screen.findByTestId('api-token-grant-actions')).toBeTruthy();
        expect((await footer()).findByTestId('api-token-grant-picker-done')).toBeNull();
        expect((await footer()).findByTestId('settings-api-tokens-create-submit')).toBeTruthy();
    });

    it('takes back an open step\'s own change with Back, and keeps it with Done', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const { createApiTokenSettingsController } = await import('./apiTokenSettingsController');
        const controller = createApiTokenSettingsController();
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } };
        controller.setCreateDraft({ label: 'Leads dashboard', expiryPreset: '30d', access: 'limited', grant });
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={setChrome} />);
        const chrome = () => requireCardChrome(setChrome.mock.calls.at(-1)?.[0]);
        const onlyThese = async () => {
            await screen.pressByTestIdAsync('api-token-grant-targets');
            await screen.pressByTestIdAsync('api-token-grant-targets-scope-only');
            expect(controller.getState().createDraft.grant?.targets).toEqual({ sessions: [], machines: [] });
        };

        await onlyThese();
        await act(async () => { chrome().back?.onPress(); });
        expect(controller.getState().createDraft.grant).toEqual(grant);
        expect(chrome().back).toBeUndefined();

        await onlyThese();
        await (await renderScreen(<>{chrome().footer}</>)).pressByTestIdAsync('api-token-grant-picker-done');
        expect(controller.getState().createDraft.grant?.targets).toEqual({ sessions: [], machines: [] });
    });

    it.each([
        ['readOnly', API_TOKEN_READ_ONLY_GRANT_V1],
        ['full', API_TOKEN_FULL_GRANT_V1],
    ] as const)('lets a %s token answer permission requests without changing what it can do', async (access, grant) => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const { createApiTokenSettingsController } = await import('./apiTokenSettingsController');
        const controller = createApiTokenSettingsController();
        controller.setCreateDraft({ label: 'Zed', expiryPreset: '90d' });
        const screen = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);
        const setApprove = async (value: boolean) => await act(async () => { screen.findByTestId('api-token-grant-approve-switch')?.props.onValueChange(value); });

        await screen.pressByTestIdAsync(`settings-api-tokens-access:${access}`);
        await setApprove(true);
        expect(controller.getState().createDraft).toEqual({ label: 'Zed', expiryPreset: '90d', access: 'limited', grant: { ...grant, approve: true } });
        // Reopened from the draft alone, it is still the same choice.
        const reopened = await renderScreen(<ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />);
        expect(reopened.findByTestId('api-token-grant-actions')).toBeNull();

        await setApprove(false);
        expect(controller.getState().createDraft.grant).toEqual(access === 'full' ? undefined : grant);
    });

    it('gives editing access the same picker Done, in place of Save, while a picker is open', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const token = {
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Leads dashboard',
            displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null,
            activeChildCount: 0,
            embedConfig: null,
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(
            <ApiTokenCreateModal
                mode="editAccess"
                controller={createController({
                    ...createState(null),
                    tokens: [token],
                    accessEdit: { tokenId: token.tokenId, grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true }, pending: false, error: null, signsOutEmbeddedCredentials: false },
                })}
                onClose={vi.fn()}
                setChrome={setChrome}
            />,
        );
        const footer = async () => await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);

        await screen.pressByTestIdAsync('api-token-grant-actions');
        expect((await footer()).findByTestId('settings-api-tokens-edit-save')).toBeNull();
        const done = (await footer()).findByTestId('api-token-grant-picker-done');
        await act(async () => { done?.props.onPress(); });
        expect(screen.findByTestId('api-token-grant-actions')).toBeTruthy();
        expect((await footer()).findByTestId('settings-api-tokens-edit-save')).toBeTruthy();
    });

    it('warns that saving edited access signs out active embedded credentials', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const token = {
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Leads dashboard',
            displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null,
            activeChildCount: 2,
            embedConfig: null,
        };
        const renderEdit = async (signsOutEmbeddedCredentials: boolean) => {
            const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
            await renderScreen(
                <ApiTokenCreateModal
                    mode="editAccess"
                    controller={createController({
                        ...createState(null),
                        tokens: [token],
                        accessEdit: { tokenId: token.tokenId, grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true }, pending: false, error: null, signsOutEmbeddedCredentials },
                    })}
                    onClose={vi.fn()}
                    setChrome={setChrome}
                />,
            );
            return await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);
        };

        const withChildren = await renderEdit(true);
        expect(withChildren.findByTestId('settings-api-tokens-edit-signs-out')).toBeTruthy();
        expect(withChildren.findByTestId('settings-api-tokens-edit-save')?.props.disabled).toBe(false);
        expect((await renderEdit(false)).findByTestId('settings-api-tokens-edit-signs-out')).toBeNull();
    });

    it.each([
        ['nothing changed', undefined, true],
        ['the signed rules differ from the Home', 'differs', false],
        ['the signed rules could not be read', 'unread', true],
    ] as const)('offers Save for unchanged access only when it signs again: %s', async (_name, signed, disabled) => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const token = { tokenId: '11111111-1111-4111-8111-111111111111', label: 'Script', displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: true, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        await renderScreen(<ApiTokenCreateModal mode="editAccess" onClose={vi.fn()} setChrome={setChrome} controller={createController({
            ...createState(null), tokens: [token], accessEdit: { tokenId: token.tokenId, grant: token.grant, pending: false, error: null,
                signsOutEmbeddedCredentials: false, ...(signed ? { signed } : {}) } })} />);
        const footer = await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>);
        expect(footer.findByTestId('settings-api-tokens-edit-save')?.props.disabled).toBe(disabled);
    });

    it('shows an Automatic deployment token its Environment and choice, and keeps the choice when access widens', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const deployGrant: ApiTokenGrantV1 = {
            deployApproval: 'automatic',
            ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
            targets: { sessions: [], machines: [], environments: ['env-production'] },
        };
        const token = {
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: 'Release pipeline',
            displayPrefix: 'hap_v1_11111111',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false,
            grant: deployGrant,
            parentTokenId: null,
            activeChildCount: 0,
            embedConfig: null,
        };
        // The controller's draft is the source of truth; the editor re-renders from it after each edit.
        let state: ApiTokenSettingsState = {
            ...createState(null),
            tokens: [token],
            accessEdit: { tokenId: token.tokenId, grant: deployGrant, pending: false, error: null, signsOutEmbeddedCredentials: false },
        };
        const listeners = new Set<() => void>();
        const controller: ApiTokenSettingsController = {
            ...createController(state),
            getState: () => state,
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            setAccessEditGrant: (grant) => {
                state = { ...state, accessEdit: { ...state.accessEdit!, grant } };
                for (const listener of listeners) listener();
            },
        };
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(
            <ApiTokenCreateModal mode="editAccess" controller={controller} onClose={vi.fn()} setChrome={setChrome} />,
        );
        const saveDisabled = async () => (await renderScreen(<>{requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer}</>))
            .findByTestId('settings-api-tokens-edit-save')?.props.disabled;

        // The Environment it can deploy to is part of its reach, and the saved choice is visible.
        const textOf = (node: ReactTestInstance | null | undefined): string => node
            ? node.children.map((child) => typeof child === 'string' ? child : textOf(child)).join(' ')
            : '';
        expect(textOf(screen.findByTestId('api-token-grant-targets'))).toContain('settingsApiTokens.summary.environments');
        expect(screen.findByTestId('api-token-grant-deploy-approval')).toBeTruthy();
        expect(await saveDisabled()).toBe(true);

        // Ask instead: a real change the protocol accepts, so Save is available.
        await screen.pressByTestIdAsync('api-token-grant-deploy-approval:ask');
        expect(state.accessEdit?.grant.deployApproval).toBeUndefined();
        expect(await saveDisabled()).toBe(false);

        // Keep Automatic: back to the saved grant, nothing to save.
        await screen.pressByTestIdAsync('api-token-grant-deploy-approval:automatic');
        expect(state.accessEdit?.grant.deployApproval).toBe('automatic');
        expect(await saveDisabled()).toBe(true);

        // More access keeps the visible choice, and Save stays possible.
        await act(async () => { screen.findByTestId('api-token-grant-approve-switch')?.props.onValueChange(true); });
        expect(state.accessEdit?.grant.approve).toBe(true);
        expect(state.accessEdit?.grant.deployApproval).toBe('automatic');
        expect(textOf(screen.findByTestId('api-token-grant-deploy-approval'))).toContain('settingsApiTokens.grant.deployApproval.automaticDescription');
        expect(await saveDisabled()).toBe(false);

        // The Environment stays listed in the picker, where it can be kept or removed.
        await screen.pressByTestIdAsync('api-token-grant-targets');
        const environmentRow = screen.findByTestId('api-token-grant-environment:env-production');
        expect(environmentRow?.props.accessibilityChecked ?? environmentRow?.props.accessibilityState?.checked).toBe(true);
    });

    it('holds mutable form controls in their busy state while the one-time token is being minted', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const state: ApiTokenSettingsState = {
            ...createState(null),
            createPending: true,
            createDraft: { label: 'CI', expiryPreset: '90d' },
        };
        const screen = await renderScreen(
            <ApiTokenCreateModal
                controller={createController(state)}
                onClose={vi.fn()}
                setChrome={vi.fn()}
            />,
        );

        expect(screen.findByTestId('settings-api-tokens-create-label')?.props.editable).toBe(false);
        expect(screen.findByTestId('api-token-grant-approve-switch')?.props.disabled).toBe(true);
    });

    it('announces the one-time token and leaves Copy independently reachable to assistive technology', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const controller = createController(createState({
            token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
            apiToken: {
                tokenId: '11111111-1111-4111-8111-111111111111',
                label: 'CI',
                displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-08-22T12:00:00.000Z',
                lastUsedAt: null,
                expiresAt: null,
                hasEncryptionAccess: false,
                hasUnattendedTeamAccess: false,
                grant: API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null,
                activeChildCount: 0,
                embedConfig: null,
            },
            acknowledged: false,
        }));

        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const screen = await renderScreen(
            <ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={setChrome} />,
        );

        // The band clears its create subtitle: the chrome merge keeps an omitted (`undefined`) field.
        const chrome = setChrome.mock.calls.at(-1)?.[0];
        expect(chrome && 'subtitle' in chrome && chrome.subtitle).toBeNull();
        expect(runtime.announceAccessibilityMessage).toHaveBeenCalledWith(ACCESSIBILITY_ANNOUNCEMENT);
        const copy = screen.findByTestId('settings-api-tokens-reveal-copy');
        expect(copy?.props.role ?? copy?.props.accessibilityRole).toBe('button');

        const ancestors: ReactTestInstance[] = [];
        for (let ancestor = copy?.parent; ancestor; ancestor = ancestor.parent) ancestors.push(ancestor);
        expect(ancestors.some((node) => (
            node.props.accessible === true
            && node.props.accessibilityLabel === ACCESSIBILITY_ANNOUNCEMENT
        ))).toBe(false);
    });

    it('stages short semantic reveal chunks during normal motion', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const controller = createController(createState({
            token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
            apiToken: {
                tokenId: '11111111-1111-4111-8111-111111111111',
                label: 'CI',
                displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-08-22T12:00:00.000Z',
                lastUsedAt: null,
                expiresAt: null,
                hasEncryptionAccess: false,
                hasUnattendedTeamAccess: false,
                grant: API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null,
                activeChildCount: 0,
                embedConfig: null,
            },
            acknowledged: false,
        }));

        const screen = await renderScreen(
            <ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={setChrome} />,
        );

        expect(screen.findByTestId('settings-api-tokens-reveal-stage-success')).toBeTruthy();
        expect(screen.findByTestId('settings-api-tokens-reveal-stage-secret')).toBeTruthy();
        expect(screen.findByTestId('settings-api-tokens-reveal-stage-warning')).toBeTruthy();

        const stages = screen.findHostByTestId('settings-api-tokens-reveal-stages');
        expect(stages?.children.map((child) => typeof child === 'string' ? null : child.props.testID)).toEqual([
            'settings-api-tokens-reveal-stage-success',
            'settings-api-tokens-reveal-stage-secret',
            'settings-api-tokens-reveal-stage-warning',
        ]);

        const chrome = requireCardChrome(setChrome.mock.calls.at(-1)?.[0]);
        expect(chrome.kind).toBe('card');
        // The body says "shown once" a single time; the title band does not repeat it.
        expect(chrome?.subtitle).toBeNull();
        const footerScreen = await renderScreen(<>{chrome?.footer}</>);
        expect(footerScreen.findByTestId('settings-api-tokens-reveal-stage-done')).toBeTruthy();
    });

    it('enables Done on schedule even when the web animation driver omits its completion callback', async () => {
        vi.useFakeTimers();
        runtime.completeAnimationCallbacks = false;
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        await renderScreen(
            <ApiTokenCreateModal
                controller={createController(createState({
                    token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
                    apiToken: {
                        tokenId: '11111111-1111-4111-8111-111111111111',
                        label: 'CI',
                        displayPrefix: 'hap_v1_11111111',
                        createdAt: '2026-08-22T12:00:00.000Z',
                        lastUsedAt: null,
                        expiresAt: null,
                        hasEncryptionAccess: false,
                        hasUnattendedTeamAccess: false,
                        grant: API_TOKEN_FULL_GRANT_V1,
                        parentTokenId: null,
                        activeChildCount: 0,
                        embedConfig: null,
                    },
                    acknowledged: false,
                }))}
                onClose={vi.fn()}
                setChrome={setChrome}
            />,
        );

        const footer = requireCardChrome(setChrome.mock.calls.at(-1)?.[0]).footer;
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('settings-api-tokens-reveal-done')?.props.disabled).toBe(true);

        await act(async () => {
            vi.advanceTimersByTime(5_000);
        });

        expect(footerScreen.findByTestId('settings-api-tokens-reveal-done')?.props.disabled).toBe(false);
    });

    it('uses the copy button itself as the single calm copied-feedback surface', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const token = 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz';
        const screen = await renderScreen(
            <ApiTokenCreateModal
                controller={createController(createState({
                    token,
                    apiToken: {
                        tokenId: '11111111-1111-4111-8111-111111111111',
                        label: 'CI',
                        displayPrefix: 'hap_v1_11111111',
                        createdAt: '2026-08-22T12:00:00.000Z',
                        lastUsedAt: null,
                        expiresAt: null,
                        hasEncryptionAccess: false,
                        hasUnattendedTeamAccess: false,
                        grant: API_TOKEN_FULL_GRANT_V1,
                        parentTokenId: null,
                        activeChildCount: 0,
                        embedConfig: null,
                    },
                    acknowledged: false,
                }))}
                onClose={vi.fn()}
                setChrome={vi.fn()}
            />,
        );

        await screen.pressByTestIdAsync('settings-api-tokens-reveal-copy');

        expect(runtime.setClipboardStringSafe).toHaveBeenCalledExactlyOnceWith(token);
        expect(screen.findByTestId('settings-api-tokens-copy-feedback')).toBeNull();
        expect(screen.findByTestId('settings-api-tokens-reveal-copy')?.props.accessibilityLabel)
            .toBe('settingsApiTokens.reveal.copied');
    });

    it('projects one in-flight clipboard request as an accessible busy state', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        let finishCopy!: (copied: boolean) => void;
        runtime.setClipboardStringSafe.mockImplementationOnce(async () => await new Promise<boolean>((resolve) => {
            finishCopy = resolve;
        }));
        const controller = createController(createState({
            token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
            apiToken: {
                tokenId: '11111111-1111-4111-8111-111111111111',
                label: 'CI',
                displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-08-22T12:00:00.000Z',
                lastUsedAt: null,
                expiresAt: null,
                hasEncryptionAccess: false,
                hasUnattendedTeamAccess: false,
                grant: API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null,
                activeChildCount: 0,
                embedConfig: null,
            },
            acknowledged: false,
        }));
        const screen = await renderScreen(
            <ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />,
        );
        const idleTabIndex = screen.findByTestId('settings-api-tokens-reveal-copy')?.props.tabIndex;
        expect(idleTabIndex).not.toBe(-1);
        let pendingCopy!: Promise<void>;

        await act(async () => {
            pendingCopy = screen.findByTestId('settings-api-tokens-reveal-copy')?.props.onPress();
            await Promise.resolve();
        });

        expect(screen.findByTestId('settings-api-tokens-reveal-copy')?.props).toMatchObject({
            // Web keeps the opener in the tab order while refusing repeat activations.
            disabled: false,
            tabIndex: idleTabIndex,
            'aria-disabled': true,
            'aria-busy': true,
            accessibilityState: { disabled: true, busy: true },
        });
        screen.findByTestId('settings-api-tokens-reveal-copy')?.props.onPress();
        expect(runtime.setClipboardStringSafe).toHaveBeenCalledOnce();

        await act(async () => {
            finishCopy(true);
            await pendingCopy;
        });

        expect(screen.findByTestId('settings-api-tokens-reveal-copy')?.props).toMatchObject({
            disabled: false,
            tabIndex: idleTabIndex,
            'aria-disabled': undefined,
            'aria-busy': undefined,
            accessibilityState: { disabled: false, busy: false },
        });
        expect(controller.acknowledgeReveal).toHaveBeenCalledOnce();
    });

    it('uses one reduced-motion fade instead of staged reveal movement', async () => {
        runtime.reducedMotion = true;
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        const controller = createController(createState({
            token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
            apiToken: {
                tokenId: '11111111-1111-4111-8111-111111111111',
                label: 'CI',
                displayPrefix: 'hap_v1_11111111',
                createdAt: '2026-08-22T12:00:00.000Z',
                lastUsedAt: null,
                expiresAt: null,
                hasEncryptionAccess: false,
                hasUnattendedTeamAccess: false,
                grant: API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null,
                activeChildCount: 0,
                embedConfig: null,
            },
            acknowledged: false,
        }));

        const screen = await renderScreen(
            <ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />,
        );

        expect(screen.findByTestId('settings-api-tokens-reveal-reduced-fade')).toBeTruthy();
        expect(screen.findByTestId('settings-api-tokens-reveal-stage-success')).toBeNull();
    });

    it('paints the canonical visible focus ring on every custom web action', async () => {
        const { ApiTokenCreateModal } = await import('./ApiTokenCreateModal');
        focusTarget = document.createElement('button');
        document.body.appendChild(focusTarget);
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            focusTarget?.focus();
        });

        const revealScreen = await renderScreen(
            <ApiTokenCreateModal
                controller={createController(createState({
                    token: 'hap_v1_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyz',
                    apiToken: {
                        tokenId: '11111111-1111-4111-8111-111111111111',
                        label: 'CI',
                        displayPrefix: 'hap_v1_11111111',
                        createdAt: '2026-08-22T12:00:00.000Z',
                        lastUsedAt: null,
                        expiresAt: null,
                        hasEncryptionAccess: false,
                        hasUnattendedTeamAccess: false,
                        grant: API_TOKEN_FULL_GRANT_V1,
                        parentTokenId: null,
                        activeChildCount: 0,
                        embedConfig: null,
                    },
                    acknowledged: false,
                }))}
                onClose={vi.fn()}
                setChrome={vi.fn()}
            />,
        );
        // Copy is the shared button: keyboard focus paints the canonical ring on its visible pill.
        await act(async () => { revealScreen.findByTestId('settings-api-tokens-reveal-copy')?.props.onFocus({}); });
        const ringed = revealScreen.findByTestId('settings-api-tokens-reveal-copy')!
            .findAll((node) => typeof node.type === 'string' && flattenStyle(node.props.style).outlineStyle === 'solid');
        expect(ringed.length).toBeGreaterThan(0);
        expect(flattenStyle(ringed[0]!.props.style)).toMatchObject({ outlineWidth: 2, outlineColor: expect.any(String) });
    });
});
