import { buildMachineProvisionerPreparationInstallScript, quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { Buffer } from 'node:buffer';
import { posix } from 'node:path';
import { defineProtocolObject, defineProtocolString, readPaddedBase64DecodedLength, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { createManagedMachinePresetPreparationBuildInputV1Schema, defineMachineProvisionerPreparationSchemas, projectMachineProvisionerActionFailure } from '@happier-dev/plugin-sdk/machine-provisioners';
import { changeLimaPower, deleteLimaInstance, execLimaGuest, runLimaCommand, type LimaExecutor } from '@happier-dev/plugin-sdk/machine-provisioners/lima';
import { createLimaProvider, inspectLimaPreparation, limaPreparationMessage, LIMA_PLUGIN_ID, LIMA_PROVISIONER_ID } from './provider.js';
import { LimaLaunchSchema, type LimaLaunch } from './schemas.js';
import { LimaNativeCommandError } from './nativeExecutor.js';

const closed = { policy: 'closed' } as const;
const operationId = defineProtocolString({ minLength: 1 });
export const LimaPreparationInputSchema = createManagedMachinePresetPreparationBuildInputV1Schema(LimaLaunchSchema);
export const LimaPreparedArtifactSchema = defineProtocolObject({ operationId, launch: LimaLaunchSchema }, closed);
export const LimaPreparationOperationSchema = defineProtocolObject({ operationId, launch: LimaLaunchSchema }, closed);
export const PREPARATION_SCHEMAS = defineMachineProvisionerPreparationSchemas({ input: LimaPreparationInputSchema,
  launch: LimaLaunchSchema, artifact: LimaPreparedArtifactSchema, nativeOperation: LimaPreparationOperationSchema });
type BuildInput = ProtocolSchemaOutput<typeof LimaPreparationInputSchema>;
type Operation = ProtocolSchemaOutput<typeof LimaPreparationOperationSchema>;
type Artifact = ProtocolSchemaOutput<typeof LimaPreparedArtifactSchema>;
type BuildResult = ReturnType<typeof PREPARATION_SCHEMAS.buildResult.parse>;
type InspectResult = ReturnType<typeof PREPARATION_SCHEMAS.inspectResult.parse>;
type DestroyResult = ReturnType<typeof PREPARATION_SCHEMAS.destroyResult.parse>;
const reference = <T>(value: T) => ({ contributionRef: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID }, schemaVersion: 1, value });
const nativeError = (code: string) => Object.assign(new Error(code), { code });
const stageDirectoryFailureExitCode = 2;

const STAGE_BATCH_ARG_LIMIT = 256;

function canonicalizeBase64Payload(value: string): string {
  // Canonical standard base64 uses only [A-Za-z0-9+/=] with no line breaks, so
  // it cannot introduce a here-document terminator and needs no decode/re-encode.
  return readPaddedBase64DecodedLength(value) !== null ? value : Buffer.from(value, 'base64').toString('base64');
}

function hasFileAncestorConflict(directory: string, parent: string, createdFiles: ReadonlySet<string>): boolean {
  let cursor = parent;
  while (cursor !== directory && cursor.startsWith(directory + '/')) {
    if (createdFiles.has(cursor)) return true;
    cursor = posix.dirname(cursor);
  }
  return false;
}

function buildLimaPreparationStageScript(directory: string, files: BuildInput['cli']['files']): string {
  const directoryFailure = ` || exit ${stageDirectoryFailureExitCode}`;
  // The clean guest gets a fresh, private staging tree. Refuse a preexisting
  // root so that its contents (including symlinks) cannot redirect writes.
  const entries: Array<{ target: string; payload: string; deferredParent?: string }> = [];
  const createdFiles = new Set<string>();
  const upfrontDirs = new Set<string>();
  for (const file of files) {
    const path = posix.join(directory, file.path);
    if (posix.isAbsolute(file.path) || !path.startsWith(directory + '/') || /[\0\r\n]/.test(file.path)) {
      throw nativeError('LIMA_INVALID_PATH');
    }
    const parent = posix.dirname(path);
    let deferredParent: string | undefined;
    if (parent !== directory) {
      if (hasFileAncestorConflict(directory, parent, createdFiles)) {
        deferredParent = parent;
      } else {
        upfrontDirs.add(parent);
      }
    }
    createdFiles.add(path);
    entries.push({ target: quote(path), payload: canonicalizeBase64Payload(file.contentsBase64), ...(deferredParent ? { deferredParent } : {}) });
  }
  const lines = ['{', 'umask 077', 'mkdir -- ' + quote(directory) + directoryFailure];
  const dirs = [...upfrontDirs];
  for (let i = 0; i < dirs.length; i += STAGE_BATCH_ARG_LIMIT) {
    lines.push('mkdir -p -- ' + dirs.slice(i, i + STAGE_BATCH_ARG_LIMIT).map(quote).join(' ') + directoryFailure);
  }
  for (const entry of entries) {
    if (entry.deferredParent) {
      lines.push('mkdir -p -- ' + quote(entry.deferredParent) + directoryFailure);
    }
    lines.push(
      'base64 --decode > ' + entry.target + " <<'HAPPIER_PAYLOAD' || exit 1",
      entry.payload,
      'HAPPIER_PAYLOAD',
    );
  }
  for (let i = 0; i < entries.length; i += STAGE_BATCH_ARG_LIMIT) {
    lines.push('chmod 0600 -- ' + entries.slice(i, i + STAGE_BATCH_ARG_LIMIT).map((entry) => entry.target).join(' ') + ' || exit 1');
  }
  return [...lines, '}', ''].join('\n');
}

/** Lima 2.2.1 clone copies the stopped disk/config; snapshots are experimental
 * and driver-specific. Only a fresh, unenrolled, unmounted build is reused.
 * Native config is marked after setup+stop, so interrupted work is cleanup-only.
 * Contract: lima-vm/lima v2.2.1 cmd/limactl/{clone,edit}.go. */
export function createLimaPreparationClient(executor: LimaExecutor, provider: Pick<ReturnType<typeof createLimaProvider>, 'acquire'>) {
  function failure(error: unknown, operation: Operation, fallback: string) {
    const result = () => ({ kind: 'unknown' as const,
      code: error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : fallback,
      nativeOperationRef: reference(operation) });
    return error instanceof LimaNativeCommandError ? { ...result(), code: error.data.code, nativeCause: error.nativeCause }
      : projectMachineProvisionerActionFailure(error, result);
  }
  async function inspect(operation: Operation): Promise<InspectResult> {
    try {
      const current = await inspectLimaPreparation(executor, operation.launch, operation.operationId);
      if (!current.native) return { kind: 'absent' };
      if (!current.ready) return { kind: 'failed', code: 'lima_preparation_incomplete', nativeOperationRef: reference(operation) };
      return { kind: 'ready', artifact: reference({ operationId: operation.operationId,
        launch: { ...operation.launch, preparedBase: { operationId: operation.operationId } } }) };
    } catch (error) { return failure(error, operation, 'lima_preparation_read_unconfirmed'); }
  }
  async function build(input: { operationId: string; input: BuildInput }): Promise<BuildResult> {
    const definition = LimaPreparationInputSchema.parse(input.input);
    const operation = { operationId: input.operationId, launch: definition.launch.choices };
    if (operation.launch.preparedBase) return { kind: 'refused', code: 'lima_preparation_requires_clean_base' };
    try {
      const acquired = await provider.acquire({ managedId: `prepare:${operation.operationId}`, launch: { ...operation.launch, mounts: [] } });
      if (acquired.kind === 'rejected') return { kind: 'refused',
        code: acquired.code === 'resource_mismatch' ? 'lima_preparation_exists' : acquired.code,
        ...(acquired.nativeCause ? { nativeCause: acquired.nativeCause } : {}) };
      if (acquired.kind === 'unknown') return { kind: 'unknown', code: acquired.recovery.reason,
        ...(acquired.nativeCause ? { nativeCause: acquired.nativeCause } : {}), nativeOperationRef: reference(operation) };
      const resource = acquired.resource.value;
      // Batch supplier files over one finite guest stdin under one running-state
      // check. The payload and paths stay out of limactl argv and native config.
      const directory = '/tmp/happier-preparation';
      const staged = await execLimaGuest({ executor, ...resource, argv: ['sh', '-s'],
        input: buildLimaPreparationStageScript(directory, definition.cli.files) });
      if (staged.exitCode !== 0) {
        throw nativeError(staged.exitCode === stageDirectoryFailureExitCode
          ? 'lima_preparation_setup_failed' : 'lima_preparation_upload_unconfirmed');
      }
      // As in Daytona, installation/setup need root for /opt/happier. Keep
      // scripts on private stdin and preserve the supplier's selected CLI path.
      const installed = await execLimaGuest({ executor, ...resource, argv: ['sudo', '-n', '--', 'sh', '-s'],
        input: buildMachineProvisionerPreparationInstallScript({ cli: definition.cli, stageDirectory: directory,
          readableRoot: '/opt/happier', setupScript: definition.setupScript }) + 'rm -rf -- ' + quote(directory) + '\n' });
      if (installed.exitCode !== 0) throw nativeError('lima_preparation_setup_failed');
      const stopped = await changeLimaPower({ executor, ...resource, intent: 'stop' });
      if (stopped.status.toLowerCase() !== 'stopped') throw nativeError('lima_preparation_stop_unconfirmed');
      const marked = await runLimaCommand({ executor, store: resource.store, args: ['edit', '--tty=false', '--start=false',
        // Lima rejects unused param keys. Its native message field is preserved
        // by clone and exposed in config by list --all-fields (v2.2.1).
        '--set', `.message = ${JSON.stringify(limaPreparationMessage(operation.operationId))}`, resource.instance] });
      if (marked.exitCode !== 0) throw nativeError('lima_preparation_publish_unconfirmed');
      const result = await inspect(operation);
      return result.kind === 'failed' || result.kind === 'absent'
        ? { kind: 'unknown', code: 'lima_preparation_publish_unconfirmed', nativeOperationRef: reference(operation) } : result;
    } catch (error) { return failure(error, operation, 'lima_preparation_build_unconfirmed'); }
  }
  async function destroy(input: { artifact?: Artifact; nativeOperation?: Operation }): Promise<DestroyResult> {
    const operation = LimaPreparationOperationSchema.parse(input.artifact ?? input.nativeOperation);
    try {
      const current = await inspectLimaPreparation(executor, operation.launch, operation.operationId);
      if (!current.native) return { kind: 'confirmed' };
      const deleted = await deleteLimaInstance({ executor, ...current.resource });
      return deleted.kind === 'absent' ? { kind: 'confirmed' } : { kind: 'pending', nativeOperationRef: reference(operation) };
    } catch (error) { return failure(error, operation, 'lima_preparation_delete_unconfirmed'); }
  }
  return { build, destroy, inspect(input: { nativeOperation: Operation } | { operationId: string; launch: LimaLaunch }) {
    return inspect(LimaPreparationOperationSchema.parse('nativeOperation' in input ? input.nativeOperation : input));
  } };
}
