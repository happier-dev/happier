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
const utf8Encoder = new TextEncoder();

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
  const metadataBytes = utf8Encoder.encode(JSON.stringify({ resource: input.resource, guestPath: `${chunk}.9`, bytesBase64: '' })).byteLength;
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
    const quotedPartial = safeBashSingleQuote(partial);
    const quotedGuestPath = safeBashSingleQuote(input.guestPath);

    const flushWave = async (wave: readonly Uint8Array[], isFinalSingleChunk: boolean, finalize: boolean) => {
      if (wave.length === 0) return;
      if (isFinalSingleChunk && !partialInitialized && wave.length === 1) {
        const onlyChunk = wave[0]!;
        if (transferPath) {
          await native.putFile({ path: transferPath, bytes: onlyChunk, signal: input.signal });
          const installed = await native.bootstrapExec!({
            command: buildBootstrapRootCommand(`install -o happier -g happier -m 0600 -- ${safeBashSingleQuote(transferPath)} ${quotedGuestPath}`),
            signal: input.signal,
          });
          if (installed.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native payload transfer failed.');
        } else {
          await native.putFile({ path: partial, bytes: onlyChunk, signal: input.signal });
          await exec(`chmod 600 ${quotedPartial} && mv -- ${quotedPartial} ${quotedGuestPath}`);
        }
        transferredBytes += onlyChunk.byteLength;
        report();
        return;
      }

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
      // Wave 1 creates/truncates the 0600 partial directly (no separate touch RTT),
      // and the final wave fuses atomic promotion (mv) onto the same guest exec.
      const writePartial = partialInitialized
        ? `cat -- ${quotedChunks} >> ${quotedPartial}`
        : `umask 077; cat -- ${quotedChunks} > ${quotedPartial}`;
      const promoteSuffix = finalize ? ` && mv -- ${quotedPartial} ${quotedGuestPath}` : '';
      await exec(`${writePartial} && rm -f -- ${quotedChunks}${promoteSuffix}`);
      partialInitialized = true;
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
        // Flush a full wave only when additional bytes arrive, so an exact
        // wave-boundary archive (e.g. 6 or 12 chunks) still fuses mv onto its last wave.
        if (pendingWave.length === NATIVE_FILE_DELIVERY_WAVE_CONCURRENCY) {
          const batch = pendingWave.splice(0, pendingWave.length);
          await flushWave(batch, false, false);
        }
        const take = Math.min(bytes.byteLength - offset, currentBuffer.byteLength - filled);
        currentBuffer.set(bytes.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === currentBuffer.byteLength) {
          pendingWave.push(currentBuffer);
          filled = 0;
          currentBuffer = new Uint8Array(Math.max(1, chunkCapacity));
        }
      }
    }
    if (filled > 0) {
      pendingWave.push(currentBuffer.subarray(0, filled));
      filled = 0;
    }

    if (pendingWave.length === 1 && !partialInitialized) {
      await flushWave(pendingWave, true, true);
      return;
    }
    if (pendingWave.length > 0) {
      await flushWave(pendingWave, false, true);
      return;
    }
    if (!partialInitialized) {
      await exec(`umask 077; : > ${quotedPartial} && mv -- ${quotedPartial} ${quotedGuestPath}`);
      return;
    }
    await exec(`mv -- ${quotedPartial} ${quotedGuestPath}`);
  } finally {
    if (guestChunkCleanupPaths.size > 0 && !input.signal?.aborted) {
      const quoted = [...guestChunkCleanupPaths].map(safeBashSingleQuote).join(' ');
      await native.exec({ command: `rm -f -- ${quoted}` }).catch(() => undefined);
    }
    if (cleanupPaths.size > 0) {
      const quoted = [...cleanupPaths].map(safeBashSingleQuote).join(' ');
      try {
        const result = await native.cleanupExec!({ command: `rm -f -- ${quoted}`, signal: new AbortController().signal });
        if (result.status !== 0 || result.stderr) console.warn('[managed] Guest CLI upload staging cleanup failed');
      } catch {
        console.warn('[managed] Guest CLI upload staging cleanup failed');
      }
    }
  }
}
