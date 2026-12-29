import { beforeEach, describe, expect, it } from 'vitest';
import { readProjectManifestDocument } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
// Keep the pure draft owner independent of the testkit barrel's rendered surface graph.
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import {
  createProjectManifestEditorModel,
  type ProjectManifestEditorActions,
} from './projectManifestEditorModel';

const workspace = {
  serverId: 'home',
  workspaceId: 'workspace',
  machineId: 'machine',
  rootPath: '/project',
};
const originalHash = 'a'.repeat(64);
const outsideHash = 'b'.repeat(64);
const savedHash = 'c'.repeat(64);
const initialBytes =
  '{\n  "version": 1,\n  "future": {"keep": [1, 2]},\n  "scripts": {\n    "build": {"source": {"kind":"command", "command":"old", "futureSource":true}, "futureEntry":{"ok":true}},\n    "test": {"source":{"kind":"native", "tool":"package_script", "file":"package.json", "target":"test"}}\n  }\n}\n';
const present = (bytes: string, hash = originalHash) => ({
  basis: { kind: 'present' as const, hash },
  document: readProjectManifestDocument(bytes),
});
const absent = { basis: { kind: 'absent' as const }, document: null };
function saved(bytes: string, hash: string) {
  const document = readProjectManifestDocument(bytes);
  if (document.status !== 'valid')
    throw new Error(
      'The Action transport cannot report an invalid saved document',
    );
  return {
    status: 'saved' as const,
    basis: { kind: 'present' as const, hash },
    document,
  };
}

function boundary(initial = present(initialBytes)) {
  const writes: Parameters<ProjectManifestEditorActions['update']>[0][] = [];
  let disk = initial;
  const actions: ProjectManifestEditorActions = {
    async update(request) {
      writes.push(request);
      disk = present(request.bytes, String(writes.length).padStart(64, '0'));
      return saved(request.bytes, disk.basis.hash);
    },
  };
  return { actions, writes, read: () => disk };
}

let workspaceSequence = 0;
beforeEach(() => {
  workspace.rootPath = `/project/${++workspaceSequence}`;
});

describe('project manifest editor model', () => {
  it('edits typed runtime and port settings while preserving unrelated declaration fields', () => {
    const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice',
      definition: present('{"version":1,"services":{"web":{"source":{"kind":"command","command":"serve"},"future":true}}}'), actions: boundary().actions });
    expect(model.getSnapshot()).toMatchObject({ worktreePortSlots: null });
    expect(model.setWorktreePorts({ enabled: true, slots: 2 })).toBe(true);
    expect(model.getSnapshot()).toMatchObject({ worktreePortSlots: 2 });
    expect(model.setServiceRuntime('web', { portSlot: 0, primary: true, terminal: true, title: 'Web', autostart: true })).toBe(true);
    expect(model.getSnapshot().draft).toMatchObject({ status: 'valid', manifest: { worktreePorts: { enabled: true, slots: 2 },
      services: { web: { runtime: { portSlot: 0, primary: true, terminal: true, title: 'Web', autostart: true } } } } });
    expect(model.setWorktreePorts({ enabled: false })).toBe(true);
    expect(model.getSnapshot()).toMatchObject({ worktreePortSlots: null });
    expect(JSON.parse(model.getSnapshot().draft.bytes).services.web.future).toBe(true);
    expect(model.setServiceRuntime('missing', { terminal: true })).toBe(false);
    expect(model.setServiceRuntime('web', undefined)).toBe(true);
    expect(model.setWorktreePorts(undefined)).toBe(true);
    expect(JSON.parse(model.getSnapshot().draft.bytes).services.web.future).toBe(true);
    const draft = model.getSnapshot().draft;
    expect(draft.status === 'valid' ? draft.manifest.services?.web.runtime : null).toBeUndefined();
  });
  it('keeps personal drafts separate from repo drafts and saves against the actual row revision', async () => {
    const writes: Array<{ expectedRevision: number | 'absent'; bytes: string }> = [];
    const personalInput = { target: 'personal' as const, workspace, expectedAccountId: 'alice',
      projectRef: { serverId: workspace.serverId, projectKey: 'project' },
      inheritedRequirements: [{ name: 'DATABASE_URL', kind: 'secret', required: true }] as const,
      definition: { basis: { kind: 'personal', revision: 8 }, document: readProjectManifestDocument('{"version":1}') },
      actions: { async update(request) {
        writes.push(request);
        const document = readProjectManifestDocument(request.bytes);
        if (document.status !== 'valid') throw new Error('Invalid save');
        return { status: 'saved', basis: { kind: 'personal', revision: request.expectedRevision === 'absent' ? 1 : request.expectedRevision + 1 }, document };
      } } } satisfies Extract<Parameters<typeof createProjectManifestEditorModel>[0], { target: 'personal' }>;
    const personal = createProjectManifestEditorModel(personalInput);
    personal.importEnvironmentRequirements([
      { name: 'TOKEN', kind: 'secret', required: true }, { name: 'DATABASE_URL', kind: 'config', required: false },
    ]);
    expect(personal.getSnapshot().draft).toMatchObject({ manifest: { environmentVariables: [
      { name: 'TOKEN', kind: 'secret', required: true },
    ] } });
    const repository = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice',
      definition: present(initialBytes), actions: boundary().actions });
    expect(repository.getSnapshot().draft.bytes).toBe(initialBytes);
    expect((await personal.save())?.status).toBe('saved');
    expect(writes).toHaveLength(1);
    expect(writes[0].expectedRevision).toBe(8);
    personal.importEnvironmentRequirements([{ name: 'PORT', kind: 'config', required: false }]);
    await personal.save();
    expect(writes[1].expectedRevision).toBe(9);
    personal.importEnvironmentRequirements([{ name: 'NEXT', kind: 'config', required: false }]);
    personal.receiveDefinition({ basis: { kind: 'personal', revision: 11 }, document: readProjectManifestDocument('{"version":1}') });
    expect(personal.getSnapshot().conflict?.basis).toEqual({ kind: 'personal', revision: 11 });
    expect(await personal.save()).toBeNull();
    personal.reviewCurrentBasis();
    await personal.save();
    expect(writes[2].expectedRevision).toBe(11);
  });

  it('imports names without replacing authored requirement choices or accepting values', async () => {
    const definition = present(JSON.stringify({ version: 1, environmentVariables: [
      { name: 'TOKEN', kind: 'secret', required: true },
    ] }));
    const transport = boundary(definition);
    const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition, actions: transport.actions });
    expect(model.importEnvironmentRequirements([
      { name: 'TOKEN', kind: 'config', required: false },
      { name: 'PORT', kind: 'config', required: false },
      { name: 'PORT', kind: 'config', required: false },
    ])).toBe(true);
    expect(model.getSnapshot().draft).toMatchObject({ manifest: { environmentVariables: [
      { name: 'TOKEN', kind: 'secret', required: true }, { name: 'PORT', kind: 'config', required: false },
    ] } });
    expect(model.importEnvironmentRequirements([{ name: 'VALUE', kind: 'config', required: false, value: 'secret-sentinel' }])).toBe(false);
    await model.save();
    expect(transport.writes).toHaveLength(1);
    expect(transport.writes[0].bytes).not.toContain('sentinel');
  });

  const removeLine = '    {"name":"DROP","required":false},\n';
  const keepLine = '    {"name":"PORT", "kind":"config", "required":false, "custom":{"nested":[{"keep":  1}]}}';
  const requirementsBytes = '{\n  "version": 1,\n  "environmentVariables": [\n'
    + removeLine + keepLine + '\n  ],\n  "future": {"order":[2,1]}\n}\n';

  it.each([
    {
      operation: 'toggle',
      edit: (model: ReturnType<typeof createProjectManifestEditorModel>) =>
        model.setEnvironmentRequirement('PORT', { required: true }),
      expected: requirementsBytes.replace(keepLine, keepLine.replace('"required":false', '"required":true')),
    },
    {
      operation: 'import',
      edit: (model: ReturnType<typeof createProjectManifestEditorModel>) =>
        model.importEnvironmentRequirements([
          { name: 'TOKEN', kind: 'secret', required: true },
          { name: 'HOST', kind: 'config', required: false },
        ]),
      expected: requirementsBytes.replace(keepLine, keepLine
        + ',\n    {"name":"TOKEN","kind":"secret","required":true}'
        + ',\n    {"name":"HOST","kind":"config","required":false}'),
    },
    {
      operation: 'remove a sibling',
      edit: (model: ReturnType<typeof createProjectManifestEditorModel>) =>
        model.removeEnvironmentRequirement('DROP'),
      expected: requirementsBytes.replace(removeLine, ''),
    },
  ])('preserves unknown requirement bytes when the Form saves after $operation', async ({ edit, expected }) => {
    const transport = boundary(present(requirementsBytes));
    const input = { workspace, expectedAccountId: 'alice', actions: transport.actions };
    const model = createProjectManifestEditorModel({ ...input, definition: transport.read() });
    expect(edit(model)).toBe(true);
    expect((await model.save())?.status).toBe('saved');

    const reopened = createProjectManifestEditorModel({ ...input, definition: transport.read() });
    expect(reopened.getSnapshot().draft).toMatchObject({ status: 'valid', bytes: expected });
  });

  it('lets the person classify an imported name as a secret and decide whether it is required', async () => {
    const definition = present(JSON.stringify({ version: 1, environmentVariables: [
      { name: 'TOKEN', kind: 'config', required: false }, { name: 'PORT', kind: 'config', required: false },
    ] }));
    const transport = boundary(definition);
    const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition, actions: transport.actions });
    expect(model.setEnvironmentRequirement('TOKEN', { kind: 'secret', required: true })).toBe(true);
    expect(model.setEnvironmentRequirement('MISSING', { required: true })).toBe(false);
    expect(model.getSnapshot().draft).toMatchObject({ manifest: { environmentVariables: [
      { name: 'TOKEN', kind: 'secret', required: true }, { name: 'PORT', kind: 'config', required: false },
    ] } });
    expect(model.removeEnvironmentRequirement('PORT')).toBe(true);
    await model.save();
    expect(JSON.parse(transport.writes[0].bytes).environmentVariables).toEqual([{ name: 'TOKEN', kind: 'secret', required: true }]);
  });

  it('restores a compact persisted draft against its matching disk basis without persisting original bytes', () => {
    const persisted: unknown[] = [];
    const draftBytes = '{"version":1,"future":"restored"}';
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions: boundary().actions,
      persistedDraft: { accountId: 'alice', isEditingFile: true, editorOriginalHash: originalHash, editorText: draftBytes },
      persistDraft: value => persisted.push(value),
    });
    expect(model.getSnapshot()).toMatchObject({ draft: { bytes: draftBytes }, dirty: true, conflict: null });
    model.setRaw(initialBytes);
    expect(model.getSnapshot().dirty).toBe(false);
    expect(persisted.at(-1)).toBeNull();
    model.setRaw(draftBytes);
    expect(persisted.at(-1)).toEqual({ accountId: 'alice', isEditingFile: true, editorOriginalHash: originalHash, editorText: draftBytes });
  });

  it('restores a compact draft with an unavailable original as a conflict and saves only after reviewing the shown basis', async () => {
    const current = present('{"version":1,"future":"outside"}', outsideHash);
    const transport = boundary(current);
    const draftBytes = '{"version":1,"future":"persisted"}';
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: current,
      actions: transport.actions,
      persistedDraft: { accountId: 'alice', isEditingFile: true, editorOriginalHash: originalHash, editorText: draftBytes },
    });
    expect(model.getSnapshot()).toMatchObject({ draft: { bytes: draftBytes }, dirty: true, conflict: current });
    expect(await model.save()).toBeNull();
    expect(transport.writes).toHaveLength(0);
    model.reviewCurrentBasis();
    await model.save();
    expect(transport.writes[0]).toMatchObject({ expectedBasis: current.basis, bytes: draftBytes });
  });

  it('recovers the original bytes when reopening a retained compact draft after disk returns to its base', () => {
    const transport = boundary();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present('{"version":1,"future":"outside"}', outsideHash),
      actions: transport.actions,
      persistedDraft: { accountId: 'alice', isEditingFile: true, editorOriginalHash: originalHash, editorText: '{"version":1,"future":"restored"}' },
    });
    model.setRaw('{"version":1,"future":"retained"}');
    const reopened = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions: transport.actions,
    });
    expect(reopened.getSnapshot().conflict).toBeNull();
    reopened.setRaw(initialBytes);
    expect(reopened.getSnapshot().dirty).toBe(false);
  });

  it('shares a lossless Form/raw draft and saves reference imports, removal and declaration order through one Action', async () => {
    const transport = boundary();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    model.edit([
      {
        kind: 'set',
        path: ['scripts', 'build', 'source', 'command'],
        value: 'new',
      },
    ]);
    model.importNative({
      usage: 'script',
      name: 'deploy',
      source: {
        kind: 'pluginNative',
        adapter: { pluginId: 'example.pixi', localId: 'tasks' },
        file: 'pixi.toml',
        target: 'deploy',
      },
    });
    model.importToolchain({
      kind: 'pluginToolchain',
      adapter: { pluginId: 'example.pixi', localId: 'toolchain' },
      configPath: 'pixi.toml',
    });
    model.removeDeclaration('scripts', 'test');
    model.reorderDeclarations('scripts', ['deploy', 'build']);
    expect(model.getSnapshot().draft.status).toBe('valid');
    expect(transport.writes).toHaveLength(0);
    expect(model.setMode('raw')).toBe(true);
    const intendedBytes = model.getSnapshot().draft.bytes;
    expect(intendedBytes).toContain('"future": {"keep": [1, 2]}');
    expect(intendedBytes).toContain('"command":"new", "futureSource":true');
    expect(intendedBytes).toContain('"futureEntry":{"ok":true}');
    const result = await model.save();
    expect(result?.status).toBe('saved');
    expect(transport.writes).toEqual([
      {
        workspace,
        expectedBasis: { kind: 'present', hash: originalHash },
        bytes: intendedBytes,
      },
    ]);
    const reopened = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    const document = reopened.getSnapshot().draft;
    if (document.status !== 'valid')
      throw new Error('Expected usable document');
    expect(Object.keys(document.manifest.scripts ?? {})).toEqual([
      'deploy',
      'build',
    ]);
    expect(document.manifest.scripts?.deploy.source).toEqual({
      kind: 'pluginNative',
      adapter: { pluginId: 'example.pixi', localId: 'tasks' },
      file: 'pixi.toml',
      target: 'deploy',
    });
    expect(document.manifest.toolchain).toEqual({
      kind: 'pluginToolchain',
      adapter: { pluginId: 'example.pixi', localId: 'toolchain' },
      configPath: 'pixi.toml',
    });
    expect(
      document.diagnostics.filter((d) => d.code === 'unrecognized_key'),
    ).toHaveLength(3);
    expect(reopened.getSnapshot().dirty).toBe(false);
  });

  it('retains invalid bytes across Back, disables Form and saving, and submits exact repaired raw bytes', async () => {
    const transport = boundary();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    model.setMode('raw');
    model.setRaw('{\n  "version":');
    expect(model.getSnapshot().draft.bytes).toBe('{\n  "version":');
    expect(model.setMode('form')).toBe(false);
    expect(await model.save()).toBeNull();
    expect(transport.writes).toHaveLength(0);
    const reopened = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    expect(reopened.getSnapshot()).toMatchObject({
      mode: 'raw',
      formEnabled: false,
      dirty: true,
      draft: { bytes: '{\n  "version":' },
    });
    const exactBytes = ' { "version" : 1, "future" : [true, null] } \n\n';
    reopened.setRaw(exactBytes);
    expect(reopened.setMode('form')).toBe(true);
    await reopened.save();
    expect(transport.writes[0].bytes).toBe(exactBytes);
  });

  it('preserves the draft and current outside edit until explicit reload or review of the new basis', async () => {
    const current = present('{"version":1,"future":"external"}', outsideHash);
    const writes: Parameters<ProjectManifestEditorActions['update']>[0][] = [];
    const actions: ProjectManifestEditorActions = {
      async update(request) {
        writes.push(request);
        return writes.length === 1
          ? { status: 'conflict', current }
          : saved(request.bytes, savedHash);
      },
    };
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions,
    });
    model.setRaw('{"version":1,"future":"draft"}');
    expect((await model.save())?.status).toBe('conflict');
    expect(model.getSnapshot()).toMatchObject({
      draft: { bytes: '{"version":1,"future":"draft"}' },
      conflict: current,
      dirty: true,
    });
    expect(await model.save()).toBeNull();
    model.reviewCurrentBasis();
    expect(model.getSnapshot().draft.bytes).toBe(
      '{"version":1,"future":"draft"}',
    );
    await model.save();
    expect(writes[1].expectedBasis).toEqual({
      kind: 'present',
      hash: outsideHash,
    });
    model.setRaw('{"version":1,"future":"another draft"}');
    model.receiveDefinition(current);
    model.reloadCurrent();
    expect(model.getSnapshot()).toMatchObject({
      draft: current.document,
      conflict: null,
      dirty: false,
    });
  });

  it('uses an absence creation basis and keeps the proposed reference when another editor creates the file', async () => {
    const current = present(
      '{"version":1,"future":"other creator"}',
      outsideHash,
    );
    const writes: Parameters<ProjectManifestEditorActions['update']>[0][] = [];
    const actions: ProjectManifestEditorActions = {
      async update(request) {
        writes.push(request);
        return { status: 'conflict', current };
      },
    };
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: absent,
      actions,
    });
    model.importNative({
      usage: 'script',
      name: 'build',
      source: {
        kind: 'native',
        tool: 'package_script',
        file: 'package.json',
        target: 'build',
      },
    });
    expect(writes).toHaveLength(0);
    await model.save();
    expect(writes[0].expectedBasis).toEqual({ kind: 'absent' });
    expect(model.getSnapshot().conflict).toEqual(current);
    const document = model.getSnapshot().draft;
    if (document.status !== 'valid') throw new Error('Expected usable draft');
    expect(document.manifest.scripts?.build.source).toEqual({
      kind: 'native',
      tool: 'package_script',
      file: 'package.json',
      target: 'build',
    });
  });

  it('retains edits typed during an admitted save and uses the saved basis for the next write', async () => {
    const pending =
      createDeferred<
        Awaited<ReturnType<ProjectManifestEditorActions['update']>>
      >();
    const writes: Parameters<ProjectManifestEditorActions['update']>[0][] = [];
    const actions: ProjectManifestEditorActions = {
      async update(request) {
        writes.push(request);
        return writes.length === 1
          ? pending.promise
          : saved(request.bytes, savedHash);
      },
    };
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions,
    });
    model.setRaw('{"version":1,"future":"first"}');
    const saving = model.save();
    model.setRaw('{"version":1,"future":"later"}');
    pending.resolve(saved(writes[0].bytes, outsideHash));
    await saving;
    expect(model.getSnapshot()).toMatchObject({
      draft: { bytes: '{"version":1,"future":"later"}' },
      dirty: true,
      saving: false,
    });
    await model.save();
    expect(writes[1]).toMatchObject({
      expectedBasis: { kind: 'present', hash: outsideHash },
      bytes: '{"version":1,"future":"later"}',
    });
  });

  it('keeps an outside edit observed during an admitted save as a conflict after the saved reply', async () => {
    const pending =
      createDeferred<
        Awaited<ReturnType<ProjectManifestEditorActions['update']>>
      >();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions: {
        async update() {
          return pending.promise;
        },
      },
    });
    const bytes = '{"version":1,"future":"draft"}';
    const outside = present('{"version":1,"future":"outside"}', outsideHash);
    model.setRaw(bytes);
    const saving = model.save();
    model.receiveDefinition(outside);
    pending.resolve(saved(bytes, savedHash));
    await saving;
    expect(model.getSnapshot()).toMatchObject({
      saving: false,
      conflict: outside,
    });
    expect(await model.save()).toBeNull();
    model.reloadCurrent();
    expect(model.getSnapshot()).toMatchObject({
      draft: outside.document,
      dirty: false,
      conflict: null,
    });
  });

  it('detects a changed stored basis on reopening and preserves refused drafts', async () => {
    const transport = boundary();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    model.setRaw('{"version":1,"future":"retained"}');
    const current = present('{"version":1,"future":"outside"}', outsideHash);
    const reopened = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: current,
      actions: {
        async update() {
          return { status: 'refused', code: 'access_denied' };
        },
      },
    });
    expect(reopened.getSnapshot()).toMatchObject({
      draft: { bytes: '{"version":1,"future":"retained"}' },
      conflict: current,
    });
    reopened.reviewCurrentBasis();
    expect((await reopened.save())?.status).toBe('refused');
    expect(reopened.getSnapshot()).toMatchObject({
      dirty: true,
      error: { code: 'access_denied' },
    });
  });

  it('suppresses no-op notifications and rejects accidental duplicate Add names', () => {
    const transport = boundary();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    const snapshots: ReturnType<typeof model.getSnapshot>[] = [];
    model.subscribe(() => snapshots.push(model.getSnapshot()));
    const first = model.getSnapshot();
    model.setRaw(initialBytes);
    model.receiveDefinition(transport.read());
    expect(model.getSnapshot()).toBe(first);
    expect(snapshots).toHaveLength(0);
    expect(
      model.importNative({
        usage: 'script',
        name: 'build',
        source: {
          kind: 'native',
          tool: 'make',
          file: 'Makefile',
          target: 'all',
        },
      }),
    ).toBe(false);
    expect(model.getSnapshot().draft.bytes).toBe(initialBytes);
  });

  it('keeps a cancelled or failed Action draft and its typed recovery reason', async () => {
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: present(initialBytes),
      actions: {
        async update() {
          throw Object.assign(new Error('Approval declined'), {
            code: 'approval_declined',
          });
        },
      },
    });
    model.setRaw('{"version":1,"future":"retained after cancel"}');
    expect(await model.save()).toBeNull();
    expect(model.getSnapshot()).toMatchObject({
      saving: false,
      dirty: true,
      draft: { bytes: '{"version":1,"future":"retained after cancel"}' },
      error: { code: 'approval_declined' },
    });
  });

  it('reviews the displayed conflict basis rather than a later unchanged-baseline observation', async () => {
    const transport = boundary();
    const original = transport.read();
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: original,
      actions: transport.actions,
    });
    model.setRaw('{"version":1,"future":"draft"}');
    const outside = present('{"version":1,"future":"outside"}', outsideHash);
    model.receiveDefinition(outside);
    model.receiveDefinition(original);
    expect(model.getSnapshot().conflict).toEqual(outside);
    model.reviewCurrentBasis();
    await model.save();
    expect(transport.writes[0].expectedBasis).toEqual(outside.basis);
  });

  it('renames a declaration in place, edits setup steps by position and selects the Devcontainer namespace on the same lossless draft', () => {
    const transport = boundary(
      present(
        '{\n  "version": 1,\n  "future": true,\n  "workspace": {"setup": [{"kind":"command","command":"a"}, {"kind":"command","command":"b"}, {"kind":"command","command":"c"}], "futureSetup": 1},\n  "scripts": {\n    "build": {"source": {"kind":"command", "command":"old"}, "futureEntry":{"ok":true}},\n    "test": {"source":{"kind":"command", "command":"t"}}\n  }\n}\n',
      ),
    );
    const model = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    // A rename keeps the declaration's place and every unknown field inside it.
    expect(model.renameDeclaration('scripts', 'build', 'compile')).toBe(true);
    // A taken or empty name is refused rather than overwriting another declaration.
    expect(model.renameDeclaration('scripts', 'compile', 'test')).toBe(false);
    expect(model.renameDeclaration('scripts', 'compile', ' ')).toBe(false);
    expect(model.reorderSetupSteps([2, 0, 1])).toBe(true);
    expect(model.removeSetupStep(1)).toBe(true);
    expect(
      model.selectDevcontainer({
        configPath: '.devcontainer/devcontainer.json',
      }),
    ).toBe(true);
    let document = model.getSnapshot().draft;
    if (document.status !== 'valid')
      throw new Error('Expected usable document');
    expect(Object.keys(document.manifest.scripts ?? {})).toEqual([
      'compile',
      'test',
    ]);
    expect(document.bytes).toContain('"futureEntry":{"ok":true}');
    expect(document.bytes).toContain('"futureSetup": 1');
    expect(document.manifest.workspace?.setup).toEqual([
      { kind: 'command', command: 'c' },
      { kind: 'command', command: 'b' },
    ]);
    expect(document.manifest.devcontainer).toEqual({
      configPath: '.devcontainer/devcontainer.json',
    });
    // The namespace stays independent of the toolchain selection, and clearing it removes only it.
    expect(model.importToolchain({ kind: 'toolchain', tool: 'mise' })).toBe(
      true,
    );
    expect(model.selectDevcontainer(null)).toBe(true);
    document = model.getSnapshot().draft;
    if (document.status !== 'valid')
      throw new Error('Expected usable document');
    expect(document.manifest.devcontainer).toBeUndefined();
    expect(document.manifest.toolchain).toEqual({
      kind: 'toolchain',
      tool: 'mise',
    });
    expect(document.bytes).toContain('"future": true');
  });

  it('does not reopen Alice’s private invalid draft under Bob, and keeps it for Alice', () => {
    const transport = boundary();
    const alice = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    alice.setRaw('{"version":');
    const bob = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'bob',
      definition: transport.read(),
      actions: transport.actions,
    });
    expect(bob.getSnapshot().draft.bytes).toBe(initialBytes);
    const returnedAlice = createProjectManifestEditorModel({
      workspace,
      expectedAccountId: 'alice',
      definition: transport.read(),
      actions: transport.actions,
    });
    expect(returnedAlice.getSnapshot()).toMatchObject({
      mode: 'raw',
      draft: { bytes: '{"version":' },
      dirty: true,
    });
  });

  it('keeps the typed cause of a refused save so Details can show its phase', async () => {
    const { HappyError } = await import('@/utils/errors/errors');
    const { createProjectManifestActionClient } = await import('./projectManifestActionClient');
    const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 };
    // The Action front door is the client's boundary; the client and editor model below it are real.
    const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'alice',
      execute: (async () => ({ ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden', failureCause })) as never });
    const thrown = await client.update({ expectedBasis: { kind: 'present', hash: originalHash }, bytes: initialBytes })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(HappyError);
    expect((thrown as InstanceType<typeof HappyError>).failureCause).toMatchObject({ phase: 'rpc.admission.machine', errorCode: 'custodian_only' });
    const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition: present(initialBytes),
      actions: { async update() { throw thrown; } } });
    model.setRaw('{"version":1}');
    await model.save();
    expect(model.getSnapshot().error).toMatchObject({ code: 'RPC_FORBIDDEN',
      failureCause: { phase: 'rpc.admission.machine', errorCode: 'custodian_only' } });
  });
});
