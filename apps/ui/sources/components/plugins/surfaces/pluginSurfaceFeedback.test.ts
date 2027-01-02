import {
    type PluginUiSurfaceContextV1,
    type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `@/modal` is the platform dialog boundary and is owned by the testkit mock.
 * `show`/`hide` are captured here so a test can drive the REAL
 * app-scope transient Interaction lifecycle — open, answer, abort, host unmount —
 * exactly as the app-shell owner drives it. `confirm` is captured too, so a
 * regression back to the retired `Modal.confirm` lifecycle is observable rather
 * than silent.
 */
const modalHarness = vi.hoisted(() => {
    let config: {
        props: { description?: string; confirmLabel?: string; destructive?: boolean; onConfirm(): void; onCancel(): void };
        onRequestClose(): void;
        onHostUnmount(): void;
        chrome?: { title?: string; testID?: string };
    } | null = null;
    let nextModalId = 'plugin-confirm-modal';
    return {
        show: vi.fn((next: unknown) => {
            config = next as typeof config;
            return nextModalId;
        }),
        hide: vi.fn(),
        confirm: vi.fn(async () => true),
        readConfig: () => {
            if (!config) throw new Error('no modal was shown');
            return config;
        },
        shown: () => config !== null,
        setNextModalId: (id: string) => { nextModalId = id; },
        reset: () => {
            config = null;
            nextModalId = 'plugin-confirm-modal';
        },
    };
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            show: modalHarness.show as never,
            hide: modalHarness.hide,
            confirm: modalHarness.confirm,
        },
    }).module;
});

const { createCanonicalPluginReactNativeHostApiAdapter } = await import(
    '@/components/plugins/reactNative/hostApi'
);
const { createAppPageActionHostApi: createPluginSurfaceActionHostApi } = await import('@/dev/testkit/harness/appPluginPage');
const {
    publishPresentationNotice,
    readPresentationNotice,
    readPresentationNotices,
    retirePresentationNotice,
} = await import('@/components/sessions/presentation/presentationNotices');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const { createPluginActionCurrentIntentHandler, preparePluginActionConfirmation } = await import('./pluginSurfaceFeedback');
const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
const [{ PluginActionContributionV2Schema}, { PluginJsonValueV2Schema}, { PluginProjectedActionV2Schema}, { normalizeActionsSettingsV1}] = await Promise.all([import('@happier-dev/protocol/plugins/actions/v2'), import('@happier-dev/protocol/plugins/contributions/jsonSchema'), import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/actions/actionSettings')]);
const { PLUGIN_MANIFEST: githubManifest } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
const { PLUGIN_MANIFEST: gitlabManifest } = await import('../../../../../../packages/plugins/scm-gitlab/src/manifest');
const { PLUGIN_MANIFEST: azureManifest } = await import('../../../../../../packages/plugins/scm-azure-devops/src/manifest');
const { PLUGIN_MANIFEST: bitbucketManifest } = await import('../../../../../../packages/plugins/scm-bitbucket/src/manifest');
const { GITLAB_TRIAGE_MUTATION_ACTION_IDS } = await import('../../../../../../packages/plugins/scm-gitlab/src/triage/contribution');
const { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS } = await import('../../../../../../packages/plugins/scm-azure-devops/src/triage/mutationActions');
const { BITBUCKET_TRIAGE_MUTATION_ACTION_IDS } = await import('../../../../../../packages/plugins/scm-bitbucket/src/triage/source/mutationContracts');
const { GithubPullRequestMergeInputV1Schema } = await import('../../../../../../packages/plugins/scm-github/src/triage/mutations/contracts');
const { mapGithubRun } = await import('../../../../../../packages/plugins/scm-github/src/actions/mapping');
const { ForgeCiActionInputSchemasV1 } = await import('@happier-dev/triage-protocol/ci/v1');
const { ForgeReleaseDraftPublishInputV1Schema } = await import('@happier-dev/triage-protocol/releases/v1');
const { createForgeReleaseV1Fixture } = await import('@happier-dev/triage-protocol/releases/testing/v1');
const { createTriageSourceV1Fixture } = await import('@happier-dev/triage-protocol/testing/v1');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { t } = await import('@/text');
const { createDirectTriageActionsTransport } = await import('../../../../../../packages/plugins/triage/src/ui/actions/actionsCommand');
const { TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol');
const { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
const { createTestkitAccountKv } = await import('../../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support');
const { TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol');

const surfaceContext: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'native-preview',
    surfaceId: 'surface_1',
    sessionId: 'session-1',
    placement: 'sessionPane',
    platform: 'ios',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const canonicalSurface = createPluginSurfaceContextFixture({
    mount: {
        kind: 'destination',
        destination: { pluginId: 'acme.preview', localId: 'native-preview' },
        container: 'rightPane',
    },
    target: { kind: 'session', sessionId: 'session-1' },
});

/**
 * Composed: the public SDK host API a generated RN surface holds, over the real
 * canonical adapter, over the real mounted host-API composition. Nothing between
 * the plugin call and Happier's own presentation/interaction owner is stubbed —
 * only `@/modal`, the platform dialog boundary, is substituted, and it answers
 * with a real user decision.
 */
function createMountedSurface(isCurrent?: () => boolean, dangerLevel: PluginProjectedActionV2['dangerLevel'] = 'writesLocal', actionLocalId = 'update', lifetimeSignal?: AbortSignal,
    review?: Pick<PluginProjectedActionV2, 'confirmation' | 'inputHints'>, accountLifetime?: ServerAccountScopeLifetime) {
    const action = PluginProjectedActionV2Schema.parse({
        pluginId: surfaceContext.pluginId, id: actionLocalId, occurrenceId: 'occurrence-1', title: 'Update preview',
        dangerLevel, scopes: ['global'], surfaces: ['ui'],
        ...(dangerLevel === 'safe' ? {} : { confirmation: { title: 'Update preview?', body: 'This changes local state.' } }),
        available: true, execution: { target: 'daemon' },
        ...review,
    });
    const host = createPluginSurfaceActionHostApi({
        surfaceContext,
        resolveContributedAction: ({ pluginId, localId }) => pluginId === action.pluginId && localId === action.id ? action : null,
        interactionRequester: {
            pluginId: 'acme.preview',
            contributionId: 'native-preview',
            occurrenceId: 'occurrence-1',
            invocationId: 'surface_1',
        },
        ...(isCurrent ? { isCurrent } : {}),
        ...(lifetimeSignal ? { resourceLifetimeSignal: lifetimeSignal } : {}),
        ...(accountLifetime ? { accountLifetime } : {}),
    });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: canonicalSurface,
        requestSurface: surfaceContext,
        handleRequest: host.handleRequest,
        installedMethods: host.installedMethods,
    });
    return { host, adapter, action };
}

/** The signed-in Account a page belongs to, until the person leaves it or its Home. */
function createAccount() {
    const cancels = new Set<() => void>();
    let current = true;
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'home', accountId: 'me' }, isCurrent: () => current,
        onRetire(cancel) { cancels.add(cancel); return { dispose() { cancels.delete(cancel); } }; },
    };
    return { lifetime, waiting: () => cancels.size, leave() { current = false; for (const cancel of [...cancels]) cancel(); } };
}

/**
 * Let the request cross the adapter, the mounted host API and the confirmation
 * owner so the dialog is actually on screen before a test answers it.
 */
async function openedDialog(previous?: ReturnType<typeof modalHarness.readConfig>): Promise<void> {
    const opened = () => modalHarness.shown() && modalHarness.readConfig() !== previous;
    for (let attempt = 0; attempt < 10 && !opened(); attempt += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 0); });
    }
    if (!opened()) throw new Error('the confirmation dialog never opened');
}

beforeEach(() => {
    modalHarness.show.mockClear();
    modalHarness.hide.mockClear();
    modalHarness.confirm.mockClear();
    modalHarness.reset();
    retirePresentationNotice();
});

afterEach(() => {
    retirePresentationNotice();
});

describe('mounted plugin surface feedback and confirmation (§3.4, UI-T21)', () => {
    it('asks again after a declined Unlink and keeps the retry independent of the old dialog', async () => {
        const storage = getStorage();
        const previous = storage.getState();
        const localId = TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1;
        const actionId = `acme.preview/actions/${localId}`;
        const lifetime = new AbortController();
        const firstOperation = new AbortController();
        const { host, adapter } = createMountedSurface(undefined, 'safe', localId, lifetime.signal);
        try {
            storage.setState(state => ({ ...state, settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } },
                }),
            } }));
            // This suite owns the real mounted question lifecycle. The registered
            // Unlink Action suite owns relation mutation; the retired direct
            // corpus-writing UI transport must not be resurrected here.
            const declined = adapter.api.admitAction(localId, undefined, { signal: firstOperation.signal });
            await openedDialog();
            const oldDialog = modalHarness.readConfig();
            oldDialog.props.onCancel();
            await expect(declined).resolves.toBe(false);

            const retry = adapter.api.admitAction(localId);
            let settled = false;
            void retry.then(() => { settled = true; }, () => { settled = true; });
            await openedDialog(oldDialog);
            // An exiting dialog can still deliver dismissal/unmount callbacks;
            // retiring the first operation must not withdraw the new question.
            oldDialog.onRequestClose();
            oldDialog.onHostUnmount();
            firstOperation.abort();
            await new Promise(resolve => { setTimeout(resolve, 0); });
            expect(settled).toBe(false);
            expect(lifetime.signal.aborted).toBe(false);
            modalHarness.readConfig().props.onConfirm();
            await expect(retry).resolves.toBe(true);
        } finally {
            adapter.dispose();
            host.dispose?.();
            storage.setState(previous);
        }
    });
    it('refuses a direct writer when its bound mount lifetime has ended', async () => {
        const controller = new AbortController();
        const { host, adapter } = createMountedSurface(undefined, 'safe', 'update', controller.signal);
        const writes: string[] = [];
        try {
            controller.abort();
            const writing = (async () => {
                if (await adapter.api.admitAction('update')) writes.push('saved');
            })();
            await expect(writing).rejects.toMatchObject({ code: 'unavailable' });
            expect(writes).toEqual([]);
            expect(modalHarness.shown()).toBe(false);
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });
    it.each(['off', 'ui_off', 'ask_first', 'allowed', 'default', 'decline', 'neighbour_off', 'agent_off'] as const)(
        'admits the real Account catalog writer without a daemon: %s', async (mode) => {
            const storage = getStorage();
            const previous = storage.getState();
            const localId = TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1;
            const actionId = `acme.preview/actions/${localId}`;
            const { host, adapter } = createMountedSurface(undefined, 'safe', localId);
            const account = createTestkitAccountKv();
            const transport = createDirectTriageActionsTransport(account.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), adapter.api);
            try {
                storage.setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({
                    v: 1,
                    actions: mode === 'neighbour_off' ? { 'acme.preview/actions/other': { enabled: false } } : {
                        [actionId]: mode === 'off' ? { enabled: false }
                            : mode === 'ui_off' ? { disabledSurfaces: ['ui'] }
                            : mode === 'agent_off' ? { disabledSurfaces: ['agent'] }
                            : mode === 'ask_first' || mode === 'decline' ? { approvalRequiredSurfaces: ['ui'] } : {},
                    },
                    ...(mode === 'allowed' || mode === 'off' || mode === 'ui_off' ? { approvalWaivedSurfaces: { [actionId]: ['ui'] } } : {}),
                }) } }));
                const before = await transport.read();
                const writing = transport.administer({ v: 1, kind: 'delete', actionId: before.actions[0]!.actionId, expectedRevision: before.revision });
                if (mode === 'off' || mode === 'ui_off') {
                    await expect(writing).rejects.toMatchObject({ code: 'denied' });
                } else {
                    if (mode === 'ask_first' || mode === 'decline') {
                        await openedDialog();
                        expect(account.read(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1)).toBeUndefined();
                        if (mode === 'decline') modalHarness.readConfig().props.onCancel();
                        else modalHarness.readConfig().props.onConfirm();
                    }
                    if (mode === 'decline') await expect(writing).resolves.toBeNull();
                    else await expect(writing).resolves.toMatchObject({ status: 'applied' });
                }
                const written = mode !== 'off' && mode !== 'ui_off' && mode !== 'decline';
                expect(account.read(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) !== undefined).toBe(written);
                if (written) expect((await transport.read()).actions[0]?.enabled).toBe(false);
                if (mode !== 'ask_first' && mode !== 'decline') expect(modalHarness.shown()).toBe(false);
            } finally {
                adapter.dispose();
                host.dispose?.();
                storage.setState(previous);
            }
        },
    );
    // Coordination 2026-11-10 10:44: consent consumes the admitted policy once.
    it.each(['off_after_question', 'abort', 'retire'] as const)('settles the admitted Account writer after %s', async (mode) => {
        const storage = getStorage();
        const previous = storage.getState();
        const localId = TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1;
        const actionId = `acme.preview/actions/${localId}`;
        const { host, adapter } = createMountedSurface(undefined, 'safe', localId);
        const account = createTestkitAccountKv();
        const transport = createDirectTriageActionsTransport(account.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), adapter.api);
        const controller = new AbortController();
        try {
            storage.setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } },
            }) } }));
            const before = await transport.read();
            const writing = transport.administer({ v: 1, kind: 'delete', actionId: before.actions[0]!.actionId, expectedRevision: before.revision }, { signal: controller.signal });
            // Observe rejection immediately as well, so an abort cannot become an unhandled promise.
            const settled = mode === 'off_after_question'
                ? expect(writing).resolves.toMatchObject({ status: 'applied' })
                : expect(writing).rejects.toMatchObject({ code: mode === 'retire' ? 'stale_surface' : 'unavailable' });
            await openedDialog();
            if (mode === 'abort') controller.abort();
            else if (mode === 'retire') host.dispose?.();
            else {
                storage.setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { [actionId]: { enabled: false } },
                }) } }));
                modalHarness.readConfig().props.onConfirm();
            }
            await settled;
            expect(account.read(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) !== undefined).toBe(mode === 'off_after_question');
        } finally {
            adapter.dispose();
            host.dispose?.();
            storage.setState(previous);
        }
    });

    it.each([
        { mode: 'Action off', actionId: 'acme.preview/actions/update', override: { enabled: false }, admitted: false },
        { mode: 'UI audience off', actionId: 'acme.preview/actions/update', override: { disabledSurfaces: ['ui'] }, admitted: false },
        { mode: 'neighbour off', actionId: 'acme.preview/actions/other', override: { enabled: false }, admitted: true },
        { mode: 'other audience off', actionId: 'acme.preview/actions/update', override: { disabledSurfaces: ['agent'] }, admitted: true },
    ])('refuses a disabled Action before a waived daemonless direct write: $mode', async ({ actionId, override, admitted }) => {
        const storage = getStorage();
        const previous = storage.getState();
        const { host, adapter } = createMountedSurface();
        const writes: string[] = [];
        try {
            storage.setState(state => ({ ...state, settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                    actions: { [actionId]: override },
                    approvalWaivedSurfaces: { 'acme.preview/actions/update': ['ui'] },
                }),
            } }));
            const result = (async () => {
                if (await adapter.api.confirm('Update?', { action: 'update' })) writes.push('saved');
            })();
            if (admitted) await result;
            else await expect(result).rejects.toMatchObject({ code: 'denied' });
            expect(writes).toEqual(admitted ? ['saved'] : []);
            expect(modalHarness.shown()).toBe(false);
        } finally {
            adapter.dispose();
            host.dispose?.();
            storage.setState(previous);
        }
    });

    it('refuses an Action-bound direct write when its declaration is unavailable', async () => {
        const { adapter } = createMountedSurface();
        await expect(adapter.api.confirm('Update?', { action: 'missing' })).rejects.toMatchObject({ code: 'unavailable' });
        expect(modalHarness.shown()).toBe(false);
        adapter.dispose();
    });
    it('uses Action policy for direct UI writes: waiver skips, safe Ask-first asks and decline prevents the write', async () => {
        const storage = getStorage();
        const previous = storage.getState();
        const setPolicy = (required: boolean) => storage.setState(state => ({
            ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1(required
                ? { v: 1, actions: { 'acme.preview/actions/update': { approvalRequiredSurfaces: ['ui'] } } }
                : { v: 1, approvalWaivedSurfaces: { 'acme.preview/actions/update': ['ui'] } }) },
        }));
        try {
            setPolicy(false);
            const waived = createMountedSurface();
            const waivedResult = waived.adapter.api.confirm('Update?', { action: 'update' }).catch(error => error);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(modalHarness.shown()).toBe(false);
            await expect(waivedResult).resolves.toBe(true);
            waived.adapter.dispose();
            setPolicy(true);
            const required = createMountedSurface(undefined, 'safe');
            let written = false;
            const write = (async () => {
                if (await required.adapter.api.confirm('Update?', { action: 'update' })) written = true;
            })();
            await openedDialog();
            expect(written).toBe(false);
            modalHarness.readConfig().props.onCancel();
            await write;
            expect(written).toBe(false);
            required.adapter.dispose();
        } finally {
            storage.setState(previous);
        }
    });
    it('advertises notify and confirm as installed methods', () => {
        const { host, adapter } = createMountedSurface();
        expect(host.installedMethods).toEqual(expect.arrayContaining(['notify', 'confirm']));
        expect(adapter.api.version().methods).toEqual(expect.arrayContaining(['notify', 'confirm']));
        adapter.dispose();
    });

    it('reaches the app presentation notice owner, not merely the handler', async () => {
        const { adapter } = createMountedSurface();
        await expect(adapter.api.notify('Preview refreshed', { severity: 'warning' })).resolves.toBeUndefined();

        // The observable is the owner's state, which the app's notice host
        // renders — not a spy on the handler.
        expect(readPresentationNotice()).toMatchObject({
            message: 'Preview refreshed',
            severity: 'warning',
        });
        adapter.dispose();
    });

    it('lets a plain notice stand when its page closes, and says nothing more for that page', async () => {
        const account = createAccount();
        const { host, adapter } = createMountedSurface(undefined, undefined, undefined, undefined, undefined, account.lifetime);
        await adapter.api.notify('Letter to our shops is as it was');
        host.dispose?.();
        expect(readPresentationNotices().map(notice => notice.message)).toEqual(['Letter to our shops is as it was']);
        await expect(adapter.api.notify('Too late')).rejects.toMatchObject({ code: 'stale_surface' });
        expect(readPresentationNotices()).toHaveLength(1);
        adapter.dispose();

        // The same page opened again says its own notice beside the one that still stands.
        const again = createMountedSurface(undefined, undefined, undefined, undefined, undefined, account.lifetime);
        await again.adapter.api.notify('Open day is as it was');
        expect(readPresentationNotices().map(notice => notice.message)).toEqual(['Letter to our shops is as it was', 'Open day is as it was']);
        again.host.dispose?.();
        again.adapter.dispose();
        // Nothing waits for the Account any more once the notices have gone.
        retirePresentationNotice();
        expect(account.waiting()).toBe(0);
    });

    it('takes a notice that offers a step away with its page', async () => {
        const { host, adapter } = createMountedSurface(undefined, undefined, undefined, undefined, undefined, createAccount().lifetime);
        await adapter.api.notify('Task deleted');
        publishPresentationNotice({ ...readPresentationNotice()!, undo: { label: 'Undo', run() {} } });
        host.dispose?.();
        expect(readPresentationNotice()).toBeNull();
        adapter.dispose();
    });

    it.each(['while the page is open', 'after the page has closed'])('takes its notice away at once when the Account or Home changes %s', async (when) => {
        const account = createAccount();
        const { host, adapter } = createMountedSurface(undefined, undefined, undefined, undefined, undefined, account.lifetime);
        await adapter.api.notify('Letter to our shops is as it was');
        if (when === 'after the page has closed') host.dispose?.();
        expect(readPresentationNotice()).not.toBeNull();
        account.leave();
        expect(readPresentationNotice()).toBeNull();
        host.dispose?.();
        adapter.dispose();
    });

    it('takes its notice away with a page that closes because the Account has gone', async () => {
        const account = createAccount();
        const { host, adapter } = createMountedSurface(undefined, undefined, undefined, undefined, undefined, { ...account.lifetime, onRetire: () => ({ dispose() {} }) });
        await adapter.api.notify('Letter to our shops is as it was');
        account.leave();
        host.dispose?.();
        expect(readPresentationNotice()).toBeNull();
        adapter.dispose();
    });

    it('reaches the cancellable app-shell confirmation owner and returns the user answer', async () => {
        const { adapter } = createMountedSurface();
        const confirmed = adapter.api.confirm('Delete the preview?', { title: 'Delete' });
        await openedDialog();

        // The owner, not a second lifecycle around `Modal.confirm`: the mounted
        // dialog is the app-shell confirmation, titled and described from the
        // plugin's own message.
        expect(modalHarness.confirm).not.toHaveBeenCalled();
        expect(modalHarness.readConfig().chrome?.testID).toBe('app-shell-transient-interaction-dialog');
        expect(modalHarness.readConfig().chrome?.title).toBe('Delete');
        expect(modalHarness.show.mock.calls[0]?.[0]).toMatchObject({
            props: { description: 'Delete the preview?' },
        });

        modalHarness.readConfig().props.onConfirm();
        await expect(confirmed).resolves.toBe(true);

        const declined = adapter.api.confirm('Delete the preview?');
        await openedDialog();
        // Without an author-supplied title the message is the dialog body, not a
        // duplicated heading.
        expect(modalHarness.readConfig().chrome?.title).toBeUndefined();
        modalHarness.readConfig().props.onCancel();
        await expect(declined).resolves.toBe(false);
        adapter.dispose();
    });

    it.each(['safe', 'writesLocal'] as const)('names an own-UI plugin confirmation by its Action (%s)', async (dangerLevel) => {
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'publish', occurrenceId: 'occurrence-1',
            title: 'Publish preview', dangerLevel, scopes: ['global'], surfaces: ['ui'],
            execution: { target: 'daemon' }, available: true,
            ...(dangerLevel === 'safe' ? {} : { confirmation: { title: 'Publish this preview?' } }),
        });
        const confirmation = await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input: {} });
        expect(confirmation?.confirmLabel).toBe('Publish preview');
        expect(confirmation?.destructive).toBe(false);
    });

    it.each(['Uploads the preview to the review server.', { key: 'preview.publish.description', fallback: 'Uploads the preview to the review server.' }])(
        'says what an Action asked about only by the person’s own setting does, as the plugin’s words (%s)', async (description) => {
        const parse = (extra: Record<string, unknown>) => PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'publish', occurrenceId: 'occurrence-1', title: 'Publish preview', description,
            dangerLevel: 'safe', scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true, ...extra,
        });
        const message = async (extra: Record<string, unknown>) =>
            (await preparePluginActionConfirmation({ isCurrent: () => true }, { action: parse(extra), input: {} }))?.message;
        expect(await message({})).toBe(t('approvals.fromPluginText', { text: 'Uploads the preview to the review server.' }));
        expect(await message({ description: 'Uploads it.\n\nCost: free\n' })).toBe(t('approvals.fromPluginText', { text: 'Uploads it. Cost: free' }));
        // A declared confirmation still speaks for itself.
        expect(await message({ dangerLevel: 'writesLocal', confirmation: { title: 'Publish?', body: 'Your team can see it.' } })).toBe('Your team can see it.');
    });

    it('does not repeat a title-only confirmation in its body above the reviewed fields', async () => {
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'connect', occurrenceId: 'occurrence-1',
            title: 'Connect database', dangerLevel: 'writesLocal', scopes: ['global'], surfaces: ['ui'],
            execution: { target: 'daemon' }, available: true,
            confirmation: { title: 'Connect this database?', inputFields: [{ path: 'label', title: 'Connection name' }] },
        });
        const confirmation = await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input: { label: 'Billing reports' } });
        expect(confirmation?.title).toBe('Connect this database?');
        expect(confirmation?.message).toBe('Connection name: Billing reports');
    });

    it('leaves every declared secret out of the confirmation, whether listed or a form field', async () => {
        const parse = (extra: Record<string, unknown>) => PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'connect', occurrenceId: 'occurrence-1',
            title: 'Save connection', dangerLevel: 'writesLocal', scopes: ['global'], surfaces: ['ui'],
            execution: { target: 'client', client: { artifactId: 'connections', exportName: 'activate' }, platforms: ['web'] }, available: true,
            confirmation: { title: 'Save this connection?', inputFields: [
                { path: 'label', title: 'Name' }, { path: 'token', title: 'Token' }, { path: 'password', title: 'Password' }, { path: 'proxy', title: 'Proxy' },
            ] },
            inputHints: { fields: [{ path: 'password', title: 'Password', widget: 'secret' }] }, ...extra,
        });
        const input = { label: 'Billing', token: 'listed-value', password: 'form-value', proxy: { host: 'proxy.test', key: 'nested-value' } };
        const message = async (action: PluginProjectedActionV2) =>
            (await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input }))?.message;

        const listed = await message(parse({ secretInputPaths: ['token', 'proxy.key'] }));
        expect(listed).toContain('Name: Billing');
        expect(listed).toContain('proxy.test');
        for (const secret of ['listed-value', 'nested-value', 'form-value']) expect(listed).not.toContain(secret);

        // A computer's projection doesn't carry the listed paths. Its Actions keep their confirmation and hide form secrets.
        const withoutList = await message(parse({}));
        expect(withoutList).toContain('Name: Billing');
        expect(withoutList).not.toContain('form-value');
    });

    it('marks a destructive or irreversible Action confirmation destructive', async () => {
        const parse = (extra: Record<string, unknown>) => PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'clear', occurrenceId: 'occurrence-1', title: 'Clear preview',
            scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true,
            confirmation: { title: 'Delete the preview?' }, dangerLevel: 'writesLocal', ...extra,
        });
        for (const action of [parse({ dangerLevel: 'destructive' }), parse({ irreversible: true })]) {
            expect((await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input: {} }))?.destructive).toBe(true);
        }
        const requestCurrentIntent = createPluginActionCurrentIntentHandler({
            requester: { pluginId: 'acme.preview', contributionId: 'clear', occurrenceId: 'occurrence-1', invocationId: 'surface-1' },
            isCurrent: () => true,
        });
        const pending = requestCurrentIntent({ action: parse({ dangerLevel: 'destructive' }), input: {}, fingerprint: 'clear-1', surface: 'ui', invocationSurface: 'ui' });
        await openedDialog();
        expect(modalHarness.readConfig().props.destructive).toBe(true);
        modalHarness.readConfig().props.onConfirm();
        await expect(pending).resolves.toMatchObject({ status: 'approved' });
    });

    it('shows the bound Session even when the supplied presentation names a different Session', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1, TriageRunConfiguredActionInputV1Schema } = await import('../../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol');
        const { TRIAGE_DEFAULT_ACTIONS_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
        const { testkitEntryRef } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
        const { createTriageEntrySessionStartController } = await import('../../../../../../packages/plugins/triage/src/sessions/entrySessionStartController');
        const declaration = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === TRIAGE_RUN_CONFIGURED_ACTION_LOCAL_ID_V1);
        if (!declaration?.confirmation) throw new Error('Expected the Triage Send confirmation');
        const action = PluginProjectedActionV2Schema.parse({
            id: declaration.id, title: declaration.title, dangerLevel: declaration.dangerLevel, surfaces: declaration.surfaces,
            execution: declaration.execution, confirmation: declaration.confirmation,
            pluginId: PLUGIN_MANIFEST.id, occurrenceId: 'triage-account', scopes: ['global'], available: true,
        });
        const session = { serverId: 'home-a', sessionId: 'raw-session-id' };
        const owner = createTriageEntrySessionStartController({ readSession: async () => ({
            ...session, title: 'Release checks', hasExplicitStopHold: true,
            lifecycle: 'inactive', runtime: 'unknown', operational: 'idle',
            workStatus: { state: 'idle', bucket: 'idle', tone: 'muted' },
        }) } as unknown as Parameters<typeof createTriageEntrySessionStartController>[0]);
        try {
            const entryRef = testkitEntryRef();
            const prepared = await owner.getSnapshot().prepareAction({
                action: { ...TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!, label: 'Repair the regression' },
                destinationChoice: 'existingSession', entryRef, display: { scopeLabel: 'example/repository', locator: { v: 1 } },
                sourceInstance: { source: entryRef.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
                presentation: { label: 'Example issue' },
            }, { signal: new AbortController().signal }, session);
            if (!prepared?.input) throw new Error('Expected an exact review input');
            const requestCurrentIntent = createPluginActionCurrentIntentHandler({
                requester: { pluginId: PLUGIN_MANIFEST.id, contributionId: action.id, occurrenceId: action.occurrenceId, invocationId: 'surface-1' },
                isCurrent: () => true,
            });
            const input = TriageRunConfiguredActionInputV1Schema.parse(prepared.input);
            if (!input.sendPresentation) throw new Error('Expected a Send presentation');
            const pending = requestCurrentIntent({ action, input: {
                ...input, sendPresentation: { ...input.sendPresentation, sessionTitle: 'Different Session' },
            }, fingerprint: 'send-1', surface: 'ui', invocationSurface: 'ui' });
            await openedDialog();
            const { props, chrome } = modalHarness.readConfig();
            expect(chrome?.title).toBe('Send to this Session?');
            expect(props.confirmLabel).toBe('Send');
            expect(props.description).toContain('no new Session starts.');
            expect(props.description).toContain('Action: Fix');
            expect(props.description).not.toContain('Configured action:');
            expect(props.description).toContain(session.sessionId);
            expect(props.description).not.toContain('Different Session');
            expect(props.description).toContain('Session status: Stopped by a person');
            props.onConfirm();
            await expect(pending).resolves.toMatchObject({ status: 'approved' });
        } finally { owner.dispose(); }
    });

    it('retains the unavailable presentation settlement and its interaction request', async () => {
        const requestCurrentIntent = createPluginActionCurrentIntentHandler({
            requester: { pluginId: 'acme.preview', contributionId: 'publish', occurrenceId: 'occurrence-1', invocationId: 'surface-1' },
            isCurrent: () => true,
        });
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'acme.preview', id: 'publish', occurrenceId: 'occurrence-1', title: 'Publish',
            scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
        });
        const pending = requestCurrentIntent({ action, input: {}, fingerprint: 'publish-1', surface: 'ui', invocationSurface: 'ui' });
        await openedDialog();
        modalHarness.readConfig().onHostUnmount();
        await expect(pending).resolves.toMatchObject({ status: 'unavailable', code: 'plugin_action_current_intent_unavailable',
            data: { details: { currentIntentPresentation: { status: 'unavailable', requestId: expect.any(String) } } } });
    });

    it('presents an Action confirmation through the plugin\'s admitted translation bundle', async () => {
        // The declaration carries `{ key, fallback }`. Reading `.fallback`
        // pinned every admitted plugin to its authored English wording, which
        // the projected bundle is the only authority able to replace.
        const requestCurrentIntent = createPluginActionCurrentIntentHandler({
            requester: {
                pluginId: 'acme.preview',
                contributionId: 'publish',
                occurrenceId: 'occurrence-1',
                invocationId: 'surface_1',
            },
            isCurrent: () => true,
            pluginUiProjection: {
                ...EMPTY_PLUGIN_UI_PROJECTION,
                translationsByPluginId: {
                    'acme.preview': {
                        pluginId: 'acme.preview',
                        bundles: {
                            en: {
                                'acme.publish.title': 'Publish this preview?',
                                'acme.publish.body': 'It becomes visible to your team.',
                                'acme.publish.verb': 'Publish',
                                'acme.publish.previous': 'Previous preview',
                            },
                        },
                    },
                },
            } as never,
        });

        const pending = requestCurrentIntent({
            action: {
                id: 'publish',
                pluginId: 'acme.preview',
                title: 'Publish',
                scopes: ['session'],
                surfaces: ['ui'],
                execution: { target: 'client' },
                dangerLevel: 'safe',
                available: true,
                confirmVerb: { key: 'acme.publish.verb', fallback: 'Post' },
                irreversible: true,
                confirmation: {
                    title: { key: 'acme.publish.title', fallback: 'Publish?' },
                    body: { key: 'acme.publish.body', fallback: 'Are you sure?' },
                    inputFields: [{ path: 'previous', title: { key: 'acme.publish.previous', fallback: 'Previous' } }],
                },
            } as never,
            fingerprint: 'publish-1',
            input: { previous: null },
            surface: 'ui',
            invocationSurface: 'ui',
        });
        await openedDialog();

        expect(modalHarness.readConfig().chrome?.title).toBe('Publish this preview?');
        expect(modalHarness.show.mock.calls[0]?.[0]).toMatchObject({
            props: { description: 'It becomes visible to your team.\n\nPrevious preview: null', confirmLabel: 'Publish' },
        });
        modalHarness.readConfig().props.onConfirm();
        await expect(pending).resolves.toMatchObject({ status: 'approved' });
    });

    it('discloses the Stop notice in Triage’s existing Send dialog only when preparation supplies it', async () => {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const declaration = PLUGIN_MANIFEST.contributes?.actions?.find(action => action.id === 'sessions/run-configured-v1');
        if (!declaration?.confirmation) throw new Error('Expected the Triage Send confirmation');
        const { host, adapter } = createMountedSurface(undefined, 'writesLocal', 'send', undefined, {
            confirmation: PluginProjectedActionV2Schema.shape.confirmation.parse(declaration.confirmation),
        });
        try {
            const pending = adapter.api.admitAction('send', { recipientStopNotice: 'Stopped by a person' });
            await openedDialog();
            const dialog = modalHarness.readConfig();
            expect(dialog.props.description?.split('\n')).toContain('Session status: Stopped by a person');
            dialog.props.onConfirm();
            await expect(pending).resolves.toBe(true);

            const ordinary = adapter.api.admitAction('send', {});
            await openedDialog(dialog);
            expect(modalHarness.readConfig().props.description).not.toContain('Stopped by a person');
            modalHarness.readConfig().props.onCancel();
            await expect(ordinary).resolves.toBe(false);
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('shows exact reviewed input labels and omits absent and confidential operands', async () => {
        const { host, adapter } = createMountedSurface(undefined, 'writesLocal', 'merge', undefined, {
            inputHints: { fields: [{ path: 'privateToken', title: 'Token', widget: 'secret' }] },
            confirmation: { title: 'Merge?', body: 'This cannot be undone.', inputFields: [
                { path: 'skippedRequirements.[].label', title: { key: 'merge.skipping', fallback: 'Skipping' } },
                { path: 'privateToken', title: 'Token' },
            ] },
        });
        try {
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            for (const [input, description] of [
                [{ skippedRequirements: [{ id: 'ci', label: 'CI / Linux' }, { id: 'review', label: 'Required review' }], privateToken: 'never-disclose' },
                    'This cannot be undone.\n\nSkipping: CI / Linux, Required review'],
                [{}, 'This cannot be undone.'],
            ] satisfies ReadonlyArray<readonly [PluginUiJsonValueV1, string]>) {
                const pending = adapter.api.admitAction('merge', input);
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                expect(modalHarness.show.mock.calls.at(-1)?.[0]).toMatchObject({ props: { description } });
                modalHarness.readConfig().props.onConfirm();
                await expect(pending).resolves.toBe(true);
            }
            expect(modalHarness.show).toHaveBeenCalledTimes(2);
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('names every declared operand: saved content by its title or a plain reason, and never leaves one out', async () => {
        const { host, adapter } = createMountedSurface(undefined, 'writesLocal', 'draw', undefined, {
            confirmation: { title: 'Draw again?', inputFields: [
                { path: 'target.ref', title: 'Design' }, { path: 'engines', title: 'Engines' }, { path: 'cursor', title: 'Position' },
            ] },
        });
        const engine = (modelId: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
                providerConnectionId: 'pc-router', modelId } } });
        const storage = getStorage();
        const original = storage.getState();
        try {
            storage.setState({ profileScope: { serverId: 'home', accountId: 'viewer' }, artifacts: { ...original.artifacts, 'library-home': { id: 'library-home', title: 'Library home', isDecrypted: true } as never } });
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            // The Home knows a design this App has not opened yet; one that isn't shared stays unnamed.
            const { sync } = await import('@/sync/syncEngine');
            vi.spyOn(sync, 'refreshArtifactsByIds').mockImplementation(async ids => {
                if (ids.includes('just-drawn')) storage.setState(state => ({ artifacts: { ...state.artifacts,
                    'just-drawn': { id: 'just-drawn', title: 'Just drawn', isDecrypted: true } as never } }));
            });
            for (const [artifactId, name] of [['library-home', 'Library home'], ['just-drawn', 'Just drawn'], ['not-shared', t('approvals.referenceNameUnavailable')]] as const) {
                const pending = adapter.api.admitAction('draw', { target: { ref: { serverId: 'home', artifactId }, revision: { headerVersion: 1, bodyVersion: 1 } },
                    engines: [engine('flash'), engine('pro')], cursor: { v: 1 } });
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                // `cursor` holds only a schema version: with nothing readable in it, its exact value stays.
                expect(JSON.stringify(modalHarness.show.mock.calls.at(-1)?.[0])).toContain(
                    JSON.stringify(`Design: ${name}\nEngines: flash, pro\nPosition: {"v":1}`).slice(1, -1));
                previous.props.onConfirm();
                await expect(pending).resolves.toBe(true);
            }
        } finally {
            storage.setState({ profileScope: original.profileScope, artifacts: original.artifacts });
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('names the connected account and the computer, and reads a moment as a date', async () => {
        const { host, adapter } = createMountedSurface(undefined, 'writesRemote', 'schedule', undefined, {
            confirmation: { title: 'Schedule?', inputFields: [
                { path: 'account', title: 'Connected Account' }, { path: 'scheduledAt', title: 'Scheduled time' },
                { path: 'project.machineId', title: 'Machine' },
            ] },
        });
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const storage = getStorage();
        const original = storage.getState();
        const service = { pluginId: 'happier.social', localId: 'mastodon' };
        const scheduledAt = 1798448400000;
        try {
            storage.setState({ profileScope: { serverId: 'home', accountId: 'viewer' },
                machineListByServerId: { home: [createMachineFixture({ id: 'machine-1', metadata: { displayName: 'Studio' } as never })] },
                profile: { ...profileDefaults, id: 'viewer', connectedAccountsV4: [
                    { ref: { service, accountId: 'mine' }, displayName: 'Release news', status: 'connected' } as never] } });
            const pending = adapter.api.admitAction('schedule', { account: { service, accountId: 'mine' }, scheduledAt,
                project: { machineId: 'machine-1', directory: '/work/site' } });
            await openedDialog();
            const dialog = modalHarness.readConfig();
            expect(dialog.props.description).toBe(
                `Connected Account: Mastodon · Release news\nScheduled time: ${formatAsOfTime(scheduledAt)}\nMachine: Studio`);
            dialog.props.onConfirm();
            await expect(pending).resolves.toBe(true);
        } finally {
            storage.setState({ profileScope: original.profileScope, profile: original.profile, machineListByServerId: original.machineListByServerId });
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('names a declared Session and each of several designs, never by an id', async () => {
        const { host, adapter } = createMountedSurface(undefined, 'writesLocal', 'implement', undefined, {
            confirmation: { title: 'Implement?', inputFields: [
                { path: 'sessionId', title: 'Session' }, { path: 'variants.[].ref', title: 'With parts from' },
            ] },
        });
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const storage = getStorage();
        const original = storage.getState();
        const design = (id: string, title: string) => ({ [id]: { id, title, isDecrypted: true } as never });
        try {
            const session = createSessionFixture({ id: 'checkout-session', serverId: 'home',
                metadata: { path: '/repo', host: 'dev', summary: { text: 'Checkout page', updatedAt: 1 } } });
            storage.setState({ profileScope: { serverId: 'home', accountId: 'viewer' }, sessions: { [session.id]: session },
                artifacts: { ...original.artifacts, ...design('calm', 'Calm home'), ...design('bold', 'Bold home') } });
            const variants = ['calm', 'bold'].map(artifactId => ({ ref: { serverId: 'home', artifactId } }));
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            for (const [sessionId, name] of [[session.id, 'Checkout page'], ['unread-session', t('approvals.referenceNameUnavailable')]] as const) {
                const pending = adapter.api.admitAction('implement', { sessionId, variants });
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                expect(previous.props.description).toBe(`Session: ${name}\nWith parts from: Calm home, Bold home`);
                previous.props.onConfirm();
                await expect(pending).resolves.toBe(true);
            }
        } finally {
            storage.setState({ profileScope: original.profileScope, artifacts: original.artifacts, sessions: original.sessions });
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('discloses the same explicit null and array in mounted and retained reviews', async () => {
        const { host, adapter, action } = createMountedSurface(undefined, 'writesLocal', 'update', undefined, {
            confirmation: { title: 'Update?', body: 'Review the preview changes.', inputFields: [
                { path: 'previous', title: 'Previous preview' },
                { path: 'targets', title: 'Targets' },
            ] },
        });
        try {
            const input = { previous: null, targets: ['Linux, macOS', 'Windows'] };
            const retained = describeApprovalRequestFields({
                kind: 'plugin_target_action', input, inputFields: action.confirmation?.inputFields, secretInputPaths: [],
            });
            const retainedRows = retained.rows.flatMap(row =>
                row.kind === 'value' && !row.technical ? [`${row.title}: ${row.value}`] : []);
            expect(retainedRows).toEqual(['Previous preview: null', 'Targets: ["Linux, macOS","Windows"]']);

            const pending = adapter.api.admitAction('update', input);
            await openedDialog();
            const mountedRows = modalHarness.readConfig().props.description?.split('\n\n')[1]?.split('\n');
            modalHarness.readConfig().props.onConfirm();
            await expect(pending).resolves.toBe(true);
            expect(mountedRows).toEqual(retainedRows);
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('presents the declared GitHub merge targets and exact skipped requirements for each invocation', async () => {
        const declaration = PluginActionContributionV2Schema.parse(githubManifest.contributes.actions?.find(
            action => action.id === 'github/pull-request/merge',
        ));
        // Consume the real declaration rather than reproducing its presentation
        // fields in the fixture. Only the mounted test plugin identity differs.
        const { host, adapter } = createMountedSurface(undefined, declaration.dangerLevel, declaration.id, undefined, {
            confirmation: declaration.confirmation,
        });
        const base = {
            v: 1,
            instance: createTriageSourceV1Fixture().configuredInstance,
            localRef: { kindId: 'pull-request', collisionScope: 'github:4210', entryId: '1284' },
            routingToken: 'example/project', headRevision: 'a'.repeat(40), mergeMethod: 'squash',
            baseBranch: 'release/2', stripAgentCoAuthorTrailers: true,
        };
        const first = GithubPullRequestMergeInputV1Schema.parse({ ...base, intent: 'withoutWaiting', skippedRequirements: [
            { kind: 'check', id: 'ci-linux', label: 'CI / Linux' },
            { kind: 'review', id: 'review', label: 'Required review' },
        ] });
        const second = GithubPullRequestMergeInputV1Schema.parse({ ...base, routingToken: 'example/other',
            localRef: { ...base.localRef, entryId: '2048' }, headRevision: 'b'.repeat(40), mergeMethod: 'rebase',
            intent: 'withoutWaiting', skippedRequirements: [{ kind: 'check', id: 'ci-windows', label: 'CI / Windows' }],
        });
        const normal = GithubPullRequestMergeInputV1Schema.parse(base);
        try {
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            for (const [input, accepted, included, excluded] of [
                [first, false, ['example/project', '1284', 'a'.repeat(40), 'squash', 'Base branch: release/2', 'Remove agent co-author credits: Yes', 'CI / Linux', 'Required review'], ['CI / Windows']],
                [second, true, ['example/other', '2048', 'b'.repeat(40), 'rebase', 'CI / Windows'], ['CI / Linux', 'Required review']],
                [normal, false, ['example/project', '1284', 'a'.repeat(40), 'squash'], ['CI / Linux', 'CI / Windows', 'Required review']],
            ] as const) {
                const pending = adapter.api.admitAction(declaration.id, PluginJsonValueV2Schema.parse(input));
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                const description = previous.props.description;
                if (accepted) previous.props.onConfirm();
                else previous.props.onCancel();
                await expect(pending).resolves.toBe(accepted);
                for (const value of included) expect(description).toContain(value);
                for (const value of excluded) expect(description).not.toContain(value);
            }
            expect(modalHarness.show).toHaveBeenCalledTimes(3);
            expect(modalHarness.confirm).not.toHaveBeenCalled();
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it.each([
        ['GitHub', githubManifest, 'github/pull-request/submit-review', { routingToken: 'example/project' }],
        ['GitLab', gitlabManifest, GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestSubmitReview, { routingToken: 'example/project' }],
        ['Azure DevOps', azureManifest, AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.submitReview, { routingToken: 'example/project' }],
        ['Bitbucket', bitbucketManifest, BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.submitReview, { lastKnownLocator: { v: 1, routingToken: 'example/project' } }],
    ] as const)('asks one short question about a %s review the person just composed, and reads it back in full elsewhere', async (_name, manifest, actionId, route) => {
        const declaration = PluginActionContributionV2Schema.parse(manifest.contributes.actions?.find(
            action => action.id === actionId,
        ));
        const { host, adapter } = createMountedSurface(undefined, declaration.dangerLevel, declaration.id, undefined, {
            confirmation: declaration.confirmation,
        });
        const instance = createTriageSourceV1Fixture().configuredInstance;
        if (!instance.locator) throw new Error('Expected a source with a locator');
        const { displayLabel } = instance.locator;
        const localRef = { kindId: 'pull-request', collisionScope: 'github:4210', entryId: '1284' };
        const comment = (id: string) => ({ happierCommentId: id, expectedServerRevision: 1,
            anchor: { kind: 'line', filePath: 'src/a.ts', line: 3, side: 'after' },
            snapshot: { kind: 'text', selectedLines: ['a'], beforeContext: [], afterContext: [], selectedLinesHash: 'selected',
                contextWindowHash: 'context', capturedAt: 1, fileLength: 20, source: 'committed', isUncommitted: false, isUntracked: false,
                truncated: false, hasBidiControls: false, likelyMinified: false,
                diffContext: { side: 'after', baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40) } },
            body: `**High · Problem ${id}**\n\n<details>\n\n\`\`\`diff\n+fix\n\`\`\`\n\n</details>` });
        const input = PluginJsonValueV2Schema.parse({
            v: 1, instance, localRef, ...route,
            publicationPlan: {
                target: { providerId: 'github', configuredAccountId: 'account-1', subtarget: null,
                    entryRef: { sourceId: 'happier.scm.github/github-forge', ...localRef } },
                baseRevision: 'b'.repeat(40), headRevision: 'a'.repeat(40),
                entries: [comment('one'), comment('two')],
                verdict: { kind: 'comment', body: '## Review\n\nTwo **problems** remain.' },
            },
        });
        try {
            const pending = adapter.api.admitAction(declaration.id, input);
            await openedDialog(undefined);
            const asked = modalHarness.readConfig();
            // The form behind the question shows every comment, the summary and the commit it was reviewed at.
            expect(asked.chrome?.title).toBe('Publish 2 comments?');
            expect(asked.props.confirmLabel).toBe('Publish 2 comments');
            expect(asked.props.description?.split('\n')).toEqual([
                expect.stringMatching(new RegExp(`^example/project #1284 · [^:]+: ${displayLabel}$`)),
                'Comments: 2 · Verdict: Comment',
            ]);
            asked.props.onCancel();
            await expect(pending).resolves.toBe(false);
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
        // A spoken question reaches someone who did not see the form.
        const action = PluginProjectedActionV2Schema.parse({
            pluginId: 'happier.scm.github', id: declaration.id, occurrenceId: 'occurrence-1', title: 'Submit review',
            dangerLevel: declaration.dangerLevel, scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' },
            available: true, confirmation: declaration.confirmation,
        });
        const spoken = await preparePluginActionConfirmation({ isCurrent: () => true }, { action, input });
        expect(spoken?.message).toContain('Problem one');
        expect(spoken?.message).toContain('Problem two');
        expect(spoken?.message).toContain('a'.repeat(40));
    });

    it('presents the declared GitHub fork contributor, commit and exact run in one confirmation per invocation', async () => {
        const declaration = PluginActionContributionV2Schema.parse(githubManifest.contributes.actions?.find(
            action => action.id === 'github/actions/fork-run-approve',
        ));
        const { host, adapter } = createMountedSurface(undefined, declaration.dangerLevel, declaration.id, undefined, {
            confirmation: declaration.confirmation,
        });
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/project' } as const;
        const reviewed = [
            { id: 1284, attempt: 2, contributor: 'alice', source: 'alice/project', sha: 'a'.repeat(40) },
            { id: 2048, attempt: 3, contributor: 'bob', source: 'bob/project', sha: 'b'.repeat(40) },
        ].map(facts => {
            const run = mapGithubRun({ id: facts.id, run_attempt: facts.attempt, head_sha: facts.sha,
                repository: { full_name: repository.repository }, head_repository: { full_name: facts.source },
                actor: { login: facts.contributor }, event: 'pull_request', status: 'action_required', conclusion: null,
            }, repository);
            if (!run.headSha || !run.forkApproval?.contributor || !run.forkApproval.sourceRepository) {
                throw new Error('The native run did not establish reviewed fork facts');
            }
            return ForgeCiActionInputSchemasV1.approveForkRun.parse({ repository: run.ref.repository, runId: run.ref.runId,
                attempt: run.currentAttempt?.attemptId, headSha: run.headSha, contributor: run.forkApproval.contributor,
                sourceRepository: run.forkApproval.sourceRepository });
        });
        const execute = vi.fn();
        try {
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            for (const [index, input] of reviewed.entries()) {
                const accepted = index === 1;
                const pending = adapter.api.admitAction(declaration.id, PluginJsonValueV2Schema.parse(input));
                const guarded = pending.then(confirmed => { if (confirmed) execute(input); return confirmed; });
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                const description = previous.props.description;
                if (accepted) previous.props.onConfirm();
                else previous.props.onCancel();
                await expect(guarded).resolves.toBe(accepted);
                expect(execute).toHaveBeenCalledTimes(accepted ? 1 : 0);
                for (const value of [repository.repository, input.runId, input.headSha, input.contributor, input.sourceRepository.repository]) {
                    expect(description).toContain(value);
                }
                const other = reviewed[index === 0 ? 1 : 0]!;
                for (const value of [other.runId, other.headSha, other.contributor, other.sourceRepository.repository]) {
                    expect(description).not.toContain(value);
                }
                expect(modalHarness.show).toHaveBeenCalledTimes(index + 1);
            }
            expect(execute).toHaveBeenCalledWith(reviewed[1]);
            expect(modalHarness.confirm).not.toHaveBeenCalled();
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('presents each exact reviewed release in one host dialog and cancellation prevents publication', async () => {
        const declaration = PluginActionContributionV2Schema.parse(githubManifest.contributes.actions?.find(
            action => action.id === 'github/releases/draft-publish',
        ));
        const { host, adapter } = createMountedSurface(undefined, declaration.dangerLevel, declaration.id, undefined, {
            confirmation: declaration.confirmation,
        });
        const inputs = [
            { id: '71', repo: 'acme/private', tag: 'v71', target: 'release/71', title: 'Private release', notes: 'First reviewed notes',
                prerelease: false, latest: 'false', visibility: 'private' as const, immutable: true, asset: '701', name: 'first.zip', size: 12345 },
            { id: '82', repo: 'acme/public', tag: 'v82', target: 'release/82', title: 'Public preview', notes: 'Second reviewed notes',
                prerelease: true, latest: 'legacy', visibility: 'public' as const, immutable: undefined, asset: '802', name: 'second.tgz', size: 67890 },
        ].map(facts => {
            const reviewed = createForgeReleaseV1Fixture({
                repository: { kind: 'github', deployment: 'https://github.com', repository: facts.repo },
                releaseId: facts.id, tagName: facts.tag, targetCommitish: facts.target, name: facts.title, body: facts.notes,
                prerelease: facts.prerelease, repositoryVisibility: facts.visibility,
                ...(facts.immutable === undefined ? {} : { immutable: facts.immutable }),
                assets: { rows: [{ assetId: facts.asset, name: facts.name, label: null, contentType: 'application/octet-stream',
                    size: facts.size, state: 'uploaded' }], omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null },
            });
            return ForgeReleaseDraftPublishInputV1Schema.parse({ repository: reviewed.repository, repositoryId: reviewed.repositoryId,
                releaseId: reviewed.releaseId, reviewed, makeLatest: facts.latest });
        });
        const execute = vi.fn();
        try {
            let previous: ReturnType<typeof modalHarness.readConfig> | undefined;
            for (const [index, input] of inputs.entries()) {
                const accepted = index === 1;
                const pending = adapter.api.admitAction(declaration.id, PluginJsonValueV2Schema.parse(input));
                const guarded = pending.then(confirmed => { if (confirmed) execute(input); return confirmed; });
                await openedDialog(previous);
                previous = modalHarness.readConfig();
                const description = previous.props.description;
                expect(execute).not.toHaveBeenCalled();
                if (accepted) previous.props.onConfirm();
                else previous.props.onCancel();
                await expect(guarded).resolves.toBe(accepted);
                expect(execute).toHaveBeenCalledTimes(accepted ? 1 : 0);
                for (const value of [input.reviewed.repository.deployment, input.reviewed.repository.repository, input.releaseId,
                    input.reviewed.tagName, input.reviewed.targetCommitish, input.reviewed.name!, input.reviewed.body!,
                    `Prerelease: ${input.reviewed.prerelease ? 'Yes' : 'No'}`, `Latest choice: ${input.makeLatest}`,
                    `Repository visibility: ${input.reviewed.repositoryVisibility}`, input.reviewed.assets.rows[0]!.assetId,
                    input.reviewed.assets.rows[0]!.name, String(input.reviewed.assets.rows[0]!.size)]) {
                    expect(description).toContain(value);
                }
                if (input.reviewed.immutable === undefined) expect(description).not.toContain('Immutable policy:');
                else expect(description).toContain('Immutable policy: Yes');
                const other = inputs[index === 0 ? 1 : 0]!;
                for (const value of [other.reviewed.repository.repository, other.reviewed.tagName, other.reviewed.body!,
                    other.reviewed.assets.rows[0]!.name]) expect(description).not.toContain(value);
                expect(modalHarness.show).toHaveBeenCalledTimes(index + 1);
            }
            expect(execute).toHaveBeenCalledWith(inputs[1]);
            expect(modalHarness.confirm).not.toHaveBeenCalled();
        } finally {
            adapter.dispose();
            host.dispose?.();
        }
    });

    it('a declined confirmation prevents the effect', async () => {
        // The deciding shape for an author: `confirm` resolves the user's answer
        // rather than throwing, so the guarded effect is simply not run.
        const { adapter } = createMountedSurface();
        const effect = vi.fn();

        const pending = adapter.api.confirm('Delete the preview?');
        await openedDialog();
        modalHarness.readConfig().props.onCancel();
        if (await pending) effect();

        expect(effect).not.toHaveBeenCalled();
        expect(readPresentationNotice()).toBeNull();
        adapter.dispose();
    });

    it('retires a confirmation that is still pending when the surface retires', async () => {
        // The r0.9 defect: currentness was checked only BEFORE the dialog opened,
        // so a surface that retired while the user was still deciding received a
        // boolean settlement it had no authority to act on.
        const { host, adapter } = createMountedSurface();
        const pending = adapter.api.confirm('Delete the preview?', { title: 'Delete' });
        await openedDialog();

        host.dispose?.();

        // Dismissed, and a late answer from the still-rendered dialog is inert.
        expect(modalHarness.hide).toHaveBeenCalledWith('plugin-confirm-modal');
        modalHarness.readConfig().props.onConfirm();

        // The author learns the UI could not deliver an answer. A bare `false`
        // here would read as a decline the user never made.
        await expect(pending).rejects.toMatchObject({ code: 'stale_surface' });
        adapter.dispose();
    });

    it('withdraws a confirmation the author cancelled without reporting a decline', async () => {
        // `PluginCancellationOptions` is a promise the host owes for the WHOLE
        // in-flight window. Checking the author's signal only before opening the
        // dialog left a cancelled confirmation on screen waiting for an answer
        // nobody could act on, and the question could still settle afterwards.
        const { adapter } = createMountedSurface();
        const controller = new AbortController();
        const pending = adapter.api.confirm('Delete the preview?', {
            title: 'Delete',
            signal: controller.signal,
        });
        const settled = pending.then(
            (confirmed) => ({ kind: 'resolved' as const, confirmed }),
            (error: unknown) => ({ kind: 'rejected' as const, error }),
        );
        await openedDialog();

        controller.abort();

        // The canonical confirmation owner dismisses it, ...
        expect(modalHarness.hide).toHaveBeenCalledWith('plugin-confirm-modal');
        // ... and a late answer from the still-rendered dialog is inert.
        modalHarness.readConfig().props.onConfirm();

        const outcome = await settled;
        // Never `false`: the author withdrawing the question is not the user
        // saying no, and collapsing the two would have the plugin act on a
        // decline that never happened.
        expect(outcome).not.toMatchObject({ kind: 'resolved' });
        expect(outcome).toMatchObject({
            kind: 'rejected',
            error: { code: 'unavailable' },
        });
        adapter.dispose();
    });

    it('still returns the user answer when a supplied signal never aborts', async () => {
        // Negative control for the case above: holding a cancellation signal is
        // not itself a cancellation, so a real decline stays a `false` answer.
        const { adapter } = createMountedSurface();
        const controller = new AbortController();
        const pending = adapter.api.confirm('Delete the preview?', { signal: controller.signal });
        await openedDialog();

        modalHarness.readConfig().props.onCancel();

        await expect(pending).resolves.toBe(false);
        expect(modalHarness.hide).not.toHaveBeenCalled();
        adapter.dispose();
    });

    it('treats a late answer from a superseded generation as unavailable, not a decline', async () => {
        // Generation replacement retires the mount without disposing this host
        // API, so the dialog stays on screen: the answer must still not settle.
        let current = true;
        const { adapter } = createMountedSurface(() => current);
        const pending = adapter.api.confirm('Delete the preview?');
        await openedDialog();

        current = false;
        modalHarness.readConfig().props.onConfirm();

        await expect(pending).rejects.toMatchObject({ code: 'stale_surface' });
        adapter.dispose();
    });

    it('separates a confirmation the host could not present from a decline', async () => {
        modalHarness.setNextModalId('');
        const { adapter } = createMountedSurface();

        await expect(adapter.api.confirm('Delete the preview?'))
            .rejects.toMatchObject({ code: 'unavailable' });
        adapter.dispose();
    });

    it('refuses feedback from a retired mount', async () => {
        let current = true;
        const { adapter } = createMountedSurface(() => current);
        current = false;

        await expect(adapter.api.notify('Too late')).rejects.toMatchObject({ code: 'stale_surface' });
        await expect(adapter.api.confirm('Too late?')).rejects.toMatchObject({ code: 'stale_surface' });
        expect(readPresentationNotice()).toBeNull();
        expect(modalHarness.show).not.toHaveBeenCalled();
        expect(modalHarness.confirm).not.toHaveBeenCalled();
        adapter.dispose();
    });

    it('rejects a malformed feedback payload instead of showing an empty notice', async () => {
        const { host } = createMountedSurface();
        const request = {
            version: 1 as const,
            requestId: 'req-1',
            surface: surfaceContext,
            method: 'notify' as const,
            payload: { message: '   ' },
        };
        await expect(Promise.resolve(host.handleRequest(request)))
            .resolves.toMatchObject({ code: 'invalid_payload' });
        expect(readPresentationNotice()).toBeNull();
    });
});
