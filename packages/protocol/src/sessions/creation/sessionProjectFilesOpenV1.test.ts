import type { SessionDirectoryIntentV1 } from './sessionDirectoryIntentV1.js';
import { bindManagedRunStartV1, ManagedAcquireRunStartV1Schema } from '../../machines/managed/agentStartV1.js';
import { describe, expect, it } from 'vitest';
import { doesExternalActionConsumeRequesterAccountContentV1 } from '../../actions/actionSpecs.js';
import { SessionSpawnNewInputV2Schema } from './sessionSpawnNewInputV2.js';
import { captureManagedWorkflowProjectFilesSourceV1, needsEnrolledSessionProjectFilesOpenV1, projectManagedWorkflowGuestProjectV1, readSessionProjectFilesCopySourceOperandV1, readSessionStartCopySourceV1, sessionProjectFilesOpenChildrenV1 } from './sessionProjectFilesOpenV1.js';
import type { SessionProjectFilesV1 } from './sessionPlacementSelectionV1.js';

const source = { target: { serverId: 'home', machineId: 'original' }, directory: '/chosen/project' };
const input = SessionSpawnNewInputV2Schema.parse({
  executionTarget: { serverId: 'home', machineId: 'remote' },
  directory: { kind: 'path', path: source.directory },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'remote' }, projectFilesSource: source },
});

describe('Session Project files source admission', () => {
  it('projects only the explicitly selected cross-Machine copy, without the receiving folder', () => {
    const placement = { ...input.sessionPlacement, projectFiles: { kind: 'copy_once' } };
    const start = { ...input, sessionPlacement: placement };
    const scope = readSessionStartCopySourceV1(start, 'copy');
    expect(scope).toMatchObject({
      creationKey: 'action-request:copy',
      source: { rootPath: '/chosen/project', machineId: 'original', serverId: 'home' },
      target: input.executionTarget,
    });
    expect(readSessionStartCopySourceV1({ ...start, directory: { kind: 'path', path: '/different' } }, 'copy')).toEqual(scope);
    expect(readSessionStartCopySourceV1(start, 'other')?.source.workspaceId).not.toEqual(scope?.source.workspaceId);
    expect(readSessionStartCopySourceV1({ ...start, sessionPlacement: { ...placement, projectFiles: { kind: 'sync', mode: 'keep_synced' } } }, 'copy')).toBeNull();
    expect(readSessionStartCopySourceV1({ ...start, sessionPlacement: { ...placement, projectFilesSource: {
      ...source, target: input.executionTarget,
    } } }, 'copy')).toBeNull();
  });

  it('keeps the original SSH workspace and installation in the sealed source scope', () => {
    const workspace = { v: 2, kind: 'managed', workspaceId: 'workspace', managedId: 'ssh-guest', rootPath: '/guest/project',
      serverId: 'home', controller: { machineId: 'original', installationId: 'ssh-controller' } };
    expect(readSessionStartCopySourceV1({ ...input, sessionPlacement: { ...input.sessionPlacement,
      projectFiles: { kind: 'copy_once' }, projectFilesSource: { kind: 'managed', workspace },
    } }, 'copy')).toMatchObject({ source: workspace });
    expect(readSessionStartCopySourceV1({ ...input, sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'pool',
      projectFiles: { kind: 'copy_once' }, projectFilesSource: { kind: 'managed', workspace },
    } }, 'copy')).toBeNull();
  });

  it('reads the exact plain copy-once source operand with its inherited preset choice', () => {
    const placement = { kind: 'preset' as const, homeId: 'home', presetId: 'cloud', projectFilesSource: source };
    expect(readSessionProjectFilesCopySourceOperandV1({ placement, projectFiles: { kind: 'copy_once' } })).toEqual({
      input: { serverId: 'home', machineId: 'original', source: { kind: 'folder', path: '/chosen/project' },
        materialization: { kind: 'attach' } },
      projectFiles: { kind: 'copy_once' },
    });
    expect(readSessionProjectFilesCopySourceOperandV1({ placement, projectFiles: { kind: 'git_clone' } })).toBeNull();
    expect(readSessionProjectFilesCopySourceOperandV1({ placement: { ...placement, projectFilesSource: {
      kind: 'managed' as const, workspace: { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'workspace', managedId: 'managed',
        controller: { machineId: 'original', installationId: 'installation' }, rootPath: '/workspace' },
    } }, projectFiles: { kind: 'copy_once' } })).toBeNull();
  });

  it('preserves the authored placement in a kept Workflow press that only captures a source', () => {
    const run = ManagedAcquireRunStartV1Schema.parse({ projectFilesSource: source, workflowRun: {
      runId: '3f0c5b1e-6a0d-4c3e-9d53-1f0a3a7f2b11', source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'command',
          actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'pwd' } } }],
      } },
    } });
    const enrolled = { homeId: 'home', managedId: 'managed', machineId: 'remote', projectFiles: { kind: 'none' as const } };
    expect(bindManagedRunStartV1(run, enrolled).project.sessionPlacement).toEqual({
      kind: 'machine', target: { serverId: 'home', machineId: 'remote' }, projectFilesSource: source,
    });
    expect(bindManagedRunStartV1({ ...run, projectFiles: { kind: 'copy_once' } }, enrolled).project.sessionPlacement)
      .toMatchObject({ projectFiles: { kind: 'copy_once' }, projectFilesSource: source });
  });
  it('keeps No folder independent of a stale local source for Sessions and saved Workflows', () => {
    const placement = { kind: 'preset' as const, homeId: 'home', presetId: 'cloud',
      projectFiles: { kind: 'none' as const }, projectFilesSource: source };
    const project = { machineId: 'offline-laptop', directory: source.directory, sessionPlacement: placement };
    expect(captureManagedWorkflowProjectFilesSourceV1(project).sessionPlacement).toEqual({
      kind: 'preset', homeId: 'home', presetId: 'cloud', projectFiles: { kind: 'none' },
    });
    const spawn = { executionTarget: input.executionTarget, sessionPlacement: placement };
    expect(needsEnrolledSessionProjectFilesOpenV1(spawn)).toBe(false);
    expect(sessionProjectFilesOpenChildrenV1(spawn)).toEqual([]);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId: 'session.spawn_new', input: {
      ...input, sessionPlacement: { kind: 'machine', target: input.executionTarget,
        projectFiles: { kind: 'none' }, projectFilesSource: source },
    } })).toBe(false);
  });
  it('copies nothing for a cloud preset until a folder was chosen', () => {
    const project = { machineId: 'laptop', directory: '~', sessionPlacement: {
      kind: 'preset' as const, homeId: 'home', presetId: 'cloud' } };
    expect(captureManagedWorkflowProjectFilesSourceV1(project)).toEqual(project);
    const guest = projectManagedWorkflowGuestProjectV1(project, 'home', 'guest');
    expect(guest).toEqual({ machineId: 'guest', directory: '~', sessionPlacement: project.sessionPlacement });
    // A preset's own files setting needs a folder too. Without one there is nothing to open, whatever it says.
    for (const projectFiles of [undefined, { kind: 'copy_once' }, { kind: 'sync', mode: 'keep_synced' }, { kind: 'git_clone' }] satisfies
      (SessionProjectFilesV1 | undefined)[]) {
      expect(needsEnrolledSessionProjectFilesOpenV1({ placement: guest!.sessionPlacement, projectFiles,
        executionTarget: { serverId: 'home', machineId: 'guest' } })).toBe(false);
    }
  });
  it('takes the folder from a Workflow that names both a folder and how to bring it, but never the home folder', () => {
    const project = { machineId: 'laptop', directory: '/chosen/project', sessionPlacement: {
      kind: 'preset' as const, homeId: 'home', presetId: 'cloud', projectFiles: { kind: 'copy_once' as const } } };
    expect(captureManagedWorkflowProjectFilesSourceV1(project).sessionPlacement).toMatchObject({
      projectFilesSource: { target: { serverId: 'home', machineId: 'laptop' }, directory: '/chosen/project' } });
    expect(captureManagedWorkflowProjectFilesSourceV1({ ...project, directory: '~' }).sessionPlacement)
      .not.toHaveProperty('projectFilesSource');
  });
  it('carries an explicit repository checkout to a managed Workflow without a source Machine folder', () => {
    const projectFiles: SessionProjectFilesV1 = { kind: 'git_clone', branch: 'feature/cloud', source: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/project' }, protocol: 'https',
    } };
    const project = { machineId: 'offline-laptop', directory: '/old/local/folder', sessionPlacement: {
      kind: 'preset' as const, homeId: 'home', presetId: 'cloud', projectFiles,
    } };
    expect(captureManagedWorkflowProjectFilesSourceV1(project).sessionPlacement).toEqual(project.sessionPlacement);
    expect(projectManagedWorkflowGuestProjectV1(project, 'home', 'guest')).toEqual({
      machineId: 'guest', directory: '~', sessionPlacement: project.sessionPlacement,
    });
    expect(sessionProjectFilesOpenChildrenV1({ executionTarget: { serverId: 'home', machineId: 'guest' },
      sessionPlacement: project.sessionPlacement })).toEqual([
      { action: 'projects.open', role: 'session_project_files_target', scopeInput: { serverId: 'home', machineId: 'guest' } },
    ]);
  });
  it('admits a trusted clone default while keeping an authored choice authoritative', () => {
    const projectFiles: SessionProjectFilesV1 = { kind: 'git_clone', branch: 'main', source: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'https',
    } };
    expect(sessionProjectFilesOpenChildrenV1({ executionTarget: input.executionTarget, projectFiles })).toEqual([
      { action: 'projects.open', role: 'session_project_files_target', scopeInput: input.executionTarget },
    ]);
    expect(needsEnrolledSessionProjectFilesOpenV1({ executionTarget: input.executionTarget, projectFiles })).toBe(true);
    expect(needsEnrolledSessionProjectFilesOpenV1({ executionTarget: input.executionTarget, projectFiles,
      placement: { kind: 'machine', target: input.executionTarget, projectFiles: { kind: 'copy_once' } } })).toBe(false);
  });
  it('copies a folder on the same computer only into a new folder, and only where a copy was chosen', () => {
    const target = input.executionTarget;
    const start = (projectFiles: SessionProjectFilesV1 | undefined, directory: SessionDirectoryIntentV1) => needsEnrolledSessionProjectFilesOpenV1({
      executionTarget: target, directory, placement: { kind: 'machine', target, ...(projectFiles ? { projectFiles } : {}),
        projectFilesSource: { target, directory: '/repo' } } });
    expect(start({ kind: 'copy_once' }, { kind: 'managed' })).toBe(true);
    expect(start({ kind: 'copy_once' }, { kind: 'path', path: '/repo' })).toBe(false);
    expect(start(undefined, { kind: 'managed' })).toBe(false);
  });
  it('retains requester Account content custody for the nested Project checkout owners', () => {
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId: 'session.spawn_new', input })).toBe(true);
  });
  it('declares original-folder admission separately from destination materialization', () => {
    expect(sessionProjectFilesOpenChildrenV1(input)).toEqual([
      { action: 'projects.open', role: 'session_project_files_source', input: {
        serverId: 'home', machineId: 'original', source: { kind: 'folder', path: '/chosen/project' },
        materialization: { kind: 'attach' },
      } },
      { action: 'projects.open', role: 'session_project_files_source', input: {
        serverId: 'home', machineId: 'original', source: { kind: 'folder', path: '/chosen/project' },
        materialization: { kind: 'attach' }, cloneSource: true,
      } },
      { action: 'projects.open', role: 'session_project_files_target',
        scopeInput: { serverId: 'home', machineId: 'remote' } },
    ]);
  });

  it('opens the exact managed workspace when copying to its own controller', () => {
    const workspace = {
      v: 2, kind: 'managed', serverId: 'home', workspaceId: 'guest-ref', managedId: 'guest-id',
      controller: { machineId: 'remote', installationId: 'controller-installation' }, rootPath: '/guest/project',
    } as const;
    const spawn = SessionSpawnNewInputV2Schema.parse({
      ...input, directory: { kind: 'path', path: '/controller/copy' },
      sessionPlacement: {
        kind: 'machine', target: input.executionTarget,
        projectFilesSource: { kind: 'managed', workspace },
        projectFiles: { kind: 'copy_once' },
      },
    });
    expect(needsEnrolledSessionProjectFilesOpenV1({
      executionTarget: spawn.executionTarget, placement: spawn.sessionPlacement,
    })).toBe(true);
    expect(sessionProjectFilesOpenChildrenV1(spawn)).toEqual([
      { action: 'projects.open', role: 'session_project_files_source', input: {
        ...input.executionTarget,
        source: { kind: 'workspace', workspaceId: workspace.workspaceId, checkout: workspace },
        materialization: { kind: 'attach' },
      } },
      { action: 'projects.open', role: 'session_project_files_target', scopeInput: input.executionTarget },
    ]);
  });

  it('declares the Project Open roles for a sandbox copy on the source controller', () => {
    const sandboxSource = { ...input, sessionPlacement: { ...input.sessionPlacement!, projectFilesSource: {
      ...source, target: input.executionTarget,
    } } };
    expect(sessionProjectFilesOpenChildrenV1(sandboxSource)).toEqual([
      { action: 'projects.open', role: 'session_project_files_source', input: {
        serverId: 'home', machineId: 'remote', source: { kind: 'folder', path: '/chosen/project' },
        materialization: { kind: 'attach' },
      } },
      { action: 'projects.open', role: 'session_project_files_source', input: {
        serverId: 'home', machineId: 'remote', source: { kind: 'folder', path: '/chosen/project' },
        materialization: { kind: 'attach' }, cloneSource: true,
      } },
      { action: 'projects.open', role: 'session_project_files_target',
        scopeInput: { serverId: 'home', machineId: 'remote' } },
    ]);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId: 'session.spawn_new', input: sandboxSource })).toBe(true);
  });
});
