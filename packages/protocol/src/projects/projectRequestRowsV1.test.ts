import { describe, expect, it } from 'vitest';

import type { WorkspaceRefV1 } from '../workspaces/workspaceRefV1.js';
import type { ProjectAccountSnapshotV1 } from './projectAccountSnapshotV1.js';
import type { ProjectAccountWorkspaceRefV1 } from './projectAccountRowsV1.js';
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1, type ProjectTrustRevocationListRowV1 } from '../workspaces/projectSetup/projectTrustRowV1.js';
import { addProjectExecutionSettingsV1, addProjectSetupConsentsV1, addWorkflowFileConsentV1, createSentWorkspaceExecutionConfigClientV1, openProjectRequestSetupsV1, prepareStartProjectV1, readReviewedWorkflowFilesV1, readProjectRequestRowsScopeV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from './projectRequestRowsV1.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createDefaultWorkspaceExecutionSettingsV1 } from '../workspaces/projectWorkerPreferencesV1.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { ProjectRequestRowsV1Schema } from './projectAccountRowsV1.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, type ProjectSetupArtifactV1 } from './projectSetupV1.js';

const folder = (id: string, machineId: string, rootPath: string, extra: Partial<WorkspaceRefV1> = {}) => ({
  id, serverId: 'home', machineId, rootPath, projectKey: id, createdAtMs: 1, ...extra }) as WorkspaceRefV1;
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' };

async function save(refs: readonly WorkspaceRefV1[], accountRows: readonly WorkspaceRefV1[], approved = false, actionId = 'projects.open') {
  let snapshot: ProjectAccountSnapshotV1 = { workspaceRefs: refs, relationships: [] };
  const listed: string[] = [];
  const [first] = accountRows;
  const opened = { kind: 'opened', directory: '/work', setup: 'notRequired', accountRows,
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: first!.id, rootPath: '/work' } };
  const result = await saveProjectRequestRowsV1({ ok: true,
    result: approved ? { status: 'executed', execution: { ok: true, result: opened } } : opened }, { actionId, machineId: 'machine',
    write: async change => { snapshot = change(snapshot); }, list: async project => { listed.push(project.projectKey); } });
  return { refs: snapshot.workspaceRefs as readonly ProjectAccountWorkspaceRefV1[], listed, result };
}

describe('an encrypted guest\'s folders on another person\'s computer', () => {
  it.each(['open', 'recovery-read', 'recovery-discard'])('sends only the encrypted guest checkout that Office %s uses', localId => {
    const source = { kind: 'workspaceFile', machineId: 'machine', workspaceId: 'a', path: 'report.docx' };
    const request = { action: { pluginId: 'happier.office-editor', localId }, input: { source } };
    expect(readProjectRequestRowsScopeV1('action.invoke', request, 'other')).toBeUndefined();
    const scope = readProjectRequestRowsScopeV1('action.invoke', request, 'machine');
    expect(scope).toEqual({ kind: 'checkouts', workspaceIds: ['a'] });
    if (scope?.kind !== 'checkouts') throw new Error('Office needs exactly the named checkout');
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b')], organizations: [] },
      'machine', scope.workspaceIds)).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')] });
  });

  it.each([
    ['office/inspect', false], ['office/inspect', true], ['office/edit', true], ['office/settle', false],
  ] as const)('sends just the named checkout for %s (address: %s)', (localId, addressed) => {
    const source = { kind: 'workspaceFile', machineId: 'machine', workspaceId: 'a', path: 'report.docx' };
    const request = { action: { pluginId: 'happier.document-previews', localId },
      input: addressed ? { address: { source } } : { source } };
    expect(readProjectRequestRowsScopeV1('action.invoke', request, 'other')).toBeUndefined();
    const scope = readProjectRequestRowsScopeV1('action.invoke', request, 'machine');
    expect(scope).toEqual({ kind: 'checkouts', workspaceIds: ['a'] });
    if (scope?.kind !== 'checkouts') throw new Error('Office preview needs its named checkout');
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b')], organizations: [] },
      'machine', scope.workspaceIds)).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')] });
  });

  it('sends only that computer\'s folders and their saved setup, without names, pins or instructions', () => {
    const key = (projectKey: string) => ({ kind: 'project-organization' as const, serverId: 'home', projectKey });
    const environmentBindings = { v: 1 as const, bindings: { TOKEN: 'secret-ref' } } as never;
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a', { label: 'Secret name', lastOpenedAtMs: 9 }), folder('b', 'other', '/b')],
      organizations: [{ key: key('a'), value: { label: 'Secret name', pinned: true, environmentBindings } }, { key: key('b'), value: { environmentBindings } }] },
    'machine')).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')], setups: [{ key: key('a'), value: { environmentBindings } }] });
    expect(selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a')],
      organizations: [{ key: key('a'), value: { pinned: true } }] }, 'machine')).toEqual({ workspaceRefs: [folder('a', 'machine', '/a')] });
  });

  it('brings the setup the person saved for a Project, opened, and says nothing about one that can\'t be read', async () => {
    const key = (projectKey: string) => ({ kind: 'project-organization' as const, serverId: 'home', projectKey });
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const setupOverrides = { version: 1 as const, environmentVariables: [{ name: 'TOKEN', kind: 'secret' as const, required: true }] };
    const stored: Record<string, ProjectSetupArtifactV1> = { mine: { artifactId: 'mine', header: { kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }, revision,
      body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, setupOverrides }) } };
    const rows = selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b')],
      organizations: [{ key: key('a'), value: { setupContent: { artifactId: 'mine', ...revision } } },
        { key: key('b'), value: { setupContent: { artifactId: 'gone', ...revision } } }] }, 'machine');
    const read: string[] = [];
    const readArtifact = async (artifactId: string) => { read.push(artifactId); return stored[artifactId] ?? null; };
    const opened = await openProjectRequestSetupsV1('machines.terminal.open', rows, readArtifact);
    expect(ProjectRequestRowsV1Schema.parse(opened).setups).toEqual([
      { key: key('a'), value: { setupContent: { artifactId: 'mine', ...revision }, openedSetup: { setupOverrides } } },
      { key: key('b'), value: { setupContent: { artifactId: 'gone', ...revision } } }]);
    // A list of terminals starts nothing, so it needs no setup.
    read.length = 0;
    expect(await openProjectRequestSetupsV1('machines.terminal.list', rows, readArtifact)).toEqual(rows);
    expect(read).toEqual([]);
  });

  it("gives a Session its folder's own Project, with the secrets it names by variable and never by reference", async () => {
    const key = (projectKey: string) => ({ kind: 'project-organization' as const, serverId: 'home', projectKey });
    const [own, theirs, gone, elsewhere] = ['own', 'theirs', 'gone', 'elsewhere'].map(formatSharedSavedSecretRefV1) as [string, string, string, string];
    const bind = (bindings: Record<string, string>) => ({ environmentBindings: { v: 1 as const,
      bindings: Object.fromEntries(Object.entries(bindings).map(([name, ref]) => [name, { ref }])) } });
    const rows = selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b'), folder('c', 'machine', '/c')],
      organizations: [{ key: key('a'), value: bind({ TOKEN: own, TEAM: theirs, OLD: gone, PRIVATE: 'personal-secret' }) },
        { key: key('b'), value: bind({ OTHER: elsewhere }) }] }, 'machine');
    const asked: string[][] = [];
    const prepare = (directory: string) => prepareStartProjectV1({ rows, directory, machineId: 'machine', readArtifact: async () => null,
      readSavedSecrets: async refs => { asked.push([...refs]); return new Map([[own, { value: 'own-value', sendable: true }], [theirs, { value: 'their-value', sendable: false }]]); } });
    const prepared = await prepare('/a');
    expect(prepared).toEqual({ project: { rows: { workspaceRefs: [folder('a', 'machine', '/a')], setups: [{ key: key('a'), value: {} }] }, secrets: { TOKEN: 'own-value' } },
      missingSecrets: [{ name: 'TEAM', reason: 'belongs_to_somebody_else' }, { name: 'OLD', reason: 'unavailable' }, { name: 'PRIVATE', reason: 'not_shareable' }] });
    expect(asked).toEqual([[own, theirs, gone]]);
    expect(JSON.stringify(prepared)).not.toMatch(new RegExp([own, theirs, gone, elsewhere, 'personal-secret', 'their-value'].join('|')));
    expect(await prepare('/c')).toEqual({ project: { rows: { workspaceRefs: [folder('c', 'machine', '/c')] } }, missingSecrets: [] });
    expect(await prepare('/a/inside')).toEqual({ project: { rows: { workspaceRefs: [] } }, missingSecrets: [] });
  });

  it.each([false, true])('saves and lists the opened folder in the Project its repository already has (approved: %s)', async approved => {
    const elsewhere = folder('b', 'other', '/b', { repositoryIdentity: repository } as Partial<WorkspaceRefV1>);
    const saved = await save([elsewhere], [folder('a', 'machine', '/work', { repositoryIdentity: repository } as Partial<WorkspaceRefV1>)], approved);
    expect(saved.refs).toEqual([elsewhere, expect.objectContaining({ id: 'a', projectKey: 'b' })]);
    expect(saved.listed).toEqual(['b']);
    expect(saved.result.ok).toBe(true);
  });

  it('says which setup steps the person agreed to, also for a Project without saved setup', async () => {
    const key = (projectKey: string) => ({ kind: 'project-organization' as const, serverId: 'home', projectKey });
    const environmentBindings = { v: 1 as const, bindings: { TOKEN: { ref: 'secret-ref' } } };
    const rows = selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b'), folder('c', 'machine', '/c')],
      organizations: [{ key: key('a'), value: { environmentBindings } }] }, 'machine');
    let reads = 0;
    // The device may know this Home by another name than the rows do.
    const readConsents = async (): Promise<ProjectTrustRevocationListRowV1[]> => {
      reads += 1;
      const serverId = 'home-by-another-name';
      return [...['a', 'b', 'elsewhere'].map(projectId => {
        const project = { serverId, projectId };
        return { project, revision: 1, value: { project, reviewedEffectDigest: `steps-of-${projectId}`, approvedAtMs: 1 } };
      }), { project: { serverId, projectId: 'c' }, revision: 1, purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1 }];
    };
    const added = await addProjectSetupConsentsV1('localServices.launcher.start', rows, readConsents);
    expect(ProjectRequestRowsV1Schema.parse(added).setups).toEqual([
      { key: key('a'), value: { environmentBindings, trustedSetup: 'steps-of-a' } },
      { key: key('b'), value: { trustedSetup: 'steps-of-b' } }]);
    expect(await addProjectSetupConsentsV1('machines.terminal.list', rows, readConsents)).toEqual(rows);
    expect(reads).toBe(1);
    // Unread, that computer asks as if there were none.
    expect(await addProjectSetupConsentsV1('projects.open', rows, async () => { throw new Error('offline'); })).toEqual(rows);
    const started = await prepareStartProjectV1({ rows: added, directory: '/b', machineId: 'machine', readArtifact: async () => null,
      readSavedSecrets: async () => new Map() });
    expect(started.project.rows).toEqual({ workspaceRefs: [folder('b', 'machine', '/b')], setups: [{ key: key('b'), value: { trustedSetup: 'steps-of-b' } }] });
  });

  it('brings where the person runs the services of the folder, and what that computer reads from it', async () => {
    const rows = { workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b', { projectKey: 'a' }), folder('c', 'machine', '/c')] };
    const placement = { runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const };
    const saved = { ...createDefaultWorkspaceExecutionSettingsV1(), services: { web: placement } };
    const read: string[] = [];
    const readSettings = async ({ workspace }: { workspace: { refId: string } }) => { read.push(workspace.refId);
      return { status: 'ready' as const, settings: workspace.refId === 'a' ? saved : null }; };
    const all = ProjectRequestRowsV1Schema.parse(await addProjectExecutionSettingsV1({ actionId: 'localServices.launcher.start', input: {} }, rows, readSettings));
    expect(all.setups?.map(({ value }) => value)).toEqual([{ executionSettings: { a: saved, b: null } }, { executionSettings: { c: null } }]);
    // The request names its folder, so only that one is read.
    read.length = 0;
    const one = await addProjectExecutionSettingsV1({ actionId: 'projects.script.run', input: {}, workspaceRefId: 'b' }, rows, readSettings);
    expect(read).toEqual(['b']);
    // A script that a terminal opens with is the same work; a plain shell isn't.
    const terminal = (launch?: object) => addProjectExecutionSettingsV1({ actionId: 'machines.terminal.open', input: { launch }, workspaceRefId: 'a' }, rows, readSettings);
    expect((await terminal({ kind: 'package_script', runTargetId: 'dev' })).setups?.map(({ value }) => value)).toEqual([{ executionSettings: { a: saved } }]);
    expect(await terminal()).toEqual(rows);
    // Nothing else reads them.
    expect(await addProjectExecutionSettingsV1({ actionId: 'projects.prepare', input: {} }, rows, readSettings)).toEqual(rows);
    // The request says nothing about a folder that can't be read, and another one still works.
    const partly = await addProjectExecutionSettingsV1({ actionId: 'localServices.launcher.start', input: {} }, rows,
      async input => input.workspace.refId === 'c' ? { status: 'locked' } : await readSettings(input));
    expect(partly.setups?.map(({ value }) => value)).toEqual([{ executionSettings: { a: saved, b: null } }]);

    const service = (sent: typeof all, refId: string) => createSentWorkspaceExecutionConfigClientV1(sent, () => true)
      .getService({ workspace: { serverId: 'its-own-name-for-the-home', refId }, serviceName: 'web' });
    expect(await service(all, 'a')).toMatchObject({ status: 'ready', provenance: 'saved', placement });
    expect(await service(all, 'c')).toMatchObject({ status: 'ready', provenance: 'default' });
    // It isn't taken for "nothing saved": that computer refuses instead of choosing by itself.
    expect(await service(partly, 'c')).toEqual({ status: 'unavailable' });
    expect(await service(one, 'a')).toEqual({ status: 'unavailable' });
  });

  it('reads the digest of the text the person saw, and nothing from a review they couldn\'t see', () => {
    const path = '.happier/workflows/release.yaml';
    const seen = { workflow: `repo:${path}`, path, digest: 'b'.repeat(64), consent: 'review_required', yaml: '\uFEFFkind: happier.workflow # é\n',
      document: { kind: 'happier.workflow', version: 1, definition: { version: 1, blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check' } }] } } };
    const refused = (file: object) => ({ ok: false as const, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
      details: { review: { preview: { hostReviewedContent: { repositoryWorkflowReview: { files: [file] } } } } } });
    expect(readReviewedWorkflowFilesV1(refused(seen))).toEqual({ [path]: computeSha256HexDigest(seen.yaml) });
    const { yaml: _text, ...unseen } = seen;
    expect(readReviewedWorkflowFilesV1(refused(unseen))).toBeNull();
  });

  it('says that the person agreed to the one Workflow file the request names, and names no other', async () => {
    const rows = selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a'), folder('b', 'machine', '/b')], organizations: [] }, 'machine');
    const [path, other] = ['.happier/workflows/release.yaml', '.happier/workflows/other.yaml'] as const;
    const read = async ({ projectId }: Readonly<{ projectId: string }>) => ({ ...(projectId === 'a' ? { [path]: 'a'.repeat(64) } : {}), [other]: 'b'.repeat(64) });
    const start = { actionId: 'workflow.run.start', input: { source: { kind: 'repo', workflow: `repo:${path}` } }, workspaceRefId: 'a' };
    const setups = [{ key: { kind: 'project-organization', serverId: 'home', projectKey: 'a' }, value: { trustedWorkflows: { [path]: 'a'.repeat(64) } } }];
    expect(ProjectRequestRowsV1Schema.parse(await addWorkflowFileConsentV1(start, rows, read))).toEqual({ ...rows, setups });
    expect(await addWorkflowFileConsentV1({ ...start, actionId: 'workflow.definition.get', input: { workflow: `repo:${path}` } }, rows, read)).toEqual({ ...rows, setups });
    // What they have just agreed to for this start goes instead, a file started by the first one included.
    const agreedWorkflowFiles = { [path]: 'c'.repeat(64), '.happier/workflows/child.yaml': 'd'.repeat(64) };
    expect((await addWorkflowFileConsentV1({ ...start, agreedWorkflowFiles }, rows, read)).setups?.[0]?.value).toEqual({ trustedWorkflows: agreedWorkflowFiles });
    // Nothing saved, nothing named, or nothing readable: that computer asks.
    expect(await addWorkflowFileConsentV1({ ...start, workspaceRefId: 'b' }, rows, read)).toBe(rows);
    expect(await addWorkflowFileConsentV1({ ...start, actionId: 'workflow.definition.list', input: {} }, rows, read)).toBe(rows);
    expect(await addWorkflowFileConsentV1(start, rows, async () => { throw new Error('offline'); })).toBe(rows);
  });

  it.each(['projects.prepare', 'projects.script.run', 'projects.compute.exec', 'workflow.run.start', 'deployments.deploy',
    'deployments.promote'])('goes along with %s', actionId => {
    expect(readProjectRequestRowsScopeV1(actionId, {}, 'machine')).toEqual({ kind: 'projects' });
  });

  it('goes along with a press on Databases, which lists that Project\'s own, and with no other plugin\'s Action', async () => {
    const invoke = (pluginId: string, localId: string) => ({ action: { pluginId, localId }, input: {} });
    expect(readProjectRequestRowsScopeV1('action.invoke', invoke('happier.database', 'targets/list'), 'machine')).toEqual({ kind: 'projects' });
    // The rest of the Workbench works in the person's own folders there too.
    expect(readProjectRequestRowsScopeV1('action.invoke', invoke('happier.database', 'statement/run'), 'machine')).toEqual({ kind: 'projects' });
    expect(readProjectRequestRowsScopeV1('action.invoke', invoke('example.notes', 'targets/list'), 'machine')).toBeUndefined();
    expect(readProjectRequestRowsScopeV1('action.invoke', { action: 'happier.database/actions/targets/list' }, 'machine')).toBeUndefined();
    // Reading a list starts nothing, so it says nothing about the steps the person agreed to.
    const rows = selectProjectRequestRowsV1({ workspaceRefs: [folder('a', 'machine', '/a')], organizations: [] }, 'machine');
    expect(await addProjectSetupConsentsV1('action.invoke', rows, async () => { throw new Error('read'); })).toBe(rows);
    // Its answer saves nothing on the person's device and reaches them unchanged.
    const answer = { ok: true as const, result: { accountRows: [folder('a', 'machine', '/a')], targets: [] } };
    expect(await saveProjectRequestRowsV1(answer, { actionId: 'action.invoke', machineId: 'machine',
      write: async () => { throw new Error('write'); }, list: async () => { throw new Error('list'); } })).toBe(answer);
  });

  it('keeps the name of a folder the person already has, and ignores rows about other computers', async () => {
    const own = folder('a', 'machine', '/work', { label: 'My app' });
    const other = folder('b', 'other', '/b');
    const saved = await save([own, other], [folder('a', 'machine', '/work'), folder('b', 'other', '/changed'), folder('c', 'other', '/c')]);
    expect(saved.refs).toEqual([own, other]);
  });

  it.each(['daemon.filesystem.readFile', 'machines.terminal.open', 'approval.request.decide'])('saves nothing when %s answers in the shape of an opened Project', async actionId => {
    const saved = await save([], [folder('a', 'machine', '/work')], false, actionId);
    expect(saved).toMatchObject({ refs: [], listed: [], result: { ok: true } });
  });

  it('says that the folder is ready but not saved when the Account can\'t be written', async () => {
    const opened = { kind: 'opened', directory: '/work', setup: 'notRequired', accountRows: [folder('a', 'machine', '/work')],
      workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'a', rootPath: '/work' } };
    expect(await saveProjectRequestRowsV1({ ok: true, result: opened }, { actionId: 'projects.open', machineId: 'machine',
      write: async () => { throw new Error('offline'); }, list: async () => {} }))
      .toMatchObject({ ok: false, errorCode: 'project_account_rows_unavailable', effectAttempted: true });
  });
});
