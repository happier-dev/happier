import { isMachineProvisionerCreateRefusal, quoteMachineProvisionerShellArgument as quote } from '@happier-dev/plugin-sdk/machine-provisioners';
import { decodeBase64, encodeBase64, defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { projectMachineProvisionerActionFailure, buildMachineProvisionerDaemonStartScript, observeMachineProvisionerNativeRead, projectMachineProvisionerDeleteReadback, type MachineProvisionerAcquireResultV1, type MachineProvisionerBootstrapCarrierV1, type MachineProvisionerCheckResultV1, type MachineProvisionerDestroyResultV1, type MachineProvisionerNativeExecResultV1, type MachineProvisionerObservationV1, type MachineProvisionerPowerResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { BILLING, CONTRIBUTION, RailwayLaunchSchema, RailwayOperationSchema, RailwayResourceSchema, ROLE_SCHEMAS, reference, type RailwayLaunch, type RailwayOperation, type RailwayResource } from './schemas.js';
import { readRailwayFile, writeRailwayFile } from './files.js';
import { createRailwayGraphqlClient, RailwayNativeError as NativeError, railwayErrorCode as code, readRailwayAccountOrWorkspace } from '@happier-dev/railway-api';

const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const optionalIdleTimeout = defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]).optional();
const nativeSchema = defineProtocolObject({ id: text, environmentId: text, status: text, idleTimeoutMinutes: optionalIdleTimeout }, open);
const DEFAULT_IDLE_TIMEOUT_MINUTES = 5;
const checkpointSchema = defineProtocolObject({ id: text, key: text, environmentId: text, createdAt: text }, open);
const listSchema = defineProtocolObject({
  edges: defineProtocolArray(defineProtocolObject({ node: defineProtocolObject({ id: text, environmentId: text, status: text, idleTimeoutMinutes: optionalIdleTimeout,
    name: defineProtocolUnion([text, defineProtocolLiteral(null)]).optional() }, open) }, open)),
  pageInfo: defineProtocolObject({ hasNextPage: boolean, endCursor: defineProtocolUnion([text, defineProtocolLiteral(null)]).optional() }, open),
}, open);
const outputSchema = defineProtocolObject({ exitCode: defineProtocolNumber({ integer: true }), stdout: defineProtocolString(), stderr: defineProtocolString(),
  truncated: boolean, timedOut: boolean }, open);
type Native = ProtocolSchemaOutput<typeof nativeSchema>;
type Acquisition = MachineProvisionerAcquireResultV1<RailwayResource, RailwayOperation>;
type Destruction = MachineProvisionerDestroyResultV1<RailwayOperation>;
const fields = 'id environmentId status idleTimeoutMinutes';
const createQuery = `mutation($input:SandboxCreateInput!){sandboxCreate(input:$input){${fields}}}`;
const readQuery = `query($environmentId:String!,$id:String!){sandbox(environmentId:$environmentId,id:$id){${fields}}}`;
const listQuery = `query($environmentId:String!,$after:String){sandboxes(environmentId:$environmentId,active:true,after:$after){edges{node{${fields} name}} pageInfo{hasNextPage endCursor}}}`;
const destroyQuery = `mutation($environmentId:String!,$id:String!){sandboxDestroy(environmentId:$environmentId,id:$id){${fields}}}`;
const execQuery = 'mutation($environmentId:String!,$id:String!,$command:String!,$timeoutSec:Int){sandboxExec(environmentId:$environmentId,id:$id,command:$command,timeoutSec:$timeoutSec){exitCode stdout stderr truncated timedOut}}';
const tokenQuery = 'mutation($input:ShellTokenInput!){generateShellToken(input:$input)}';
// Native sandbox names are unique among an environment's live sandboxes.
const isSandboxName = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(id);
const pending = (operation: RailwayOperation): Acquisition => ({ kind: 'pending', nativeOperationRef: reference(operation) });
const unknown = (id: string, reason = 'railway_acquisition_unconfirmed'): Acquisition => ({ kind: 'unknown', recovery: { reference: id, reason, consoleUrl: 'https://railway.com/dashboard' } });

export function createRailwayNativeClient(request: typeof fetch, signal?: AbortSignal, observedAt = Date.now()) {
  const graphql = createRailwayGraphqlClient(request, signal);
  function identity(input: unknown, expected: { environmentId: string; sandboxId?: string }): Native {
    const decoded = nativeSchema.safeParse(input);
    if (!decoded.success) throw new NativeError('railway_invalid_response');
    if (decoded.data.environmentId !== expected.environmentId || expected.sandboxId !== undefined && decoded.data.id !== expected.sandboxId) throw new NativeError('railway_identity_mismatch');
    return decoded.data;
  }
  async function read(resource: Pick<RailwayResource, 'environmentId' | 'sandboxId'>) {
    const data = await graphql(readQuery, { environmentId: resource.environmentId, id: resource.sandboxId });
    return data.sandbox === null ? null : identity(data.sandbox, resource);
  }
  const bound = (native: Native, managedId: string): Acquisition => ({ kind: 'bound',
    resource: { ...reference({ sandboxId: native.id, environmentId: native.environmentId, managedId }), origin: 'created' as const } });
  function acquired(native: Native, managedId: string): Acquisition {
    const operation = { kind: 'acquire', environmentId: native.environmentId, sandboxId: native.id, managedId } as const;
    if (native.status === 'RUNNING') return bound(native, managedId);
    if (native.status === 'CREATING') return pending(operation);
    if (native.status === 'DESTROYED') return { kind: 'rejected', code: 'provider_unavailable' };
    return unknown(native.id, native.status === 'FAILED' ? 'railway_sandbox_failed' : native.status === 'DESTROYING' ? 'railway_sandbox_destroying' : 'railway_sandbox_unavailable');
  }
  async function check(): Promise<MachineProvisionerCheckResultV1> {
    try {
      const scope = await readRailwayAccountOrWorkspace(graphql, 'query{me{id}}');
      if (scope.kind === 'workspace') {
        return scope.workspaces.length > 0 ? { available: true } : { available: false, code: 'credential_unavailable' };
      }
      const user = defineProtocolObject({ id: text }, open).safeParse(scope.data.me);
      return user.success ? { available: true } : { available: false, code: 'credential_unavailable' };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ available: false, code: code(error) })); }
  }
  async function acquire(input: RailwayLaunch, managedId: string, onAllocated?: (resource: RailwayResource) => void): Promise<Acquisition> {
    const launch = RailwayLaunchSchema.safeParse(input);
    if (!launch.success || !managedId.trim()) return { kind: 'rejected', code: 'invalid_request' };
    try {
      const idleTimeoutMinutes = launch.data.idleTimeoutMinutes ?? DEFAULT_IDLE_TIMEOUT_MINUTES;
      const data = await graphql(createQuery, { input: { environmentId: launch.data.environmentId, idleTimeoutMinutes,
        ...(isSandboxName(managedId) ? { name: managedId } : {}),
        ...(launch.data.checkpoint === undefined ? {} : { template: { name: launch.data.checkpoint } }) } });
      const allocated = identity(data.sandboxCreate, launch.data);
      onAllocated?.({ sandboxId: allocated.id, environmentId: allocated.environmentId, managedId });
      return acquired(allocated, managedId);
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => {
      if (error instanceof NativeError && error.code === 'railway_invalid_request' && error.nativeErrorCode === 'BAD_USER_INPUT') {
        return { kind: 'rejected', code: 'invalid_request' };
      }
      if (error instanceof NativeError && isMachineProvisionerCreateRefusal(error.status)) return { kind: 'rejected', code: error.code === 'credential_unavailable' ? 'credential_unavailable' : 'provider_unavailable' };
      // Railway has no create idempotency key: never replay an uncertain paid create. Its name finds it.
      return unknown(managedId);
    }); }
  }
  /** Finds the sandbox a create made, by the managed id it was named with. */
  async function recoverCorrelation(environmentId: string, managedId: string): Promise<Acquisition> {
    try {
      let after: string | null = null;
      do {
        const listed = listSchema.safeParse((await graphql(listQuery, { environmentId, after })).sandboxes);
        if (!listed.success) throw new NativeError('railway_invalid_response');
        const found = listed.data.edges.find(({ node }) => node.name === managedId);
        if (found) {
          const native = identity(found.node, { environmentId });
          // A sandbox that will not run is still the one Delete has to remove.
          return native.status === 'CREATING' ? acquired(native, managedId) : bound(native, managedId);
        }
        after = listed.data.pageInfo.hasNextPage ? listed.data.pageInfo.endCursor ?? null : null;
      } while (after !== null);
      return unknown(managedId);
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => unknown(managedId)); }
  }
  async function recover(input: RailwayOperation): Promise<Acquisition> {
    const parsed = RailwayOperationSchema.safeParse(input);
    if (!parsed.success || parsed.data.kind !== 'acquire') return { kind: 'rejected', code: 'invalid_request' };
    const operation = parsed.data;
    const sandboxId = operation.sandboxId;
    if (!sandboxId) return await recoverCorrelation(operation.environmentId, operation.managedId);
    try {
      const native = await read({ environmentId: operation.environmentId, sandboxId });
      return native ? acquired(native, operation.managedId) : { kind: 'rejected', code: 'managed_not_found' };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => unknown(sandboxId)); }
  }
  async function inspect(input: RailwayResource): Promise<MachineProvisionerObservationV1> {
    const resource = RailwayResourceSchema.parse(input);
    try {
      const native = await read(resource);
      if (native === null || native.status === 'DESTROYED') return observeMachineProvisionerNativeRead(observedAt, { kind: 'absent' });
      return { observedAt, availability: 'present', power: native.status === 'RUNNING' ? 'running' : 'unknown',
        storage: native.status === 'RUNNING' ? 'retained' : 'unknown', billing: BILLING };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => observeMachineProvisionerNativeRead(observedAt, { kind: 'unknown', reason: code(error) })); }
  }
  function timeoutSeconds(timeoutMs?: number | null) {
    // HTTPS exec is documented as default 120 s / maximum 600 s. Use its full native
    // lifetime for unbounded role calls; an explicit larger request cannot be honored.
    if (timeoutMs != null && timeoutMs > 600_000) throw new NativeError('railway_timeout_unsupported');
    return timeoutMs == null || timeoutMs === 0 ? 600 : Math.ceil(timeoutMs / 1000);
  }
  async function command(resource: RailwayResource, command: string, timeoutMs?: number | null) {
    const data = await graphql(execQuery, { environmentId: resource.environmentId, id: resource.sandboxId, command, timeoutSec: timeoutSeconds(timeoutMs) });
    const output = outputSchema.safeParse(data.sandboxExec);
    if (!output.success) throw new NativeError('railway_invalid_response');
    return output.data;
  }
  async function fileToken(resource: RailwayResource) {
    const data = await graphql(tokenQuery, { input: { environmentId: resource.environmentId, instanceId: resource.sandboxId, kind: 'sandbox', scope: 'files:read files:write' } });
    const token = text.safeParse(data.generateShellToken);
    if (!token.success) throw new NativeError('railway_invalid_response');
    return token.data;
  }
  async function put(resource: RailwayResource, path: string, bytes: Uint8Array, mode = 0o600, existingToken?: string) {
    await writeRailwayFile(existingToken ?? await fileToken(resource), path, bytes, mode, signal);
    // Railway currently ignores mode in write_start; apply it at the native filesystem.
    const changed = await command(resource, ['chmod', mode.toString(8), '--', path].map(quote).join(' '));
    if (changed.exitCode !== 0 || changed.timedOut) throw new NativeError('railway_file_unconfirmed');
  }
  async function privateDirectory(resource: RailwayResource, template?: string) {
    const temporary = await command(resource, 'umask 077; mktemp -d' + (template ? ' ' + quote(template) : ''));
    const directory = temporary.stdout.trimEnd();
    if (temporary.exitCode !== 0 || temporary.timedOut || !directory.startsWith('/') || directory.includes('\n')) throw new NativeError('railway_exec_unconfirmed');
    return directory;
  }
  async function execute(resource: RailwayResource, argv: readonly string[], inputBase64 = '', timeoutMs?: number | null) {
    timeoutSeconds(timeoutMs);
    const directory = await privateDirectory(resource);
    try {
      const input = decodeBase64(inputBase64);
      const stdin = input.length ? directory + '/in' : '/dev/null';
      let token: string | undefined;
      if (input.length) {
        token = await fileToken(resource);
        await put(resource, stdin, input, 0o600, token);
      }
      // stdin and both output channels bypass GraphQL's text/output limits completely.
      const output = await command(resource, argv.map(quote).join(' ') + ' <' + quote(stdin) + ' >' + quote(directory + '/out') + ' 2>' + quote(directory + '/err'), timeoutMs);
      token ??= await fileToken(resource);
      const [stdout, stderr] = await Promise.all([
        readRailwayFile(token, directory + '/out', signal),
        readRailwayFile(token, directory + '/err', signal),
      ]);
      return { exitCode: output.exitCode, timedOut: output.timedOut, stdoutBase64: encodeBase64(stdout), stderrBase64: encodeBase64(stderr) };
    } finally {
      // Cleanup is best effort after a lost transport; no second execution or retry.
      try { await command(resource, ['rm', '-rf', '--', directory].map(quote).join(' ')); } catch { /* A lost connection may leave the private directory for native deletion. */ }
    }
  }
  async function bootstrap(input: RailwayResource): Promise<MachineProvisionerBootstrapCarrierV1> {
    RailwayResourceSchema.parse(input);
    return { kind: 'native', transport: { contributionRef: CONTRIBUTION, schemaVersion: 1 }, daemonStartup: 'native-process' };
  }
  async function exec(input: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>): Promise<MachineProvisionerNativeExecResultV1> {
    const parsed = ROLE_SCHEMAS.execInput.parse(input);
    timeoutSeconds(parsed.timeoutMs);
    if (parsed.processConfig) {
      const { environment, detachedDaemonStartArgv } = parsed.processConfig;
      const home = environment.HAPPIER_HOME_DIR;
      if (!home.startsWith('/')) throw new NativeError('invalid_request');
      const script = buildMachineProvisionerDaemonStartScript(environment, detachedDaemonStartArgv);
      const parent = await command(parsed.resource, 'umask 077; ' + ['mkdir', '-p', '--', home].map(quote).join(' '));
      if (parent.exitCode !== 0 || parent.timedOut) throw new NativeError('railway_boot_unconfirmed');
      // The bridge ignores write mode, so secrets are staged inside a private
      // directory until chmod has made the script private and executable.
      const directory = await privateDirectory(parsed.resource, home + '/.railway-start.XXXXXX');
      try {
        await put(parsed.resource, directory + '/start', new TextEncoder().encode(script), 0o700);
        const publish = await command(parsed.resource, ['mv', '--', directory + '/start', home + '/railway-daemon-start'].map(quote).join(' '));
        if (publish.exitCode !== 0 || publish.timedOut) throw new NativeError('railway_boot_unconfirmed');
        const start = await execute(parsed.resource, ['sh', home + '/railway-daemon-start'], '', parsed.timeoutMs);
        if (start.exitCode !== 0 || start.timedOut) throw new NativeError('railway_boot_unconfirmed');
      } finally {
        try { await command(parsed.resource, ['rm', '-rf', '--', directory].map(quote).join(' ')); } catch { /* Native deletion also removes staging leftovers. */ }
      }
      return { kind: 'process-configured' };
    }
    const output = await execute(parsed.resource, parsed.argv, parsed.inputBase64, parsed.timeoutMs);
    return { termination: { observed: { kind: 'exit', exitCode: output.exitCode }, requestedBy: { kind: output.timedOut ? 'timeout' : 'none' } },
      stdoutBase64: output.stdoutBase64, stderrBase64: output.stderrBase64, stdoutTruncated: false, stderrTruncated: false };
  }
  async function putFile(input: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>): Promise<MachineProvisionerPowerResultV1> {
    const parsed = ROLE_SCHEMAS.putFileInput.parse(input);
    try { await put(parsed.resource, parsed.guestPath, decodeBase64(parsed.bytesBase64), parsed.mode); return { kind: 'confirmed' }; }
    catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown', code: code(error) })); }
  }
  async function power(_resource: RailwayResource, _intent: string): Promise<MachineProvisionerPowerResultV1> {
    return { kind: 'refused', code: 'railway_intent_unsupported' };
  }
  async function cleanup(input: RailwayOperation): Promise<Extract<Destruction, { kind: 'confirmed' | 'unknown' }>> {
    const operation = RailwayOperationSchema.parse(input);
    if (operation.kind !== 'delete') return { kind: 'unknown', code: 'invalid_request' };
    return projectMachineProvisionerDeleteReadback(await inspect(operation.resource), 'railway_delete_unconfirmed');
  }
  async function destroy(input: { resource?: RailwayResource; nativeOperation?: RailwayOperation }): Promise<Destruction> {
    if (input.nativeOperation?.kind === 'delete') return cleanup(input.nativeOperation);
    let resource = input.resource;
    if (!resource && input.nativeOperation?.kind === 'acquire') {
      const operation = RailwayOperationSchema.parse(input.nativeOperation);
      if (operation.kind === 'acquire' && operation.sandboxId) resource = { sandboxId: operation.sandboxId, environmentId: operation.environmentId, managedId: operation.managedId };
    }
    if (!resource) return { kind: 'unknown', code: 'invalid_request' };
    resource = RailwayResourceSchema.parse(resource);
    try {
      const data = await graphql(destroyQuery, { environmentId: resource.environmentId, id: resource.sandboxId });
      if (data.sandboxDestroy !== null && identity(data.sandboxDestroy, resource).status === 'DESTROYED') return { kind: 'confirmed' };
      return { kind: 'accepted', nativeOperationRef: reference({ kind: 'delete', resource } as const) };
    } catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown', code: code(error) })); }
  }
  // Railway SDK 3.17.0 sandbox.graphql. Checkpoint.key is the restore name;
  // checkpoint.id is the mutation identity. Hash-keyed template cache entries
  // are listed here too; preparation selects only its owned names.
  async function listCheckpoints(environmentId: string) {
    const data = await graphql('query($environmentId:String!){sandboxCheckpoints(environmentId:$environmentId){id key environmentId createdAt}}', { environmentId });
    const parsed = defineProtocolArray(checkpointSchema).safeParse(data.sandboxCheckpoints);
    if (!parsed.success) throw new NativeError('railway_invalid_response');
    if (parsed.data.some(checkpoint => checkpoint.environmentId !== environmentId)) throw new NativeError('railway_checkpoint_identity_mismatch');
    return parsed.data;
  }
  async function createCheckpoint(resource: RailwayResource, name: string) {
    const data = await graphql('mutation($environmentId:String!,$sandboxId:String!,$name:String!){sandboxCheckpointCreate(environmentId:$environmentId,sandboxId:$sandboxId,name:$name){id key environmentId createdAt}}',
      { environmentId: resource.environmentId, sandboxId: resource.sandboxId, name });
    const parsed = checkpointSchema.safeParse(data.sandboxCheckpointCreate);
    if (!parsed.success) throw new NativeError('railway_invalid_response');
    if (parsed.data.environmentId !== resource.environmentId || parsed.data.key !== name) throw new NativeError('railway_checkpoint_identity_mismatch');
    return parsed.data;
  }
  async function deleteCheckpoint(environmentId: string, id: string) {
    const data = await graphql('mutation($environmentId:String!,$id:ID!){sandboxCheckpointDelete(environmentId:$environmentId,id:$id)}', { environmentId, id });
    if (data.sandboxCheckpointDelete !== true) throw new NativeError('railway_checkpoint_delete_unconfirmed');
  }
  return { check, acquire, recover, recoverCorrelation, inspect, bootstrap, exec, putFile, power, destroy, cleanup,
    listCheckpoints, createCheckpoint, deleteCheckpoint };
}
