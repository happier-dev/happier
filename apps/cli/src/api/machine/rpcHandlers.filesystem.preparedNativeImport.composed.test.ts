import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createFiniteUploadSender } from '@happier-dev/transfers/node';
import { FilesystemUploadOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { expect, it } from 'vitest';

import { createNativeFilesystemMemberFixture } from './filesystemMemberReceiver.testkit';

it.skipIf(process.platform !== 'linux')('settles an accepted native upload on confirmed worker exit', async () => {
    const fixture = await createNativeFilesystemMemberFixture();
    const { buildDirectTransferImportSessionEndpointPath } = await import('@/machines/transfer/directPeerTransport');
    const { createDirectTransferServerLifecycle } = await import('@/machines/transfer/directTransferServerLifecycle');
    const { createPreparedFilesystemTransferActionExecutor } = await import('@/machines/transfer/createPreparedFilesystemTransferActionExecutor');
    const { createFilesystemEffectTransferAdapter } = await import('@/rpc/handlers/fileSystem/filesystemEffectChannel');
    const { prepareNativeFilesystemEffect } = await import('@/rpc/handlers/fileSystem/prepareNativeFilesystemEffect');
    const requester = { serverId: fixture.homeServerIdentityId, accountId: 'member-a', machineId: fixture.machineId,
        installationId: fixture.installation.installationId };
    const rootPath = fixture.member;
    const channel = await prepareNativeFilesystemEffect({
        prepareNativeOperation: input => fixture.machine.prepareNativeOperation(input),
        identity: { kind: 'isolated', separationRequired: true, requester },
        operationKey: 'native-import-exit',
        configuration: { workingDirectory: rootPath, accessPolicy: { kind: 'osUser' } },
        signal: new AbortController().signal,
    });
    const nativeFilesystem = createFilesystemEffectTransferAdapter(channel);
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    try {
        const execute = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: rootPath,
            accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
        const bytes = Buffer.from([0, 255, 128, 10]);
        let accept!: (receipt: unknown) => void;
        const accepted = new Promise<unknown>(resolve => { accept = resolve; });
        const result = execute({
            actionId: 'daemon.filesystem.upload', nativeFilesystem,
            input: { rootPath, path: 'received.dat', overwrite: false, source: { sourceId: 'source', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') } },
            context: { runtimeAccountId: requester.accountId, serverId: requester.serverId,
                operationAcceptance: { operationId: 'native-import-exit', actionId: 'daemon.filesystem.upload', accept } },
        });
        const receipt = FilesystemUploadOutputSchema.parse(await Promise.race([accepted, result]));
        if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected an admitted upload');
        const { uploadId } = receipt.prepared;
        const admission = { homeId: requester.serverId, accountId: requester.accountId, grantId: uploadId };
        const sender = createFiniteUploadSender(receipt.prepared, admission);
        await expect(lifecycle.requestPreparedTransfer({ t: 'prepared_machine_transfer_v1', httpMethod: 'PUT',
            path: `${buildDirectTransferImportSessionEndpointPath(uploadId)}/chunks/0`,
            body: await sender.prepareChunk(0, bytes) }, admission)).resolves.toMatchObject({ status: 200 });
        const staged = (await readdir(rootPath, { recursive: true })).find(path => path.endsWith(`${uploadId}.upload`));
        if (!staged) throw new Error('Expected the native worker to stage the upload');
        const stagedPath = join(rootPath, staged);
        await expect(readFile(stagedPath)).resolves.toEqual(bytes);
        const [child] = fixture.children;
        if (!child?.stdout) throw new Error('Expected a supervised native worker');
        const lostChannel = once(child.stdout, 'close');
        child.stdout.destroy();
        await lostChannel;
        expect(child.exitCode).toBeNull();
        expect((await lifecycle.activity.read()).items.map(item => item.ownerRef)).toContain(uploadId);
        await expect(Promise.race([result, setImmediate('still waiting')])).resolves.toBe('still waiting');

        const exited = once(child, 'close');
        child.kill('SIGKILL');
        await exited;
        await expect(result).resolves.toMatchObject({
            success: false, status: 'unknown', errorCode: 'indeterminate',
        });
        expect((await lifecycle.activity.read()).items).toEqual([]);
        await expect(readFile(join(rootPath, 'received.dat'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
        await Promise.allSettled([lifecycle.stop(), channel.dispose()]);
    }
}, 120_000);
