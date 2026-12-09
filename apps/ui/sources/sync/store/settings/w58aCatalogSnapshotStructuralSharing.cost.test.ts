import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AcpCatalogRecordV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { ConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { ConnectedMetadataCatalogV1 } from '@happier-dev/protocol/connect/connectedMetadataCatalogV1';
import type { ProfileCatalogRecordV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { RemoteHostRecordV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';

import {
    applyAcpCatalogSnapshot,
    getAcpCatalogSnapshot,
    resetAcpCatalogSnapshotsForTests,
    subscribeAcpCatalogSnapshots,
} from './acpCatalogSnapshot';
import {
    applyConnectedAccountCatalogSnapshot,
    getConnectedAccountCatalogValue,
    resetConnectedAccountCatalogSnapshotsForTests,
    subscribeConnectedAccountCatalogSnapshots,
} from './connectedAccountCatalogSnapshot';
import {
    applyConnectedMetadataCatalogSnapshot,
    getConnectedMetadataCatalog,
    resetConnectedMetadataCatalogSnapshotsForTests,
    subscribeConnectedMetadataCatalog,
} from './connectedMetadataCatalogSnapshot';
import {
    applyProfileCatalogSnapshot,
    getProfileCatalogSnapshot,
    resetProfileCatalogSnapshotsForTests,
    subscribeProfileCatalogSnapshots,
} from './profileCatalogSnapshot';
import {
    applyRemoteHostCatalogSnapshot,
    getRemoteHostCatalogSnapshot,
    resetRemoteHostCatalogSnapshotsForTests,
    subscribeRemoteHostCatalogSnapshots,
} from './remoteHostCatalogSnapshot';

const SCOPE = Object.freeze({ serverId: 'server-w58a', accountId: 'account-w58a' });
const SERVICE = Object.freeze({ pluginId: 'custom.safe-profile', localId: 'compute' });

afterEach(() => {
    vi.restoreAllMocks();
    resetProfileCatalogSnapshotsForTests();
    resetAcpCatalogSnapshotsForTests();
    resetRemoteHostCatalogSnapshotsForTests();
    resetConnectedAccountCatalogSnapshotsForTests();
    resetConnectedMetadataCatalogSnapshotsForTests();
});

function buildProfileRows(count: number, mutatedIndex?: number): ProfileCatalogRecordV1[] {
    return Array.from({ length: count }, (_, index) => ({
        revision: mutatedIndex === index ? 2 : 1,
        record: {
            v: 1,
            id: `profile-${index}`,
            name: mutatedIndex === index ? `Profile ${index} Updated` : `Profile ${index}`,
            description: `Description ${index}`,
            environmentVariables: [{ name: 'MODEL', value: `m-${index}` }],
            defaultPermissionModeByTargetKey: {},
            compatibilityByTargetKey: {},
            isBuiltIn: false,
            createdAt: 1000 + index,
            updatedAt: mutatedIndex === index ? 2000 : 1000 + index,
        } as unknown as ProfileCatalogRecordV1['record'],
    }));
}

function buildAcpRecord(count: number, mutatedIndex?: number): AcpCatalogRecordV1 {
    return {
        v: 1,
        definitions: Array.from({ length: count }, (_, index) => ({
            id: `acp-${index}`,
            name: `acp-agent-${index}`,
            title: mutatedIndex === index ? `ACP ${index} Updated` : `ACP ${index}`,
            command: 'agent-bin',
            args: ['--serve', String(index)],
            env: { MODE: 'prod' },
            transportProfile: 'generic',
            capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
            createdAt: 1000 + index,
            updatedAt: mutatedIndex === index ? 2000 : 1000 + index,
        })) as unknown as AcpCatalogRecordV1['definitions'],
    };
}

function buildRemoteHosts(count: number, mutatedIndex?: number): RemoteHostRecordV1[] {
    return Array.from({ length: count }, (_, index) => ({
        v: 1,
        id: `host-${index}`,
        name: mutatedIndex === index ? `Host ${index} Updated` : `Host ${index}`,
        target: `dev${index}.example.test`,
        port: 22,
        createdAt: 1000 + index,
        updatedAt: mutatedIndex === index ? 2000 : 1000 + index,
    })) as unknown as RemoteHostRecordV1[];
}

function buildConnectedMetadata(count: number): ConnectedMetadataCatalogV1 {
    return {
        presentation: {
            status: 'ready',
            revision: 1,
            entries: Array.from({ length: count }, (_, index) => ({
                v: 1 as const,
                subject: {
                    kind: 'account' as const,
                    account: { service: SERVICE, accountId: `acct-${index}` },
                },
                label: `Account ${index}`,
            })),
            diagnostics: [],
        },
        acknowledgements: {
            status: 'ready',
            revision: 1,
            entries: Array.from({ length: 20 }, (_, index) => ({
                v: 1 as const,
                subject: {
                    kind: 'warning' as const,
                    warningId: `warning-${index}`,
                    scope: { kind: 'account' as const },
                },
                acknowledged: true,
            })),
            diagnostics: [],
        },
    };
}

describe('W58-A settings catalog snapshot zero-JSON.stringify structural sharing cost contracts', () => {
    it('reconciles 50-row Profile, ACP, RemoteHost, ConnectedAccount, and ConnectedMetadata snapshots with 0 JSON.stringify calls and preserves unchanged row identities', () => {
        // Seed initial 50-row snapshots across all 5 stores.
        applyProfileCatalogSnapshot(
            SCOPE,
            {
                status: 'ready',
                authority: 'inactive',
                source: 'destination',
                control: null,
                controlRevision: 'absent',
                records: buildProfileRows(50),
                diagnostics: [],
                referenceGuardRevision: 1,
            },
            true,
        );
        applyAcpCatalogSnapshot(
            SCOPE,
            { status: 'ready', revision: 1, record: buildAcpRecord(50) },
            true,
        );
        applyRemoteHostCatalogSnapshot(
            SCOPE,
            { status: 'ready', revision: 1, hosts: buildRemoteHosts(50), diagnostics: [] },
            true,
        );
        const initialPurposes = {
            key: 'purposes',
            value: { v: 1, bindingsByPurpose: {} },
        } as unknown as ConnectedAccountCatalogRecordV1;
        applyConnectedAccountCatalogSnapshot(
            SCOPE,
            'purposes',
            { status: 'ready', revision: 1, record: initialPurposes },
            true,
        );
        applyConnectedMetadataCatalogSnapshot(SCOPE, buildConnectedMetadata(50), true);

        const initialProfileSnap = getProfileCatalogSnapshot(SCOPE)!;
        const initialAcpSnap = getAcpCatalogSnapshot(SCOPE)!;
        const initialHostSnap = getRemoteHostCatalogSnapshot(SCOPE)!;
        const initialAccountSnap = getConnectedAccountCatalogValue(SCOPE, 'purposes');
        const initialMetadataSnap = getConnectedMetadataCatalog(SCOPE);

        let notifications = 0;
        const unsubs = [
            subscribeProfileCatalogSnapshots(() => { notifications += 1; }),
            subscribeAcpCatalogSnapshots(() => { notifications += 1; }),
            subscribeRemoteHostCatalogSnapshots(() => { notifications += 1; }),
            subscribeConnectedAccountCatalogSnapshots(() => { notifications += 1; }),
            subscribeConnectedMetadataCatalog(() => { notifications += 1; }),
        ];

        const stringifySpy = vi.spyOn(JSON, 'stringify');

        try {
            // 10 identical refreshes across all 5 stores -> 0 JSON.stringify calls, 0 notifications, exact identity retained.
            for (let i = 0; i < 10; i += 1) {
                applyProfileCatalogSnapshot(
                    SCOPE,
                    {
                        status: 'ready',
                        authority: 'inactive',
                        source: 'destination',
                        control: null,
                        controlRevision: 'absent',
                        records: buildProfileRows(50),
                        diagnostics: [],
                        referenceGuardRevision: 1,
                    },
                    true,
                );
                applyAcpCatalogSnapshot(
                    SCOPE,
                    { status: 'ready', revision: 1, record: buildAcpRecord(50) },
                    true,
                );
                applyRemoteHostCatalogSnapshot(
                    SCOPE,
                    { status: 'ready', revision: 1, hosts: buildRemoteHosts(50), diagnostics: [] },
                    true,
                );
                applyConnectedAccountCatalogSnapshot(
                    SCOPE,
                    'purposes',
                    {
                        status: 'ready',
                        revision: 1,
                        record: {
                            key: 'purposes',
                            value: { v: 1, bindingsByPurpose: {} },
                        } as unknown as ConnectedAccountCatalogRecordV1,
                    },
                    true,
                );
                applyConnectedMetadataCatalogSnapshot(SCOPE, buildConnectedMetadata(50), true);
            }

            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(notifications).toBe(0);
            expect(getProfileCatalogSnapshot(SCOPE)).toBe(initialProfileSnap);
            expect(getAcpCatalogSnapshot(SCOPE)).toBe(initialAcpSnap);
            expect(getRemoteHostCatalogSnapshot(SCOPE)).toBe(initialHostSnap);
            expect(getConnectedAccountCatalogValue(SCOPE, 'purposes')).toBe(initialAccountSnap);
            expect(getConnectedMetadataCatalog(SCOPE)).toBe(initialMetadataSnap);

            // Single-row mutation control across Profile, ACP, and RemoteHost:
            // mutates only row 25, retains all 49 sibling row identities, and still calls JSON.stringify 0 times.
            applyProfileCatalogSnapshot(
                SCOPE,
                {
                    status: 'ready',
                    authority: 'inactive',
                    source: 'destination',
                    control: null,
                    controlRevision: 'absent',
                    records: buildProfileRows(50, 25),
                    diagnostics: [],
                    referenceGuardRevision: 1,
                },
                true,
            );
            applyAcpCatalogSnapshot(
                SCOPE,
                { status: 'ready', revision: 2, record: buildAcpRecord(50, 25) },
                true,
            );
            applyRemoteHostCatalogSnapshot(
                SCOPE,
                { status: 'ready', revision: 2, hosts: buildRemoteHosts(50, 25), diagnostics: [] },
                true,
            );

            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(notifications).toBe(3);

            const nextProfileData = getProfileCatalogSnapshot(SCOPE)!.data!;
            expect(nextProfileData[25]).not.toBe(initialProfileSnap.data![25]);
            expect(nextProfileData[0]).toBe(initialProfileSnap.data![0]);
            expect(nextProfileData[49]).toBe(initialProfileSnap.data![49]);

            const nextAcpDefs = getAcpCatalogSnapshot(SCOPE)!.data!.definitions;
            expect(nextAcpDefs[25]).not.toBe(initialAcpSnap.data!.definitions[25]);
            expect(nextAcpDefs[0]).toBe(initialAcpSnap.data!.definitions[0]);
            expect(nextAcpDefs[49]).toBe(initialAcpSnap.data!.definitions[49]);

            const nextHosts = getRemoteHostCatalogSnapshot(SCOPE)!.data!;
            expect(nextHosts[25]).not.toBe(initialHostSnap.data![25]);
            expect(nextHosts[0]).toBe(initialHostSnap.data![0]);
            expect(nextHosts[49]).toBe(initialHostSnap.data![49]);
        } finally {
            for (const unsub of unsubs) unsub();
        }
    });
});
