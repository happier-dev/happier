import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { executeAgentLaunchPayload, publishAgentLaunchMaterials, resolveAgentLaunchCwd } from './agentLaunchShim';
import { readAgentLaunchFrame, type AgentLaunchPayload } from './agentLaunchFrame';
import { createUnixAgentIdentityLaunch } from './unixAgentIdentityAdapter';
import { userInfo } from 'node:os';
import { runAgentLaunchShim } from '../../cli/commands/agentLaunch';
import { resolveManagedToolsRoot } from '@happier-dev/cli-common/agents';
import {
  FIRST_PARTY_INSTALL_HOME_ENV_KEY,
  MANAGED_TOOLS_ROOT_ENV_KEY,
  applyPersistedManagedToolsRoot,
  resolveHappierCliChoiceStatePath,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';
import { resolvePluginStorePathLayout } from '@/plugins/store/pathLayout';
import { ensurePluginGenerationDirectories } from '@/plugins/store/generationDirectories';
import { listManagedAcpInstalls } from '@/agent/acp/catalog/registry/managedAgentInstalls';
import { createAgentRuntimeDaemonServiceAuthorityPath } from '../agentRuntime/sessionBridgeAuthorization';
import { deriveAgentIsolationMemberIdentity } from './provisioning';

const publicationFailure = vi.hoisted(() => ({
  destination: '', previouslyPublished: '', observedBytes: undefined as Uint8Array | undefined,
  firstPublished: Promise.withResolvers<void>(),
  pendingDestination: '',
  agentHome: '',
  pendingRename: Promise.withResolvers<void>(),
  releaseRename: Promise.withResolvers<void>(),
  failedTemporaryFile: '',
  cleanupOverlappedRename: false,
  renameSettled: false,
  custodianTools: '',
}));
// Fail only the final OS publication of the second file. The first selected
// credential and all validation/atomic-write/cleanup logic use the real disk.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
    if (publicationFailure.custodianTools && String(args[0]).startsWith(publicationFailure.custodianTools + '/')) {
      throw Object.assign(new Error('fixture member cannot write custodian tools'), { code: 'EACCES' });
    }
    return actual.mkdir(...args);
  }, realpath: async (...args: Parameters<typeof actual.realpath>) => {
    if (args[0] === publicationFailure.agentHome && publicationFailure.failedTemporaryFile && !publicationFailure.renameSettled) {
      publicationFailure.cleanupOverlappedRename = true;
    }
    return actual.realpath(...args);
  }, unlink: async (...args: Parameters<typeof actual.unlink>) => {
    await actual.unlink(...args);
    if (args[0] === publicationFailure.failedTemporaryFile) {
      // Let the rejection reach launch teardown before the held rename returns.
      setImmediate(() => publicationFailure.releaseRename.resolve());
    }
  }, rename: async (...args: Parameters<typeof actual.rename>) => {
    if (args[1] === publicationFailure.pendingDestination) {
      publicationFailure.pendingRename.resolve();
      await publicationFailure.releaseRename.promise;
      try { await actual.rename(...args); } finally { publicationFailure.renameSettled = true; }
      return;
    }
    if (String(args[1]) === publicationFailure.destination) {
      await publicationFailure.firstPublished.promise;
      await publicationFailure.pendingRename.promise;
      publicationFailure.observedBytes = await actual.readFile(publicationFailure.previouslyPublished);
      publicationFailure.failedTemporaryFile = String(args[0]);
      throw Object.assign(new Error('publication failed'), { code: 'EIO' });
    }
    await actual.rename(...args);
    if (String(args[1]) === publicationFailure.previouslyPublished) publicationFailure.firstPublished.resolve();
  } };
});

const roots: string[] = [];
async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'happier-agent-launch-test-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  publicationFailure.firstPublished = Promise.withResolvers<void>();
  publicationFailure.destination = '';
  publicationFailure.previouslyPublished = '';
  publicationFailure.observedBytes = undefined;
  publicationFailure.pendingDestination = '';
  publicationFailure.agentHome = '';
  publicationFailure.pendingRename = Promise.withResolvers<void>();
  publicationFailure.releaseRename = Promise.withResolvers<void>();
  publicationFailure.failedTemporaryFile = '';
  publicationFailure.cleanupOverlappedRename = false;
  publicationFailure.renameSettled = false;
  publicationFailure.custodianTools = '';
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function payload(agentHome: string): AgentLaunchPayload {
  return { v: 1, executable: '/bin/cat', args: [], cwd: agentHome,
    runtimeHome: join(agentHome, 'runtime', 'lease-owned'), environment: {},
    selectedMaterials: [
      { relativePath: '.provider/auth', contentBase64: Buffer.from([0, 255, 10]).toString('base64') },
      { relativePath: 'files/token.bin', contentBase64: 'c2VsZWN0ZWQ=' },
      { relativePath: '.happier/session-mcp.json', contentBase64: 'e30=' },
    ] };
}

async function expectTransientMaterialRemoved(launch: AgentLaunchPayload): Promise<void> {
  await expect(stat(join(launch.runtimeHome, 'files'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(launch.runtimeHome, '.happier/session-mcp.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(launch.runtimeHome, '.provider/auth'))).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('Agent launch runtime home', () => {
  it.skipIf(process.platform !== 'linux')('starts a separated member CLI with writable managed state under its own home', async () => {
    const agentHome = await home();
    const custodian = await home();
    const custodianInstall = join(custodian, 'first-party');
    const custodianTools = join(custodian, 'tools');
    publicationFailure.custodianTools = custodianTools;
    vi.stubEnv(FIRST_PARTY_INSTALL_HOME_ENV_KEY, custodianInstall);
    vi.stubEnv(MANAGED_TOOLS_ROOT_ENV_KEY, custodianTools);
    const requester = { serverId: 'fixture-server', accountId: 'fixture-member',
      machineId: 'fixture-machine', installationId: 'fixture-installation' };
    const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ requester, homeServerIdentityId: 'fixture-home' }),
      home: agentHome, agentUid: process.getuid!(), agentGid: process.getgid!() };
    const runtimeHome = join(agentHome, 'runtime', 'foreground');
    const publishedCli = '/opt/happier-member-cli-fixture/current/happier';
    const launch = createUnixAgentIdentityLaunch({
      managedHappierBinaryPath: publishedCli, executable: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'], cwd: agentHome, runtimeHome,
      environment: { HAPPIER_HOME_DIR: custodian, HAPPIER_DAEMON_TOKEN: 'fixture-custodian-secret' },
      selectedEnvironmentKeys: ['HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_TOKEN'],
      selectedMaterials: [], memberIdentity,
    });
    expect(launch.args).toContain(publishedCli);
    const frame = await readAgentLaunchFrame(Readable.from([launch.stdinPreamble], { objectMode: false }));
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', chunk => chunks.push(Buffer.from(chunk)));
    expect(await executeAgentLaunchPayload(frame, { agentHome, input: Readable.from([]), stdout: output,
      stderr: new PassThrough() })).toEqual({ code: 0, signal: null });
    const environment: NodeJS.ProcessEnv = JSON.parse(Buffer.concat(chunks).toString());
    const happyHomeDir = resolveCliHappyHomeDir(environment);
    applyPersistedManagedToolsRoot({ env: environment, happyHomeDir });
    const pluginPaths = resolvePluginStorePathLayout(happyHomeDir, environment);
    // Model the cross-UID mkdir refusal at the same writable owner used by daemon startup.
    await ensurePluginGenerationDirectories(pluginPaths);
    await expect(listManagedAcpInstalls({ env: environment })).resolves.toEqual([]);
    const runtimeLease = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir, publicReleaseRing: 'stable' });
    expect(Object.values({
      ...resolveCliHomeStoragePaths(happyHomeDir), ...pluginPaths, runtimeLease,
      tools: resolveManagedToolsRoot(environment), cliChoice: resolveHappierCliChoiceStatePath({ processEnv: environment }),
    }).every(path => path === happyHomeDir || path.startsWith(happyHomeDir + '/'))).toBe(true);
    expect(happyHomeDir).toBe(join(agentHome, '.happier'));
    expect(environment).toMatchObject({ HOME: agentHome, XDG_CACHE_HOME: join(agentHome, '.cache'),
      XDG_CONFIG_HOME: join(runtimeHome, '.config'), XDG_DATA_HOME: join(runtimeHome, '.local/share'),
      XDG_STATE_HOME: join(runtimeHome, '.local/state') });
    expect(environment).not.toHaveProperty('HAPPIER_DAEMON_TOKEN');
  });

  it('keeps admitted native source roots across independent finite reads and preserves selected-account roots', async () => {
    const agentHome = await home();
    const nativeRoots = { XDG_CONFIG_HOME: join(agentHome, '.config'),
      XDG_DATA_HOME: join(agentHome, '.local/share'), XDG_STATE_HOME: join(agentHome, '.local/state') };
    const selectedRoots = { XDG_CONFIG_HOME: join(agentHome, 'selected/config'),
      XDG_DATA_HOME: join(agentHome, 'selected/data'), XDG_STATE_HOME: join(agentHome, 'selected/state') };
    const observed: unknown[] = [];
    for (const [index, roots] of [nativeRoots, nativeRoots, selectedRoots].entries()) {
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', chunk => chunks.push(Buffer.from(chunk)));
      const result = await executeAgentLaunchPayload({ v: 1, executable: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify({home:process.env.HOME,config:process.env.XDG_CONFIG_HOME,data:process.env.XDG_DATA_HOME,state:process.env.XDG_STATE_HOME}))'],
        cwd: agentHome, runtimeHome: join(agentHome, 'runtime/operations', `read-${index}`),
        environment: { HOME: '/foreign/ambient/home', ...roots }, selectedMaterials: [],
      }, { agentHome, input: Readable.from([]), stdout: output, stderr: new PassThrough() });
      expect(result).toEqual({ code: 0, signal: null });
      observed.push(JSON.parse(Buffer.concat(chunks).toString()));
    }
    expect(observed).toEqual([nativeRoots, nativeRoots, selectedRoots].map(roots => ({
      home: agentHome, config: roots.XDG_CONFIG_HOME, data: roots.XDG_DATA_HOME, state: roots.XDG_STATE_HOME,
    })));
  });
  it.skipIf(process.platform !== 'linux')('executes a Provider-key frame from the Unix adapter without consuming the child stdin', async () => {
    const agentHome = await home();
    const selectedKey = 'synthetic-selected-provider-\n"é\\value';
    const launch = createUnixAgentIdentityLaunch({
      managedHappierBinaryPath: '/opt/happier/cli/current/happier',
      executable: process.execPath,
      args: ['-e', `
        process.stdout.write(JSON.stringify({
          selectedDigest: require('node:crypto').createHash('sha256').update(process.env.HAPPIER_CODEX_PROVIDER_API_KEY ?? '').digest('hex'),
          ambient: 'RANDOM_SECRET' in process.env,
          marker: Object.hasOwn(process.env, 'OPENAI_FEDERATION_RULE_ID'),
          inheritedProviderAlias: Object.hasOwn(process.env, 'happier_codex_provider_api_key'),
          nativeConfigDefault: Object.hasOwn(process.env, 'XDG_CONFIG_HOME'),
          nativeHome: process.env.HOME,
          custodian: 'HAPPIER_DAEMON_TOKEN' in process.env
        }) + '\\n');
        process.stdin.pipe(process.stdout);
      `],
      cwd: agentHome, runtimeHome: join(agentHome, 'runtime', 'provider-frame'),
      environment: { PATH: process.env.PATH, HAPPIER_CODEX_PROVIDER_API_KEY: selectedKey,
        OPENAI_FEDERATION_RULE_ID: 'outer-marker', happier_codex_provider_api_key: 'inherited-alias',
        RANDOM_SECRET: 'ambient-value', HAPPIER_DAEMON_TOKEN: 'custodian-value' },
      unsetEnvKeys: ['OPENAI_FEDERATION_RULE_ID', 'XDG_CONFIG_HOME', 'happier_codex_provider_api_key'],
      preserveEnvKeys: ['HAPPIER_CODEX_PROVIDER_API_KEY'],
      selectedEnvironmentKeys: ['OPENAI_FEDERATION_RULE_ID', 'happier_codex_provider_api_key'],
      providerEnvironmentKeys: ['HAPPIER_CODEX_PROVIDER_API_KEY'],
      selectedMaterials: [{ relativePath: 'files/config', contentBase64: Buffer.alloc(70_000, 65).toString('base64') }],
    });
    expect(launch.args.join('\0')).not.toContain(selectedKey);
    expect(launch.env).toEqual({});
    const transport = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { stdio: 'pipe' });
    try {
      const reading = readAgentLaunchFrame(transport.stdout);
      // Fragmented writes, a frame beyond the former wire-string ceiling,
      // and native bytes coalesced with its tail exercise the OS pipe boundary.
      transport.stdin.write(launch.stdinPreamble.subarray(0, 9));
      transport.stdin.write(launch.stdinPreamble.subarray(9, 37));
      const nativeInput = Buffer.from([0, 255, 10, 13, 128, 65]);
      transport.stdin.write(Buffer.concat([launch.stdinPreamble.subarray(37), nativeInput]));
      const frame = await reading;
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', chunk => {
        chunks.push(Buffer.from(chunk));
        // The native child has started and replied while its input remains open.
        // EOF then settles the finite test without a phase-local launch timeout.
        transport.stdin.end();
      });
      const result = await executeAgentLaunchPayload(frame, {
        agentHome, input: transport.stdout, stdout: output, stderr: new PassThrough(),
      });
      const bytes = Buffer.concat(chunks);
      const newline = bytes.indexOf(10);
      expect(JSON.parse(bytes.subarray(0, newline).toString())).toEqual({
        selectedDigest: createHash('sha256').update(selectedKey).digest('hex'), ambient: false, marker: false,
        inheritedProviderAlias: false, nativeConfigDefault: false, nativeHome: agentHome, custodian: false,
      });
      expect(bytes.subarray(newline + 1)).toEqual(nativeInput);
      expect(result).toEqual({ code: 0, signal: null });
    } finally {
      transport.kill();
    }
  });

  it('provides an empty private native home before a credential-free Provider child starts', async () => {
    const agentHome = await home();
    const runtimeHome = join(agentHome, 'runtime', 'provider-only');
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', chunk => chunks.push(Buffer.from(chunk)));
    const result = await executeAgentLaunchPayload({
      v: 1, executable: process.execPath,
      args: ['-e', 'const s=require("node:fs").statSync(process.env.CODEX_HOME);process.stdout.write(JSON.stringify({directory:s.isDirectory(),mode:s.mode&511}))'],
      cwd: agentHome, runtimeHome, environment: { CODEX_HOME: join(runtimeHome, 'native-home') },
      selectedMaterials: [{ relativePath: '.happier/session-mcp.json', contentBase64: 'e30=' }],
    }, { agentHome, input: Readable.from([]), stdout: output, stderr: new PassThrough() });
    expect(result).toEqual({ code: 0, signal: null });
    expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ directory: true, mode: 0o700 });
  });

  it.skipIf(userInfo().username === 'happier-agent')('refuses the command before reading a frame unless the OS identity is happier-agent', async () => {
    await expect(runAgentLaunchShim([])).rejects.toMatchObject({ code: 'agent_launch_identity_unavailable' });
  });
  it('publishes selected bytes privately and replaces material atomically through the same owner', async () => {
    const agentHome = await home();
    const launch = payload(agentHome);
    await publishAgentLaunchMaterials(launch, agentHome);
    expect(await readFile(join(launch.runtimeHome, '.provider/auth'))).toEqual(Buffer.from([0, 255, 10]));
    expect((await stat(launch.runtimeHome)).mode & 0o777).toBe(0o700);
    expect((await stat(join(launch.runtimeHome, '.provider/auth'))).mode & 0o777).toBe(0o600);
    const firstPublication = await stat(launch.runtimeHome);
    const firstFile = await stat(join(launch.runtimeHome, '.provider/auth'));
    await publishAgentLaunchMaterials(launch, agentHome);
    expect((await stat(launch.runtimeHome)).ino).toBe(firstPublication.ino);
    expect((await stat(join(launch.runtimeHome, '.provider/auth'))).ino).toBe(firstFile.ino);
    await publishAgentLaunchMaterials({ ...launch, selectedMaterials: [{ relativePath: 'new', contentBase64: 'bmV3' }] }, agentHome);
    expect((await readdir(launch.runtimeHome)).sort()).toEqual(['.happier', '.provider', 'files', 'native-home', 'new']);
    expect(await readdir(join(agentHome, 'runtime'))).toEqual(['lease-owned']);
  });

  it('preserves provider-created native resume state while rotating selected credentials', async () => {
    const agentHome = await home();
    const launch = { ...payload(agentHome), selectedMaterials: [
      { relativePath: 'native-home/.credentials.json', contentBase64: Buffer.from('old-selected').toString('base64') },
    ] };
    await publishAgentLaunchMaterials(launch, agentHome);
    const resumeFile = join(launch.runtimeHome, 'native-home/projects/workspace/session.jsonl');
    await mkdir(join(launch.runtimeHome, 'native-home/projects/workspace'), { recursive: true, mode: 0o700 });
    await writeFile(resumeFile, 'provider-created-resume-state', { mode: 0o600 });
    await publishAgentLaunchMaterials({ ...launch, selectedMaterials: [
      { relativePath: 'native-home/.credentials.json', contentBase64: Buffer.from('rotated-selected').toString('base64') },
    ] }, agentHome);
    expect(await readFile(resumeFile, 'utf8')).toBe('provider-created-resume-state');
    expect(await readFile(join(launch.runtimeHome, 'native-home/.credentials.json'), 'utf8')).toBe('rotated-selected');
  });

  it('rejects destination escape and symlink ancestry without touching the outside directory', async () => {
    const agentHome = await home();
    const outside = await home();
    await symlink(outside, join(agentHome, 'runtime'));
    await expect(publishAgentLaunchMaterials(payload(agentHome), agentHome)).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    await mkdir(join(outside, 'untouched'));
    await expect(publishAgentLaunchMaterials({ ...payload(agentHome), runtimeHome: outside }, agentHome)).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    expect(await readdir(outside)).toEqual(['untouched']);
  });

  it('rejects selected file traversal before publishing any material', async () => {
    const agentHome = await home();
    const launch = { ...payload(agentHome), selectedMaterials: [{ relativePath: '../escape', contentBase64: 'c2VjcmV0' }] };
    await expect(publishAgentLaunchMaterials(launch, agentHome)).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    expect(await readdir(agentHome)).toEqual([]);
  });

  it('rejects symlinked selected-entry parents without following them or replacing retained state', async () => {
    const agentHome = await home();
    const outside = await home();
    const launch = payload(agentHome);
    await mkdir(launch.runtimeHome, { recursive: true, mode: 0o700 });
    await symlink(outside, join(launch.runtimeHome, '.provider'));
    await writeFile(join(outside, 'auth'), 'untouched');
    await expect(publishAgentLaunchMaterials(launch, agentHome)).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    expect(await readFile(join(outside, 'auth'), 'utf8')).toBe('untouched');
    expect((await readdir(launch.runtimeHome))).toEqual(['.provider']);
  });

  it.skipIf(process.platform !== 'linux')('hands binary input/EOF and output to a real child with backpressure', async () => {
    const agentHome = await home();
    const launch = { ...payload(agentHome), selectedMaterials: [
      ...payload(agentHome).selectedMaterials,
      { relativePath: 'native-home/muse/auth.json', contentBase64: Buffer.from('{"access_token":"dummy-access","api_key":"dummy-member-key"}').toString('base64') },
    ] };
    await publishAgentLaunchMaterials(launch, agentHome);
    const nativeSettings = join(launch.runtimeHome, 'native-home/muse/settings.json');
    await writeFile(nativeSettings, 'member-settings', { mode: 0o600 });
    const nativeState = join(launch.runtimeHome, 'native-home/projects/workspace/session.jsonl');
    await mkdir(join(launch.runtimeHome, 'native-home/projects/workspace'), { recursive: true, mode: 0o700 });
    await writeFile(nativeState, 'provider-created-resume-state', { mode: 0o600 });
    const bytes = Buffer.alloc(512 * 1024);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256;
    const output = new PassThrough({ highWaterMark: 32 });
    const error = new PassThrough();
    const chunks: Buffer[] = [];
    const consume = (async () => { for await (const chunk of output) chunks.push(Buffer.from(chunk)); })();
    const result = await executeAgentLaunchPayload(launch, {
      agentHome, input: Readable.from([bytes]), stdout: output, stderr: error,
    });
    output.end();
    await consume;
    expect(result).toEqual({ code: 0, signal: null });
    expect(Buffer.concat(chunks)).toEqual(bytes);
    await expectTransientMaterialRemoved(launch);
    await expect(stat(join(launch.runtimeHome, 'native-home/muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(nativeSettings, 'utf8')).toBe('member-settings');
    expect(await readFile(nativeState, 'utf8')).toBe('provider-created-resume-state');
  });

  it.skipIf(process.platform !== 'linux')('awaits material cleanup when child startup fails after publication', async () => {
    const agentHome = await home();
    const launch = { ...payload(agentHome), executable: join(agentHome, 'missing-executable') };
    await expect(executeAgentLaunchPayload(launch, {
      agentHome, input: Readable.from([]), stdout: new PassThrough(), stderr: new PassThrough(),
    })).rejects.toBeDefined();
    await expectTransientMaterialRemoved(launch);
    expect(await readdir(join(agentHome, 'runtime'))).toEqual(['lease-owned']);
  });

  it('drains selected publications before cleaning up after an OS publication failure', async () => {
    const agentHome = await home();
    const launch = payload(agentHome);
    const retainedState = join(launch.runtimeHome, 'native-home/projects/workspace/session.jsonl');
    await mkdir(join(launch.runtimeHome, 'native-home/projects/workspace'), { recursive: true, mode: 0o700 });
    await writeFile(retainedState, 'provider-created-resume-state', { mode: 0o600 });
    publicationFailure.previouslyPublished = join(launch.runtimeHome, '.provider/auth');
    publicationFailure.destination = join(launch.runtimeHome, 'files/token.bin');
    publicationFailure.pendingDestination = join(launch.runtimeHome, '.happier/session-mcp.json');
    publicationFailure.agentHome = agentHome;
    await expect(executeAgentLaunchPayload(launch, {
      agentHome, input: Readable.from([]), stdout: new PassThrough(), stderr: new PassThrough(),
    })).rejects.toMatchObject({ code: 'EIO' });
    expect(publicationFailure.observedBytes).toEqual(Buffer.from([0, 255, 10]));
    expect(publicationFailure.cleanupOverlappedRename).toBe(false);
    await expect(stat(publicationFailure.previouslyPublished)).rejects.toMatchObject({ code: 'ENOENT' });
    await expectTransientMaterialRemoved(launch);
    expect(await readFile(retainedState, 'utf8')).toBe('provider-created-resume-state');
  });

  it.skipIf(process.platform !== 'linux')('awaits material cleanup after cancelling a running child', async () => {
    const agentHome = await home();
    const launch = { ...payload(agentHome), executable: process.execPath,
      args: ['-e', 'process.stdout.write("ready");process.stdin.resume()'] };
    const controller = new AbortController();
    const output = new PassThrough();
    let started = false;
    output.once('data', () => { started = true; controller.abort(); });
    await executeAgentLaunchPayload(launch, { agentHome, input: new PassThrough(),
      stdout: output, stderr: new PassThrough(), signal: controller.signal }).catch(() => undefined);
    expect(started).toBe(true);
    await expectTransientMaterialRemoved(launch);
  });

  it.skipIf(process.platform !== 'linux')('keeps primary Agent config and Session context after a concurrent custom-tool frame settles', async () => {
    const agentHome = await home();
    const primary: AgentLaunchPayload = { ...payload(agentHome), executable: process.execPath,
      args: ['-e', 'process.stdout.write("ready");process.stdin.resume()'],
      selectedMaterials: [
        { relativePath: 'files/primary-config.json', contentBase64: Buffer.from('primary-config').toString('base64') },
        { relativePath: '.happier/session-mcp.json', contentBase64: Buffer.from('primary-context').toString('base64') },
      ] };
    const controller = new AbortController();
    const output = new PassThrough();
    const ready = new Promise<void>(resolve => output.once('data', () => resolve()));
    const pending = executeAgentLaunchPayload(primary, { agentHome, input: new PassThrough(),
      stdout: output, stderr: new PassThrough(), signal: controller.signal });
    const settled = pending.then(result => ({ result }), (error: unknown) => ({ error }));
    try {
      await Promise.race([ready, settled.then(() => { throw new Error('Primary Agent exited before ready'); })]);
      expect(await readFile(join(primary.runtimeHome, 'files/primary-config.json'), 'utf8')).toBe('primary-config');
      const custom: AgentLaunchPayload = { ...primary, executable: '/bin/cat', args: [],
        selectedMaterials: [{ relativePath: 'files/custom-config.json', contentBase64: Buffer.from('custom-config').toString('base64') }] };
      expect(await executeAgentLaunchPayload(custom, { agentHome, input: Readable.from([]),
        stdout: new PassThrough(), stderr: new PassThrough() })).toEqual({ code: 0, signal: null });
      await expect(stat(join(primary.runtimeHome, 'files/custom-config.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(primary.runtimeHome, 'files/primary-config.json'), 'utf8')).toBe('primary-config');
      expect(await readFile(join(primary.runtimeHome, '.happier/session-mcp.json'), 'utf8')).toBe('primary-context');
    } finally { controller.abort(); await settled; output.end(); }
  });

  it('does not gain cleanup authority over a refused destination', async () => {
    const agentHome = await home();
    const outside = await home();
    await mkdir(join(outside, 'untouched'));
    await expect(executeAgentLaunchPayload({ ...payload(agentHome), runtimeHome: outside }, {
      agentHome, input: Readable.from([]), stdout: new PassThrough(), stderr: new PassThrough(),
    })).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    expect(await readdir(outside)).toEqual(['untouched']);

    const launch = payload(agentHome);
    await mkdir(join(launch.runtimeHome, '.provider'), { recursive: true, mode: 0o700 });
    await writeFile(join(launch.runtimeHome, '.provider/auth'), 'preexisting-provider-state');
    await symlink(outside, join(launch.runtimeHome, 'files'));
    await expect(executeAgentLaunchPayload(launch, {
      agentHome, input: Readable.from([]), stdout: new PassThrough(), stderr: new PassThrough(),
    })).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
    expect(await readFile(join(launch.runtimeHome, '.provider/auth'), 'utf8')).toBe('preexisting-provider-state');
    expect(await readdir(outside)).toEqual(['untouched']);
  });

  it.skipIf(process.platform !== 'linux')('retires an ephemeral operation runtimeHome in-process when retireOperationRuntime is set', async () => {
    const agentHome = await home();
    const runtimeHome = join(agentHome, 'runtime/operations', 'single-shot');
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', chunk => chunks.push(Buffer.from(chunk)));
    const result = await executeAgentLaunchPayload({
      v: 1,
      executable: process.execPath,
      args: ['-e', 'process.stdout.write("ok")'],
      cwd: agentHome,
      runtimeHome,
      environment: {},
      selectedMaterials: [],
      retireOperationRuntime: true,
    }, { agentHome, input: Readable.from([]), stdout: output, stderr: new PassThrough() });
    expect(result).toEqual({ code: 0, signal: null });
    expect(Buffer.concat(chunks).toString()).toBe('ok');
    await expect(stat(runtimeHome)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(process.platform !== 'linux')('resolveAgentLaunchCwd skips deleted unrelated historical roots while still failing closed on missing target or EACCES', async () => {
    const agentHome = await home();
    const activeRoot = join(agentHome, 'active-workspace');
    const activeCwd = join(activeRoot, 'pkg');
    const deletedHistoricalRoot = join(agentHome, 'deleted-historical-workspace');
    const unreadableRoot = join(agentHome, 'unreadable-workspace');
    await mkdir(activeCwd, { recursive: true, mode: 0o755 });
    await mkdir(unreadableRoot, { recursive: true, mode: 0o755 });
    const nativeIdentity = { username: 'hpm-' + 'a'.repeat(24), agentUid: 2401, agentGid: 2401, home: agentHome };
    const signal = new AbortController().signal;

    // 1. Deleted unrelated historical root does not brick a valid launch.
    const resolved = await resolveAgentLaunchCwd({
      v: 1,
      action: 'resolve_cwd',
      nativeIdentity,
      cwd: activeCwd,
      workspaceRoots: [deletedHistoricalRoot, activeRoot],
    }, signal);
    expect(resolved).toEqual({
      status: 'resolved',
      cwd: await realpath(activeCwd),
      workspaceRoots: [null, await realpath(activeRoot)],
    });

    // 2. Non-ENOENT/ENOTDIR error (EACCES) on any root still fails closed.
    const eaccesResult = await resolveAgentLaunchCwd({
      v: 1,
      action: 'resolve_cwd',
      nativeIdentity,
      cwd: activeCwd,
      workspaceRoots: [unreadableRoot, activeRoot],
    }, signal, {
      realpath: (async (p: Parameters<typeof realpath>[0]) => {
        if (String(p) === unreadableRoot) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return realpath(p);
      }) as typeof realpath,
      stat,
      access: async () => undefined,
    });
    expect(eaccesResult).toEqual({ status: 'unavailable', reason: 'root_unavailable', rootIndex: 0 });

    // 3. Deleted roots protect nothing, also when no other root is left: the admission owner decides.
    const allMissing = await resolveAgentLaunchCwd({
      v: 1,
      action: 'resolve_cwd',
      nativeIdentity,
      cwd: activeCwd,
      workspaceRoots: [deletedHistoricalRoot],
    }, signal);
    expect(allMissing).toEqual({ status: 'resolved', cwd: await realpath(activeCwd), workspaceRoots: [null] });

    // 4. Lexical target root missing (symlink escape or vanished parent) fails closed.
    const lexicalMissing = await resolveAgentLaunchCwd({
      v: 1,
      action: 'resolve_cwd',
      nativeIdentity,
      cwd: join(deletedHistoricalRoot, 'child'),
      workspaceRoots: [deletedHistoricalRoot, activeRoot],
    }, signal, {
      realpath: (async (p: Parameters<typeof realpath>[0]) => {
        if (String(p) === join(deletedHistoricalRoot, 'child')) return realpath(activeCwd);
        return realpath(p);
      }) as typeof realpath,
      stat,
      access: async () => undefined,
    });
    expect(lexicalMissing).toEqual({ status: 'unavailable', reason: 'root_unavailable', rootIndex: 0 });
  });

  it.skipIf(process.platform !== 'linux')('kills surviving SIGTERM-ignoring descendants in terminal mode even when the direct child exits immediately on SIGTERM', async () => {
    const agentHome = await home();
    const pidFile = join(agentHome, 'grandchild.pid');
    const runtimeHome = join(agentHome, 'runtime/operations', 'tree-kill');
    const controller = new AbortController();
    let accepted = false;
    const childScript = `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      const grand = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 10000);'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(pidFile)}, String(grand.pid));
      process.on('SIGTERM', () => process.exit(0));
      setInterval(() => {}, 10000);
    `;
    const runPromise = executeAgentLaunchPayload({
      v: 1,
      executable: process.execPath,
      args: ['-e', childScript],
      cwd: agentHome,
      runtimeHome,
      environment: {},
      selectedMaterials: [],
    }, {
      agentHome,
      input: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: controller.signal,
      terminal: { accepted: () => { accepted = true; } },
    });

    let grandchildPid = 0;
    await vi.waitFor(async () => {
      const raw = await readFile(pidFile, 'utf8');
      grandchildPid = Number(raw.trim());
      expect(grandchildPid).toBeGreaterThan(0);
    }, { timeout: 5_000 });
    expect(accepted).toBe(true);

    try {
      controller.abort();
      await runPromise;
      // Surviving grandchild ignoring SIGTERM must have been SIGKILLed before termination settled.
      await vi.waitFor(() => expect(() => process.kill(grandchildPid, 0)).toThrow(), { timeout: 2_000 });
    } finally {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* already dead */ }
    }
  }, 15_000);

  it.skipIf(process.platform !== 'linux')('emits operationRuntimeRetired callback only after retireAgentLaunchOperationRuntime succeeds', async () => {
    const agentHome = await home();
    const runtimeHome = join(agentHome, 'runtime/operations', 'retired-callback');
    const retired = vi.fn();
    await executeAgentLaunchPayload({
      v: 1,
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: agentHome,
      runtimeHome,
      environment: {},
      selectedMaterials: [],
      retireOperationRuntime: true,
    }, {
      agentHome,
      input: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      terminal: { accepted: () => {}, operationRuntimeRetired: retired },
    });
    expect(retired).toHaveBeenCalledTimes(1);
    await expect(stat(runtimeHome)).rejects.toMatchObject({ code: 'ENOENT' });

    // When retireAgentLaunchOperationRuntime fails (non-operations runtimeHome), callback must NOT fire.
    const badRuntimeHome = join(agentHome, 'runtime', 'not-an-operation');
    const failedRetired = vi.fn();
    const stderr = new PassThrough();
    await expect(executeAgentLaunchPayload({
      v: 1,
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: agentHome,
      runtimeHome: badRuntimeHome,
      environment: {},
      selectedMaterials: [],
      retireOperationRuntime: true,
    }, {
      agentHome,
      input: new PassThrough(),
      stdout: new PassThrough(),
      stderr,
      terminal: { accepted: () => {}, operationRuntimeRetired: failedRetired },
    })).resolves.toEqual({ code: 0, signal: null });
    expect(stderr.read()?.toString()).toBe('agent_launch_cleanup_failed\n');
    expect(failedRetired).not.toHaveBeenCalled();
  });
});
