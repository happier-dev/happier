import { vercelRoleSchema, type VercelRoleInput } from './selection.js';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema,
  PluginError, type DeploymentTargetUploadDeployInputV1, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { deployVercelFiles, observeVercelDeployment, uploadVercelSourceFile, type VercelUploadedFile } from './operations.js';

const uploadInputSchema = DeploymentTargetRoleInputProtocolSchemasV1.uploadDeploy;
type UploadInput = VercelRoleInput<DeploymentTargetUploadDeployInputV1>;

// Vercel's official /v2/files client uses this concurrency window.
// https://github.com/vercel/vercel/blob/84878e532142f0ac584953695658b324eb9e5b80/packages/client/src/upload.ts#L125
const VERCEL_FILE_UPLOAD_CONCURRENCY = 50;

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
  if (input.sourceIntent.kind !== 'repository') {
    throw new PluginError({ code: 'unsupported_action', details: { phase: 'source' } });
  }
  if (!input.preparedNative) throw new PluginError({ code: 'deployment_content_unavailable' });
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

  async function visit(directory: string, prefix: string): Promise<void> {
    assertUploadActive();
    for (const name of await readdir(directory)) {
      assertUploadActive();
      // Platform variables use provider env sync. Committed local credentials
      // must not become remote source; retain ordinary app/build configuration.
      if (name === '.env' || name.startsWith('.env.') || name === '.npmrc' || name === '.vercel') continue;
      const absolute = join(directory, name);
      const file = prefix ? `${prefix}/${name}` : name;
      const stat = await lstat(absolute);
      if (stat.isDirectory()) { await visit(absolute, file); continue; }
      if (!stat.isFile() && !stat.isSymbolicLink()) throw new PluginError({ code: 'deployment_content_unavailable' });
      // Do not dereference symlinks: the source owner already admitted their
      // targets, and Vercel's file mode recreates the same link remotely.
      const bytes = stat.isSymbolicLink() ? new TextEncoder().encode(await readlink(absolute))
        : new Uint8Array(await readFile(absolute, { signal: context.signal }));
      assertUploadActive();
      const sha = createHash('sha1').update(bytes).digest('hex');
      if (!submittedDigests.has(sha)) {
        submittedDigests.add(sha);
        const upload: Promise<void> = submitFile(bytes, sha)
          .catch(cause => { uploadFailure ??= { cause }; })
          .finally(() => { pendingUploads.delete(upload); });
        pendingUploads.add(upload);
        // Walk only as far as the window can consume. Each occupied slot holds one request body.
        if (pendingUploads.size === VERCEL_FILE_UPLOAD_CONCURRENCY) await Promise.race(pendingUploads);
      }
      files.push({ file, sha, size: bytes.byteLength, mode: stat.mode });
    }
  }
  try {
    await visit(source.rootPath, '');
  } finally {
    // Let admitted uploads finish before the invocation releases the materialized source.
    await Promise.all(pendingUploads);
  }
  assertUploadActive();
  // Scratch custody stays uncommitted: invocation cleanup owns abort on every
  // outcome. commit() would retain an own-server serving release indefinitely.
  const result = await deployVercelFiles({ providerIdentity: input.providerIdentity, providerEnvironment: input.providerEnvironment,
    projectName: input.preparedNative.projectName, files, sha: input.sourceIntent.sha }, io);
  return 'code' in result ? result : { ...result, uploadProvenance: {
    sourceManifestFingerprint: source.manifestFingerprint, build: { location: 'provider' as const },
  } };
}

export const uploadAction: Extract<PluginActionDeclaration, { execution?: { target: 'daemon' } }> & {
  run(input: JsonValue, context: PluginInvocationContext): Promise<import('@happier-dev/plugin-sdk').DeploymentTargetRoleResultV1>;
} = {
  execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [],
  hostAccess: ['vercel-api', 'deploy.manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }],
  title: 'Upload the reviewed Vercel source', dangerLevel: 'writesRemote', readOnly: false,
  confirmation: { title: 'Upload this reviewed commit to Vercel?' },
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
