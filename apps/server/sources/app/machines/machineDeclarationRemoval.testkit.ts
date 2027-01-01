import { randomBytes, randomUUID } from 'node:crypto';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, PluginManifestV2Schema } from '@happier-dev/protocol';
import { expect } from 'vitest';

import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { applyMachineReplacement } from './applyMachineReplacement';
import { revokeMachineInTx } from './machineMutations';

/** One Account whose Machines claimed different plugin versions, ending in the given Machine lifecycle. */
export async function expectGoneMachineDeclarations(ending: 'removed' | 'same installation replaced' | 'other installation replaced') {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    try {
        const machine = async (identity = { installationId: randomUUID(), installationMlDsa65PublicKey: randomBytes(32) }) => {
            const { id } = await db.machine.create({ data: { id: randomUUID(), accountId, active: false, ...identity,
                metadata: encodePlainMachineStoredContent({ host: 'claims' }), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
            return { machineId: id, identity };
        };
        const manifests = (version: string) => ['one', 'two'].map(name => PluginManifestV2Schema.parse({ schemaVersion: 2,
            id: `com.example.gone-${name}`, version, displayName: name, engines: { happier: '^1.0.0' }, contributes: {} }));
        const operations = createPluginAvailabilityOperations();
        const claim = async ({ machineId, identity }: Awaited<ReturnType<typeof machine>>, version: string) => {
            const { results } = await operations.claimCollectionWritersBatch({ accountId,
                input: { claims: manifests(version).map(manifest => ({ manifest })) },
                publisher: { machineId, installationId: identity.installationId } });
            expect(results.filter(result => 'error' in result)).toEqual([]);
        };
        const read = async () => {
            const current = await operations.readIntent({ accountId, input: { pluginId: 'com.example.gone-one' } });
            return { machines: (current.machineDeclarations ?? []).map(entry => entry.machineId).sort(),
                agreed: current.currentDeclaration !== null,
                bodies: await db.accountPluginDeclarationBody.count({ where: { accountId } }) };
        };
        const kept = await machine();
        const gone = await machine();
        await claim(kept, '2.0.0');
        await claim(gone, '1.0.0');
        expect(await read()).toEqual({ machines: [kept.machineId, gone.machineId].sort(), agreed: false, bodies: 4 });

        if (ending === 'removed') {
            await inTx(tx => revokeMachineInTx(tx, { accountId, machineId: gone.machineId }));
        } else {
            const successor = await machine(ending === 'same installation replaced' ? gone.identity : undefined);
            await inTx(tx => applyMachineReplacement({ tx, accountId, oldMachineId: gone.machineId,
                replacementMachineId: successor.machineId, reason: 'reauth', source: 'automatic', actorUserId: null }));
        }
        expect(await read()).toEqual(ending === 'other installation replaced'
            ? { machines: [kept.machineId, gone.machineId].sort(), agreed: false, bodies: 4 }
            : { machines: [kept.machineId], agreed: true, bodies: 2 });
        if (ending !== 'removed') return;

        // The last Machine leaves no bodies, and a new one can claim from there.
        await inTx(tx => revokeMachineInTx(tx, { accountId, machineId: kept.machineId }));
        expect(await read()).toEqual({ machines: [], agreed: false, bodies: 0 });
        const next = await machine();
        await claim(next, '3.0.0');
        expect(await read()).toEqual({ machines: [next.machineId], agreed: true, bodies: 2 });
    } finally {
        await db.accountChange.deleteMany({ where: { accountId } });
        await db.machine.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
    }
}
