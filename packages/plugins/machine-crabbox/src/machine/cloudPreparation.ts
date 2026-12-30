import { isSuccessfulProcessResult } from '@happier-dev/plugin-sdk/exec';
import { buildMachineProvisionerPreparationInstallScript, quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { lstat, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { computeSha256HexDigest, type PluginInvocationContext, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { createManagedMachinePresetPreparationBuildInputV1Schema, defineMachineProvisionerPreparationSchemas,
  projectMachineProvisionerActionFailure, readMachineProvisionerCredentialRefusal } from '@happier-dev/plugin-sdk/machine-provisioners';
import { CrabboxLaunchV1Schema, type CrabboxLaunchV1 } from './schemas.js';
import { CRABBOX_COORDINATOR_PROVISIONER_ID, CRABBOX_PLUGIN_ID } from './constants.js';
import { CrabboxCoordinatorClient, observeCrabboxCoordinatorLease, type CrabboxObservation } from './nativeClient.js';
import type { prepareCrabboxConnection } from './connection.js';
import { CrabboxDependencyUnavailable, crabboxLeaseId } from './provider.js';
import { createCrabboxNativeStateExecution } from './nativeExecution.js';

const closed = { policy: 'closed' } as const;
const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const scope = defineProtocolString({ pattern: '^[a-f0-9]{64}$' });
const operationShape = { operationId: text, launch: CrabboxLaunchV1Schema,
  coordinatorScope: scope.optional(),
  leaseId: defineProtocolString({ pattern: '^cbx_[0-9a-f]{12}$' }),
  checkpointId: defineProtocolString({ pattern: '^chk_[A-Za-z0-9_-]{1,96}$' }), name: text };
export const CrabboxCloudPreparationInputSchema = createManagedMachinePresetPreparationBuildInputV1Schema(CrabboxLaunchV1Schema);
export const CrabboxCloudPreparationOperationSchema = defineProtocolObject(operationShape, closed);
export const CrabboxCloudPreparedArtifactSchema = defineProtocolObject({ ...operationShape, coordinatorScope: scope, imageId: text }, closed);
export const CRABBOX_CLOUD_PREPARATION = defineMachineProvisionerPreparationSchemas({ input: CrabboxCloudPreparationInputSchema,
  launch: CrabboxLaunchV1Schema, artifact: CrabboxCloudPreparedArtifactSchema, nativeOperation: CrabboxCloudPreparationOperationSchema });
type Operation = ProtocolSchemaOutput<typeof CrabboxCloudPreparationOperationSchema>;
type Artifact = ProtocolSchemaOutput<typeof CrabboxCloudPreparedArtifactSchema>;
type BuildInput = ProtocolSchemaOutput<typeof CrabboxCloudPreparationInputSchema>;
type BuildResult = ReturnType<typeof CRABBOX_CLOUD_PREPARATION.buildResult.parse>;
type InspectResult = ReturnType<typeof CRABBOX_CLOUD_PREPARATION.inspectResult.parse>;
type DestroyResult = ReturnType<typeof CRABBOX_CLOUD_PREPARATION.destroyResult.parse>;
type OperationInput = Pick<Operation, 'operationId' | 'launch'> & Partial<Omit<Operation, 'operationId' | 'launch'>> & { imageId?: string };
const contributionRef = { pluginId: CRABBOX_PLUGIN_ID, localId: CRABBOX_COORDINATOR_PROVISIONER_ID };
const checkpointSchema = defineProtocolObject({ id: text, leaseID: text, name: text, provider: text, target: text, strategy: text, state: text,
  retryAt: text.optional(),
  image: defineProtocolObject({ id: text, kind: text, architecture: text.optional() }, open).optional() }, open);
const sourceSchema = defineProtocolObject({ id: text, provider: text, org: text, state: text }, open);
const checkpointEnvelopeSchema = defineProtocolObject({ checkpoint: checkpointSchema }, open);
const leaseEnvelopeSchema = defineProtocolObject({ lease: sourceSchema }, open);
const verifiedImageEnvelopeSchema = defineProtocolObject({ image: defineProtocolObject({ id: text, state: text }, open) }, open);
const deleteConfirmationSchema = defineProtocolObject({ checkpointID: text, deleted: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]) }, open);
function failure(code: string) { return Object.assign(new Error(code), { code }); }
function code(error: unknown) {
  return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'native_preparation_unconfirmed';
}
type CloudLaunch = Extract<CrabboxLaunchV1, { backendId: 'aws' | 'gcp' }>;
function supported(launch: CrabboxLaunchV1): launch is CloudLaunch {
  return launch.transport === 'coordinator' && (launch.backendId === 'aws' || launch.backendId === 'gcp');
}
function operation(input: OperationInput, coordinatorScope?: string): Operation {
  const launch = CrabboxLaunchV1Schema.parse(input.launch);
  const operationId = text.parse(input.operationId);
  const hash = computeSha256HexDigest(operationId);
  const expected = { operationId, launch, coordinatorScope: input.coordinatorScope ?? coordinatorScope, leaseId: crabboxLeaseId('prepare:' + operationId),
    checkpointId: 'chk_' + hash, name: 'happier-prepared-' + hash };
  if (input.leaseId !== undefined && input.leaseId !== expected.leaseId
    || input.checkpointId !== undefined && input.checkpointId !== expected.checkpointId
    || input.name !== undefined && input.name !== expected.name) throw failure('native_checkpoint_identity_mismatch');
  return expected;
}
const activeBuilds = new Set<string>();

function stateRoot(operation: Operation) { return join(tmpdir(), 'happier-crabbox-prepare-' + computeSha256HexDigest(operation.operationId)); }
async function prepareState(root: string) {
  try { await mkdir(root, { mode: 0o700 }); }
  catch (error) {
    if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
    const existing = await lstat(root);
    if (!existing.isDirectory() || process.getuid && existing.uid !== process.getuid()
      || process.platform !== 'win32' && (existing.mode & 0o077) !== 0) throw failure('native_builder_state_unavailable');
  }
}
async function stateExists(op: Operation) {
  try { await lstat(stateRoot(op)); return true; }
  catch (error) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}
function buildScript(input: BuildInput) {
  const files = input.cli.files.map(file => {
    const path = posix.normalize(file.path);
    if (file.path.includes('\\') || posix.isAbsolute(path) || path === '..' || path.startsWith('../') || path === '.') throw failure('invalid_request');
    return `mkdir -p -- ${quote(posix.dirname(path))}\nprintf %s ${quote(file.contentsBase64)} | decode > ${quote(path)}\n`;
  }).join('');
  return new TextEncoder().encode('#!/bin/sh\nset -eu\nif [ "$(id -u)" -ne 0 ]; then exec sudo -n -- sh "$0" "$@"; fi\n'
    + 'decode() { if [ "$(uname -s)" = Darwin ]; then base64 -D; else base64 -d; fi; }\n'
    + 'stage=$(mktemp -d)\ntrap \'rm -rf -- "$stage"\' EXIT\ncd "$stage"\n' + files
    + buildMachineProvisionerPreparationInstallScript({ cli: input.cli, readableRoot: '/opt/happier', setupScript: input.setupScript })
    + 'cd /\nrm -rf -- "$stage"\ntrap - EXIT\n'
    // Only this fresh native-owned source is captured. No enrollment, Account
    // credentials, repository sync, inherited env or ordinary resource key.
    + 'if command -v cloud-init >/dev/null 2>&1; then cloud-init status --wait >/dev/null; cloud-init clean --logs; fi\n'
    + 'rm -f /etc/ssh/ssh_host_* /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys /Users/*/.ssh/authorized_keys\nsync\n');
}

/** Native v0.72.0 (81226dc): warmup/run own the fresh SSH source; the
 * coordinator owns checkpoint creation/deletion and exact source retirement.
 * Keys remain in its private native state, never in supplier input or refs. */
export function createCrabboxCloudPreparation(context: PluginInvocationContext,
  prepared: Awaited<ReturnType<typeof prepareCrabboxConnection>>, invokingContribution: PluginContributionRef = contributionRef) {
  const reference = <T>(value: T) => ({ contributionRef: invokingContribution, schemaVersion: 1 as const, value });
  const { connection, http } = prepared;
  const endpoint = connection.endpoint.replace(/\/+$/, '');
  const coordinatorScope = computeSha256HexDigest(JSON.stringify([new URL(connection.endpoint).toString().replace(/\/+$/, ''), connection.namespace]));
  const coordinator = new CrabboxCoordinatorClient(connection, http);
  const unknown = (op: Operation, reason = 'native_preparation_unconfirmed') =>
    ({ kind: 'unknown' as const, code: reason, nativeOperationRef: reference(op) });
  const caught = (error: unknown, op: Operation) => projectMachineProvisionerActionFailure(error, () => unknown(op, code(error)));
  async function request(path: string, method = 'GET', body?: unknown) {
    context.signal.throwIfAborted();
    const response = await http(endpoint + path, { method, signal: context.signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Crabbox-Org': connection.namespace, Authorization: `Bearer ${connection.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw failure(readMachineProvisionerCredentialRefusal(response.status) ?? 'native_preparation_unconfirmed');
    return await response.json() as unknown;
  }
  function checkLaunch(op: Operation) {
    if (!supported(op.launch)) throw failure('crabbox_preparation_not_supported');
    if (op.launch.namespace !== connection.namespace) throw failure('native_checkpoint_identity_mismatch');
    if (op.coordinatorScope !== undefined && op.coordinatorScope !== coordinatorScope) throw failure('native_checkpoint_scope_mismatch');
  }
  function checkpoint(raw: unknown, op: Operation, imageId?: string) {
    const value = checkpointEnvelopeSchema.parse(raw).checkpoint;
    if (value.id !== op.checkpointId || value.leaseID !== op.leaseId || value.name !== op.name
      || value.provider !== op.launch.backendId || value.target !== op.launch.target || value.strategy !== 'image'
      || imageId !== undefined && value.state !== 'deleted' && value.image?.id !== imageId) throw failure('native_checkpoint_identity_mismatch');
    return value;
  }
  const checkpointPath = (op: Operation) => '/v1/checkpoints/' + encodeURIComponent(op.checkpointId);
  async function readCheckpoint(op: Operation, imageId?: string) {
    const raw = await request(checkpointPath(op));
    return raw === undefined ? undefined : checkpoint(raw, op, imageId);
  }
  async function observeSource(op: Operation): Promise<{ kind: 'absent' } | { kind: 'ended' } | { kind: 'present'; observation?: CrabboxObservation }> {
    const raw = await request('/v1/leases/' + op.leaseId);
    if (raw === undefined) return { kind: 'absent' };
    const leasePayload = leaseEnvelopeSchema.parse(raw).lease;
    if (leasePayload.id !== op.leaseId || leasePayload.provider !== op.launch.backendId || leasePayload.org !== op.launch.namespace) throw failure('native_checkpoint_identity_mismatch');
    if (op.launch.backendId === 'aws' || op.launch.backendId === 'gcp') {
      const resource = { backendId: op.launch.backendId, transport: 'coordinator' as const, namespace: op.launch.namespace, leaseId: op.leaseId };
      const observation = observeCrabboxCoordinatorLease(resource, (raw as { lease?: unknown }).lease);
      if (leasePayload.state === 'released' && observation?.cleanup === 'confirmed') return { kind: 'ended' };
      return { kind: 'present', ...(observation ? { observation } : {}) };
    }
    return { kind: 'present' };
  }
  async function sourceState(op: Operation): Promise<'absent' | 'present' | 'ended'> {
    return (await observeSource(op)).kind;
  }
  async function retire(op: Operation, removeState = false, preObservedSource?: Awaited<ReturnType<typeof observeSource>>): Promise<'absent' | 'present' | 'ended'> {
    const source = preObservedSource ?? await observeSource(op);
    if (source.kind === 'absent') return 'absent';
    if (source.kind === 'ended') { if (removeState) await rm(stateRoot(op), { recursive: true, force: true }); return 'ended'; }
    if (op.launch.backendId !== 'aws' && op.launch.backendId !== 'gcp') throw failure('crabbox_preparation_not_supported');
    // Reuse the canonical native lease cleanup classifier, including pending
    // and physical cleanup facts; release acceptance alone is not proof.
    const observed = await coordinator.destroy({ backendId: op.launch.backendId, transport: 'coordinator', namespace: op.launch.namespace, leaseId: op.leaseId }, context.signal, source.observation);
    if (observed.cleanup !== 'confirmed') return 'present';
    if (removeState) await rm(stateRoot(op), { recursive: true, force: true });
    return 'ended';
  }
  async function classify(value: ProtocolSchemaOutput<typeof checkpointSchema>, op: Operation,
    options?: Readonly<{ observedSource?: 'absent' | 'present' | 'ended' | Promise<'absent' | 'present' | 'ended'> }>): Promise<InspectResult> {
    op = { ...op, coordinatorScope };
    if (!supported(op.launch)) throw failure('crabbox_preparation_not_supported');
    if (value.state === 'deleted') {
      const source = options?.observedSource !== undefined ? await options.observedSource : await sourceState(op);
      return source === 'ended' || source === 'absent' && !await stateExists(op)
        ? { kind: 'absent' } : unknown(op, 'native_build_source_retained');
    }
    if (value.state === 'failed') return value.retryAt ? { kind: 'pending', nativeOperationRef: reference(op) }
      : { kind: 'failed', code: 'native_checkpoint_failed', nativeOperationRef: reference(op) };
    if (value.state === 'creating' || value.state === 'delete-pending' || value.state === 'deleting') return { kind: 'pending', nativeOperationRef: reference(op) };
    if (value.state !== 'ready' || !value.image) return unknown(op, 'native_checkpoint_state_unsupported');
    if (value.image.kind !== (op.launch.backendId === 'aws' ? 'aws-ami' : 'gcp-machine-image')) return unknown(op, 'native_checkpoint_image_unsupported');
    if (value.image.architecture !== undefined && !['amd64', 'x86_64', 'x86_64_mac'].includes(value.image.architecture)) return unknown(op, 'native_checkpoint_architecture_mismatch');
    // A ready checkpoint owns an image that may still be building. This native
    // endpoint verifies immutable ownership and refreshes the provider state.
    const verified = await request(checkpointPath(op) + '?verify=true');
    if (verified === undefined) return unknown(op);
    checkpoint(verified, op, value.image.id);
    const image = verifiedImageEnvelopeSchema.parse(verified).image;
    if (image.id !== value.image.id) throw failure('native_checkpoint_identity_mismatch');
    const imageState = image.state.toLowerCase();
    if (imageState === 'failed' || imageState === 'invalid') return { kind: 'failed', code: 'native_checkpoint_image_failed', nativeOperationRef: reference(op) };
    if (!['available', 'ready', 'succeeded', 'completed'].includes(imageState)) return { kind: 'pending', nativeOperationRef: reference(op) };
    const resolvedSource = options?.observedSource !== undefined ? await options.observedSource : await sourceState(op);
    if (resolvedSource !== 'ended') return { kind: 'pending', nativeOperationRef: reference(op) };
    const artifact: Artifact = { ...op, coordinatorScope, imageId: value.image.id,
      launch: { ...op.launch, nativeImageId: value.image.id, nativeCheckpointId: op.checkpointId } };
    return { kind: 'ready', artifact: reference(artifact) };
  }
  async function inspectWithoutCheckpoint(op: Operation, preObservedSource?: 'absent' | 'present' | 'ended', preObservedStateExists?: boolean): Promise<InspectResult> {
    const source = preObservedSource ?? await sourceState(op);
    if (source === 'present') return { kind: 'failed', code: 'native_build_source_retained', nativeOperationRef: reference({ ...op, coordinatorScope }) };
    const hasState = preObservedStateExists ?? await stateExists(op);
    if (source === 'ended') return hasState
      ? { kind: 'failed', code: 'native_build_source_retained', nativeOperationRef: reference({ ...op, coordinatorScope }) }
      : { kind: 'absent' };
    // Native warmup may still be acquiring before the first coordinator
    // lease observation. Its owned state keeps this operation recoverable.
    return hasState ? unknown(op, 'native_builder_unconfirmed') : { kind: 'absent' };
  }
  async function inspect(raw: OperationInput): Promise<InspectResult> {
    const op = operation(raw);
    try {
      checkLaunch(op);
      if (activeBuilds.has(op.leaseId)) return { kind: 'pending', nativeOperationRef: reference({ ...op, coordinatorScope }) };
      const [checkpointResult, sourceResult] = await Promise.allSettled([
        readCheckpoint(op, raw.imageId),
        sourceState(op),
      ]);
      if (checkpointResult.status === 'rejected') throw checkpointResult.reason;
      const value = checkpointResult.value;
      if (value) {
        if (value.state === 'ready' || value.state === 'deleted') {
          if (sourceResult.status === 'rejected') throw sourceResult.reason;
          return await classify(value, op, { observedSource: sourceResult.value });
        }
        return await classify(value, op);
      }
      if (sourceResult.status === 'rejected') throw sourceResult.reason;
      return await inspectWithoutCheckpoint(op, sourceResult.value);
    } catch (error) { return caught(error, op); }
  }
  async function build(id: string, input: BuildInput): Promise<BuildResult> {
    const definition = CrabboxCloudPreparationInputSchema.parse(input);
    const op = operation({ operationId: id, launch: definition.launch.choices }, coordinatorScope);
    if (!supported(op.launch)) return { kind: 'refused', code: 'crabbox_preparation_not_supported' };
    if (activeBuilds.has(op.leaseId)) return { kind: 'pending', nativeOperationRef: reference(op) };
    activeBuilds.add(op.leaseId);
    try {
      checkLaunch(op);
      const [checkpointResult, sourceResult, localStateResult] = await Promise.allSettled([
        readCheckpoint(op),
        sourceState(op),
        stateExists(op),
      ]);
      const fresh = localStateResult.status === 'fulfilled' && !localStateResult.value
        && (sourceResult.status === 'rejected' || sourceResult.value === 'absent')
        && (checkpointResult.status === 'rejected' || !checkpointResult.value);
      if (fresh && [checkpointResult, sourceResult].some(result => result.status === 'rejected'
        && code(result.reason) === 'credential_unavailable')) return { kind: 'refused', code: 'credential_unavailable' };
      if (checkpointResult.status === 'rejected') throw checkpointResult.reason;
      const existing = checkpointResult.value;
      if (existing) return await finishBuild(existing, op);
      if (sourceResult.status === 'rejected') throw sourceResult.reason;
      if (localStateResult.status === 'rejected') throw localStateResult.reason;
      const retained = await inspectWithoutCheckpoint(op, sourceResult.value, localStateResult.value);
      if (retained.kind === 'failed') return { ...retained, kind: 'unknown' };
      if (retained.kind !== 'absent') return retained;
      const script = buildScript(definition);
      const root = stateRoot(op);
      const launch = op.launch;
      if (!supported(launch)) throw failure('crabbox_preparation_not_supported');
      const imageEnvironment: Readonly<Record<string, string>> = launch.backendId === 'aws' ? { CRABBOX_AWS_AMI: launch.nativeImageId }
        : { CRABBOX_GCP_IMAGE: launch.nativeImageId, CRABBOX_GCP_PROJECT: launch.gcpProject, CRABBOX_GCP_ZONE: launch.gcpZone };
      const [run] = await Promise.all([
        createCrabboxNativeStateExecution(context, root, { CRABBOX_COORDINATOR: connection.endpoint,
          CRABBOX_COORDINATOR_TOKEN: connection.token, CRABBOX_COORDINATOR_MODE: 'managed', CRABBOX_ORG: connection.namespace, ...imageEnvironment }),
        prepareState(root),
      ]);
      const warmed = await run(['warmup', '--provider', launch.backendId, '--target', launch.target, '--arch', 'amd64',
        '--lease-id', op.leaseId, '--keep', '--type', launch.nativeSizeId,
        '--ttl', `${launch.ttlSeconds}s`, '--idle-timeout', `${launch.idleTimeoutSeconds}s`]);
      if (!isSuccessfulProcessResult(warmed)) return unknown(op, 'native_builder_unconfirmed');
      if (!isSuccessfulProcessResult(await run(['run', '--provider', launch.backendId, '--id', op.leaseId, '--keep', '--no-sync', '--no-hydrate', '--script-stdin'], script)))
        return unknown(op, 'native_build_unconfirmed');
      let captured: unknown;
      try {
        captured = await request('/v1/checkpoints', 'POST', { id: op.checkpointId, leaseID: op.leaseId, name: op.name,
          strategy: 'image', noReboot: true, retention: { mode: 'manual' } });
      } catch (error) {
        if (context.signal.aborted || code(error) === 'credential_unavailable') throw error;
        // The reply may have been lost after the coordinator accepted capture.
        const observed = await readCheckpoint(op);
        return observed ? await finishBuild(observed, op) : caught(error, op);
      }
      return captured === undefined ? unknown(op) : await finishBuild(checkpoint(captured, op), op);
    } catch (error) {
      if (error instanceof CrabboxDependencyUnavailable) return { kind: 'refused', code: error.code };
      return caught(error, op);
    } finally { activeBuilds.delete(op.leaseId); }
  }
  async function finishBuild(value: ProtocolSchemaOutput<typeof checkpointSchema>, op: Operation): Promise<BuildResult> {
    while (value.state === 'creating') {
      await context.services.machineProvisioners.waitForNativeObservation();
      const observed = await readCheckpoint(op);
      if (!observed) return unknown(op);
      value = observed;
    }
    // Native publication proves the independent AMI backing snapshots exist;
    // GCP publication follows its completed machine-image operation. Source
    // retirement can proceed while the owned image is still becoming usable.
    const retiring = value.state === 'ready' && value.image ? retire(op) : undefined;
    // Prevent unhandled rejection if classify() returns or throws early.
    retiring?.catch(() => undefined);
    try {
      const observed = await classify(value, op, retiring ? { observedSource: retiring } : undefined);
      if (retiring) await retiring;
      return observed.kind === 'failed' || observed.kind === 'absent' ? unknown(op) : observed;
    } finally {
      if (retiring) await retiring.catch(() => undefined);
    }
  }
  async function destroy(raw: OperationInput): Promise<DestroyResult> {
    let op = operation(raw);
    try {
      checkLaunch(op);
      let before: ProtocolSchemaOutput<typeof checkpointSchema> | undefined;
      let preObservedSourceResult: PromiseSettledResult<Awaited<ReturnType<typeof observeSource>>> | undefined;
      if (op.coordinatorScope !== undefined) {
        const [checkpointResult, sourceResult] = await Promise.allSettled([
          readCheckpoint(op, raw.imageId),
          observeSource(op),
        ]);
        if (checkpointResult.status === 'rejected') throw checkpointResult.reason;
        before = checkpointResult.value;
        preObservedSourceResult = sourceResult;
      } else {
        before = await readCheckpoint(op, raw.imageId);
        if (!before) return unknown(op, 'native_checkpoint_scope_unproven');
        op = { ...op, coordinatorScope };
      }
      if (before && before.state !== 'deleted') {
        const deleted = await request(checkpointPath(op), 'DELETE');
        if (deleted !== undefined) {
          const confirmation = deleteConfirmationSchema.parse(deleted);
          if (confirmation.checkpointID !== op.checkpointId) throw failure('native_checkpoint_identity_mismatch');
          if (!confirmation.deleted) return { kind: 'pending', nativeOperationRef: reference(op) };
        }
      }
      let preObservedSource: Awaited<ReturnType<typeof observeSource>> | undefined;
      if (preObservedSourceResult) {
        if (preObservedSourceResult.status === 'rejected') throw preObservedSourceResult.reason;
        preObservedSource = preObservedSourceResult.value;
      }
      const retired = await retire(op, true, preObservedSource);
      return retired === 'ended' || retired === 'absent' && !await stateExists(op)
        ? { kind: 'confirmed' } : { kind: 'pending', nativeOperationRef: reference(op) };
    } catch (error) { return caught(error, op); }
  }
  return { build, inspect, destroy };
}
