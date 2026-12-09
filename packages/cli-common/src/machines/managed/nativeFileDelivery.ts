import { safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { buildBootstrapRootCommand } from '../../systemTasks/ssh/remoteBootstrapCommandBuilder.js';
import { SystemTaskExecutionError } from '../../systemTasks/runSystemTask.js';
import { MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { JsonValue } from '@happier-dev/protocol';
import type { ManagedNativeBootstrapIO } from '../../systemTasks/kinds/managedMachineEnrollment.js';

export type ManagedNativeFileDeliveryIO = ManagedNativeBootstrapIO & Readonly<{
  dedicatedIdentity?: boolean;
  bootstrapExec?: ManagedNativeBootstrapIO['exec'];
  cleanupExec?: ManagedNativeBootstrapIO['exec'];
}>;

const NATIVE_FILE_DELIVERY_WAVE_CONCURRENCY = 6;

/** The existing native file transfer owns fragmentation for filesystem and HTTP
 * sources alike. A complete archive is published only after every fragment. */
export async function deliverManagedNativeArchive(input: Readonly<{
  chunks: AsyncIterable<Uint8Array>; guestPath: string; resource: JsonValue; signal?: AbortSignal;
  totalBytes?: number;
  onProgress?(progress: Readonly<{ transferredBytes: number; totalBytes: number }>): void;
}>, native: ManagedNativeFileDeliveryIO): Promise<void> {
  const partial = `${input.guestPath}.partial`;
  const chunk = `${input.guestPath}.chunk`;
  // This is the incumbent Action body boundary, including actual JSON metadata and indexed wave suffix.
  const metadataBytes = new TextEncoder().encode(JSON.stringify({ resource: input.resource, guestPath: `${chunk}.9`, bytesBase64: '' })).byteLength;
  const chunkBytes = Math.floor((MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 - metadataBytes) / 4) * 3;
  if (chunkBytes < 1) throw new SystemTaskExecutionError('invalid_payload', 'Native file metadata exceeds the Action body budget.');
  const exec = async (command: string) => {
    input.signal?.throwIfAborted();
    const result = await native.exec({ command, signal: input.signal });
    input.signal?.throwIfAborted();
    if (result.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native payload staging failed.');
  };
  let transferPath: string | undefined;
  const cleanupPaths = new Set<string>();
  const guestChunkCleanupPaths = new Set<string>();
  if (native.dedicatedIdentity) {
    if (!native.bootstrapExec || !native.cleanupExec) throw new SystemTaskExecutionError('managed_enrollment_unavailable', 'Dedicated file delivery requires its bootstrap transport.');
    const staged = await native.bootstrapExec({ command: 'mktemp /tmp/happier-bootstrap-transfer.XXXXXXXX', signal: input.signal });
    transferPath = staged.stdout.trim();
    if (staged.status !== 0 || !transferPath.startsWith('/tmp/happier-bootstrap-transfer.') || /[\r\n\0]/u.test(transferPath)) {
      throw new SystemTaskExecutionError('remote_command_failed', 'Native payload transfer staging failed.');
    }
    cleanupPaths.add(transferPath);
  }
  try {
    let transferredBytes = 0;
    const report = () => {
      if (input.totalBytes !== undefined) input.onProgress?.({ transferredBytes, totalBytes: input.totalBytes });
    };
    report();

    let partialInitialized = false;
    const ensurePartialInitialized = async () => {
      if (partialInitialized) return;
      await exec(`umask 077; : > ${safeBashSingleQuote(partial)}`);
      partialInitialized = true;
    };

    const flushWave = async (wave: readonly Uint8Array[], isFinalSingleChunk: boolean) => {
      if (wave.length === 0) return;
      if (isFinalSingleChunk && !partialInitialized && wave.length === 1) {
        const onlyChunk = wave[0]!;
        if (transferPath) {
          await native.putFile({ path: transferPath, bytes: onlyChunk, signal: input.signal });
          const installed = await native.bootstrapExec!({
            command: buildBootstrapRootCommand(`install -o happier -g happier -m 0600 -- ${safeBashSingleQuote(transferPath)} ${safeBashSingleQuote(input.guestPath)}`),
            signal: input.signal,
          });
          if (installed.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native payload transfer failed.');
        } else {
          await native.putFile({ path: partial, bytes: onlyChunk, signal: input.signal });
          await exec(`chmod 600 -- ${safeBashSingleQuote(partial)} && mv -- ${safeBashSingleQuote(partial)} ${safeBashSingleQuote(input.guestPath)}`);
        }
        transferredBytes += onlyChunk.byteLength;
        report();
        return;
      }

      await ensurePartialInitialized();
      const waveTargets = wave.map((bytes, index) => {
        const guestChunkPath = `${chunk}.${index}`;
        const uploadPath = transferPath ? `${transferPath}.${index}` : guestChunkPath;
        if (transferPath) cleanupPaths.add(uploadPath);
        guestChunkCleanupPaths.add(guestChunkPath);
        return { bytes, guestChunkPath, uploadPath };
      });
      // Upload chunks sequentially so single-operation native custody leases
      // (e.g. managed acquire enrollment sharing one operationId) never collide,
      // while keeping the wave-batched install/cat/rm exec RTT reduction.
      for (const { bytes, uploadPath } of waveTargets) {
        input.signal?.throwIfAborted();
        await native.putFile({ path: uploadPath, bytes, signal: input.signal });
      }
      input.signal?.throwIfAborted();

      if (transferPath) {
        const installCommands = waveTargets.map(({ uploadPath, guestChunkPath }) =>
          `install -o happier -g happier -m 0600 -- ${safeBashSingleQuote(uploadPath)} ${safeBashSingleQuote(guestChunkPath)}`);
        const copied = await native.bootstrapExec!({
          command: buildBootstrapRootCommand(installCommands.join(' && ')),
          signal: input.signal,
        });
        if (copied.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native payload transfer failed.');
      }

      const quotedChunks = waveTargets.map(({ guestChunkPath }) => safeBashSingleQuote(guestChunkPath)).join(' ');
      await exec(`cat -- ${quotedChunks} >> ${safeBashSingleQuote(partial)} && rm -f -- ${quotedChunks}`);
      for (const { guestChunkPath } of waveTargets) guestChunkCleanupPaths.delete(guestChunkPath);
      for (const { bytes } of waveTargets) transferredBytes += bytes.byteLength;
      report();
    };

    const chunkCapacity = Math.min(chunkBytes, input.totalBytes ?? chunkBytes);
    let currentBuffer = new Uint8Array(Math.max(1, chunkCapacity));
    let filled = 0;
    const pendingWave: Uint8Array[] = [];

    for await (const bytes of input.chunks) {
      input.signal?.throwIfAborted();
      for (let offset = 0; offset < bytes.byteLength;) {
        const take = Math.min(bytes.byteLength - offset, currentBuffer.byteLength - filled);
        currentBuffer.set(bytes.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === currentBuffer.byteLength) {
          pendingWave.push(currentBuffer);
          filled = 0;
          if (pendingWave.length === NATIVE_FILE_DELIVERY_WAVE_CONCURRENCY) {
            const batch = pendingWave.splice(0, pendingWave.length);
            await flushWave(batch, false);
          }
          currentBuffer = new Uint8Array(Math.max(1, chunkCapacity));
        }
      }
    }
    if (filled > 0) {
      pendingWave.push(currentBuffer.subarray(0, filled));
      filled = 0;
    }

    if (pendingWave.length === 1 && !partialInitialized) {
      await flushWave(pendingWave, true);
      return;
    }
    if (pendingWave.length > 0) {
      await flushWave(pendingWave, false);
    } else if (!partialInitialized) {
      await ensurePartialInitialized();
    }
    await exec(`mv -- ${safeBashSingleQuote(partial)} ${safeBashSingleQuote(input.guestPath)}`);
  } finally {
    if (guestChunkCleanupPaths.size > 0 && !input.signal?.aborted) {
      const quoted = [...guestChunkCleanupPaths].map(safeBashSingleQuote).join(' ');
      await native.exec({ command: `rm -f -- ${quoted}` }).catch(() => undefined);
    }
    if (cleanupPaths.size > 0) {
      const quoted = [...cleanupPaths].map(safeBashSingleQuote).join(' ');
      await native.cleanupExec!({ command: `rm -f -- ${quoted}` });
    }
  }
}
