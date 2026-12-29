import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import {
  MachineServicesDiscoveryResultV1Schema,
  type MachineMetadataFieldPortV1,
  type MachineMetadataFieldReadV1,
} from '@happier-dev/protocol';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachineServiceExecInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineServiceExecAction } from '@/session/actions/cliActionDeps/machineServiceExec';
import { createMachineServicesRuntime } from './machineServices';
import { createNativeComposeLifecycle } from './nativeComposeLifecycle';
import { executeStoppableServiceCommand } from './serviceCommand';
import { readNativeComposeEngine } from './nativeComposeEngine';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

// Run on a Docker worker with a cached shell-capable image. The test never pulls.
const image = process.env.HAPPIER_TEST_SERVICE_EXEC_DOCKER_IMAGE;
const dockerExecutable = process.env.HAPPIER_TEST_SERVICE_EXEC_DOCKER_PATH;
const docker = promisify(execFile);

it.skipIf(!image || !dockerExecutable || process.platform === 'win32')('stops the actual watched Compose command through Action cancellation and retains its output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-service-stop-'));
  const project = basename(root).toLowerCase();
  const manifest = join(root, 'compose.json');
  const compose = (...args: string[]) => docker(dockerExecutable!, ['compose', '-p', project, '-f', manifest, ...args], { timeout: 30_000 });
  const target = { serverId: 'home', machineId: 'machine' };
  const accountId = 'account';
  const scope = { accountId, machineId: target.machineId };
  const context = { surface: 'cli' as const, authority: 'present_user' as const };
  let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1, metadata: { displayName: 'Machine' } };
  const port: MachineMetadataFieldPortV1 = {
    read: async () => metadata,
    async compareAndSwap(input) {
      if (metadata.status !== 'ready') return metadata;
      if (input.expectedMetadataVersion !== metadata.metadataVersion) throw new Error('Unexpected metadata revision');
      metadata = { status: 'ready', metadataVersion: metadata.metadataVersion + 1, metadata: input.metadata };
      return { ...metadata, status: 'applied' };
    },
  };
  const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata, captureMetadataPort: () => port });
  const operations = createHostActionOperationRuntime({ ...target, resolveAccountId: async () => accountId });
  let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let pending: ReturnType<typeof operations.observeExecution> | undefined;
  let operationId: string | undefined;
  let manifestWritten = false;
  try {
    const bin = join(root, 'bin');
    await mkdir(bin);
    // Expose only Docker to the plugin inside the isolated test PATH.
    await symlink(dockerExecutable!, join(bin, 'docker'));
    vi.stubEnv('PATH', [bin, process.env.PATH].join(delimiter));
    await writeFile(manifest, JSON.stringify({ services: {
      fixture: { image, init: true, command: ['sleep', '180'], volumes: [{ type: 'bind', source: root, target: '/fixture' }] },
    } }));
    manifestWritten = true;
    await compose('up', '--detach', '--pull', 'never');
    fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.machine.services'] } });
    const discovered = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
      actionId: 'machines.services.discovery', context,
      input: { ...target, adapter: { pluginId: 'happier.machine.services', localId: 'compose' } },
    }));
    if (discovered.kind !== 'snapshot') throw new Error('Compose discovery did not return a snapshot');
    const candidate = discovered.candidates.find(row => row.name === project);
    if (!candidate) throw new Error('The Docker fixture was not discovered');
    expect(await runtime.execute({ actionId: 'machines.services.watch', context, input: {
      ...target, candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'infrastructure',
    } })).toMatchObject({ kind: 'applied' });
    const [handle] = fixture.registry.projectManagedServices.listMachineServices();
    if (!handle) throw new Error('Expected the watched Compose handle');
    const execute = createMachineServiceExecAction({
      directMachineId: target.machineId, serverId: target.serverId,
      async callMachineAction() { throw new Error('Expected local execution'); },
      async admit() { return null; }, async assertCurrent() {},
      async canExecuteEnvironment() { throw new Error('This watch has Machine scope'); },
    });
    const input = MachineServiceExecInputV1Schema.parse({
      ...target, mode: 'exec', target: { kind: 'current', serviceId: handle.serviceId, expectedGeneration: handle.instanceId },
      argv: ['sh', '-c', 'printf "partial output\\n"; (trap "" TERM; exec sleep 120) & printf "%s %s" "$$" "$!" >/fixture/command.pid; wait'],
    });
    pending = operations.observeExecution({
      actionId: 'machines.services.exec', input, actionRequestId: 'service-command-stop', actionContext: context, response: 'terminal',
      onOperation(operation) { operationId = operation.operationId; },
      async execute({ signal, operationAcceptance, operationOwnerUpdate, operationCancellation }) {
        const result = await execute({ input, signal, approvalScope: { kind: 'machine', machineId: target.machineId },
          context: { ...context, operationAcceptance, operationOwnerUpdate, operationCancellation } });
        const refusal = ActionExecuteFailureSchema.safeParse(result);
        return refusal.success ? refusal.data : { ok: true, result };
      },
    });
    // The marker is written by the command in the container, after it emits output.
    const pid = await Promise.race([
      vi.waitFor(async () => {
        const value = await readFile(join(root, 'command.pid'), 'utf8');
        expect(value).toMatch(/^[1-9]\d* [1-9]\d*$/u);
        return value;
      }, { timeout: 15_000 }),
      pending.then(result => { throw new Error(`Action settled before the command started: ${JSON.stringify(result)}`); }),
    ]);
    if (!operationId) throw new Error('Expected the Action operation address');
    // A newline in another variable is not an environment entry separator.
    await compose('exec', '-T', '--detach', '--env', 'OTHER=before\nHAPPIER_COMMAND_ID=' + operationId + '\nafter',
      'fixture', 'sh', '-c', 'printf "%s" "$$" >/fixture/decoy.pid; exec sleep 120');
    const decoyPid = await vi.waitFor(() => readFile(join(root, 'decoy.pid'), 'utf8'));
    expect(['requested', 'already_settled']).toContain((await operations.handlers.cancel({ operationId })).kind);
    await vi.waitFor(async () => {
      const probe = await compose('exec', '-T', 'fixture', 'sh', '-c',
        'test ! -e "/proc/$1/stat" && test ! -e "/proc/$2/stat" && printf exited', 'sh', ...pid.split(' '));
      expect(probe.stdout, 'the admitted command PID inside the service after cancellation').toBe('exited');
    }, { timeout: 5_000, interval: 250 });
    await compose('exec', '-T', 'fixture', 'sh', '-c', 'test -e "/proc/$1/stat"', 'sh', decoyPid);
    const result = await pending;
    const snapshot = operations.store.get(scope, operationId);
    expect(snapshot?.state).toBe('cancelled');
    if (!snapshot) throw new Error('Missing cancelled operation');
    const stopped = { ok: false, errorCode: 'cancelled', details: { stdout: 'partial output\n' } };
    expect(result).toMatchObject(stopped);
    expect(readActionOperationTerminalResultV1(snapshot)).toMatchObject(stopped);
  } finally {
    void pending?.catch(() => undefined);
    try {
      if (manifestWritten) await compose('down', '--timeout', '0');
    } finally {
      await runtime.dispose();
      await fixture?.dispose();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }
}, 90_000);

it.skipIf(!image || !dockerExecutable || process.platform === 'win32')('stops a timed-out deployed Environment command in the admitted replica and retains redacted output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-environment-command-'));
  const project = basename(root).toLowerCase();
  const manifest = join(root, 'compose.json');
  const composeArgs = ['compose', '--project-name', project, '-f', manifest];
  const compose = (...args: string[]) => docker(dockerExecutable!, [...composeArgs, ...args], { timeout: 30_000 });
  const secret = 'fixture-command-secret';
  const redaction = createProviderRedactionLease({ values: [secret] });
  const io = createProjectNativeIo().environmentIo;
  try {
    await writeFile(manifest, JSON.stringify({ services: {
      fixture: { image, init: true, command: ['sleep', '180'], environment: { FIXTURE_SECRET: secret },
        volumes: [{ type: 'bind', source: root, target: '/fixture' }] },
    } }));
    await compose('up', '--detach', '--pull', 'never');
    const listed = await compose('ps', '--quiet', 'fixture');
    const containerIds = listed.stdout.trim().split('\n');
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    const engine = await readNativeComposeEngine({ io, command: dockerExecutable!, prefix: [], cwd: root, env });
    const launch = { command: dockerExecutable!, args: composeArgs, cwd: root, env, timeoutMs: 4_000,
      secretRedactionLease: redaction, release() {} };
    const capture = createNativeComposeLifecycle({ args: composeArgs, io, engineId: engine.id,
      retainLaunch: () => launch, environment: { composeService: 'fixture', containerIds } });
    capture.bindLaunch(launch);
    const admit = capture.lifecycle.admitServiceCommand;
    if (!admit) throw new Error('Expected the deployed Environment command owner');
    const keys = [{ kind: 'composeProject' as const, dockerEndpoint: engine.id, projectName: project }];
    const assertCurrent = async () => {};
    await machineNativeEffectAdmission.run({
      operation: { operationId: 'environment-command-timeout', kind: 'serviceCommand' }, keys,
    }, async context => {
      const command = await admit({ mode: 'exec', argv: ['sh', '-c',
        'printf "partial %s\n" "$FIXTURE_SECRET"; printf "%s" "$$" >/fixture/environment.pid; exec sleep 120'],
      }, { context, keys, assertCurrent });
      const running = executeStoppableServiceCommand(command);
      void running.catch(() => undefined);
      const pid = await vi.waitFor(() => readFile(join(root, 'environment.pid'), 'utf8'), { timeout: 15_000 });
      expect(await running).toMatchObject({ kind: 'stopped', stdout: 'partial [REDACTED]\n' });
      await compose('exec', '-T', 'fixture', 'sh', '-c', 'test ! -e "/proc/$1/stat"', 'sh', pid);
    });
  } finally {
    try { await compose('down', '--timeout', '0'); }
    finally {
      redaction.close();
      await rm(root, { recursive: true, force: true });
    }
  }
}, 90_000);
