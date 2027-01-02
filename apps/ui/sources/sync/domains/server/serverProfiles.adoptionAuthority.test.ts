import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MMKV } from 'react-native-mmkv';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { scopedStorageId } from '@/utils/system/storageScope';

import * as profiles from './serverProfiles';

function randomScope(): string {
    return `adoption_authority_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

describe('serverProfiles adoption authority', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

    afterEach(() => {
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        resetRuntimeFetch();
        vi.restoreAllMocks();
        profiles.resetServerProfilesRuntimeForTests();
    });

    const privateHome = {
        v: 1 as const, homeServerIdentityId: 'srv_private_adoption', canonicalServerUrl: 'http://home.local:3005', revision: 1,
        endpoints: [
            { kind: 'https' as const, url: 'https://edge-a.example.test' },
            { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
        ],
    };

    it('keeps the descriptor and private carrier when opening an advisory link', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const saved = await profiles.adoptHomeProfile({ descriptor: privateHome, source: 'url', descriptorAuthority: 'advisory' });
        expect(profiles.resolveLinkOnlyHomeDescriptor(saved)).toEqual(privateHome);
        expect(profiles.resolveHomeCarrierDescriptor(saved)).toEqual(privateHome);
        expect(profiles.getSavedHomeConnectionSnapshot({
            canonicalServerUrl: privateHome.canonicalServerUrl, serverIdentityId: privateHome.homeServerIdentityId,
        })?.runtimeOrigin).toBe('https://edge-a.example.test');
    });

    it('keeps the saved HTTPS address when the same Home is scanned a second time', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const reached = 'https://edge-a.example.test';
        const saved = await profiles.upsertServerProfile({ serverUrl: reached, source: 'manual' });
        for (const revision of [1, 2]) {
            await profiles.adoptHomeProfile({
                descriptor: { ...privateHome, revision }, source: 'qr', reachedApplicationOrigin: reached,
            });
            profiles.resetServerProfilesRuntimeForTests();
            expect(profiles.listServerProfiles().filter(profile => profile.serverIdentityId === privateHome.homeServerIdentityId))
                .toMatchObject([{ id: saved.id, homeConnectionDescriptor: { revision } }]);
            expect(profiles.getSavedHomeConnectionAddress({
                canonicalServerUrl: privateHome.canonicalServerUrl, serverIdentityId: privateHome.homeServerIdentityId,
            })).toBe(reached);
        }
    });

    it('retires the focused Iroh publication when the person keeps the same advertised HTTPS address', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptor = { ...privateHome, canonicalServerUrl: 'http://127.0.0.1:3005' };
        const address = 'https://edge-a.example.test';
        const saved = await profiles.adoptHomeProfile({ descriptor, source: 'qr' });
        await profiles.setActiveServerId(saved.id);
        const initial = profiles.captureActiveServerRuntimeTarget();
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: initial, leaseId: 'private-home', runtimeOrigin: 'http://127.0.0.1:43123', carrier: 'iroh',
        })).toBe(true);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({ selectedConnectionAddress: address, carrier: 'iroh' });

        const keepAddress = () => profiles.adoptHomeProfile({
            descriptor, source: 'manual', addressSelection: {
                enteredUrl: address, canonicalServerUrl: descriptor.canonicalServerUrl,
                serverIdentityId: descriptor.homeServerIdentityId, useCanonical: false, selectedBy: 'person',
            },
        });
        expect((await keepAddress()).id).toBe(saved.id);
        expect(profiles.getSavedHomeConnectionSnapshot({
            canonicalServerUrl: descriptor.canonicalServerUrl, serverIdentityId: descriptor.homeServerIdentityId,
        })).toMatchObject({ chosenRuntimeOrigin: address, runtimeOriginWasKept: true });
        expect(profiles.getActiveServerSnapshot().selectedConnectionAddress).toBe(address);
        const next = profiles.captureActiveServerRuntimeTarget();
        expect(next.generation).toBeGreaterThan(initial.generation);
        expect(profiles.getActiveServerSnapshot().carrier).not.toBe('iroh');
        expect(profiles.publishActiveServerRuntimeOrigin({
            target: initial, leaseId: 'private-home', runtimeOrigin: 'http://127.0.0.1:43123', carrier: 'iroh',
        })).toBe(false);

        await keepAddress();
        expect(profiles.captureActiveServerRuntimeTarget()).toEqual(next);
    });

    it('uses the declared application address to sign in again to a Home saved by QR', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({ activeServerId: 'saved', servers: { saved: {
            id: 'saved', name: 'Saved Home', serverUrl: privateHome.canonicalServerUrl, source: 'qr',
            serverIdentityId: privateHome.homeServerIdentityId, homeConnectionDescriptor: privateHome,
        } } }));
        const received = vi.fn();
        setRuntimeFetch(async (input, init) => {
            received(new URL(String(input)).origin, new Headers(init?.headers).get('authorization'));
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: privateHome.homeServerIdentityId } },
            }));
        });
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const other = await profiles.upsertServerProfile({ serverUrl: 'https://other.example.test' });
        await profiles.setActiveServerId(other.id);
        expect((await getServerFeaturesSnapshot({ serverId: 'saved', force: true })).status).toBe('ready');
        expect(received).toHaveBeenCalledWith('https://edge-a.example.test', null);
        const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: 'saved' })?.endpointUrl)
            .toBe('https://edge-a.example.test');
    });

    it('keeps the features of a Home whose route disagrees, and takes none from a route naming another Home', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const saved = await profiles.adoptHomeProfile({ descriptor: privateHome, source: 'qr' });
        let published: HomeConnectionDescriptorV1 = privateHome;
        setRuntimeFetch(async () => Response.json({
            ...createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: privateHome.homeServerIdentityId } },
            }),
            homeConnectionDescriptor: published,
        }));
        const { refreshAuthenticatedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const read = (descriptor: HomeConnectionDescriptorV1) => {
            published = descriptor;
            return refreshAuthenticatedServerFeaturesSnapshot({
                credentials: { token: 'home-token' }, serverId: saved.id, force: true,
            });
        };
        expect(await read(privateHome)).toMatchObject({
            status: 'ready', features: { homeConnectionDescriptor: privateHome },
        });
        const otherRoute = await read({
            ...privateHome, endpoints: [{ kind: 'https', url: 'https://edge-b.example.test' }],
        });
        expect(otherRoute.status).toBe('ready');
        expect(otherRoute).not.toHaveProperty('features.homeConnectionDescriptor');
        expect(await read({ ...privateHome, homeServerIdentityId: 'srv_another_home' }))
            .toEqual({ status: 'error', reason: 'identity_conflict' });
        expect(profiles.getServerProfileById(saved.id)?.homeConnectionDescriptor).toEqual(privateHome);
    });

    it.each(['https://edge-a.example.test', undefined])('sends a saved HTTP Home to the address it was reached at (%s)', async (reachedApplicationOrigin) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const saved = await profiles.upsertServerProfile({ serverUrl: privateHome.canonicalServerUrl, source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(privateHome.canonicalServerUrl, privateHome.homeServerIdentityId);
        await profiles.setActiveServerId(saved.id);
        await profiles.adoptHomeProfile({
            descriptor: privateHome, source: 'qr', ...(reachedApplicationOrigin ? { reachedApplicationOrigin } : {}),
        });
        expect(profiles.getSavedHomeConnectionAddress({
            canonicalServerUrl: privateHome.canonicalServerUrl, serverIdentityId: privateHome.homeServerIdentityId,
        })).toBe(reachedApplicationOrigin ?? privateHome.canonicalServerUrl);
    });

    it('keeps a typed address on this computer when its Home declares an HTTPS address', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptor = { ...privateHome, canonicalServerUrl: 'http://localhost:3005' };
        await profiles.upsertServerProfile({ serverUrl: descriptor.canonicalServerUrl, source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId);
        expect(await profiles.reconcileServerProfileHomeConnectionDescriptor({
            descriptor, serverUrl: descriptor.canonicalServerUrl, observedServerIdentityId: descriptor.homeServerIdentityId,
        })).toMatchObject({ kind: 'applied', profile: { homeConnectionDescriptor: descriptor } });
        expect(profiles.getSavedHomeConnectionAddress({
            canonicalServerUrl: descriptor.canonicalServerUrl, serverIdentityId: descriptor.homeServerIdentityId,
        })).toBe(descriptor.canonicalServerUrl);
    });

    it.each(['manual', 'url'] as const)('keeps the address used on this computer when its Home only declares a private connection (%s)', async (source) => {
        const descriptor = {
            ...privateHome, canonicalServerUrl: 'http://127.0.0.1:3005',
            endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
        };
        const target = { canonicalServerUrl: descriptor.canonicalServerUrl, serverIdentityId: descriptor.homeServerIdentityId };
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        await profiles.upsertServerProfile({ serverUrl: descriptor.canonicalServerUrl, source });
        await profiles.setServerProfileIdentityForUrl(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId);
        expect(await profiles.reconcileServerProfileHomeConnectionDescriptor({
            descriptor, serverUrl: descriptor.canonicalServerUrl, observedServerIdentityId: descriptor.homeServerIdentityId,
        })).toMatchObject({ kind: 'applied', profile: { homeConnectionDescriptor: descriptor } });
        expect(profiles.getSavedHomeConnectionSnapshot(target)?.chosenRuntimeOrigin).toBe(descriptor.canonicalServerUrl);

        // Another device learns this address from a code; its own loopback is not this Home.
        profiles.resetServerProfilesRuntimeForTests();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        await profiles.adoptHomeProfile({ descriptor, source: 'qr' });
        expect(profiles.getSavedHomeConnectionSnapshot(target)?.homeConnectionDescriptor).toEqual(descriptor);
        expect(profiles.getSavedHomeConnectionSnapshot(target)?.chosenRuntimeOrigin).toBeUndefined();
    });

    it('keeps a completed Personal Home on this computer when it declares an HTTPS address', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptor = { ...privateHome, canonicalServerUrl: 'http://127.0.0.1:3005' };
        const saved = await profiles.adoptPersonalHomeProfileAndComplete({ descriptor, source: 'desktop-personal-home' });
        expect(profiles.getSavedHomeConnectionAddress({
            canonicalServerUrl: descriptor.canonicalServerUrl, serverIdentityId: saved.serverIdentityId,
        })).toBe(descriptor.canonicalServerUrl);
        const { requiresSelectedHomeTransport } = await import('@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin');
        expect(requiresSelectedHomeTransport(saved, descriptor.canonicalServerUrl)).toBe(false);
    });

    it('follows a new verified HTTPS address and keeps it when a later description only names HTTP', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const original = await profiles.adoptHomeProfile({ descriptor: privateHome, source: 'qr' });
        const moved = { ...privateHome, revision: 2, endpoints: [
            { kind: 'https' as const, url: 'https://edge-b.example.test' }, privateHome.endpoints[1]!,
        ] };
        const observe = (descriptor: HomeConnectionDescriptorV1) => profiles.reconcileServerProfileHomeConnectionDescriptor({
            descriptor, serverUrl: privateHome.canonicalServerUrl, observedServerIdentityId: privateHome.homeServerIdentityId,
            reachedDirectly: true,
        });
        const fromFeatures = (descriptor: HomeConnectionDescriptorV1) => FeaturesResponseSchema.parse({
            features: {},
            homeConnectionDescriptor: { ...descriptor, laterField: true,
                endpoints: descriptor.endpoints.map(endpoint => ({ ...endpoint, laterHint: true })) },
        }).homeConnectionDescriptor!;
        expect(await observe(fromFeatures(privateHome))).toMatchObject({ kind: 'unchanged' });
        const probes = vi.fn();
        setRuntimeFetch(async input => {
            probes(new URL(String(input)).origin);
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: privateHome.homeServerIdentityId } },
            }));
        });
        const target = { canonicalServerUrl: privateHome.canonicalServerUrl, serverIdentityId: original.id };
        expect(await observe(fromFeatures(moved))).toMatchObject({ kind: 'unchanged', profile: { homeConnectionDescriptor: privateHome } });
        await vi.waitFor(() => {
            expect(probes).toHaveBeenCalledWith('https://edge-b.example.test');
            expect(profiles.getSavedHomeConnectionAddress(target)).toBe('https://edge-b.example.test');
            expect(profiles.getServerProfileById(original.id)?.homeConnectionDescriptor).toEqual(moved);
        });
        const plain = { ...moved, revision: 3, endpoints: [{ kind: 'https' as const, url: privateHome.canonicalServerUrl }, privateHome.endpoints[1]!] };
        expect(await observe(plain)).toMatchObject({ kind: 'applied', profile: { homeConnectionDescriptor: plain } });
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe('https://edge-b.example.test');
    });

    it.each([false, true])('keeps independently named Homes at their own loopback address (SSH first: %s)', async (sshFirst) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const canonicalServerUrl = 'http://127.0.0.1:3005';
        const local = { homeServerIdentityId: 'srv_local_home', serverUrl: canonicalServerUrl, canonicalServerUrl };
        const remote = {
            v: 1 as const, homeServerIdentityId: 'srv_ssh_home', canonicalServerUrl, revision: 1,
            endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
        };
        const inputs = [
            { descriptor: local, suggestedName: 'Local Home', source: 'manual' as const },
            { descriptor: remote, suggestedName: 'SSH Home', source: 'manual' as const },
        ];
        const [first, second] = sshFirst ? inputs.reverse() : inputs;
        const openedFirst = await profiles.adoptHomeProfile(first!);
        await profiles.setServerProfileShareableUrl(openedFirst.id, 'https://share.example.test');
        const savedFirst = profiles.getServerProfileById(openedFirst.id)!;
        expect(savedFirst.shareableServerUrl).toBe('https://share.example.test');
        const savedSecond = await profiles.adoptHomeProfile(second!);
        expect(savedSecond.id).toBe(`${savedFirst.id}-2`);
        expect(savedFirst).toMatchObject({ name: first!.suggestedName, serverIdentityId: first!.descriptor.homeServerIdentityId });
        expect(savedSecond).toMatchObject({ name: second!.suggestedName, serverIdentityId: second!.descriptor.homeServerIdentityId });
        expect(savedSecond.shareableServerUrl).toBeUndefined();
        const savedRemote = sshFirst ? savedFirst : savedSecond;
        const savedLocal = sshFirst ? savedSecond : savedFirst;
        expect(savedLocal.homeConnectionDescriptor).toBeUndefined();
        expect(savedRemote.homeConnectionDescriptor).toEqual(remote);

        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.resolveSavedServerProfileByUrl(canonicalServerUrl).kind).toBe('ambiguous');
        expect(profiles.getServerProfileById(savedLocal.id)).toEqual(savedLocal);
        expect(profiles.getServerProfileById(savedRemote.id)).toEqual(savedRemote);
        expect(await profiles.setServerProfileIdentityForUrl(canonicalServerUrl, remote.homeServerIdentityId)).toMatchObject({ id: savedRemote.id });
        const nextRemote = { ...remote, revision: 2 };
        const reconciled = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: canonicalServerUrl, observedServerIdentityId: remote.homeServerIdentityId, descriptor: nextRemote,
        });
        expect(reconciled).toMatchObject({ kind: 'applied', profile: { id: savedRemote.id, homeConnectionDescriptor: nextRemote } });
        const reopened = await profiles.adoptHomeProfile({
            descriptor: { ...nextRemote, revision: 3 }, source: 'manual', suggestedName: 'Updated SSH Home',
        });
        expect(reopened).toMatchObject({ id: savedRemote.id, name: 'Updated SSH Home' });
        expect(profiles.getServerProfileById(savedLocal.id)).toEqual(savedLocal);

        await profiles.removeServerProfile(savedLocal.id);
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getServerProfileById(savedLocal.id)).toBeNull();
        expect(profiles.resolveSavedServerProfileByUrl(canonicalServerUrl)).toMatchObject({
            kind: 'resolved', profile: { id: savedRemote.id, name: 'Updated SSH Home' },
        });
    });

    it('adopts an unidentified loopback profile in place', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const serverUrl = 'http://127.0.0.1:3005';
        const saved = await profiles.upsertServerProfile({ serverUrl, name: 'Existing Home' });
        await expect(profiles.adoptHomeProfile({
            source: 'manual', descriptor: { serverUrl, homeServerIdentityId: 'srv_existing_profile' },
        })).resolves.toMatchObject({ id: saved.id, name: saved.name, serverIdentityId: 'srv_existing_profile' });
    });

    it('still refuses a second identity at a public address', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const canonicalServerUrl = 'https://public-home.example.test';
        const first = await profiles.adoptHomeProfile({
            source: 'manual', descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: 'srv_first_public' },
        });
        await expect(profiles.adoptHomeProfile({
            source: 'manual', descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: 'srv_second_public' },
        })).rejects.toMatchObject({ code: 'identity_mismatch' });
        expect(profiles.getServerProfileById(first.id)).toEqual(first);
    });

    it.each(['stale', 'advisory'] as const)('refuses Keep for a different canonical address when %s adoption retains the saved descriptor', async (authority) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_keep_existing',
            canonicalServerUrl: 'https://old-home.example.test', revision: 7,
            endpoints: [{ kind: 'https' as const, url: 'https://old-home.example.test' }] };
        const existing = await profiles.adoptHomeProfile({ descriptor, source: 'qr' });
        const canonicalServerUrl = 'https://qa-home.example.test';
        const adoption = {
            descriptor: { ...descriptor, canonicalServerUrl, revision: authority === 'stale' ? 6 : 8,
                endpoints: [{ kind: 'https' as const, url: canonicalServerUrl }] },
            source: 'manual' as const,
            ...(authority === 'advisory' ? { descriptorAuthority: 'advisory' as const } : {}),
            addressSelection: { serverIdentityId: descriptor.homeServerIdentityId,
                enteredUrl: 'http://127.0.0.1:13011', canonicalServerUrl, useCanonical: false },
        };
        await expect(profiles.adoptHomeProfile(adoption)).rejects.toMatchObject({ code: 'address_selection_mismatch' });
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        expect(() => profiles.preflightHomeProfileAdoption(adoption)).toThrow();
    });

    it('reads additive stored descriptor fields tolerantly while keeping incoming descriptor admission strict', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_stored_home',
            canonicalServerUrl: 'https://stored-home.example.test', revision: 7,
            endpoints: [{ kind: 'https' as const, url: 'https://stored-home.example.test' }] };
        const additiveDescriptor = { ...descriptor, futurePresentation: 'ignored',
            endpoints: [{ ...descriptor.endpoints[0], futureTransportHint: 'ignored' }] };
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({ activeServerId: 'saved', servers: { saved: {
            id: 'saved', name: 'Saved Home', serverUrl: descriptor.canonicalServerUrl,
            serverIdentityId: descriptor.homeServerIdentityId, homeConnectionDescriptor: additiveDescriptor,
        } } }));
        const saved = profiles.getServerProfileById('saved');
        expect(saved?.homeConnectionDescriptor).toEqual(descriptor);
        expect(saved && profiles.buildHomeConnectionDescriptorForProfile({ ...saved,
            homeConnectionDescriptor: additiveDescriptor })).toEqual(descriptor);
        await expect(profiles.adoptHomeProfile({ descriptor: additiveDescriptor, source: 'qr' }))
            .rejects.toThrow('Invalid Home connection descriptor');
        expect(profiles.getServerProfileById('saved')).toEqual(saved);
    });

    it('retains a newer observed connection in the descriptor cache without rewriting saved Home choices', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const canonicalServerUrl = 'https://saved-home.example.test';
        const original = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1, homeServerIdentityId: 'srv_retained_refresh', canonicalServerUrl, revision: 7,
                endpoints: [{ kind: 'https', url: 'https://edge-a.example.test' }],
            },
        });
        await profiles.setActiveServerId(original.id, { scope: 'device' });
        const stored = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        const savedChoices = stored.getString('server-state-v1');
        const writes = vi.spyOn(MMKV.prototype, 'set');
        const previous = profiles.getActiveServerSnapshot();
        const notify = vi.fn();
        const unsubscribe = profiles.subscribeActiveServer(notify);
        const next = {
            v: 1 as const, homeServerIdentityId: 'srv_retained_refresh', canonicalServerUrl, revision: 8,
            endpoints: [{ kind: 'https' as const, url: 'https://edge-b.example.test' }],
        };
        const refresh = (descriptor: typeof next) => profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: canonicalServerUrl, observedServerIdentityId: 'srv_retained_refresh', descriptor, reachedDirectly: true,
        });
        try {
            await expect(refresh(next)).resolves.toMatchObject({ kind: 'applied', profile: {
                id: original.id, name: original.name, homeConnectionDescriptor: next, publicServerUrl: 'https://edge-b.example.test',
            } });
            const updated = profiles.getActiveServerSnapshot();
            expect(updated.connectionDescriptorRevision).toBe(8);
            expect(updated.generation).toBeGreaterThan(previous.generation);
            await expect(refresh(next)).resolves.toMatchObject({ kind: 'unchanged' });
            await expect(refresh({ ...next, revision: 7 })).resolves.toMatchObject({ kind: 'stale' });
            expect(notify).toHaveBeenCalledTimes(1);
            expect(writes.mock.calls.map(([key]) => key)).toEqual(['home-descriptor-cache-v1']);
            expect(stored.getString('server-state-v1')).toBe(savedChoices);

            profiles.resetServerProfilesRuntimeForTests();
            expect(profiles.getServerProfileById(original.id)?.homeConnectionDescriptor).toEqual(next);
            expect(profiles.getActiveServerSnapshot().connectionDescriptorRevision).toBe(8);
            await profiles.saveHomeViewState({
                version: 1, groups: [], activeTargetKind: 'server', activeTargetId: original.id,
            });
            const saved = JSON.parse(stored.getString('server-state-v1')!);
            expect(saved.servers[original.id]).toMatchObject({
                homeConnectionDescriptor: { revision: 7 },
            });
            expect(profiles.getServerProfileById(original.id)?.homeConnectionDescriptor).toEqual(next);
        } finally {
            unsubscribe();
        }
    });

    it('fails direct adoption closed on divergent facts at an equal descriptor revision', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const original = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_equal_revision_owner_1',
                canonicalServerUrl: 'https://equal-owner.example.test',
                revision: 8,
                endpoints: [
                    { kind: 'iroh', endpointId: 'a'.repeat(64) },
                    { kind: 'https', url: 'https://public-current.example.test' },
                ],
            },
        });

        await expect(profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_equal_revision_owner_1',
                canonicalServerUrl: 'https://equal-owner.example.test',
                revision: 8,
                endpoints: [
                    { kind: 'iroh', endpointId: 'a'.repeat(64) },
                    { kind: 'https', url: 'https://public-current.example.test' },
                ],
            },
        })).resolves.toEqual(original);

        const conflictingDescriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_equal_revision_owner_1',
            canonicalServerUrl: 'https://equal-owner.example.test',
            revision: 8,
            endpoints: [
                { kind: 'iroh' as const, endpointId: 'b'.repeat(64) },
                { kind: 'https' as const, url: 'https://public-conflict.example.test' },
            ],
        };
        expect(() => profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptor: conflictingDescriptor,
        })).toThrow(expect.objectContaining({ code: 'equal_revision_conflict' }));
        await expect(profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptor: conflictingDescriptor,
        })).rejects.toMatchObject({ code: 'equal_revision_conflict' });
        await expect(profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: original.serverUrl,
            observedServerIdentityId: 'srv_equal_revision_owner_1',
            descriptor: conflictingDescriptor,
        })).resolves.toMatchObject({ kind: 'conflict', code: 'equal_revision_conflict' });
        expect(profiles.getServerProfileById(original.id)?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')?.endpointId).toBe('a'.repeat(64));
        expect(profiles.getServerProfileById(original.id)?.publicServerUrl).toBe('https://public-current.example.test');
    });

    it('prefers established Home facts over advisory Directory facts before revision comparison during persisted dedupe', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'directory-placeholder',
            servers: {
                'established-home': {
                    id: 'established-home',
                    name: 'Established Home',
                    serverUrl: 'https://home-authored.example.test',
                    serverIdentityId: 'srv_persisted_authority_1',
                    source: 'qr',
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_persisted_authority_1',
                        canonicalServerUrl: 'https://home-authored.example.test',
                        revision: 2,
                        endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
                    },
                    createdAt: 1,
                    updatedAt: 2,
                    lastUsedAt: 2,
                },
                'directory-placeholder': {
                    id: 'directory-placeholder',
                    name: 'Directory Placeholder',
                    serverUrl: 'https://directory.example.test',
                    serverIdentityId: 'srv_persisted_authority_1',
                    source: 'account-directory',
                    descriptorProvenance: 'advisory-only',
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_persisted_authority_1',
                        canonicalServerUrl: 'https://directory.example.test',
                        revision: 99,
                        endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
                    },
                    createdAt: 3,
                    updatedAt: 99,
                    lastUsedAt: 99,
                },
            },
        }));

        const [profile] = profiles.listServerProfiles();

        expect(profile).toMatchObject({
            id: 'established-home',
            serverIdentityId: 'srv_persisted_authority_1',
            homeConnectionDescriptor: {
                revision: 2,
                endpoints: expect.arrayContaining([{ kind: 'iroh', endpointId: 'a'.repeat(64) }]),
            },
        });
        expect(profile?.descriptorProvenance).toBeUndefined();
        expect(profiles.listServerProfiles()).toHaveLength(1);
        // The retired id remains a lookup alias for continuity, but does not
        // survive as a second persisted profile.
        expect(profiles.getServerProfileById('directory-placeholder')?.id).toBe('established-home');
    });

    it('does not promote advisory stable identity or aliases into an identity-less established profile during persisted URL dedupe', async () => {
        const scope = randomScope();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
        const storage = new MMKV({ id: scopedStorageId('server-profiles', scope) });
        storage.set('server-state-v1', JSON.stringify({
            activeServerId: 'directory-placeholder',
            servers: {
                'established-home': {
                    id: 'established-home',
                    name: 'Established Home',
                    serverUrl: 'https://same-home.example.test',
                    source: 'manual',
                    createdAt: 1,
                    updatedAt: 2,
                    lastUsedAt: 2,
                },
                'directory-placeholder': {
                    id: 'directory-placeholder',
                    name: 'Directory Placeholder',
                    serverUrl: 'https://same-home.example.test',
                    serverIdentityId: 'srv_advisory_identity',
                    legacyServerIds: ['srv_advisory_alias'],
                    source: 'account-directory',
                    descriptorProvenance: 'advisory-only',
                    homeConnectionDescriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_advisory_identity',
                        canonicalServerUrl: 'https://same-home.example.test',
                        revision: 99,
                        endpoints: [{ kind: 'https', url: 'https://same-home.example.test' }],
                    },
                    createdAt: 3,
                    updatedAt: 99,
                    lastUsedAt: 99,
                },
            },
        }));

        const [profile] = profiles.listServerProfiles();

        expect(profiles.listServerProfiles()).toHaveLength(1);
        expect(profile).toMatchObject({ id: 'established-home', serverUrl: 'https://same-home.example.test' });
        expect(profile).not.toHaveProperty('serverIdentityId');
        expect(profile?.legacyServerIds).toContain('directory-placeholder');
        expect(profile?.legacyServerIds).not.toContain('srv_advisory_identity');
        expect(profile?.legacyServerIds).not.toContain('srv_advisory_alias');
        expect(profiles.getServerProfileById('directory-placeholder')?.id).toBe('established-home');
        expect(profiles.resolveServerProfileForPortableIdentity('srv_advisory_identity')).toEqual({
            kind: 'missing',
            serverIdentityId: 'srv_advisory_identity',
        });
        expect(profiles.resolveServerProfileScopeIdForIdentifier('directory-placeholder')).toBe('established-home');
    });

    it('does not let a newer advisory Directory descriptor retarget an existing Home or focus', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const original = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_advisory_owner_1',
                canonicalServerUrl: 'https://home-authored.example.test',
                revision: 3,
                endpoints: [
                    { kind: 'https', url: 'https://public.home-authored.example.test' },
                    { kind: 'iroh', endpointId: 'a'.repeat(64) },
                ],
            },
        });
        await profiles.setActiveServerId(original.id);
        const focusBefore = profiles.getActiveServerSnapshot();
        // Focus updates usage timestamps; compare against the post-focus stored profile
        // so the assertion isolates advisory retargeting (routing facts), not focus.
        const storedBefore = profiles.getServerProfileById(original.id);

        const adopted = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_advisory_owner_1',
                canonicalServerUrl: 'https://directory-retarget.example.test',
                revision: 99,
                endpoints: [
                    { kind: 'https', url: 'https://directory-public-retarget.example.test' },
                    { kind: 'iroh', endpointId: 'b'.repeat(64) },
                ],
            },
        });

        expect(adopted).toEqual(storedBefore);
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: focusBefore.serverId,
            serverUrl: focusBefore.serverUrl,
        });
    });

    it('rejects the retired redemption-coupled authority instead of treating it as established authority', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const retiredInput = {
            source: 'account-directory' as const,
            descriptorAuthority: 'redemption_coupled',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_retired_authority_1',
                canonicalServerUrl: 'https://directory-route.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://directory-route.example.test' }],
            },
        } as unknown as Parameters<typeof profiles.preflightHomeProfileAdoption>[0];

        expect(() => profiles.preflightHomeProfileAdoption(retiredInput))
            .toThrow('Invalid Home descriptor authority');
        await expect(profiles.adoptHomeProfile(retiredInput))
            .rejects.toThrow('Invalid Home descriptor authority');
        expect(profiles.listServerProfiles()).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ serverIdentityId: 'srv_retired_authority_1' }),
        ]));
    });

    it.each([
        { saved: 'an earlier link', source: 'qr', authority: 'advisory', follows: true },
        { saved: 'the Account directory', source: 'account-directory', authority: 'advisory', follows: false },
        { saved: 'its own connection', source: 'qr', authority: 'current_connection_observation', follows: false },
    ] as const)('takes the address of a newly opened link only for a Home known from an earlier link ($saved)', async ({ source, authority, follows }) => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const link = (address: string, revision: number) => ({ v: 1 as const, homeServerIdentityId: 'srv_linked_twice',
            canonicalServerUrl: address, revision, endpoints: [{ kind: 'https' as const, url: address }] });
        const first = await profiles.adoptHomeProfile({ descriptor: link('https://first.example.test', 9), source, descriptorAuthority: authority });
        const opened = await profiles.adoptHomeProfile({ descriptor: link('https://second.example.test', 1),
            source: 'qr', descriptorAuthority: 'advisory', preserveUserLabel: true });
        const address = follows ? 'https://second.example.test' : 'https://first.example.test';
        expect(opened).toMatchObject({ id: first.id, serverUrl: address, canonicalServerUrl: address,
            homeConnectionDescriptor: link(address, follows ? 1 : 9) });
        // A link confirms nothing about the Home, however often one is opened.
        expect(opened.descriptorProvenance).toBe(authority === 'advisory' ? 'advisory-only' : undefined);
        expect(profiles.listServerProfiles().filter(profile => profile.serverIdentityId === 'srv_linked_twice')).toHaveLength(1);
    });

    it('keeps an advisory descriptor unchanged when public features expose a projection', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const placeholder = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_advisory_public_1',
                canonicalServerUrl: 'https://advisory-public.example.test',
                revision: 99,
                endpoints: [{
                    kind: 'iroh',
                    endpointId: 'a'.repeat(64),
                    relayUrls: ['https://relay-directory.example.test'],
                    directAddresses: ['192.0.2.200:443'],
                }],
            },
        });

        const result = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: placeholder.serverUrl,
            observedServerIdentityId: 'srv_advisory_public_1',
            observation: 'public',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_advisory_public_1',
                canonicalServerUrl: 'https://advisory-public.example.test',
                revision: 1,
                endpoints: [{
                    kind: 'iroh',
                    endpointId: 'a'.repeat(64),
                    relayUrls: ['https://relay-observed.example.test'],
                }],
            },
        });

        expect(result.kind).toBe('stale');
        expect(profiles.getServerProfileById(placeholder.id)?.homeConnectionDescriptor?.endpoints.find((endpoint) => endpoint.kind === 'iroh')).toEqual({ kind: 'iroh',
            endpointId: 'a'.repeat(64),
            relayUrls: ['https://relay-directory.example.test'],
            directAddresses: ['192.0.2.200:443'],
        });
    });

    it('preserves advisory descriptor provenance through ordinary same-URL profile upserts', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_advisory_upsert_1',
            canonicalServerUrl: 'https://advisory-upsert.example.test',
            revision: 7,
            endpoints: [{ kind: 'https' as const, url: 'https://advisory-upsert.example.test' }],
        };
        const placeholder = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor,
        });

        const updated = await profiles.upsertServerProfile({
            serverUrl: descriptor.canonicalServerUrl,
            name: 'Ordinary local label',
            source: 'manual',
        });

        expect(updated.id).toBe(placeholder.id);
        expect(updated.homeConnectionDescriptor).toEqual(descriptor);
        expect(updated.descriptorProvenance).toBe('advisory-only');
        expect(profiles.buildHomeConnectionDescriptorForProfile(updated)).toBeNull();
        expect(profiles.preflightHomeProfileAdoption({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor,
        })).toMatchObject({ credentialWrite: 'requiresCurrentObservation' });
    });

    it('keeps current_connection_observation established authority while upgrading advisory-only placeholders wholesale', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = randomScope();
        const established = await profiles.adoptHomeProfile({
            source: 'qr',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_observed_1',
                canonicalServerUrl: 'https://observed.example.test',
                revision: 4,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
            },
        });
        // Established reconciliation keeps its revision authority: stale observation loses.
        await expect(profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: established.serverUrl,
            observedServerIdentityId: 'srv_observed_1',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_observed_1',
                canonicalServerUrl: 'https://observed.example.test',
                revision: 2,
                endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
            },
        })).resolves.toMatchObject({ kind: 'stale' });

        const placeholder = await profiles.adoptHomeProfile({
            source: 'account-directory',
            descriptorAuthority: 'advisory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_observed_2',
                canonicalServerUrl: 'https://observed-fake.example.test',
                revision: 99,
                endpoints: [{ kind: 'https', url: 'https://observed-fake.example.test' }],
            },
        });
        const observed = await profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: placeholder.serverUrl,
            observedServerIdentityId: 'srv_observed_2',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_observed_2',
                canonicalServerUrl: 'https://observed-real.example.test',
                revision: 2,
                endpoints: [{ kind: 'iroh', endpointId: 'd'.repeat(64) }],
            },
            reachedDirectly: true,
        });
        expect(observed).toMatchObject({ kind: 'applied' });
        const upgraded = profiles.getServerProfileById(placeholder.id);
        expect(upgraded?.descriptorProvenance).toBeUndefined();
        expect(upgraded?.canonicalServerUrl ?? upgraded?.serverUrl).toBe('https://observed-real.example.test');
        expect(upgraded?.homeConnectionDescriptor?.revision).toBe(2);
    });
});
