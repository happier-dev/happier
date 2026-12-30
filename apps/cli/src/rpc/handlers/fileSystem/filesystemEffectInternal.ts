import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { FilesystemEffectConfigurationSchema, createMemberTranscriptFilesystemEffect, executeFilesystemEffectOperation, invalidOperation } from './filesystemEffectOperation';
import { SessionSecretFileOperationSchema, executeSessionSecretFileOperation } from '@/daemon/sessions/sessionSecretFile';
import type { DirectoryPreflightRefusal } from '@/session/creation/directoryPreflightDiagnostic';

async function writeResponse(output: Writable, response: unknown): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    output.write(`${JSON.stringify(response)}\n`, error => error ? reject(error) : resolve());
  });
}

/** One finalized process owns its admitted configuration and byte lifetime.
 * Newline-delimited private requests preserve pipe backpressure; EOF/cancellation
 * closes native descriptors and staged uploads. A finite legacy request remains
 * supported for the existing local-copy consumer. */
export async function runFilesystemEffectInternal(input: Readable, output: Writable, signal?: AbortSignal): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  let owner: Readonly<{ execute(request: unknown): Promise<unknown>; dispose?(): Promise<void> }> | undefined;
  let directoryPreflightRefusal: DirectoryPreflightRefusal | undefined;
  const abort = () => { lines.close(); input.destroy(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    for await (const line of lines) {
      signal?.throwIfAborted();
      let request: unknown;
      try { request = JSON.parse(line); } catch { throw invalidOperation(); }
      if (!owner) {
        if (!request || typeof request !== 'object' || Array.isArray(request)) throw invalidOperation();
        if (!('kind' in request)) {
          await writeResponse(output, await executeFilesystemEffectOperation(request, signal));
          return;
        }
        if (request.kind === 'session_secret_file') {
          await executeSessionSecretFileOperation(SessionSecretFileOperationSchema.parse(request));
          await writeResponse(output, { ok: true });
          return;
        }
        const { kind, ...configuration } = request;
        if (kind === 'initialize-review-count') {
          const { NativeReviewCountConfigurationSchema, settleNativeReviewCount } =
            await import('@/plugins/runtime/invocation/actions/nativeReviewCount');
          const admitted = NativeReviewCountConfigurationSchema.parse(configuration);
          const lifetime = signal ?? new AbortController().signal;
          owner = { execute: operands => settleNativeReviewCount(admitted, operands, lifetime) };
          await writeResponse(output, { ok: true, value: { ready: true } });
          continue;
        }
        if (kind !== 'initialize') throw invalidOperation();
        const parsed = FilesystemEffectConfigurationSchema.parse(configuration);
        if (parsed.memberTranscript) {
          owner = createMemberTranscriptFilesystemEffect(parsed.memberTranscript, signal);
        } else {
          const { createFilesystemEffectByteOwner } = await import('./filesystemEffectBytes');
          owner = createFilesystemEffectByteOwner(parsed, signal, diagnostic => { directoryPreflightRefusal = diagnostic; });
        }
        await writeResponse(output, { ok: true, value: { ready: true } });
        continue;
      }
      try {
        directoryPreflightRefusal = undefined;
        const value = await owner.execute(request);
        signal?.throwIfAborted();
        await writeResponse(output, { ok: true, value,
          ...(directoryPreflightRefusal ? { directoryPreflightRefusal } : {}) });
      } catch (error) {
        signal?.throwIfAborted();
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code : 'filesystem_effect_operation_failed';
        await writeResponse(output, { ok: false, code });
      }
    }
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', abort);
    lines.close();
    await owner?.dispose?.();
  }
}
