import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { applyPersistedManagedToolsRoot } from '@happier-dev/cli-common/firstPartyRuntime';
import { applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { buildAgentIsolationProvisioningSteps } from './provisioning';

it.skipIf(process.platform !== 'linux')('converts personal setup at restart and retires member traversal of the private home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-personal-code-'));
  const custodianHome = join(root, 'custodian');
  const home = join(custodianHome, '.happier');
  vi.stubEnv('HOME', custodianHome);
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', '');
  vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', '');
  await chmod(root, 0o711);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(custodianHome, 0o700);
  const pluginId = 'acme.personal-code';
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: home, plugins: [{
    manifest: createPluginManifestV2Fixture({ id: pluginId }),
    files: { 'daemon.mjs': 'export function activate() {}',
      'scm.mjs': 'export const checkout = () => "member-checkout";' },
  }] });
  try {
    const originalPaths = resolvePluginStorePaths({ happyHomeDir: home });
    const original = fixture.committed.generations.get(pluginId)!;
    const commit = await readFile(originalPaths.registryCurrentFilePath, 'utf8');
    const privateState = join(originalPaths.settingsDir, 'custodian-private');
    await writeFile(privateState, 'private settings', { mode: 0o600 });
    await writeFile(join(custodianHome, '.npmrc'), 'private config', { mode: 0o644 });
    // Reconcile the old traverse-only grants too: otherwise a world-readable
    // file like .npmrc remains reachable even though the directory cannot list.
    const inheritedTraversal = new Set([custodianHome, home]);
    const steps = buildAgentIsolationProvisioningSteps({ daemonUsername: 'alice', daemonPrimaryGroup: 'alice',
      requesterIdentity: { kind: 'isolated', separationRequired: true, homeServerIdentityId: 'home-server',
        requester: { serverId: 'server', machineId: 'machine', installationId: 'install', accountId: 'member' } },
      binaryPath: '/opt/happier/cli/current/happier', legacyPluginCodeRoot: originalPaths.generationsDir });
    const memberAccount = steps.find(step => step.kind === 'user');
    if (memberAccount?.kind !== 'user') throw new Error('Missing member account');
    expect(steps.filter(step => step.kind === 'pathTraversal' && step.path.startsWith(custodianHome)
      && step.state !== 'absent')).toEqual([]);
    const tools = steps.find(step => step.id === 'tools-root');
    expect(tools?.kind === 'directory' && tools.path.startsWith('/var/lib/happier/')).toBe(true);
    // Keep file and directory effects real. Supply POSIX account and ACL
    // command responses at the boundary, with no installed tools or sudo.
    const machineRoot = join(root, 'machine');
    const project = (value: string) => value.replaceAll('/var/lib/happier', machineRoot);
    const layoutSteps = steps.filter(step => step.id === 'machine-state-root' || step.id.startsWith('tools-')
      || step.kind === 'pathTraversal' && step.path.startsWith(root + '/')).map(step => {
      if (step.kind === 'directory') return { ...step, path: project(step.path) };
      if (step.kind === 'file' && step.content?.kind === 'literal') return {
        ...step, content: { ...step.content, value: project(step.content.value) },
      };
      return step;
    });
    const backend = createMachineSetupNativeBackend({ run: async command => {
      if (command.executable === 'getfacl') {
        const path = command.args.at(-1)!;
        const memberGrant = inheritedTraversal.has(path) ? 'user:65534:--x\nmask::--x\n' : '';
        return { code: 0, stdout: `user::rwx\n${memberGrant}group::---\nother::---\n`, stderr: '' };
      }
      if (command.executable === 'setfacl' && command.args[0] === '--version') return { code: 0, stdout: '', stderr: '' };
      if (command.executable === 'setfacl') {
        const path = command.args.at(-1)!;
        expect(command.args).toEqual(['-n', '-x', 'u:65534', '--', path]);
        expect(inheritedTraversal.delete(path)).toBe(true);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (command.executable !== 'getent') throw new Error(`Unexpected native command ${command.executable}`);
      if (command.args.includes('passwd') && command.args.at(-1) === memberAccount.username) {
        return { code: 0, stderr: '', stdout: `${memberAccount.username}:x:65534:65534::${memberAccount.home}:/usr/sbin/nologin\n` };
      }
      return { code: 0, stderr: '', stdout: command.args.includes('passwd')
        ? `${command.args.at(-1)}:x:${process.getuid!()}:${process.getgid!()}::${custodianHome}:/bin/sh\n`
        : `${command.args.at(-1)}:x:${process.getgid!()}:\n` };
    } });
    const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: 'personal', desiredRevision: 1 }, steps: layoutSteps, backend });
    const applied = await applyMachineSetupEffectPlan({ plan, backend });
    expect(applied).toMatchObject({ status: 'applied' });
    expect([...inheritedTraversal]).toEqual([]);
    expect((await lstat(custodianHome)).mode & 0o777).toBe(0o700);
    expect((await lstat(home)).mode & 0o777).toBe(0o700);
    expect((await lstat(join(home, 'install-layout.json'))).mode & 0o777).toBe(0o600);
    const restarted: NodeJS.ProcessEnv = { HOME: custodianHome, HAPPIER_HOME_DIR: home };
    applyPersistedManagedToolsRoot({ env: restarted, happyHomeDir: home, platform: 'linux' });
    vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', restarted.HAPPIER_MANAGED_TOOLS_ROOT!);
    const store = createPluginRegistryStateStore({ happyHomeDir: home });
    await store.initialize();
    const generation = (await readCurrentCommittedPluginGenerations(store.paths))?.generations.get(pluginId);
    expect(generation?.immutableGenerationId).toBe(original.immutableGenerationId);
    expect(generation?.rootPath.startsWith(machineRoot + '/')).toBe(true);
    expect(await readFile(store.paths.registryCurrentFilePath, 'utf8')).toBe(commit);
    expect(await readFile(privateState, 'utf8')).toBe('private settings');
    const entry = join(generation!.rootPath, 'scm.mjs');
    expect((await lstat(entry)).mode & 0o004).toBe(0o004);
    const { checkout } = await import(/* @vite-ignore */ pathToFileURL(entry).href);
    expect(checkout()).toBe('member-checkout');
  } finally {
    await fixture.dispose();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
