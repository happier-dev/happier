import { isSuccessfulProcessResult } from '@happier-dev/plugin-sdk/exec';
import { Buffer } from 'node:buffer';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import { defineProtocolObject, defineProtocolString, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { buildMachineProvisionerPreparationInstallScript, createManagedMachinePresetPreparationBuildInputV1Schema, projectMachineProvisionerGuestCommandFailure, type ManagedMachinePresetPreparationBuildInputV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { createHappierTempDir, removeHappierTempDirAsync, canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { DevcontainerImageIdSchema, DevcontainerReviewQuerySchema, DevcontainerRuntimeSchema } from './schemas.js';
import { DEVCONTAINER_PREPARATION_HOME } from './effectReview.js';
import { devcontainerImageNeedsHostDns, DEVCONTAINER_PLUGIN_ID, DEVCONTAINER_PROVISIONER_ID } from './provider.js';

const closed = { policy: 'closed' } as const;
const operationId = defineProtocolString({ minLength: 1 });
export const DevcontainerPreparationInputSchema = createManagedMachinePresetPreparationBuildInputV1Schema(DevcontainerReviewQuerySchema);
export const DevcontainerPreparedImageSchema = defineProtocolObject({ operationId, runtime: DevcontainerRuntimeSchema, imageId: DevcontainerImageIdSchema,
  launch: DevcontainerReviewQuerySchema }, closed);
export const DevcontainerPreparationOperationSchema = defineProtocolObject({ operationId, runtime: DevcontainerRuntimeSchema,
  launch: DevcontainerReviewQuerySchema, imageId: DevcontainerImageIdSchema.optional() }, closed);
type PreparationOperation = ProtocolSchemaOutput<typeof DevcontainerPreparationOperationSchema>;
export function resolveDevcontainerPreparationInput(input: ManagedMachinePresetPreparationBuildInputV1) {
  return { launch: DevcontainerReviewQuerySchema.parse(input.launch.choices), cli: input.cli,
    ...(input.setupScript === undefined ? {} : { setupScript: input.setupScript }) };
}
type PreparationInput = ReturnType<typeof resolveDevcontainerPreparationInput>;
export function devcontainerPreparationOperation(id: string, input: Pick<PreparationInput, 'launch'>): PreparationOperation {
  return { operationId: id, runtime: input.launch.runtime ?? 'docker', launch: input.launch };
}
const contributionRef = { pluginId: DEVCONTAINER_PLUGIN_ID, localId: DEVCONTAINER_PROVISIONER_ID };
const operationLabel = 'happier.prepared-operation';
const providerLabel = 'happier.prepared-provider';
const providerIdentity = `${contributionRef.pluginId}/${contributionRef.localId}`;
function nativeName(operation: PreparationOperation) {
  return `happier-prepared-${Buffer.from(operation.operationId).toString('hex')}`;
}
function reference<T extends PreparationOperation>(value: T) { return { contributionRef, schemaVersion: 1, value }; }
function text(result: PluginProcessResult) {
  if (!isSuccessfulProcessResult(result) || result.stdoutTruncated) throw new Error('Native image observation unavailable');
  return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
}
function nativeId(value: unknown) {
  const normalized = typeof value === 'string' && !value.startsWith('sha256:') ? `sha256:${value}` : value;
  const parsed = DevcontainerImageIdSchema.safeParse(normalized);
  if (!parsed.success) throw new Error('Invalid native image identity');
  return parsed.data;
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** S1 supplies the credential-free CLI input from Update and original choices.
 * No checkout, live guest, build arguments, secrets or SSH mounts are supplied.
 * Native build owns intermediate cleanup; the preset owner owns operation life. */
export function createDevcontainerPreparation(input: Readonly<{
  exec: Pick<ExecService, 'run'>; docker: ManagedExecutableRef; signal: AbortSignal;
  environment?: Readonly<Record<string, string>>;
}>) {
  const run = (args: readonly string[], stdin?: Uint8Array, live = false) => input.exec.run({ executable: input.docker,
    args, ...(input.environment ? { env: input.environment } : {}), ...(stdin ? { stdin } : {}) },
  { signal: input.signal, ...(live ? { outputDelivery: 'invocation' as const } : {}) });
  const unknown = (operation: PreparationOperation, code = 'native_observation_unavailable') =>
    ({ kind: 'unknown' as const, code, nativeOperationRef: reference(operation) });
  async function inspectNative(operation: PreparationOperation, byName = false) {
    const filter = byName ? `reference=${nativeName(operation)}:latest` : `label=${operationLabel}=${operation.operationId}`;
    const lines = text(await run(['image', 'ls', '--all', '--no-trunc', '--quiet', '--filter', filter])).trim();
    const ids = [...new Set(lines ? lines.split(/\r?\n/u).map(nativeId) : [])];
    if (!ids.length) return { kind: 'absent' as const };
    if (ids.length !== 1 || operation.imageId && ids[0] !== operation.imageId) return {
      kind: 'refused' as const, code: 'resource_mismatch',
    };
    const inspected: unknown = JSON.parse(text(await run(['image', 'inspect', ids[0]!])));
    if (!Array.isArray(inspected) || inspected.length !== 1 || nativeId(record(inspected[0]).Id) !== ids[0])
      return unknown(operation);
    const labels = record(record(record(inspected[0]).Config).Labels);
    if (labels[operationLabel] !== operation.operationId || labels[providerLabel] !== providerIdentity) return {
      kind: 'refused' as const, code: 'prepared_artifact_not_owned',
    };
    if (operation.launch.configuration?.kind !== 'image') return {
      kind: 'refused' as const, code: 'prepared_configuration_unavailable',
    };
    return { kind: 'ready' as const, artifact: reference({ ...operation, imageId: ids[0]!,
      launch: { ...operation.launch, configuration: { ...operation.launch.configuration, image: ids[0]! } } }) };
  }
  return {
    async build(id: string, query: PreparationInput) {
      const operation = devcontainerPreparationOperation(id, query);
      const source = query.launch.configuration;
      // Authored file/inline builds need a qualified clean build context. Do not
      // copy the workspace or turn them into a plain image and lose their hooks.
      if (source?.kind !== 'image') return { kind: 'refused' as const, code: 'prepared_configuration_unavailable' };
      let directory: string | undefined;
      try {
        // Recover an acknowledged image or a lost build reply before another build,
        // overlapping with the read-only user-tag collision check while keeping label-first precedence.
        const [retained, named] = await Promise.all([
          inspectNative(operation),
          inspectNative(operation, true),
        ]);
        if (retained.kind !== 'absent') return retained;
        if (named.kind !== 'absent') return named;
        directory = await createHappierTempDir({ purpose: 'happier-prepared-image' });
        directory = await canonicalizePath(directory);
        const dockerfile = [`FROM ${source.image}`];
        const stagedFiles = await Promise.all(query.cli.files.map(async (file) => ({
          file,
          target: await canonicalizePath(join(directory!, file.path)),
        })));
        for (const { target } of stagedFiles) {
          if (target === directory || !isCanonicalAbsolutePathInsideRoot(directory, target))
            return { kind: 'refused' as const, code: 'invalid_request' };
        }
        const uniqueParents = [...new Set(stagedFiles.map(({ target }) => dirname(target)))];
        await Promise.all(uniqueParents.map((parent) => mkdir(parent, { recursive: true })));
        await Promise.all(stagedFiles.map(({ file, target }) =>
          writeFile(target, Buffer.from(file.contentsBase64, 'base64')),
        ));
        if (stagedFiles.length === 1) {
          const only = stagedFiles[0]!.file;
          dockerfile.push(`COPY ${JSON.stringify([only.path, '/opt/happier-build/' + only.path])}`);
        } else if (stagedFiles.length > 1) {
          // Stage all validated CLI files in one overlay layer instead of N per-file COPY layers.
          dockerfile.push(`COPY ${JSON.stringify(['.', '/opt/happier-build/'])}`);
        }
        const contextDirectory = query.cli.files.length ? '/opt/happier-build' : '';
        // Preserve the base USER and WORKDIR. Only installation runs as root;
        // an image without root/passwordless sudo fails visibly and stays cold.
        const command = ['sh', '-c', 'if [ "$(id -u)" = 0 ]; then exec "$@"; else exec sudo -n -- "$@"; fi',
          'happier-prepare', 'sh', '-c', 'set -e\nif [ -n "$1" ]; then trap \'rm -rf -- "$1"\' EXIT; fi\n'
            + buildMachineProvisionerPreparationInstallScript({ cli: query.cli, stageDirectory: contextDirectory || undefined,
              readableRoot: DEVCONTAINER_PREPARATION_HOME, setupScript: query.setupScript }),
            'happier-build', contextDirectory];
        dockerfile.push(`RUN ${JSON.stringify(command)}`);
        // Only the setup owner's classified script is baked. Authored launch
        // setup may require the mounted workspace or credentials and stays cold.
        const hostNetwork = await devcontainerImageNeedsHostDns(source.image, args => run(args));
        const built = await run(['build', '--force-rm', '--tag', nativeName(operation),
          '--label', `${operationLabel}=${id}`, '--label', `${providerLabel}=${providerIdentity}`,
          ...(hostNetwork ? ['--network', 'host'] : []),
          '--file', '-', directory], Buffer.from(dockerfile.join('\n') + '\n'), true);
        if (!isSuccessfulProcessResult(built)) {
          const failure = unknown(operation, 'native_build_failed');
          const { requestedBy, observed } = built.termination;
          if (requestedBy.kind !== 'none' || observed.kind !== 'exit') return failure;
          return { ...failure, nativeCause: projectMachineProvisionerGuestCommandFailure({
            command: 'create', exitCode: observed.exitCode,
            // BuildKit can echo the inline RUN command and its setup output.
            ...(query.setupScript === undefined ? { stderr: built.stderr, stderrTruncated: built.stderrTruncated } : {}),
          }) };
        }
        const inspected = await inspectNative(operation);
        if (inspected.kind === 'ready' || inspected.kind === 'unknown') return inspected;
        return unknown(operation, inspected.kind === 'refused' ? inspected.code : 'native_build_unconfirmed');
      } catch { return unknown(operation); }
      finally { if (directory) await removeHappierTempDirAsync(directory); }
    },
    async inspect(operation: PreparationOperation) {
      try { return await inspectNative(operation); } catch { return unknown(operation); }
    },
    async destroy(operation: PreparationOperation) {
      try {
        const observed = await inspectNative(operation);
        if (observed.kind === 'absent') return { kind: 'confirmed' as const };
        if (observed.kind !== 'ready') return observed;
        const owned = observed.artifact.value;
        // No force: running consumers keep their image. No prune: source and
        // untagged parent images are outside this operation's ownership.
        if (!isSuccessfulProcessResult(await run(['image', 'rm', '--no-prune', '--', owned.imageId]))) return unknown(owned);
        const remaining = await inspectNative(owned);
        if (remaining.kind === 'absent') return { kind: 'confirmed' as const };
        if (remaining.kind === 'unknown') return remaining;
        return { kind: 'pending' as const, nativeOperationRef: reference(owned) };
      } catch { return unknown(operation); }
    },
  };
}
