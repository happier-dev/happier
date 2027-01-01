import type { Machine } from '@/sync/domains/state/storageTypes';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { installationXWingPublicKeyFixture, machineMetadataKeysFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readMachineInstallationPublicKey } from '@/sync/domains/machines/machineInstallationPublicKey';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import { AccessibleMachineAccessV1Schema, type MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineKeyBasisV1Schema, MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginProjectionV2Schema, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MachineAgentInventoryItemSchema, type CapabilitiesDetectResponse } from '@happier-dev/protocol/capabilities';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { BugReportMachineDiagnosticsSnapshot } from '@happier-dev/protocol/diagnostics/bugReportMachineDiagnostics';
import { projectMachineDoctorSnapshotForAction, type DoctorSnapshot } from '@happier-dev/protocol/diagnostics/doctorSnapshot';

/**
 * A Machine whose presence the presence owner has answered, as a live row is: an unanswered row is only a cold
 * target, never online or offline (12edbadfec2). Presence-dependent suites build their Machines with this.
 */
export function createAnsweredMachineFixture(overrides: Parameters<typeof createMachineFixture>[0] = {}): Machine {
    const machine = createMachineFixture({ presenceProtocolVersion: 1, ...overrides });
    publishMachineActivity(machine, { active: machine.active, activeAt: machine.activeAt }, []);
    return machine;
}

/** The X-Wing key a Home names beside this computer's Ed25519 key. */
export function installationXWingPublicKeyAnswer(installationPublicKey: string | null | undefined) {
    const key = readMachineInstallationPublicKey(installationPublicKey);
    return key ? { installationXWingPublicKey: encodeBase64(installationXWingPublicKeyFixture(key), 'base64url') } : {};
}

/** The published row of the person's own computer, whose keys their Account confirmed. */
export async function createOwnMachineRowFixture(input: Readonly<{ homeId: string; accountId: string; contentRoot: Uint8Array; machineId: string; fill: number }>) {
    const { homeId, accountId, contentRoot, machineId, fill } = input;
    const installationId = `installation-${machineId}`;
    const installationPublicKey = deriveEd25519KeyPair(new Uint8Array(32).fill(fill)).publicKey;
    const { publicKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(fill));
    const installationXWingPublicKey = encodeBase64(publicKey, 'base64url');
    return { ...createPlainMachineRowFixture({ id: machineId, accountId }), installationId, installationPublicKey: encodeBase64(installationPublicKey), installationXWingPublicKey,
        installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes: length => new Uint8Array(length).fill(fill),
            target: { homeId, accountId, machineId, installationId, installationPublicKey, installationXWingPublicKey: publicKey } }) };
}

/** The Home's Machine reads for those rows. Its list leaves out the keys, which only a read of chosen Machines carries. */
export function createOwnMachineReadResponseFixture(rows: readonly Readonly<{ id: string }>[], path: string, init?: RequestInit): Response | null {
    const { pathname } = new URL(path, 'https://home.test');
    if (pathname === '/v1/machines') return Response.json(rows.map(row => ({ ...row, installationXWingPublicKey: undefined, installationKeySelfBindingV1: undefined })));
    return pathname === '/v1/machines/read-batch' ? createMachineReadBatchResponseFixture(init?.body, id => rows.find(row => row.id === id) ?? null) : null;
}

/** Complete daemon RPC wire response; doctor-only tests replace the snapshot they exercise. */
export function createMachineDiagnosticsFixture(overrides: Partial<BugReportMachineDiagnosticsSnapshot> = {}): BugReportMachineDiagnosticsSnapshot {
    return {
        daemonState: null,
        daemonLogs: [],
        doctorSnapshot: null,
        runtime: { cwd: '/project', platform: 'linux', nodeVersion: 'v22' },
        stackContext: null,
        ...overrides,
    };
}

/** What a current daemon answers to the Doctor read: the health fields with the full snapshot beside them. */
export function createMachineDoctorReplyFixture<Snapshot extends DoctorSnapshot>(snapshot: Snapshot) {
    return { ...projectMachineDoctorSnapshotForAction(snapshot), doctorSnapshot: snapshot };
}

/** Current HTTP batch wire, backed by the same explicit external rows as exact reads. */
export function createMachineReadBatchResponseFixture(body: unknown, readMachine: (machineId: string) => unknown | null): Response {
    const input = MachineReadBatchRequestV1Schema.parse(typeof body === 'string' ? JSON.parse(body) : body);
    return Response.json(MachineReadBatchResponseV1Schema.parse({ results: input.machineIds.map(machineId => {
        const machine = readMachine(machineId);
        return machine === null ? { machineId, status: 'not_found' } : { machineId, status: 'found', machine };
    }) }));
}

/** Plain transport fixtures intentionally admit any requested Machine ID for this Account. */
export function createPlainMachineReadHttpResponseFixture(path: string, init?: RequestInit, accountId = 'artifact-account', machineOverrides?: Partial<Machine>): Response | null {
    const read = (id: string) => createPlainMachineRowFixture({ id, accountId,
        ...(machineOverrides ? { machine: createMachineFixture({ activeAt: Date.now(), ...machineOverrides, id }) } : {}) });
    if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, read);
    const exact = /^\/v1\/machines\/([^/]+)$/.exec(path);
    if (exact && (init?.method ?? 'GET') === 'GET') return Response.json({ machine: read(decodeURIComponent(exact[1]!)) });
    return null;
}

export type ReadyMachineAgentInventoryFixture = {
    projection: PluginProjectionV2;
    capabilities: {
        protocolVersion: 1;
        results: Record<string, {
            ok: true;
            checkedAt: number;
            data: ReturnType<typeof MachineAgentInventoryItemSchema.parse> & {
                isLoggedIn: boolean;
                authStatus: { state: string; checkedAt: number };
            };
        }>;
    };
};

/** Daemon declarations and native probe facts; catalog/admission projections stay real. */
export function createReadyMachineAgentInventoryFixture(agents: readonly Readonly<{ agentId: string; title: string }>[]): ReadyMachineAgentInventoryFixture {
    const items = agents.map(agent => MachineAgentInventoryItemSchema.parse({ ...agent,
        installed: true, version: '1.0.0', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'status_only' }, platform: { supported: true },
        install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
    }));
    return {
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: Object.fromEntries(items.map(item => [item.agentId, {
            id: item.agentId, title: item.title, isBuiltIn: true, providerOwnedEnvironmentKeys: [],
            capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        }])) }),
        capabilities: { protocolVersion: 1, results: Object.fromEntries(items.map(item => [`cli.${item.agentId}`, {
            ok: true, checkedAt: 1, data: { ...item, isLoggedIn: true, authStatus: { state: 'logged_in', checkedAt: 1 } },
        }])) } satisfies CapabilitiesDetectResponse,
    };
}

/** Already-hydrated client row; pending/locked fixtures override its admitted availability. */
/** Complete Machine metadata; tests override only the facts they exercise. */
export function createMachineMetadataFixture(overrides: Partial<NonNullable<Machine['metadata']>> = {}): NonNullable<Machine['metadata']> {
    return {
        host: 'tester.local',
        platform: 'darwin',
        happyCliVersion: '0.0.0-test',
        happyHomeDir: '/Users/tester/.happy-dev',
        homeDir: '/Users/tester',
        // A computer names both of its keys together.
        ...(overrides.installationPublicKey ? machineMetadataKeysFixture(overrides.installationPublicKey) : {}),
        ...overrides,
    };
}

export function createMachineFixture(overrides: Partial<Machine> = {}): Machine {
    const createdAt = overrides.createdAt ?? 1;
    const updatedAt = overrides.updatedAt ?? createdAt;

    return {
        id: 'machine-1',
        managedMachineRef: null,
        seq: 1,
        createdAt,
        updatedAt,
        active: true,
        activeAt: updatedAt,
        metadata: createMachineMetadataFixture(),
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
        availability: { kind: 'available' },
        ...overrides,
    };
}

export function createMachineListByServerIdFixture(
    machines: Machine[],
    serverId: string = 'server-a',
): Record<string, Machine[]> {
    return {
        [serverId]: machines,
    };
}

/** A Home census row, not an already-opened client projection. */
export function createPlainMachineRowFixture(input: Readonly<{ id: string; accountId: string; machine?: Machine }>): FetchedMachineRow & {
    access: ReturnType<typeof AccessibleMachineAccessV1Schema.parse>;
} {
    const machine = input.machine ?? createMachineFixture({ id: input.id, activeAt: Date.now() });
    return {
        id: machine.id, kind: 'persistent', seq: machine.seq,
        managedMachineRef: machine.managedMachineRef ?? null,
        createdAt: machine.createdAt, updatedAt: machine.updatedAt,
        active: machine.active, activeAt: machine.activeAt,
        ...(machine.presenceProtocolVersion === 1 ? { presenceProtocolVersion: 1 as const } : {}),
        metadata: encodePlainMachineStoredContent(machine.metadata), metadataVersion: machine.metadataVersion,
        daemonState: machine.daemonState == null ? null : encodePlainMachineStoredContent(machine.daemonState), daemonStateVersion: machine.daemonStateVersion,
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        ...(machine.operationProtocolCapabilities ? { operationProtocolCapabilities: machine.operationProtocolCapabilities } : {}),
        ...(machine.operationProtocolCapabilitiesRevision !== undefined
            ? { operationProtocolCapabilitiesRevision: machine.operationProtocolCapabilitiesRevision } : {}),
        revokedAt: null, replacedByMachineId: null,
        installationId: machine.installationId === undefined ? 'test-installation' : machine.installationId,
        ...(machine.installationPublicKey === undefined ? {} : { installationPublicKey: machine.installationPublicKey,
            ...installationXWingPublicKeyAnswer(machine.installationPublicKey) }),
        ...(machine.accessClass === undefined ? {} : { accessClass: machine.accessClass }),
        access: AccessibleMachineAccessV1Schema.parse(machine.access ?? { custodian: { accountId: input.accountId, displayName: 'Test Account' },
            role: 'manage', resourceMode: 'plain', accessState: 'ready' }),
    };
}

/**
 * A Plain owner Machine as Sync holds it after hydrating `createPlainMachineRowFixture`'s row: the same
 * row facts plus the content mode and access Sync reads before any Machine RPC. A bare
 * `createMachineFixture` has neither, which no hydrated available Machine lacks, so Machine RPC
 * owners rightly refuse it as "content mode unknown".
 */
export function createHydratedPlainMachineFixture(input: Readonly<{ id: string; accountId: string; machine?: Partial<Machine> }>): Machine {
    const machine = createMachineFixture({ ...input.machine, id: input.id });
    const row = createPlainMachineRowFixture({ id: input.id, accountId: input.accountId, machine });
    return { ...machine, storageMode: 'plain', dataEncryptionKey: row.dataEncryptionKey, access: row.access,
        installationId: row.installationId, installationPublicKey: row.installationPublicKey };
}

/** Ready Plain recipient wire: no opening key; the custodian's write basis stays explicit. */
export function createPlainSharedMachineRowFixture(input: Readonly<{
    id: string;
    custodianAccountId: string;
    role?: MachineAccessRoleV1;
    machine?: Machine;
}>): FetchedMachineRow {
    const owner = createPlainMachineRowFixture({ id: input.id, accountId: input.custodianAccountId, machine: input.machine });
    const row = {
        ...owner,
        storageMode: 'plain' as const,
        dataEncryptionKey: null,
        keyBasis: MachineKeyBasisV1Schema.parse({ dataEncryptionKey: owner.dataEncryptionKey,
            metadataVersion: owner.metadataVersion, daemonStateVersion: owner.daemonStateVersion }),
        access: AccessibleMachineAccessV1Schema.parse({ ...owner.access,
            custodian: { accountId: input.custodianAccountId, displayName: 'Owner' },
            role: input.role ?? 'use', resourceMode: 'plain', accessState: 'ready' }),
    };
    MachinePublishedRowWireV1Schema.parse(row);
    return row;
}
