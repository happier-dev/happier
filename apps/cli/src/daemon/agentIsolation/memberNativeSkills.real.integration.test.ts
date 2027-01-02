import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { format, promisify } from 'node:util';
import { expect, it, vi } from 'vitest';

import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { FIRST_PARTY_SKILLS_V1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { prepareAdmittedSessionSkills } from '@/daemon/agentRuntime/prepareAdmittedSessionSkills';
import { scanNativeSkillRoots } from '@/prompts/skills/native/scanNativeSkillRoots';
import { publishRunnerSkillNotice } from '@/prompts/skills/runtime/publishRunnerSkillNotice';
import { logger } from '@/ui/logger';
import { withTempDir } from '@/testkit/fs/tempDir';
import { buildAgentIsolationMemberWorkspaceStep, deriveAgentIsolationMemberIdentity } from './provisioning';

const execute = promisify(execFile);

it.skipIf(process.platform !== 'linux' || process.env.HAPPIER_RUN_REAL_UID_INTEGRATION !== '1').each([true, false])(
  'delivers the member’s Skills in workspace, home, and workspace starts (project roots: %s)', async (projectRoots) => {
    await withTempDir('realuid-native-skills-', async directory => {
      await chmod(directory, 0o711);
      const requester = { accountId: 'other-person', installationId: randomUUID(), machineId: 'real-uid-machine', serverId: 'real-uid-profile' };
      const identity = deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'real-uid-home', requester });
      const home = join(directory, 'home');
      const workspace = join(directory, 'workspace');
      const ownerParent = join(directory, 'owner-parent');
      const ownerHome = join(ownerParent, 'owner');
      const ownerPath = join(ownerHome, '.native', 'happier', 'SKILL.md');
      const memberPath = join(home, '.native', 'deploy', 'SKILL.md');
      const projectPath = join(home, '.project-skills', 'workflows', 'SKILL.md');
      const daemonUid = process.getuid!();
      const daemonGroup = (await execute('/usr/bin/id', ['-gn'])).stdout.trim();
      const workspaceStep = buildAgentIsolationMemberWorkspaceStep(identity, daemonGroup);
      const sudo = (...args: string[]) => execute('/usr/bin/sudo', ['-n', '--', ...args]);
      const member = (...args: string[]) => execute('/usr/bin/sudo', ['-n', '-u', identity.username, '--', ...args]);
      const skill = (name: string) => `---\nname: ${name}\ndescription: A native fixture Skill\n---\n# ${name}\n`;
      await mkdir(join(ownerHome, '.native', 'happier'), { recursive: true, mode: 0o700 });
      await chmod(ownerParent, 0o755);
      await chmod(ownerHome, 0o711);
      const ownerText = 'Owner-only fixture instructions';
      await writeFile(ownerPath, skill('happier') + ownerText, { mode: 0o600 });
      await sudo('useradd', '--system', '--user-group', '--no-create-home', '--home-dir', home,
        '--shell', '/usr/sbin/nologin', '--comment', identity.ownershipMarker, identity.username);
      try {
        await sudo('install', '-d', '-m', '0700', '-o', identity.username, '-g', identity.primaryGroup, home);
        await sudo('install', '-d', '-m', workspaceStep.mode.toString(8), '-o', workspaceStep.owner, '-g', workspaceStep.group, workspace);
        await member('/bin/sh', '-eu', '-c', 'mkdir -p "$1/.native/deploy" "$1/.project-skills/workflows"; printf "%s" "$2" > "$3"; printf "%s" "$4" > "$5"; mkdir "$1/.git"',
          'native-skill-fixture', home, skill('deploy'), memberPath, skill('workflows'), projectPath);
        const memberUid = Number((await member('/usr/bin/id', '-u')).stdout.trim());
        expect(memberUid).not.toBe(daemonUid);
        await member('/usr/bin/test', '!', '-r', ownerPath);
        await expect(lstat(join(home, '.git'))).rejects.toMatchObject({ code: 'EACCES' });
        await expect(lstat(join(workspace, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });

        const chosen = FIRST_PARTY_SKILLS_V1.map(({ skillId, name, files }) => ({
          skillId, name, digest: computePromptBundleDigestV1({ v: 1, entries: [...files], createdAtMs: 0, updatedAtMs: 0 }),
        }));
        const prepare = async (cwd: string, scanHome?: null, lifecycle: 'start' | 'reapply' = 'start', runId?: string) =>
          await runAddedHostedSession({
            environment: { HOME: ownerHome, USERPROFILE: ownerHome, NODE_ENV: 'test' },
            workingDirectory: ownerHome, end() {},
          }, () => prepareAdmittedSessionSkills({
            sessionId: randomUUID(), lifecycle, runId, signal: new AbortController().signal,
            machineId: requester.machineId, directory: cwd, home: scanHome,
            agentId: 'member-acp', agentHasActionChannel: true, isCurrent: async () => true,
            contributes: { catalogEntriesById: { 'member-acp': { skills: {
              delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
              nativeRoots: { user: [['.native']], ...(projectRoots ? { project: [['.project-skills']] } : {}) },
            } } } },
            startSkills: { chosen, contents: new Map() },
          }));
        const owner = await prepare(workspace);
        expect(owner?.plan.items.find(item => item.name === 'happier')).toMatchObject({
          state: 'masked_by_native', reason: 'native_same_name', maskedBy: { path: ownerPath },
        });
        expect(owner?.indexItems.map(item => item.name).sort()).toEqual(chosen.map(item => item.name).filter(name => name !== 'happier').sort());

        if (projectRoots) {
          const shared = join(ownerHome, 'shared-project');
          const sharedSkill = join(shared, '.project-skills', 'workflows', 'SKILL.md');
          const homeSkill = join(ownerHome, '.project-skills', 'happier', 'SKILL.md');
          const aboveHomeSkill = join(ownerParent, '.project-skills', 'deploy', 'SKILL.md');
          for (const [file, name] of [[sharedSkill, 'workflows'], [homeSkill, 'happier'], [aboveHomeSkill, 'deploy']]) {
            await mkdir(dirname(file), { recursive: true, mode: 0o755 });
            await writeFile(file, skill(name), { mode: 0o644 });
            await member('/usr/bin/test', '-r', file);
          }
          const ownerAlias = join(directory, 'owner-alias');
          await symlink(ownerHome, ownerAlias);
          for (const cwd of [join(ownerAlias, 'shared-project'), '~/shared-project']) {
            const sharedFacts = await prepare(cwd, null);
            expect.soft(sharedFacts?.plan.items.find(item => item.name === 'workflows'), cwd).toMatchObject({
              state: 'masked_by_native', reason: 'native_same_name',
              maskedBy: { path: join(cwd.startsWith('~') ? shared : cwd, '.project-skills', 'workflows', 'SKILL.md') },
            });
            expect.soft(sharedFacts?.plan.items.find(item => item.name === 'happier'), cwd).toMatchObject({ state: 'delivered' });
            expect.soft(sharedFacts?.plan.items.find(item => item.name === 'deploy'), cwd).toMatchObject({ state: 'delivered' });
            expect.soft(sharedFacts?.plan.diagnostics, cwd).toEqual([]);
          }
          const fromHome = await prepare('~', null);
          expect(fromHome?.plan.items.every(item => item.state === 'delivered')).toBe(true);

          const extraProjects = await runAddedHostedSession({
            environment: { HOME: ownerHome, USERPROFILE: ownerHome, NODE_ENV: 'test' },
            workingDirectory: workspace, end() {},
          }, () => scanNativeSkillRoots({
            nativeRoots: { project: [['.project-skills']] }, directory: workspace, home: null,
            additionalProjectDirectories: [ownerAlias, ownerParent, '~/shared-project', shared],
          }));
          expect(extraProjects).toEqual({ status: 'ok', names: [
            { name: 'workflows', path: sharedSkill, root: dirname(dirname(sharedSkill)) },
          ] });
        }

        const locations = [workspace, home, workspace];
        const notices: unknown[] = [];
        const info = vi.spyOn(logger, 'infoFile');
        const warn = vi.spyOn(logger, 'warn');
        try {
          for (const cwd of locations) {
            const { stdout } = await member('/bin/sh', '-eu', '-c', 'cd "$1"; pwd -P; /usr/bin/id -u', 'member-cwd', cwd);
            expect(stdout.trim().split('\n')).toEqual([cwd, String(memberUid)]);
            const facts = await prepare(cwd, null);
            if (!facts) throw new Error('Expected selected Skills facts');
            expect(facts.plan.diagnostics).toEqual([]);
            expect(facts.plan.items).toHaveLength(chosen.length);
            expect(facts.plan.items).toEqual(expect.arrayContaining(chosen.map(({ name, skillId }) =>
              expect.objectContaining({ name, skillId, state: 'delivered', reason: 'session_added' }))));
            expect(facts.plan.items.every(item => !item.maskedBy)).toBe(true);
            expect(facts.indexItems.map(({ name }) => name).sort()).toEqual(chosen.map(({ name }) => name).sort());
            await publishRunnerSkillNotice({
              enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true } as never; },
            }, facts);
            const renderedFacts = JSON.stringify(facts);
            expect(renderedFacts).not.toContain(ownerHome);
            expect(renderedFacts).not.toContain(ownerText);
          }
          expect(notices).toEqual([]);
          const emittedLogs = [...info.mock.calls, ...warn.mock.calls].map(call => format(...call)).join('\n');
          expect(emittedLogs).not.toContain(ownerHome);
          expect(emittedLogs).not.toContain(ownerText);
          expect(emittedLogs).not.toContain('native_scan_failed');
        } finally {
          info.mockRestore();
          warn.mockRestore();
        }

        for (const facts of [await prepare(home, null, 'reapply'), await prepare(home, null, 'start', randomUUID())]) {
          expect(facts?.indexItems.map(item => item.name).sort()).toEqual(chosen.map(item => item.name).sort());
          expect(facts?.plan.diagnostics).toEqual([]);
        }

        if (projectRoots) {
          const readable = join(workspace, '.project-skills', 'workflows');
          await mkdir(readable, { recursive: true });
          await writeFile(join(readable, 'SKILL.md'), skill('workflows'));
          const withProject = await prepare(workspace, null);
          expect(withProject?.plan.items.find(item => item.name === 'workflows')).toMatchObject({
            state: 'masked_by_native', reason: 'native_same_name', maskedBy: { path: join(readable, 'SKILL.md') },
          });

          const malformed = join(workspace, '.project-skills', 'malformed', 'SKILL.md');
          await mkdir(malformed, { recursive: true });
          const withError = await prepare(workspace, null);
          expect(withError?.plan.diagnostics).toContainEqual({ kind: 'native_scan_failed', root: join(workspace, '.project-skills') });
        }
      } finally {
        try { await sudo('chown', '-R', String(daemonUid), home, workspace); }
        finally { await sudo('userdel', identity.username); }
      }
    }, '/tmp');
  },
);
