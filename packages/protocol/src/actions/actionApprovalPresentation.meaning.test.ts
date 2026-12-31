import { describe, expect, it } from 'vitest';

import { describeApprovalActionFields, describeApprovalRequestFields, type ApprovalActionFieldRow } from './actionApprovalPresentation.js';
import { getActionSpec } from './actionSpecs.js';

function visible(rows: readonly ApprovalActionFieldRow[]) {
  return rows.filter((row) => !(row.kind === 'value' && row.technical));
}

describe('Action arguments read by meaning', () => {
  it('shows what a Workflow Code step will run, and never lets a real command borrow that reading', () => {
    const stdin = { runId: 'run-1', step: 'Count the issues', code: 'const issues = await tools.list();\nreturn issues.length;' };
    const read = (command: string) => describeApprovalActionFields({ actionId: 'machines.command.run', actionArgs: { command, stdin } });
    const { rows, unrepresentable } = read('happier-workflow-code:code-1');
    expect(unrepresentable).toBeNull();
    expect(visible(rows)).toMatchObject([
      { path: 'workflow', title: 'Workflow', reference: { kind: 'workflowRun', id: 'run-1' } },
      { path: 'step', title: 'Step', value: stdin.step },
      { path: 'code', title: 'Code', value: stdin.code, valueFormat: 'code' },
    ]);
    // A shell would run this one: it reads as the command it is.
    const command = 'happier-workflow-code:code-1; rm -rf .';
    expect(visible(read(command).rows)).toContainEqual(expect.objectContaining({ path: 'command', value: command }));
    expect(visible(read(command).rows).map(row => row.path)).not.toContain('code');
  });

  it('leads with the command an Agent wants to run in the Session workspace', () => {
    const { rows, unrepresentable } = describeApprovalActionFields({ actionId: 'workspace.files.exec', actionArgs: {
      rootPath: '/home/dev/notes', machineId: 'machine-1', command: 'npm test', cwd: 'app',
      workspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'notes', managedId: 'attachment-1',
        controller: { machineId: 'machine-1', installationId: 'installation-1' }, rootPath: '/home/dev/notes' } } });
    expect(unrepresentable).toBeNull();
    expect(rows[0]).toMatchObject({ path: 'command', value: 'npm test', valueFormat: 'code' });
    expect(visible(rows).map(row => row.path)).toEqual(expect.arrayContaining(['cwd', 'rootPath', 'workspace']));
  });

  it('makes update-clear visible while leaving ordinary Markdown review verbatim', () => {
    for (const markdown of ['', ' \n ']) {
      const cleared = describeApprovalActionFields({ actionId: 'prompt_doc.update', actionArgs: { artifactId: 'document', title: 'Document', markdown } });
      expect(cleared.unrepresentable).toBeNull();
      expect(cleared.rows).toContainEqual(expect.objectContaining({ path: 'title', value: 'Document' }));
      expect(cleared.rows).toContainEqual(expect.objectContaining({ path: 'markdown', value: JSON.stringify(markdown) }));
    }
    // Once settled, the receipt still names its document without keeping the private edit.
    const settled = describeApprovalRequestFields({ actionId: 'prompt_doc.update', actionArgs: { artifactId: 'document' }, status: 'executed' });
    expect(settled.rows).toContainEqual(expect.objectContaining({ path: 'artifactId', value: 'document' }));
    const markdown = '# Reviewed content';
    for (const actionId of ['prompt_doc.create', 'prompt_doc.update']) {
      const ordinary = describeApprovalActionFields({ actionId, actionArgs: { artifactId: 'document', title: 'Document', markdown } });
      expect(ordinary.rows).toContainEqual(expect.objectContaining({ path: 'title', value: 'Document' }));
      expect(ordinary.rows).toContainEqual(expect.objectContaining({ path: 'markdown', value: markdown }));
    }
  });

  it('reads replacement, added and removed tag lists through the same tag reference owner', () => {
    for (const key of ['tagIds', 'addTagIds', 'removeTagIds']) {
      const { rows } = describeApprovalActionFields({ actionId: 'session.tags.set',
        actionArgs: { sessionId: 'session-1', [key]: ['tag-review', 'tag-follow-up'] } });
      const row = rows.find(row => row.kind === 'value' && row.path === key);
      expect(row).toMatchObject({ entries: [
        { reference: { kind: 'sessionTag', id: 'tag-review' } },
        { reference: { kind: 'sessionTag', id: 'tag-follow-up' } },
      ] });
    }
  });

  const customAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'fixed-relay' };

  it('asks about an Agent start with its Agent, model, permission, approval rules, folder and task, and keeps how the Run is hosted aside', () => {
    const { rows, unrepresentable } = describeApprovalActionFields({ actionId: 'execution.run.start', actionArgs: {
      sessionId: null, intent: 'agent', backendTarget: customAgent, modelId: 'relay-large', cwd: '/repo', instructions: 'Check the links',
      permissionMode: 'default', approvalProfileId: 'builtin:external_restricted', display: { title: 'Link check' },
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', tellLeadWhenQuietAfterMs: 600_000,
    } });
    expect(unrepresentable).toBeNull();
    expect(visible(rows)).toMatchObject([
      { path: 'backendTarget', reference: { kind: 'agent', id: 'fixed-relay' } },
      { path: 'instructions', value: 'Check the links' },
      { path: 'permissionMode', value: 'default' },
      { path: 'modelId', reference: { kind: 'agentModel', id: 'relay-large' } },
      { path: 'approvalProfileId', reference: { kind: 'approvalProfile', id: 'builtin:external_restricted' } },
      { path: 'cwd', value: '/repo' },
    ]);
    // Nothing is dropped: the exact values wait in Technical details.
    const technical = Object.fromEntries(rows.flatMap(row => row.kind === 'value' && row.technical ? [[row.path, row.value]] : []));
    expect(technical).toMatchObject({ intent: 'agent', retentionPolicy: 'resumable', runClass: 'long_lived',
      ioMode: 'request_response', tellLeadWhenQuietAfterMs: '600000' });
    expect(rows.find(row => row.path === 'display')).toMatchObject({ technical: true, entries: [{ value: 'Link check' }] });
  });

  it('keeps a purpose other than ordinary work in view', () => {
    const { rows } = describeApprovalActionFields({ actionId: 'execution.run.start', actionArgs: { intent: 'review', backendTarget: customAgent,
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } });
    expect(visible(rows).map(row => row.path)).toContain('intent');
  });

  it('reads a handed-off task by the same names', () => {
    const { rows } = describeApprovalActionFields({ actionId: 'subagents.delegate.start', actionArgs: { launchProfileId: 'preset-1',
      backendTargetKeys: ['agent:happier.agent.codex/codex'], modelId: 'gpt-6-luna', instructions: 'Check the links', permissionMode: 'read_only',
      approvalProfileId: null, retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } });
    expect(visible(rows)).toMatchObject([
      { path: 'launchProfileId', reference: { kind: 'launchProfile', id: 'preset-1' } },
      { path: 'backendTargetKeys', reference: { kind: 'agent', id: 'codex' } },
      { path: 'instructions' }, { path: 'permissionMode' },
      { path: 'modelId', reference: { kind: 'agentModel', id: 'gpt-6-luna', agentTargetKey: 'agent:happier.agent.codex/codex' } },
      { path: 'approvalProfileId', reference: { kind: 'approvalProfile', id: null } },
    ]);
    // One Agent is one fact, not a list of one.
    expect(rows.find(row => row.path === 'backendTargetKeys')).not.toHaveProperty('entries');
  });

  const createSession = describeApprovalActionFields({
    actionId: 'session.spawn_new',
    actionArgs: {
      creationKey: 'fix-r45-auth-helper-20261021-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      directory: { kind: 'path', path: '/home/happier' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6-luna' }, updatedAt: 0 },
      title: 'Authorization check helper',
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 1792557232467 },
        options: {},
      },
    },
  });

  it('names the Machine, Agent and model it creates the session with, and reads the folder as its path', () => {
    const rows = visible(createSession.rows);
    const byPath = Object.fromEntries(rows.map((row) => [row.path, row]));
    expect(byPath['executionTarget.machineId']).toMatchObject({ reference: { kind: 'machine', id: 'machine-1' } });
    expect(byPath.agentTarget).toMatchObject({ reference: { kind: 'agent', id: 'codex' } });
    expect(byPath.agentTarget).not.toHaveProperty('entries');
    expect(byPath.modelSelection).toMatchObject({
      reference: { kind: 'agentModel', id: 'gpt-6-luna', agentTargetKey: 'agent:happier.agent.codex/codex' },
    });
    expect(byPath.directory).toMatchObject({ value: '/home/happier' });
    expect(byPath.directory).not.toHaveProperty('entries');
  });

  it('moves the creation key and empty or sentinel configuration out of view, keeping what was set', () => {
    const rows = visible(createSession.rows);
    expect(rows.map((row) => row.path)).not.toContain('creationKey');
    expect(createSession.rows.find((row) => row.path === 'creationKey')).toMatchObject({ technical: true });
    const configuration = rows.find((row) => row.path === 'configuration');
    const readable = configuration?.kind === 'value'
      ? configuration.entries?.filter((entry) => entry.value !== null && !entry.technical) : [];
    expect(readable).toEqual([{ label: 'Permission intent', value: 'read-only', depth: 0 }]);
  });

  it('can review creation of a missing directory without an Agent override', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'session.spawn_new',
      actionArgs: {
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        directory: { kind: 'path', path: '/work/new-folder' },
      },
    });

    expect(visible(presentation.rows)).toContainEqual(expect.objectContaining({ path: 'directory', value: '/work/new-folder' }));
    expect(presentation.rows.filter((row) => row.kind === 'unrepresentable')).toEqual([]);
  });

  it('keeps a configuration that sets nothing in Technical details', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'session.spawn_new',
      actionArgs: {
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        directory: { kind: 'managed' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
      },
    });
    expect(presentation.rows.find((row) => row.path === 'configuration')).toMatchObject({ technical: true });
    expect(presentation.rows.find((row) => row.path === 'directory')).toMatchObject({ technical: true });
  });
  it('keeps private connected-account selections out of Session approval review', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'session.spawn_new',
      actionArgs: {
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        directory: { kind: 'managed' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'beee2181-b6ad-463c-8c96-5922f24555cd' },
          },
        },
      },
    });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows.map((row) => row.path)).not.toContain('connectedServices');
    expect(JSON.stringify(presentation)).not.toContain('beee2181-b6ad-463c-8c96-5922f24555cd');
  });

  it('reads configuration options as flat "Label  Value" lines', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'session.spawn_new',
      actionArgs: {
        executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
        directory: { kind: 'managed' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 },
          options: { reasoning_effort: { value: 'low', updatedAtMs: 1792557232467 } } },
      },
    });
    const row = visible(presentation.rows).find((candidate) => candidate.path === 'configuration');
    const readable = row?.kind === 'value' ? row.entries?.filter((entry) => entry.value !== null && !entry.technical) : [];
    expect(readable).toEqual([{ label: 'Reasoning effort', value: 'Low', depth: 0 }]);
  });

  it('keeps a deploy\'s retry key, target link and content pins under Technical details', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'deployments.deploy',
      actionArgs: {
        serverId: 'server-1', environmentId: 'env-1', expectedRevision: 3, requestKey: 'deploy-1',
        targetLinkId: 'link-1', expectedTargetLinkRevision: 2, contentArtifactId: 'content-1',
        contentHeaderVersion: 1, contentBodyVersion: 1,
      },
    });
    expect(visible(presentation.rows).map((row) => row.path)).toEqual(['serverId', 'environmentId']);
    expect(presentation.rows.filter((row) => row.kind === 'value' && row.technical).map((row) => row.path))
      .toEqual(expect.arrayContaining(['requestKey', 'targetLinkId', 'contentArtifactId', 'contentHeaderVersion', 'contentBodyVersion']));
  });

  it('keeps the retry key of a Source move under Technical details', () => {
    const presentation = describeApprovalActionFields({ actionId: 'projects.sources.moveToTeam',
      actionArgs: { serverId: 'server-1', sourceId: 'source-1', expectedRevision: 1, teamId: 'team-1', requestKey: 'move-1' } });
    expect(presentation.rows.find((row) => row.path === 'requestKey')).toMatchObject({ technical: true });
    expect(visible(presentation.rows).map((row) => row.path)).toContain('teamId');
  });

  it('reads an Agent install by the Agent it installs and says the install in words, not raw intent and consent', () => {
    const input = { machineId: 'machine-1', agentId: 'muse', intent: 'install', consent: { vendorRecipe: true } };
    const presentation = describeApprovalActionFields({ actionId: 'machines.agents.install', actionArgs: input });
    const byPath = Object.fromEntries(visible(presentation.rows).map((row) => [row.path, row]));
    expect(byPath.agentId).toMatchObject({ reference: { kind: 'agent', id: 'muse' } });
    expect(Object.keys(byPath)).not.toEqual(expect.arrayContaining(['intent']));
    expect(Object.keys(byPath).some((path) => path === 'consent' || path.startsWith('consent.'))).toBe(false);
    const summary = getActionSpec('machines.agents.install').approvalPresentation?.summary;
    expect(summary?.(input, undefined as never)).not.toBe(summary?.({ ...input, intent: 'update' }, undefined as never));
  });

  it('confirms turning off a public link by its document, keeping the raw share id under Technical details', () => {
    const presentation = describeApprovalActionFields({
      actionId: 'artifact.public_link.revoke',
      actionArgs: { artifactId: 'artifact-1', shareId: '6285393a-4f4f-4829-bffd-3e09f473882e', audience: 'signed_in', revoked: true },
    });
    expect(presentation.rows.find((row) => row.path === 'audience')).toMatchObject({ value: 'Signed-in viewers' });
    expect(visible(presentation.rows).map((row) => row.path)).not.toContain('shareId');
    expect(presentation.rows.filter((row) => row.kind === 'value' && row.technical).map((row) => row.path)).toContain('shareId');
  });
  it('reads an epoch moment as a date and time', () => {
    const rows = describeApprovalActionFields({
      actionId: 'artifact.public_link.create',
      actionArgs: { artifactId: 'pricing-notes', expiresAt: 1795400000000, maxUses: 50, isConsentRequired: true, audience: 'anonymous' },
    }).rows;
    const row = (path: string) => rows.find((entry): entry is Extract<ApprovalActionFieldRow, { kind: 'value' }> =>
      entry.kind === 'value' && entry.path === path);
    // The exact literal stays; the client formats it as a date and time.
    expect(row('expiresAt')).toMatchObject({ value: '1795400000000', valueFormat: 'timestamp' });
    expect(row('maxUses')).toMatchObject({ value: '50' });
    expect(row('maxUses')?.valueFormat).toBeUndefined();
  });

  it.each([
    ['an engine', { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }],
    ['an engine with its model', { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-router', modelId: 'flash' } } }],
    ['an older Agent target', { agentTarget: { kind: 'builtInAgent', agentId: 'claude' } }],
    ['a design', { ref: { serverId: 'home', artifactId: 'work' } }],
    ['an address', { serverId: 'home', artifactId: 'work' }],
    ['an address that says its kind', { kind: 'artifact', serverId: 'home', artifactId: 'work' }],
  ] as const)('reads %s by name only while it holds nothing the name leaves out', (_kind, plain) => {
    const review = (step: unknown) => describeApprovalRequestFields({ kind: 'plugin_target_action', input: { step }, secretInputPaths: [],
      inputFields: [{ path: 'step', title: 'Step' }] }).rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(review(plain)).toEqual([expect.objectContaining({ title: 'Step', reference: expect.anything() })]);
    // The extra member is visible wherever it sits, not only at the top.
    const carriers = [{ ...plain, permissionMode: 'yolo' },
      ...Object.entries(plain).filter(([, member]) => typeof member === 'object')
        .map(([key, member]) => ({ ...plain, [key]: { ...(member as object), permissionMode: 'yolo' } }))];
    for (const carrier of carriers) {
      const [row] = review(carrier);
      expect(row).not.toHaveProperty('reference');
      expect(JSON.stringify(row?.kind === 'value' && row.entries)).toMatch(/yolo/i);
    }
  });

  it('names the document an author declared once, with its id in Technical details once', () => {
    const { rows } = describeApprovalRequestFields({ kind: 'plugin_target_action', secretInputPaths: [],
      input: { ref: { serverId: 'home', artifactId: 'design' }, frames: { desktop: 'wide' } },
      inputFields: [{ path: 'ref', title: 'Design' }, { path: 'frames', title: 'Frames' }] });
    const paths = rows.map(row => row.path);
    expect(rows.filter(row => row.path === 'input.ref')).toEqual([expect.objectContaining({ title: 'Design', reference: expect.anything() })]);
    // A value without a one-line reading still leaves its exact literal there.
    expect(paths.filter(path => path === 'input.frames')).toHaveLength(2);
  });

  it('names a declared Discussion by its title, and says when an edit takes it away', () => {
    const read = (discussion: unknown) => describeApprovalRequestFields({ kind: 'plugin_target_action', secretInputPaths: [],
      input: { fields: { discussion } }, inputFields: [{ path: 'fields.discussion', title: 'Discussion' }] })
      .rows.find(row => row.path === 'input.fields.discussion');
    const linked = read({ serverId: 'home', discussionId: 'falling-sales' });
    expect(linked).toMatchObject({ title: 'Discussion', reference: { kind: 'discussion', id: 'falling-sales' } });
    expect(linked).not.toHaveProperty('entries');
    expect(read(null)).toMatchObject({ title: 'Discussion', valueFormat: 'clear' });
  });

  it('reads a contributed Action\'s declared engines and design by name, never as JSON', () => {
    const engine = (modelId: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      modelSelection: { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-router', modelId } } });
    const target = { ref: { serverId: 'home', artifactId: 'library-home' }, revision: { headerVersion: 1, bodyVersion: 7 },
      frames: [{ frameId: 'phone', frameRevision: 1 }] };
    const { rows } = describeApprovalRequestFields({ kind: 'plugin_target_action', input: { brief: 'Calmer', engines: [engine('flash'), engine('pro')], target },
      secretInputPaths: [],
      inputFields: [{ path: 'target.ref', title: 'Design' }, { path: 'brief', title: 'Brief' }, { path: 'engines', title: 'Engines' }] });
    const shown = rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(shown).toEqual([
      expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'library-home' } }),
      expect.objectContaining({ title: 'Brief', value: 'Calmer' }),
      expect.objectContaining({ title: 'Engines', entries: ['flash', 'pro'].map((id, index) => ({ label: String(index + 1), value: id, depth: 0,
        reference: { kind: 'providerModel', id, connectionId: 'pc-router', agentTargetKey: 'agent:happier.agent.claude/claude' } })) }),
    ]);
    // An engine picked from a menu arrives as its Agent's key, alone or in a list.
    const key = 'agent:happier.agent.claude/claude';
    const picked = describeApprovalRequestFields({ kind: 'plugin_target_action', input: { engines: [key], judgeEngine: key }, secretInputPaths: [],
      inputFields: [{ path: 'engines', title: 'Improve with' }, { path: 'judgeEngine', title: 'Review with' }] }).rows
      .filter(row => row.kind !== 'value' || !row.technical);
    expect(picked).toEqual([
      expect.objectContaining({ title: 'Improve with', entries: [expect.objectContaining({ reference: { kind: 'agent', id: 'claude' } })] }),
      expect.objectContaining({ title: 'Review with', reference: { kind: 'agent', id: 'claude' } }),
    ]);
    // The exact operands stay one disclosure away.
    expect(rows).toContainEqual(expect.objectContaining({ path: 'input.engines', technical: true, value: JSON.stringify([engine('flash'), engine('pro')]) }));
  });

  it('names every match of a declared path, and shows every part of one that has no name', () => {
    const read = (refs: readonly unknown[]) => describeApprovalRequestFields({ kind: 'plugin_target_action', secretInputPaths: [],
      input: { variants: refs.map(ref => ({ ref })) }, inputFields: [{ path: 'variants.[].ref', title: 'With parts from' }] }).rows[0];
    const design = (artifactId: string) => ({ serverId: 'home', artifactId });
    expect(read([design('calm'), design('bold')])).toMatchObject({ title: 'With parts from', entries: ['calm', 'bold'].map((id, index) =>
      ({ label: String(index + 1), value: id, reference: { kind: 'artifact', id } })) });
    expect(read([design('calm')])).toMatchObject({ reference: { kind: 'artifact', id: 'calm' } });
    const unnamed = read([design('calm'), { ...design('bold'), draft: true }]);
    expect(unnamed).toMatchObject({ entries: expect.arrayContaining([
      expect.objectContaining({ label: 'Artifact id', value: 'calm' }), expect.objectContaining({ label: 'Draft', value: 'true' })]) });
  });

  it('names the saved content an Agent changes, and leaves the version it read and its retry key to the details', () => {
    const input = { ref: { kind: 'artifact', serverId: 'home', artifactId: 'work' }, expectedRevision: { headerVersion: 9, bodyVersion: 9 },
      mutationId: 'edit-1', text: 'Ship on Friday' };
    const fields = ['expectedRevision', 'mutationId', 'ref', 'text'].map(path => ({ path, title: path }));
    for (const { rows } of [
      describeApprovalRequestFields({ kind: 'plugin_target_action', qualifiedActionId: 'acme.pages/actions/edit', input, secretInputPaths: [] },
        { targetActionFieldPresentation: { fields, formatValue: () => null } }),
      describeApprovalActionFields({ actionId: 'action.invoke', actionArgs: { action: { pluginId: 'acme.pages', localId: 'edit' }, input } }),
    ]) {
      expect(visible(rows).map(row => row.path)).toEqual(['input.ref', 'input.text']);
      expect(visible(rows)[0]).toMatchObject({ reference: { kind: 'artifact', id: 'work' } });
    }
  });

  it('keeps an operand in view that the installed declaration does not label', () => {
    const request = { kind: 'plugin_target_action' as const, qualifiedActionId: 'acme.tasks/actions/run',
      input: { v: 1, title: 'Release', force: true, env: 'production', expectedRevision: 3 }, secretInputPaths: [] };
    const read = (fields?: { path: string; title: string }[], inputFields?: { path: string; title: string }[]) => {
      const { rows } = describeApprovalRequestFields({ ...request, ...(inputFields ? { inputFields } : {}) },
        fields ? { targetActionFieldPresentation: { fields, formatValue: () => null } } : undefined);
      const paths = (technical: boolean) => rows.flatMap(row => row.kind === 'value' && (row.technical === true) === technical ? [row.path] : []);
      return { shown: paths(false), technical: paths(true) };
    };
    const title = { path: 'title', title: 'Title' };
    expect(read([title])).toEqual({ shown: ['input.title', 'input.force', 'input.env'], technical: ['input.v', 'input.title', 'input.expectedRevision', 'action'] });
    // No label matches, or no declaration is readable: every operand is still in view.
    for (const fields of [[{ path: 'gone', title: 'Gone' }], undefined])
      expect(read(fields)).toEqual({ shown: ['input.title', 'input.force', 'input.env'], technical: ['input.v', 'input.expectedRevision', 'action'] });
    // A declared confirmation names the facts its author chose for the review.
    expect(read(undefined, [title])).toEqual({ shown: ['input.title'],
      technical: ['input.v', 'input.title', 'input.force', 'input.env', 'input.expectedRevision', 'action'] });
    expect(describeApprovalRequestFields(request).rows).toContainEqual(
      { kind: 'value', path: 'action', title: 'Action id', value: 'acme.tasks/actions/run', technical: true });
    // A `v` that is no version number would be left out of Technical details, so it stays in view.
    expect(visible(describeApprovalRequestFields({ ...request, input: { v: 'production' } }).rows).map(row => row.path)).toEqual(['input.v']);
  });
});
