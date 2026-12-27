import { afterEach, describe, expect, it, vi } from 'vitest';

import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopHostInternals, desktopHttpFrame, type DesktopHostCall } from '@/dev/testkit/harness/desktopHttpHost';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

const home = 'https://home.example.test:8443';
const ana = { reference: 'store-ana', label: 'Ana', issuer: 'Fixture CA', expiresAt: Date.UTC(2050, 0, 1) };
const ben = { reference: 'store-ben', label: 'Ben', issuer: null, expiresAt: Date.UTC(2050, 0, 1) };
type Identity = typeof ana | typeof ben;

/** The native host: the system's identities, what is saved per address, and the connections it opened. */
function createHost(input: Readonly<{ identities?: readonly Identity[]; files?: boolean; pickedFile?: Identity | null }> = {}) {
    const saved = new Map<string, { id: string; identity: Identity }>();
    const trials = new Map<string, { origin: string; identity: Identity }>();
    const leases = new Map<string, { origin: string; scope: string; reference: string }>();
    const shown = ({ label, issuer, expiresAt }: Identity) => ({ label, issuer, expiresAt, status: 'available' });
    const sent: string[] = [];
    let nextLease = 1;
    const answer = ({ command, args }: DesktopHostCall): unknown => {
        const { origin, attempt, handle } = args as Record<string, string>;
        const trial = trials.get(attempt);
        switch (command) {
            case 'desktop_home_certificate_identities': return { identities: input.identities ?? [ana, ben], files: input.files ?? false };
            case 'desktop_home_certificate_choose': {
                const identity = args.reference === null ? input.pickedFile
                    : [ana, ben].find(candidate => candidate.reference === args.reference);
                if (!identity) return null;
                trials.set(attempt, { origin, identity });
                return shown(identity);
            }
            case 'desktop_home_certificate_cancel': return void trials.delete(attempt);
            case 'desktop_home_certificate_binding_id':
                return attempt ? trial?.origin === origin ? attempt : null : saved.get(origin)?.id ?? null;
            case 'desktop_home_certificate_saved': {
                const binding = saved.get(origin);
                return binding ? shown(binding.identity) : null;
            }
            case 'desktop_home_certificate_commit': {
                if (trial?.origin !== origin) throw 'client_certificate_unavailable';
                const previous = saved.get(origin);
                if (previous?.identity === trial.identity && [...leases.values()].some(lease =>
                    lease.origin === origin && lease.scope === previous.id && lease.reference === trial.identity.reference,
                )) {
                    trials.delete(attempt);
                    return { status: 'unchanged' };
                }
                // Before a first choice, the organization's certificate is what the connection used.
                const previousBindingId = saved.get(origin)?.id ?? 'home';
                saved.set(origin, { id: attempt, identity: trial.identity });
                trials.delete(attempt);
                return { binding: shown(trial.identity), previousBindingId };
            }
            case 'desktop_home_certificate_remove': {
                const previous = saved.get(origin)?.id ?? null;
                saved.delete(origin);
                return previous;
            }
            case 'desktop_home_certificate_prepare': {
                const scope = args.scope as string;
                const current = saved.get(origin);
                const reference = args.reference as string | undefined
                    ?? (current?.id === scope ? current : trials.get(scope))?.identity.reference;
                if (!reference) throw 'client_certificate_unavailable';
                const lease = `lease-${nextLease++}`;
                leases.set(lease, { origin, scope, reference });
                return { handle: lease, port: 49152, host: true };
            }
            case 'desktop_home_certificate_read': return { expiresAt: Date.UTC(2050, 0, 1) };
            case 'desktop_home_certificate_is_listening': return true;
            case 'desktop_home_certificate_release': return void leases.delete(handle);
            case 'desktop_http_fetch': {
                const { url, certificateLease } = args.clientConfig as { url: string; certificateLease: string };
                sent.push(leases.get(certificateLease)?.reference ?? 'none');
                return desktopHttpFrame({ status: 200, statusText: 'OK', url, headers: [], streamed: false }, 'ok');
            }
            default:
                if (command.startsWith('plugin:event|')) return 1;
                throw new Error(`Unexpected desktop IPC: ${command}`);
        }
    };
    return { ...createDesktopHostInternals(answer), saved, trials, leases, sent };
}

let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;

async function installDesktop(host: ReturnType<typeof createHost>, config: object = { homeClientCertificates: true }) {
    browser = await installBrowserRuntimeForTests({ url: 'https://tauri.localhost' });
    Object.assign(browser.window, { __TAURI_INTERNALS__: host.internals, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }, __HAPPIER_WEB_RUNTIME_CONFIG__: config });
}

afterEach(() => {
    browser?.restore();
    browser = undefined;
    vi.restoreAllMocks();
    vi.resetModules();
});

/** Answers the App's own list of identities, the way a press on one and Continue would. */
async function pickInApp(reference: string | null) {
    const picker = await import('@/components/homes/add/HomeAddressDecisionQuestion');
    return vi.spyOn(picker, 'chooseDesktopCertificateIdentity').mockResolvedValue(reference === null ? null : { reference });
}

async function loadFlow(mode: 'connect' | 'saved' = 'connect') {
    const runtime = await import('./runtime');
    const { createHomeClientCertificateSelection, readHomeCertificateAttempt } = await import('./selection');
    const native = runtime.resolveHomeClientCertificateControlNative();
    if (!native) throw new Error('This desktop App cannot choose a certificate');
    let attempts = 0;
    const selection = createHomeClientCertificateSelection({
        origin: home, native, mode, nextAttemptId: () => `attempt-${++attempts}`,
        readBinding: runtime.readHomeClientCertificateBinding, isLocked: runtime.isManagedHomeClientCertificateLocked,
    });
    const { createHomeTransportFetch } = await import('@/sync/http/createHomeTransportFetch');
    const request = async (attempt: Parameters<typeof runtime.prepareHomeClientCertificateEndpoint>[1] = null) => {
        const prepared = await runtime.prepareHomeClientCertificateEndpoint(home, attempt);
        if (!prepared) return false;
        await createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint: prepared })(`${home}/v1/features`);
        await prepared.endpoint.release();
        return true;
    };
    return { ...runtime, selection, request, readHomeCertificateAttempt };
}

describe('a person’s own certificate in the desktop App', () => {
    it('tries, keeps, replaces and removes a choice for one address without an organization', async () => {
        const host = createHost();
        await installDesktop(host);
        const picked = await pickInApp('store-ana');
        const { selection, request, commitVerifiedHomeClientCertificate, removeHomeClientCertificate } = await loadFlow();

        expect(await request()).toBe(false);
        expect(await selection.choose()).toBe('selected');
        expect(selection.getSnapshot().candidate).toEqual({
            label: 'Ana', issuer: 'Fixture CA', expiresAt: ana.expiresAt, status: 'available', managed: false, locked: false,
        });
        const first = selection.takeCertificateAttempt()!;
        await request(first);
        expect(host.saved.size).toBe(0);
        expect(await commitVerifiedHomeClientCertificate(home, first)).toBeNull();
        await request();

        // The old choice stays in use while the new one is tried, and also when that is cancelled.
        picked.mockResolvedValue({ reference: 'store-ben' });
        await selection.choose();
        const second = selection.takeCertificateAttempt()!;
        await request(second);
        await request();
        expect(await commitVerifiedHomeClientCertificate(home, second)).toBeNull();
        await request();
        expect(host.sent).toEqual(['store-ana', 'store-ana', 'store-ben', 'store-ana', 'store-ben']);

        expect(await removeHomeClientCertificate(home)).toBeNull();
        expect(await request()).toBe(false);
    });

    it('keeps using the saved desktop lease after the native host reconfirms the choice', async () => {
        const host = createHost();
        const origin = new URL(home).origin;
        host.saved.set(origin, { id: 'saved', identity: ana });
        await installDesktop(host);
        await pickInApp('store-ana');
        const { selection, prepareHomeClientCertificateEndpoint, commitVerifiedHomeClientCertificate } = await loadFlow();
        const held = await prepareHomeClientCertificateEndpoint(home, null);
        if (!held) throw new Error('Expected the saved desktop lease');
        const { createHomeTransportFetch } = await import('@/sync/http/createHomeTransportFetch');
        try {
            expect(await selection.choose()).toBe('selected');
            const attempt = selection.takeCertificateAttempt()!;
            await expect(commitVerifiedHomeClientCertificate(home, attempt)).resolves.toBeNull();
            expect(host.saved.get(origin)?.id).toBe('saved');
            expect(host.trials.size).toBe(0);
            const response = await createHomeTransportFetch(null, undefined, undefined, { certificateEndpoint: held })(`${home}/v1/features`);
            expect(await response.text()).toBe('ok');
            expect(host.sent).toEqual(['store-ana']);
        } finally {
            await held.endpoint.release();
        }
    });

    it('uses the saved choice for a request that knows only the Home’s address', async () => {
        const host = createHost();
        host.saved.set(home, { id: 'saved', identity: ana });
        await installDesktop(host);
        const { runtimeFetchWithServerReachability } = await import('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
        const response = await runtimeFetchWithServerReachability({ serverUrl: home, token: null, url: `${home}/v1/features`, init: {} });
        expect(await response.text()).toBe('ok');
        expect(new Set(host.sent)).toEqual(new Set(['store-ana']));
    });

    it('changes nothing when the person closes the list or cancels a tried choice', async () => {
        const host = createHost();
        await installDesktop(host);
        const picked = await pickInApp(null);
        const { selection, prepareHomeClientCertificateEndpoint } = await loadFlow();
        expect(await selection.choose()).toBe('cancelled');
        expect(selection.getSnapshot()).toMatchObject({ phase: 'idle', candidate: null, failure: null });

        picked.mockResolvedValue({ reference: 'store-ana' });
        await selection.choose();
        const attempt = selection.getSnapshot().certificateAttempt;
        selection.cancel();
        await vi.waitFor(() => expect(host.trials.size).toBe(0));
        await expect(prepareHomeClientCertificateEndpoint(home, attempt)).rejects.toMatchObject({ code: 'client_certificate_unavailable' });
        expect(host.saved.size).toBe(0);
    });

    it('drops a choice that arrives after the person cancelled', async () => {
        const host = createHost();
        await installDesktop(host);
        let answer!: (choice: { reference: string }) => void;
        (await pickInApp(null)).mockReturnValue(new Promise(resolve => { answer = resolve; }));
        const { selection } = await loadFlow();
        const choosing = selection.choose();
        selection.cancel();
        answer({ reference: 'store-ana' });
        expect(await choosing).toBe('cancelled');
        await vi.waitFor(() => expect(host.trials.size).toBe(0));
    });

    it('goes straight to the person’s files where the system offers no identities', async () => {
        const host = createHost({ identities: [], files: true, pickedFile: ben });
        await installDesktop(host);
        const list = await pickInApp(null);
        const { selection } = await loadFlow();
        expect(await selection.choose()).toBe('selected');
        expect(list).not.toHaveBeenCalled();
        expect(selection.getSnapshot().candidate?.label).toBe('Ben');
    });

    it('lists the identities of this computer and answers with the one that is chosen', async () => {
        await installDesktop(createHost());
        const { ModalProvider } = await import('@/modal');
        const { chooseDesktopCertificateIdentity } = await import('@/components/homes/add/HomeAddressDecisionQuestion');
        const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        const choose = (identities: readonly Identity[], files: boolean) =>
            chooseDesktopCertificateIdentity({ origin: home, identities, files });
        const press = async (testID: string) => {
            await vi.waitFor(() => expect(screen.findByTestId(testID)).not.toBeNull());
            await screen.pressByTestIdAsync(testID);
        };
        try {
            const named = choose([ana, ben], false);
            await press('home-address-decision:1');
            expect(screen.findByTestId('home-address-decision:file')).toBeNull();
            await press('home-address-decision.continue');
            await expect(named).resolves.toEqual({ reference: 'store-ben' });

            const file = choose([ana], true);
            await press('home-address-decision:file');
            await press('home-address-decision.continue');
            await expect(file).resolves.toEqual({ reference: null });

            // Nothing to choose: it says where the certificate goes, and only Cancel is left.
            const none = choose([], false);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.installBody')));
            // The answered lists before it leave with their exit motion.
            await vi.waitFor(() => expect(screen.findByTestId('home-address-decision.continue')).toBeNull());
            await press('home-address-decision.cancel');
            await expect(none).resolves.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('uses a personal choice over an unlocked organization certificate and never over a locked one', async () => {
        const policy = (locked: boolean) => ({
            homeClientCertificates: true,
            organizationPolicyJson: JSON.stringify({
                schemaVersion: 4, organization: 'Example', home: { url: home, locked: true, clientCertificate: { reference: 'org-grant', locked } },
            }),
        });
        const host = createHost();
        host.saved.set(home, { id: 'saved', identity: ana });
        await installDesktop(host, policy(false));
        await (await loadFlow()).request();
        browser?.restore();
        vi.resetModules();
        await installDesktop(host, policy(true));
        const locked = await loadFlow();
        await locked.request();
        expect(host.sent).toEqual(['store-ana', 'org-grant']);
        expect(await locked.selection.choose()).toBe('failed');
        // A sign-in service at the same address is not a way around the lock.
        expect(await locked.prepareHomeClientCertificateEndpoint(`${home}/account`, null, undefined, 'accountService')).toBeNull();
        const { canPickHomeCertificateForRepair } = await import('@/components/homes/add/homeCertificateRepairAction');
        expect(canPickHomeCertificateForRepair({ address: home, failure: { code: 'client_certificate_required' } })).toBe(false);
        expect(canPickHomeCertificateForRepair({ address: 'https://other.example.test', failure: { code: 'client_certificate_required' } })).toBe(true);
    });

    it('ends the connection made with the organization’s certificate when the person chooses their own', async () => {
        const host = createHost();
        await installDesktop(host, {
            homeClientCertificates: true,
            organizationPolicyJson: JSON.stringify({
                schemaVersion: 4, organization: 'Example', home: { url: home, locked: true, clientCertificate: { reference: 'org-grant', locked: false } },
            }),
        });
        await pickInApp('store-ana');
        const { selection, prepareHomeClientCertificateEndpoint, subscribeHomeClientCertificateEndpointRecovery, commitVerifiedHomeClientCertificate } = await loadFlow('saved');
        const running = await prepareHomeClientCertificateEndpoint(home, null);
        if (!running) throw new Error('The organization certificate was not used');
        const recovered = vi.fn();
        const unsubscribe = subscribeHomeClientCertificateEndpointRecovery(recovered);
        try {
            await selection.choose(async attempt => await commitVerifiedHomeClientCertificate(home, attempt));
            expect(recovered).toHaveBeenCalledWith({ kind: 'binding_committed', origin: new URL(home).origin });
            expect(() => running.endpoint.requestUrl(home)).toThrow('client_certificate_unavailable');
        } finally {
            unsubscribe();
            await running.endpoint.release();
        }
    });

    it('says on a computer that the key file must not have a password', async () => {
        await installDesktop(createHost());
        const { describeHomeCertificateFailure } = await import('@/components/homes/add/homeClientCertificatePresentation');
        expect(describeHomeCertificateFailure('client_certificate_import_no_identity')?.body).toBe(t('homesJourneys.certificate.noKeyFileBody'));
    });

    it('asks an installed shell without this capability for nothing', async () => {
        const host = createHost();
        await installDesktop(host, {});
        const { prepareHomeClientCertificateEndpoint, resolveHomeClientCertificateControlNative } = await import('./runtime');
        expect(await prepareHomeClientCertificateEndpoint(home, null)).toBeNull();
        expect(resolveHomeClientCertificateControlNative()).toBeNull();
        expect(host.calls).toEqual([]);
    });

    it('shows the saved certificate with Replace and Remove', async () => {
        const host = createHost();
        host.saved.set(home, { id: 'saved', identity: ana });
        await installDesktop(host);
        const { HomeDeviceCertificateSection } = await import('@/components/settings/server/sections/HomeDeviceCertificateSection');
        const profile = { id: 'home', name: 'Home', serverUrl: home, createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
        const screen = await renderScreen(<HomeDeviceCertificateSection home={profile} testID="certificate" />);
        await vi.waitFor(() => expect(screen.findByTestId('certificate.card')).not.toBeNull(), { timeout: 2_000 });
        expect(screen.findByTestId('certificate.card.options')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Ana');
        await screen.unmount();
    });
});
