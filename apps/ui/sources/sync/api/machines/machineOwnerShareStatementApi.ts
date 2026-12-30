import { emitWithAckCancellable } from '@happier-dev/sync-client';
import { MachineContentKeyTransitionResultV1Schema, MachineContentKeyTransitionSnapshotV1Schema, MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { MachineUpdateMetadataResponseSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import {
    readMachineOwnerShareRemainingV1, updateMachineOwnerShareStatementV1, type MachineShareChange,
} from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { MachineOwnerShareChangeResultV1Schema } from '@happier-dev/protocol/machines/machineOwnerShareStatementSchemaV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { parseMachinePublishedMetadataV1, StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';
import { readMachineEncryptionContextInput } from '@/sync/encryption/machineEncryption';
import { resolveScopedMachineContentKeyPreparation } from '@/sync/encryption/scopedAccountEncryption';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createScopedSocketConnectParams } from '@/sync/runtime/orchestration/serverScopedRpc/createScopedSocketConnectParams';

export async function publishMachineOwnerShareChange(params: Readonly<{
    authority: ServerAccountRequestAuthority;
    machineId: string;
    change: MachineShareChange;
    signal: AbortSignal;
    isCurrent: () => boolean;
}>) {
    const { authority, machineId, change, signal } = params;
    const { scope, context } = authority;
    const encryption = context.encryption;
    const homeId = resolvePortableServerIdentityForRoutingId(scope.serverId);
    const generation = encryption && captureEncryptionGenerationCurrentness(encryption);
    const isCurrent = () => !signal.aborted && params.isCurrent() && (!generation || generation.isCurrent());
    const path = `/v1/machines/${encodeURIComponent(machineId)}`;
    const fetch = async (requestPath: string, init?: RequestInit) => {
        if (!isCurrent()) return null;
        const response = await authority.request(requestPath, { ...init, signal });
        // Home answers 404 when this Account has no access to the computer, for example after removing its own Team.
        if (response.status === 404) return undefined;
        return response.ok && isCurrent() ? await response.json() as unknown : null;
    };
    const readMachine = async () => {
        const payload = await fetch(path);
        if (payload === undefined) return undefined;
        if (!payload || typeof payload !== 'object' || !('machine' in payload)) return null;
        const row = MachinePublishedRowV1Schema.parse(payload.machine);
        return row.id === machineId ? row : null;
    };
    let observed = await readMachine();
    if (observed === undefined) return 'not_required';
    if (!observed) return 'unavailable';
    if (observed.access?.resourceMode !== 'e2ee') return 'not_required';
    if (observed.access.custodian.accountId !== scope.accountId) {
        if (observed.access.role !== 'manage') return 'not_required';
        if (!encryption || !homeId) return 'locked';
        // Only the owner's Happier can seal the record. Home saved this change, and the computer checks both.
        const payload = { machineId, ...change };
        return MachineOwnerShareChangeResultV1Schema.parse(await machineRpcWithServerScope<unknown, typeof payload>({
            serverId: scope.serverId, accountId: scope.accountId, machineId, method: RPC_METHODS.MACHINES_OWNER_SHARE_CHANGE, payload, signal,
        })).status;
    }
    // The computer keeps deciding by the older record, so this isn't finished.
    if (!encryption || !homeId) return 'locked';
    if (!observed.installationId || observed.access.accessState !== 'ready') return 'unavailable';
    const identity = { homeId, machineId, installationId: observed.installationId, accountId: scope.accountId };
    const owner = await resolveScopedMachineContentKeyPreparation({ serverId: scope.serverId,
        serverUrl: context.targetServerUrl, credentials: context.credentials ?? { token: context.token } });
    if (owner?.accountMode !== 'e2ee' || !isCurrent()) return 'unavailable';
    const transitionPath = `${path}/content-key/transition`;
    const prepared = await owner.prepare({ machineId, custodianAccountId: scope.accountId, signal, isCurrent,
        accountRecipient: { homeId, read: async () => {
            const snapshot = MachineContentKeyTransitionSnapshotV1Schema.safeParse(await fetch(transitionPath));
            return snapshot.success ? snapshot.data.accountRecipient ?? null : null;
        } },
        observe: async () => {
            const row = observed ?? await readMachine();
            observed = null;
            if (!row) throw new Error('Machine metadata is unavailable');
            return row;
        },
        transition: async input => MachineContentKeyTransitionResultV1Schema.parse(await fetch(transitionPath, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        })),
    });
    if (prepared.encryptionMode !== 'e2ee' || prepared.row.installationId !== identity.installationId) return 'unavailable';
    const contentRoot = await encryption.copyCurrentAccountContentRoot();
    if (!contentRoot) return 'locked';
    let initial: Awaited<ReturnType<typeof readMachine>> = prepared.row;
    let basis: { key: string | null; codec: Awaited<ReturnType<typeof encryption.openEncryption>> } | undefined;
    let socket: Awaited<ReturnType<typeof createEphemeralServerSocketClient>> | undefined;
    const open = async (codec: Awaited<ReturnType<typeof encryption.openEncryption>>, ciphertext: string) => {
        const [raw] = await codec.decrypt([decodeBase64(ciphertext)], { signal });
        const opened = StoredMachinePublishedMetadataV1Schema.safeParse(raw);
        return opened.success ? opened.data : null;
    };
    const port: MachineMetadataFieldPortV1 = {
        read: async () => {
            const row = initial ?? await readMachine();
            initial = null;
            if (!row?.metadata || row.installationId !== identity.installationId || !isCurrent()) return { status: 'unavailable' };
            const input = readMachineEncryptionContextInput(row, scope.accountId);
            if (input.expectedDataEncryptionKey === undefined) return { status: 'locked' };
            const dataKey = row.dataEncryptionKey === prepared.row.dataEncryptionKey ? prepared.encryptionKey ?? null
                : input.dataEncryptionKey ? await encryption.decryptEncryptionKey(input.dataEncryptionKey, {
                ...scope, dataKeyPurpose: 'machine', workClass: 'interactive', signal, shouldContinue: isCurrent,
            }) : null;
            if (input.dataEncryptionKey && !dataKey || !isCurrent()) return { status: 'locked' };
            const codec = await encryption.openEncryption(dataKey, scope, isCurrent);
            const metadata = await open(codec, row.metadata);
            if (!metadata || !isCurrent()) return { status: 'unavailable' };
            basis = { key: input.expectedDataEncryptionKey, codec };
            return { status: 'ready', metadata, metadataVersion: row.metadataVersion };
        },
        compareAndSwap: async ({ metadata, expectedMetadataVersion }) => {
            if (!basis || !isCurrent()) return { status: 'unavailable' };
            const { codec, key } = basis;
            const published = parseMachinePublishedMetadataV1(metadata);
            const [encoded] = await codec.encrypt([published]);
            if (!isCurrent()) return { status: 'unavailable' };
            socket ??= await createEphemeralServerSocketClient(createScopedSocketConnectParams(context, authority.transferCarrierCustody));
            if (!isCurrent()) return { status: 'unavailable' };
            const result = MachineUpdateMetadataResponseSchema.safeParse(await emitWithAckCancellable({
                socket, event: 'machine-update-metadata', timeoutMs: null, signal,
                payload: { machineId, metadata: encodeBase64(encoded!), expectedVersion: expectedMetadataVersion, expectedDataEncryptionKey: key },
            }));
            if (!result.success) return { status: 'outcomeUnknown' };
            const answer = result.data;
            if ('error' in answer || answer.result === 'error') return { status: 'unavailable' };
            if (answer.result === 'key-mismatch') {
                const latest = await port.read();
                return latest.status === 'ready' ? { ...latest, status: 'conflict' } : latest;
            }
            const opened = answer.metadata === undefined ? published : await open(codec, answer.metadata);
            return opened ? { status: answer.result === 'success' ? 'applied' : 'conflict',
                metadata: opened, metadataVersion: answer.version } : { status: 'outcomeUnknown' };
        },
    };
    try {
        return await updateMachineOwnerShareStatementV1({ port, identity, contentRoot,
            change, randomBytes: getRandomBytes, signal,
            readRemaining: async () => readMachineOwnerShareRemainingV1(await fetch(bindMachineAccessActionHttpRequestV1(
                'machines.access.grants.list', { serverId: scope.serverId, machineId },
            ).path), machineId, scope.accountId),
            readHistory: encryption.createAccountContentHistoryReader(signal) });
    } finally {
        socket?.disconnect();
        contentRoot.fill(0);
    }
}
