import { vercelRoleSchema, type VercelRoleInput } from './selection.js';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { createHash } from 'node:crypto';
import { isVercelUploadCredentialEntry } from '@happier-dev/vercel-api';
import { lstat, open, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema,
  PluginError, type DeploymentTargetUploadDeployInputV1, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { admitVercelPreviewDeployment, deployVercelFiles, observeVercelDeployment, uploadVercelSourceFile, type VercelUploadedFile } from './operations.js';

const uploadInputSchema = DeploymentTargetRoleInputProtocolSchemasV1.uploadDeploy;
type UploadInput = VercelRoleInput<DeploymentTargetUploadDeployInputV1>;

// Vercel's official /v2/files client uses this concurrency window.
// https://github.com/vercel/vercel/blob/84878e532142f0ac584953695658b324eb9e5b80/packages/client/src/upload.ts#L125
const VERCEL_FILE_UPLOAD_CONCURRENCY = 50;
const VERCEL_FILE_READ_CONCURRENCY = 16;
const VERCEL_DIR_READ_CONCURRENCY = 16;
const utf8Encoder = new TextEncoder();

/**
 * Vercel REST v2/files + v13/deployments, characterized 2026-10-31.
 * Binary bytes/SHA1 use the documented upload API. Modes and symlink link-text
 * match vercel/vercel 84878e532142f0ac584953695658b324eb9e5b80
 * packages/client/src/utils/{hashes,index}.ts (the OpenAPI omits mode).
 * Only the invocation's admitted source root is read. Project builds run remotely.
 */
async function upload(input: UploadInput, context: PluginInvocationContext) {
  const io = { http: context.services.http, signal: context.signal, now: () => Date.now() };
  if (input.providerDeploymentId) return observeVercelDeployment(input, io);
  const sourceIntent = input.sourceIntent;
  if (sourceIntent.kind !== 'repository' && (sourceIntent.kind !== 'folder'
    || input.providerEnvironment.selection.kind !== 'production')) {
    throw new PluginError({ code: 'unsupported_action', details: { phase: 'source' } });
  }
  if (!input.preparedNative) throw new PluginError({ code: 'deployment_content_unavailable' });
  const refused = await admitVercelPreviewDeployment(input, io);
  if (refused) return refused;
  const source = await context.services.deploymentSource.materialize({ environmentId: input.environmentId,
    deploymentId: input.deploymentId }, { signal: context.signal });
  const files: VercelUploadedFile[] = [];
  const submittedDigests = new Set<string>();
  const pendingUploads = new Set<Promise<void>>();
  let uploadFailure: { cause: unknown } | undefined;

  function assertUploadActive() {
    if (uploadFailure) throw uploadFailure.cause;
    context.signal.throwIfAborted();
  }

  async function submitFile(bytes: Uint8Array, sha: string) {
    const failed = await uploadVercelSourceFile(bytes, sha, input.providerIdentity.providerAccountId, io);
    if (failed) throw withActionFailureDiagnostic(new PluginError({ code: failed.code, retryable: failed.retryable, details: { phase: failed.phase },
      failureCause: projectActionFailureCauseV1(failed, `deployment.vercel.${failed.phase}`) }),
      { phase: `deployment.vercel.${failed.phase}`, causeKind: 'native_failure', error: failed });
  }

  const entries: Array<{ absolute: string; file: string; isSymbolicLink: boolean; mode?: number }> = [];

  async function collectAll(rootPath: string): Promise<void> {
    const queue: Array<{ absolute: string; prefix: string }> = [{ absolute: rootPath, prefix: '' }];
    let active = 0;
    let collectFailure: { cause: unknown } | undefined;
    const waiters: Array<() => void> = [];
    const wakeAll = () => { while (waiters.length > 0) waiters.pop()!(); };

    async function dirWorker(): Promise<void> {
      while (!collectFailure && !uploadFailure && !context.signal.aborted) {
        const next = queue.shift();
        if (!next) {
          if (active === 0) return;
          await new Promise<void>(resolve => { waiters.push(resolve); });
          continue;
        }
        active += 1;
        try {
          assertUploadActive();
          const dirents = await readdir(next.absolute, { withFileTypes: true });
          for (const dirent of dirents) {
            assertUploadActive();
            const name = dirent.name;
            // Platform variables use provider env sync. Committed local credentials
            // must not become remote source; retain ordinary app/build configuration.
            if (isVercelUploadCredentialEntry(name)) continue;
            const absolute = join(next.absolute, name);
            const file = next.prefix ? `${next.prefix}/${name}` : name;
            if (dirent.isDirectory()) { queue.push({ absolute, prefix: file }); continue; }
            if (dirent.isFile()) { entries.push({ absolute, file, isSymbolicLink: false }); continue; }
            if (dirent.isSymbolicLink()) { entries.push({ absolute, file, isSymbolicLink: true }); continue; }
            const stat = await lstat(absolute);
            if (stat.isDirectory()) { queue.push({ absolute, prefix: file }); continue; }
            if (!stat.isFile() && !stat.isSymbolicLink()) throw new PluginError({ code: 'deployment_content_unavailable' });
            entries.push({ absolute, file, isSymbolicLink: stat.isSymbolicLink(), mode: stat.mode });
          }
        } catch (cause) {
          collectFailure ??= { cause };
        } finally {
          active -= 1;
          wakeAll();
        }
      }
    }

    await Promise.all(Array.from({ length: VERCEL_DIR_READ_CONCURRENCY }, dirWorker));
    if (collectFailure) throw collectFailure.cause;
    assertUploadActive();
    // Preserve deterministic file ordering for upload hashing and manifests regardless of traversal order.
    entries.sort((left, right) => (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
  }

  async function waitForUploadSlot(): Promise<void> {
    while (pendingUploads.size >= VERCEL_FILE_UPLOAD_CONCURRENCY) {
      assertUploadActive();
      await Promise.race(pendingUploads);
    }
  }

  try {
    await collectAll(source.rootPath);
    const orderedFiles = new Array<VercelUploadedFile>(entries.length);
    let nextIndex = 0;
    let readerFailure: { cause: unknown } | undefined;
    async function readerWorker(): Promise<void> {
      while (!readerFailure && !uploadFailure && !context.signal.aborted && nextIndex < entries.length) {
        const index = nextIndex++;
        const entry = entries[index]!;
        try {
          await waitForUploadSlot();
          assertUploadActive();
          let bytes: Uint8Array;
          let mode: number;
          if (entry.isSymbolicLink) {
            // Do not dereference symlinks: the source owner already admitted their
            // targets, and Vercel's file mode recreates the same link remotely.
            bytes = utf8Encoder.encode(await readlink(entry.absolute));
            mode = entry.mode ?? 0o120777;
          } else {
            const handle = await open(entry.absolute, 'r');
            try {
              const stat = await handle.stat();
              if (!stat.isFile()) throw new PluginError({ code: 'deployment_content_unavailable' });
              bytes = new Uint8Array(await handle.readFile({ signal: context.signal }));
              mode = stat.mode;
            } finally {
              await handle.close();
            }
          }
          assertUploadActive();
          const sha = createHash('sha1').update(bytes).digest('hex');
          if (!submittedDigests.has(sha)) {
            await waitForUploadSlot();
            assertUploadActive();
            if (!submittedDigests.has(sha)) {
              submittedDigests.add(sha);
              const upload: Promise<void> = submitFile(bytes, sha)
                .catch(cause => { uploadFailure ??= { cause }; })
                .finally(() => { pendingUploads.delete(upload); });
              pendingUploads.add(upload);
            }
          }
          orderedFiles[index] = { file: entry.file, sha, size: bytes.byteLength, mode };
        } catch (cause) {
          readerFailure ??= { cause };
          return;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(VERCEL_FILE_READ_CONCURRENCY, entries.length) }, readerWorker));
    if (readerFailure) throw readerFailure.cause;
    files.push(...orderedFiles);
  } finally {
    // Let admitted uploads finish before the invocation releases the materialized source.
    await Promise.all(pendingUploads);
  }
  assertUploadActive();
  // Scratch custody stays uncommitted: invocation cleanup owns abort on every
  // outcome. commit() would retain an own-server serving release indefinitely.
  const result = await deployVercelFiles({ providerIdentity: input.providerIdentity, providerEnvironment: input.providerEnvironment,
    projectName: input.preparedNative.projectName, actionOperationId: input.actionOperationId,
    files, ...(sourceIntent.kind === 'repository' ? { sha: sourceIntent.sha } : {}) }, io);
  return 'code' in result ? result : { ...result, uploadProvenance: {
    sourceManifestFingerprint: source.manifestFingerprint, build: { location: 'provider' as const },
  } };
}

export const uploadAction: Extract<PluginActionDeclaration, { execution?: { target: 'daemon' } }> & {
  run(input: JsonValue, context: PluginInvocationContext): Promise<import('@happier-dev/plugin-sdk').DeploymentTargetRoleResultV1>;
} = {
  execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  title: { key: 'plugins.deployVercel.text.uploadTheReviewedVercelSource', fallback: 'Upload the reviewed Vercel source' }, dangerLevel: 'writesRemote', readOnly: false,
  confirmation: { title: { key: 'plugins.deployVercel.text.uploadThisReviewedCommitToVercelQuestion', fallback: 'Upload this reviewed source to Vercel?' } },
  inputSchema: vercelRoleSchema(uploadInputSchema.jsonSchema),
  resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema,
  async run(input: JsonValue, context: PluginInvocationContext) {
    const result = await upload(input as unknown as UploadInput, context);
    if ('code' in result) throw withActionFailureDiagnostic(new PluginError({ code: result.code, retryable: result.retryable, details: { phase: result.phase },
      failureCause: projectActionFailureCauseV1(result, `deployment.vercel.${result.phase}`) }),
      { phase: `deployment.vercel.${result.phase}`, causeKind: 'native_failure', error: result });
    return result;
  },
};
