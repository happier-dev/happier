import { describe, expect, it } from 'vitest';
import { doesExternalActionConsumeRequesterAccountContentV1 } from '../../actions/actionSpecs.js';
import { SessionSpawnNewInputV2Schema } from './sessionSpawnNewInputV2.js';
import { captureManagedWorkflowProjectFilesSourceV1, needsEnrolledSessionProjectFilesOpenV1, projectManagedWorkflowGuestProjectV1, sessionProjectFilesOpenChildrenV1 } from './sessionProjectFilesOpenV1.js';
import type { SessionProjectFilesV1 } from './sessionPlacementSelectionV1.js';

const source = { target: { serverId: 'home', machineId: 'original' }, directory: '/chosen/project' };
const input = SessionSpawnNewInputV2Schema.parse({
  executionTarget: { serverId: 'home', machineId: 'remote' },
  directory: { kind: 'path', path: source.directory },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'remote' }, projectFilesSource: source },
});

describe('Session Project files source admission', () => {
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
