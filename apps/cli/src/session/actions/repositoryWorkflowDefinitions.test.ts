import axios from 'axios';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRepositoryDefinitionUpdateRequestV1Schema, WorkflowRepositoryDefinitionUpdateResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { GIT_PLUGIN } from '../../../../../packages/plugins/scm-git/src/manifest';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createGitWorkspace, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { createRepositoryWorkflowDefinitions } from './repositoryWorkflowDefinitions';

const path = '.happier/workflows/review.yaml';
const workflow = `repo:${path}`;
const project = { serverId: 'home', projectId: 'project' };
const digest = (content: string) => createHash('sha256').update(content).digest('hex');
const document = (text: string) => `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  blocks:\n    - kind: wait\n      id: review\n      document: {text: ${text}, references: [], attachments: []}\n`;
const initial = document('Before review');
const savedFrom = { reviewId: 'review', expectationId: 'a'.repeat(64) };
const changed = document('After edit');
const roots: string[] = [];

async function fixture(projectDirectory?: string, checkout?: Parameters<typeof createRepositoryWorkflowDefinitions>[0]['checkout']) {
  const rootPath = projectDirectory ?? await mkdtemp(join(tmpdir(), 'happier-repo-workflow-'));
  if (!projectDirectory) roots.push(rootPath);
  await mkdir(join(rootPath, '.happier/workflows'), { recursive: true });
  await writeFile(join(rootPath, path), initial);
  const rows = new Map<string, unknown>();
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
    mode: 'plain', updatedAt: 1, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
  } });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const bearer = String(options?.headers?.Authorization);
    if (String(url).endsWith('/read')) return { status: 200, data: rows.has(bearer)
      ? { status: 'present', revision: 1, content: rows.get(bearer) } : { status: 'absent' } };
    rows.set(bearer, readCapturedField(body, 'content'));
    return { status: 200, data: { status: 'updated', revision: 1, cursor: 1 } };
  });
  const executeFilesystem = vi.fn(({ actionId, input, context }: Parameters<Parameters<typeof createRepositoryWorkflowDefinitions>[0]['executeFilesystem']>[0]) =>
    executeConfiguredFilesystemEffect({ workingDirectory: rootPath,
      accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } }, { actionId, input }, context.signal));
  const open = (token: string, context: ActionExecutorContext) => createRepositoryWorkflowDefinitions({
    context, project, rootPath, executeFilesystem, checkout,
    trust: createProjectSetupTrustClient({ credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.example' }),
  });
  const action = (token: string, context: ActionExecutorContext) => {
    const unexpected = (): never => { throw new Error('unexpected_artifact_operation'); };
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
    }, encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected });
    const repository = open(token, context);
    return createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      repositoryDefinitions: repository, runs: { execute: unexpected } });
  };
  return { open, action, rootPath, rows, executeFilesystem };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('repository Workflow save', () => {
  const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

  it('reads and approves an extended Workflow by its raw digest and refuses an unknown block kind', async () => {
    const { open, rootPath } = await fixture();
    const yaml = initial.replace('definition:', 'caption: Review\ndefinition:');
    await writeFile(join(rootPath, path), yaml);
    const repository = open('author', person);
    const opened = await repository.get(workflow);
    expect(opened).toMatchObject({ digest: digest(yaml), yaml, document: { kind: 'happier.workflow', version: 1 } });
    expect(opened).not.toMatchObject({ document: { caption: 'Review' } });
    await expect(repository.update({ workflow, expectedHash: opened.digest, yaml }))
      .resolves.toMatchObject({ digest: opened.digest, consent: 'trusted' });
    await expect(repository.update({ workflow, expectedHash: opened.digest, yaml: yaml.replace('caption: Review', 'caption: New') }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await writeFile(join(rootPath, path), yaml.replace('kind: wait', 'kind: future'));
    await expect(repository.get(workflow)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('keeps later fields on a same-file save and leaves removed authored details out', async () => {
    const { open, rootPath } = await fixture();
    const yaml = initial.replace('definition:', 'caption: Review\ntitle: Previous\ndefinition:');
    await writeFile(join(rootPath, path), yaml);
    const repository = open('author', person);
    const saved = await repository.update({ workflow, expectedHash: digest(yaml), yaml: changed });
    const retained = await readFile(join(rootPath, path), 'utf8');
    expect(retained).toContain('caption: Review');
    expect(retained).not.toContain('title:');
    expect(saved).toMatchObject({ digest: digest(retained), consent: 'trusted' });
  });

  it('lists authored titles and purposes alongside untitled and invalid Workflows', async () => {
    const { action, rootPath } = await fixture();
    await Promise.all(['test', 'suite'].map(purpose => writeFile(join(rootPath, `.happier/workflows/${purpose}.yaml`),
      initial.replace('definition:', `title: Checkout ${purpose}\ndefinition:`)
        .replace('  blocks:', `  purpose: ${purpose}\n  blocks:`))));
    const broken = '.happier/workflows/broken.yaml';
    await writeFile(join(rootPath, broken), 'title: Incomplete\ndefinition: [');
    const result = await action('author', person)({ actionId: 'workflow.definition.list',
      input: { repositoryOnly: true }, context: person });
    expect(result).toMatchObject({ repoWorkflows: expect.arrayContaining([
      expect.objectContaining({ workflow, status: 'available' }),
      expect.objectContaining({ workflow: 'repo:.happier/workflows/test.yaml', title: 'Checkout test', purpose: 'test', status: 'available' }),
      expect.objectContaining({ workflow: 'repo:.happier/workflows/suite.yaml', title: 'Checkout suite', purpose: 'suite', status: 'available' }),
      expect.objectContaining({ path: broken, status: 'invalid' }),
    ]) });
    expect(result).not.toMatchObject({ repoWorkflows: expect.arrayContaining([
      expect.objectContaining({ workflow, purpose: expect.anything() }),
    ]) });
    expect(result).not.toMatchObject({ repoWorkflows: expect.arrayContaining([
      expect.objectContaining({ workflow, title: expect.anything() }),
    ]) });
    expect(result).not.toMatchObject({ repoWorkflows: expect.arrayContaining([
      expect.objectContaining({ path: broken, title: expect.anything() }),
    ]) });
  });

  it('says on which branch and Project the listed files stand, and nothing for a detached checkout or a folder without Git', async () => {
    const list = async (rootPath: string) => {
      const checkout = { projectKey: 'shop', workspace: { serverId: 'home', workspaceId: 'shop-main', machineId: 'machine', rootPath } };
      const { action } = await fixture(rootPath, checkout);
      return { checkout, listed: await action('author', person)({ actionId: 'workflow.definition.list', input: { repositoryOnly: true }, context: person }) };
    };
    const repository = createGitWorkspace();
    const withoutGit = await mkdtemp(join(tmpdir(), 'happier-repo-workflow-'));
    roots.push(repository, withoutGit);
    runGit(repository, ['commit', '--allow-empty', '-m', 'Start']);
    runGit(repository, ['checkout', '-b', 'fix/cart']);
    const onBranch = await list(repository);
    expect(onBranch.listed).toMatchObject({ repoWorkflows: [{ workflow }], repoSource: { branch: 'fix/cart', checkout: onBranch.checkout } });
    runGit(repository, ['checkout', '--detach']);
    for (const rootPath of [repository, withoutGit]) {
      const { listed } = await list(rootPath);
      expect(listed).toMatchObject({ repoWorkflows: [{ workflow }] });
      expect(listed).not.toHaveProperty('repoSource');
    }
  });

  it('reads an approved base in a Project subfolder, including a base that needs fetching', async () => {
    const remote = createGitWorkspace();
    roots.push(remote);
    const parent = await mkdtemp(join(tmpdir(), 'happier-repo-workflow-clone-'));
    roots.push(parent);
    const relativeProject = 'packages/app';
    const upstreamProject = join(remote, relativeProject);
    await mkdir(join(upstreamProject, '.happier/workflows'), { recursive: true });
    await writeFile(join(upstreamProject, path), initial);
    runGit(remote, ['add', '.']);
    runGit(remote, ['commit', '-m', 'Initial base']);
    const present = runGit(remote, ['rev-parse', 'HEAD']);
    const clone = join(parent, 'clone');
    runGit(parent, ['clone', '--no-local', remote, clone]);
    const { open, rows } = await fixture(join(clone, relativeProject));
    const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: parent, controller: pluginReloadController,
      runtimeOptions: { pluginIds: [GIT_PLUGIN.manifest.id] } });
    try {
      const repository = open('author', person);
      const approve = (yaml: string) => rows.set('Bearer author', {
        t: 'plain', v: { project, digestsByPath: { [path]: digest(yaml) } },
      });
      approve(initial);
      await expect(repository.getAtCommit(workflow, present)).resolves.toMatchObject({ commit: present, digest: digest(initial), consent: 'trusted' });

      await writeFile(join(upstreamProject, path), changed);
      runGit(remote, ['commit', '-am', 'New remote base']);
      const missing = runGit(remote, ['rev-parse', 'HEAD']);
      expect(() => runGit(clone, ['cat-file', '-e', missing])).toThrow();
      approve(changed);
      await expect(open('author', person).getAtCommit(workflow, missing)).resolves.toMatchObject({ commit: missing, digest: digest(changed), consent: 'trusted' });
      expect(runGit(clone, ['rev-parse', 'HEAD'])).toBe(present);
    } finally { await plugins.dispose(); }
  });

  it('retains the stored Review origin when a definition update edits a saved or legacy test', async () => {
    const { action } = await fixture();
    const execute = action('author', person);
    const authorGet = () => execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person });
    const legacy = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await authorGet());
    const scenario = { scenarioId: 'ledger', targetId: 'desktop', attempt: 1 };
    const definition = captureWorkflowReviewV1({
      kind: 'review', reviewId: 'review', reviewerId: 'tester', roundOrdinal: 1, scenarios: [scenario],
    }, {
      v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], scenarios: [{ scenarioId: 'ledger', title: 'Ledger' }],
      recordings: [], notCovered: [],
      steps: [{ ...scenario, stepId: 'ready', occurrence: 1, title: 'Ledger ready', verdict: 'passed', verification: 'checked', moments: [],
        actions: [{ actionId: 'browser.automation.check', requestId: 'recorded-check', status: 'succeeded',
          input: { v: 1, automationRequestId: 'recorded-check', browserSessionId: 'recorded-session', viewId: 'recorded-view',
            navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'review' },
            actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } } } }],
      }],
    }).drafts[0]!.definition!;
    const origin = Reflect.get(definition, 'savedFrom');
    expect(origin).toEqual({ reviewId: 'review', expectationId: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await expect(execute({ actionId: 'workflow.definition.update', input: {
      workflow, expectedHash: legacy.digest, definition: { ...legacy.document.definition, savedFrom }, title: 'Edited legacy test',
    }, context: person })).resolves.toMatchObject({ consent: 'trusted' });
    const editedLegacy = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await authorGet());
    expect(editedLegacy.document).toMatchObject({ title: 'Edited legacy test' });
    expect(editedLegacy.document.definition).not.toHaveProperty('savedFrom');

    const reference = 'repo:.happier/workflows/captured.yaml';
    const created = WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(await execute({
      actionId: 'workflow.definition.update', input: { workflow: reference, expectedHash: null, definition, title: 'Captured test' },
      context: person,
    }));
    expect(created).toMatchObject({ workflow: reference, consent: 'trusted' });
    const { savedFrom: _origin, ...edited } = definition as typeof definition & { savedFrom?: unknown };
    const updated = await execute({ actionId: 'workflow.definition.update', input: {
      workflow: reference, expectedHash: created.digest, definition: edited, title: 'Edited test', description: 'Edited description',
    }, context: person });
    expect(updated).toMatchObject({ workflow: reference, consent: 'trusted' });
    const reader = action('reader', person);
    expect(await reader({ actionId: 'workflow.definition.list', input: { repositoryOnly: true }, context: person }))
      .toMatchObject({ repoWorkflows: expect.arrayContaining([
        expect.objectContaining({ workflow: reference, title: 'Edited test', savedFrom: origin }),
      ]) });
    expect(await reader({ actionId: 'workflow.definition.get', input: { workflow: reference }, context: person }))
      .toMatchObject({ document: { definition: { savedFrom: origin } } });
  });

  it.each(['replace', 'remove'] as const)('stores the exact authored YAML when the author can %s a Review origin', async edit => {
    const { open, rootPath, executeFilesystem } = await fixture();
    const withOrigin = (yaml: string, reviewId: string) => yaml.replace('  blocks:',
      `  purpose: test\n  savedFrom: { reviewId: ${reviewId}, expectationId: '${savedFrom.expectationId}' }\n  blocks:`);
    const original = withOrigin(initial, 'review');
    await writeFile(join(rootPath, path), original);
    const replacement = edit === 'replace' ? withOrigin(changed, 'other-review') : changed;
    const yaml = `\uFEFF# Keep this exact text\n${replacement}`;
    const repository = open('author', person);
    await expect(repository.update({ workflow, expectedHash: digest(original), yaml }))
      .resolves.toMatchObject({ digest: digest(yaml), consent: 'trusted' });
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(yaml);
    expect(executeFilesystem.mock.calls.map(([request]) => request.actionId)).toEqual(['daemon.filesystem.readFile', 'daemon.filesystem.writeFile']);
    const [row] = (await repository.list()).entries;
    if (edit === 'replace') expect(row).toMatchObject({ savedFrom: { ...savedFrom, reviewId: 'other-review' } });
    else expect(row).not.toHaveProperty('savedFrom');
  });

  it('reports a missing checkout Workflow as source unavailable', async () => {
    const { action, rootPath } = await fixture();
    await rm(join(rootPath, path));
    await expect(action('author', person)({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'source_unavailable', details: { workflow, path } });
  });

  it('creates a checkout Workflow without an Account copy, trusts the author and reopens the same definition', async () => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const source = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await execute({
      actionId: 'workflow.definition.get', input: { workflow }, context: person,
    }));
    await rm(join(rootPath, '.happier'), { recursive: true });
    const newPath = '.happier/workflows/QA & café.yaml';
    const reference = `repo:${newPath}`;
    const input = { workflow: reference, expectedHash: null, definition: source.document.definition, title: 'QA & café' };
    const saved = await execute({ actionId: 'workflow.definition.update', input: WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse(input), context: person });
    const file = join(rootPath, newPath);
    const yaml = await readFile(file, 'utf8');
    const receipt = { workflow: reference, path: newPath, digest: digest(yaml), consent: 'trusted' };
    expect(saved).toMatchObject(receipt);
    const reopen = action('author', person);
    expect(await reopen({ actionId: 'workflow.definition.get', input: { workflow: reference }, context: person }))
      .toMatchObject({ ...receipt, document: { title: input.title, definition: input.definition }, yaml });
    const earlier = new Date('2001-01-01T00:00:00Z');
    await utimes(file, earlier, earlier);
    expect(await reopen({ actionId: 'workflow.definition.update', input: WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse({ ...input, expectedHash: digest(yaml) }), context: person }))
      .toMatchObject({ digest: digest(yaml) });
    expect((await stat(file)).mtime).toEqual(earlier);
  });

  it('preserves a file that appears before first Save and leaves its trust untouched', async () => {
    const { action, rootPath, rows } = await fixture();
    const execute = action('author', person);
    const newPath = '.happier/workflows/first.yaml';
    const input = { workflow: `repo:${newPath}`, expectedHash: null, yaml: changed };
    await writeFile(join(rootPath, newPath), initial);
    await expect(execute({ actionId: 'workflow.definition.update', input, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_absent' } });
    expect(await readFile(join(rootPath, newPath), 'utf8')).toBe(initial);
    expect(rows.size).toBe(0);
  });

  it.each(['folder/test.yaml', 'folder\\test.yaml', 'a:stream.yaml'])('refuses a nonportable repository name %s', async name => {
    const { action, rows } = await fixture();
    await expect(action('author', person)({ actionId: 'workflow.definition.update', context: person,
      input: { workflow: `repo:.happier/workflows/${name}`, expectedHash: null, yaml: changed },
    })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(rows.size).toBe(0);
  });

  it('leaves a first Save by an Agent for the existing repository review, even after write approval', async () => {
    const { action, rootPath, rows } = await fixture();
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      presentUserApproval: { actionId: 'workflow.definition.update', requestId: 'request', inputDigest: 'verified', decidingAccountId: 'requester' } };
    const newPath = '.happier/workflows/agent.yaml';
    const reference = `repo:${newPath}`;
    const execute = action('requester', context);
    await expect(execute({ actionId: 'workflow.definition.update', input: { workflow: reference, expectedHash: null, yaml: changed }, context }))
      .resolves.toMatchObject({ consent: 'review_required', digest: digest(changed) });
    const file = join(rootPath, newPath);
    expect(await readFile(file, 'utf8')).toBe(changed);
    const earlier = new Date('2001-01-01T00:00:00Z');
    await utimes(file, earlier, earlier);
    await expect(execute({ actionId: 'workflow.definition.update', input: { workflow: reference, expectedHash: digest(changed), yaml: changed }, context }))
      .resolves.toMatchObject({ consent: 'review_required', digest: digest(changed) });
    expect((await stat(file)).mtime).toEqual(earlier);
    expect(rows.size).toBe(0);
  });

  it.each(['scalar locator', 'block locator'] as const)('updates a repository %s without touching surrounding YAML bytes', async style => {
    const { action, rootPath, rows } = await fixture();
    const execute = action('author', person);
    const locatorLines = style === 'scalar locator' ? ["            locator: '#old' # selector"]
      : ['            locator: # selector', '              kind: css', '              selector: "#old"'];
    const yaml = [
      '\uFEFF# workflow comment', 'kind: happier.workflow', 'version: 1', 'definition:',
      '  version: 1', '  purpose: test', '  savedFrom:',
      '    reviewId: review', `    expectationId: '${savedFrom.expectationId}'`,
      '  blocks:', '    - kind: action', '      id: click',
      '      actionId: browser.automation.click', '      input:',
      '        v: {kind: literal, value: 1}',
      '        automationRequestId: {kind: literal, value: click}',
      '        browserSessionId: {kind: literal, value: ledger}',
      '        viewId: {kind: literal, value: ledger}',
      '        navigationGeneration: {kind: literal, value: 0}',
      '        requestedBy: {kind: literal, value: user}',
      '        requesterRef: {kind: literal, value: {kind: user, id: author}}',
      '        actionKind: {kind: literal, value: click}',
      '        payload:',
      '          kind: literal', '          value:', ...locatorLines,
      '            button: left  # click option', '# trailing comment', '',
    ].join('\r\n');
    const file = join(rootPath, path);
    await writeFile(file, yaml);
    const previouslyApproved = style === 'scalar locator';
    const otherPath = '.happier/workflows/another.yaml';
    const otherDigest = digest(initial);
    rows.set('Bearer author', { t: 'plain', v: { project, digestsByPath: {
      [otherPath]: otherDigest, ...(previouslyApproved ? { [path]: digest(yaml) } : {}),
    } } });
    const current = await execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person });
    expect(current).toMatchObject({ workflow, consent: previouslyApproved ? 'trusted' : 'review_required' });
    const opened = WorkflowRepositoryDefinitionGetResultV1Schema.parse(current);
    const [leaf] = opened.document.definition.blocks;
    if (leaf.kind !== 'action') throw new Error('expected_browser_action');
    const edited = { ...leaf, input: { ...leaf.input, payload: { kind: 'literal',
      value: { locator: '#new', button: 'left' } } } };
    const { savedFrom: _origin, ...beforeRepair } = opened.document.definition as
      typeof opened.document.definition & { savedFrom?: unknown };
    const updated = { ...beforeRepair, blocks: [edited] };
    const input = { workflow, expectedHash: opened.digest, definition: updated, locatorEdits: ['click'] };
    const unrelatedChange = { ...input, definition: { ...updated, blocks: [
      { ...edited, input: { ...edited.input, payload: { kind: 'literal', value: { locator: '#new', button: 'right' } } } },
    ] } };
    await expect(execute({ actionId: 'workflow.definition.update', input: unrelatedChange, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(await readFile(file, 'utf8')).toBe(yaml);
    await expect(execute({ actionId: 'workflow.definition.update', input, context: person }))
      .resolves.toMatchObject({ workflow, consent: 'trusted' });
    const output = await readFile(file, 'utf8');
    const expectedLocator = style === 'scalar locator' ? '            locator: "#new" # selector'
      : '            locator: # selector\r\n              "#new"';
    expect(output).toBe(yaml.replace(locatorLines.join('\r\n'), expectedLocator));
    await expect(execute({ actionId: 'workflow.definition.update', input, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(await readFile(file, 'utf8')).toBe(output);
    expect(rows.get('Bearer author')).toMatchObject({ t: 'plain', v: { project, digestsByPath: {
      [otherPath]: otherDigest, [path]: digest(output),
    } } });
    const reopen = action('author', person);
    await expect(reopen({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .resolves.toMatchObject({ workflow, digest: digest(output), consent: 'trusted' });
    await writeFile(file, output + '# external edit');
    await expect(action('author', person)({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .resolves.toMatchObject({ workflow, consent: 'changed_since_approved' });
  });

  it.each(['yaml', 'definition'] as const)('opens a saved stale comparison and refuses an uncorrected %s save', async format => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const file = join(rootPath, path);
    const stale = document('Check the threshold')
      .replace('  blocks:', '  inputs: [{name: threshold, valueType: string, default: "5", required: false}]\n  blocks:')
      .replace('      document:', '      onlyWhen: {kind: compare, operator: eq, left: {kind: input, name: threshold}, right: {kind: literal, value: 5}}\n      document:');
    await writeFile(file, stale);
    const get = () => execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person });
    const opened = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await get());
    const [leaf] = opened.document.definition.blocks;
    if (leaf?.kind !== 'wait' || leaf.onlyWhen?.kind !== 'compare') throw new Error('Expected the saved comparison');
    expect(leaf.onlyWhen.right).toEqual({ kind: 'literal', value: 5 });
    const save = (yaml: string, definition: typeof opened.document.definition) => execute({
      actionId: 'workflow.definition.update', context: person,
      input: { workflow, expectedHash: opened.digest, ...(format === 'yaml' ? { yaml } : { definition }) },
    });
    await expect(save(stale, opened.document.definition)).resolves.toMatchObject({
      ok: false, errorCode: 'invalid_input', details: { issues: [{ code: 'invalid_condition', blockId: leaf.id }] },
    });
    expect(await readFile(file, 'utf8')).toBe(stale);
    await expect(save(stale.replace('value: 5}', 'value: "5"}'), {
      ...opened.document.definition, blocks: [{ ...leaf, onlyWhen: { ...leaf.onlyWhen, right: { kind: 'literal', value: '5' } } }],
    })).resolves.toMatchObject({ workflow });
    await expect(get()).resolves.toMatchObject({ document: { definition: { blocks: [
      { onlyWhen: { right: { kind: 'literal', value: '5' } } },
    ] } } });
  });

  it('preserves invalid YAML diagnostics through the real Workflow Action executor on open and save', async () => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const yaml = 'kind: happier.workflow\nversion: 1\nversion: 1\n';
    await writeFile(join(rootPath, path), yaml);
    await expect(execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input', details: {
        code: 'workflow_document_invalid_yaml', yaml, yamlLocation: { line: 3, column: 1 },
      } });
    await expect(execute({ actionId: 'workflow.definition.update', input: { workflow, expectedHash: digest(yaml), yaml }, context: person }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input', details: {
        code: 'workflow_document_invalid_yaml', yamlLocation: { line: 3, column: 1 },
      } });
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(yaml);
  });

  it('retains the first malformed repository source for explicit repair with its original digest', async () => {
    const { action, open, rootPath, rows } = await fixture();
    const execute = action('author', person);
    const yaml = 'kind: happier.workflow\nversion: 1\ntitle: Old broken title\ndescription: Old broken description\nversion: 1\n';
    await writeFile(join(rootPath, path), yaml);
    await expect(open('author', person).getEditable(workflow))
      .rejects.toMatchObject({ code: 'invalid_input', details: {
        code: 'workflow_document_invalid_yaml', workflow, path, digest: digest(yaml), yaml,
        yamlLocation: { line: 5, column: 1 },
      } });
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(yaml);
    expect(rows.size).toBe(0);
    const repaired = document('Repaired step').replace('version: 1\ndefinition:',
      'version: 1\ntitle: Repaired title\ndescription: |\n  Repaired first line\n  Repaired second line\ndefinition:');
    await expect(execute({ actionId: 'workflow.definition.update', input: {
      workflow, expectedHash: digest(yaml), yaml: repaired,
    }, context: person })).resolves.toMatchObject({ workflow, digest: digest(repaired) });
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(repaired);
    expect(await execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .toMatchObject({ document: { title: 'Repaired title', description: 'Repaired first line\nRepaired second line\n' } });
  });

  it('keeps authored details when repairing a semantically invalid repository definition', async () => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const opened = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await execute({
      actionId: 'workflow.definition.get', input: { workflow }, context: person,
    }));
    const invalid = JSON.stringify({ ...opened.document, title: 'Repair title', description: 'Repair description',
      definition: { ...opened.document.definition, blocks: [opened.document.definition.blocks[0], opened.document.definition.blocks[0]] } });
    await writeFile(join(rootPath, path), invalid);
    await expect(execute({ actionId: 'workflow.definition.update', input: WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse({
      workflow, expectedHash: digest(invalid), definition: opened.document.definition,
    }), context: person })).resolves.toMatchObject({ workflow });
    expect(await execute({ actionId: 'workflow.definition.get', input: { workflow }, context: person }))
      .toMatchObject({ document: { title: 'Repair title', description: 'Repair description', definition: opened.document.definition } });
  });

  it('keeps current authored details when later definition updates omit either field and reopens them', async () => {
    const { action } = await fixture();
    const execute = action('author', person);
    const read = async () => WorkflowRepositoryDefinitionGetResultV1Schema.parse(await execute({
      actionId: 'workflow.definition.get', input: { workflow }, context: person,
    }));
    let opened = await read();
    const save = async (details: { title?: string; description?: string }) => {
      await execute({ actionId: 'workflow.definition.update', input: WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse({
        workflow, expectedHash: opened.digest, definition: opened.document.definition, ...details,
      }), context: person });
      opened = await read();
    };
    await save({ title: 'First title', description: 'First description' });
    await save({ title: 'Second title', description: 'Second description' });
    await save({});
    expect(opened.document).toMatchObject({ title: 'Second title', description: 'Second description' });
    await save({ title: 'Third title' });
    expect(opened.document).toMatchObject({ title: 'Third title', description: 'Second description' });
    await save({ description: 'Third description' });
    expect(opened.document).toMatchObject({ title: 'Third title', description: 'Third description' });
  });

  it('opens positional cleanup read-only and preserves the file when save is refused', async () => {
    const { open, rootPath } = await fixture();
    const legacy = `${initial}    - kind: wait\n      id: cleanup\n      runWhen: always\n      document: {text: Clean, references: [], attachments: []}\n    - kind: wait\n      id: next\n      document: {text: Continue, references: [], attachments: []}\n`;
    const absolutePath = join(rootPath, path);
    await writeFile(absolutePath, legacy);
    const owner = open('author', person);
    await expect(owner.getEditable(workflow)).resolves.toMatchObject({
      digest: digest(legacy), yaml: legacy, editability: { kind: 'read_only', issue: { code: 'legacy_run_when_requires_manual_migration' } },
    });
    expect(await readFile(absolutePath, 'utf8')).toBe(legacy);
    await expect(owner.get(workflow)).resolves.toMatchObject({ document: { definition: { blocks: [
      { id: 'review' }, { id: 'cleanup', runWhen: 'always' }, { id: 'next' },
    ] } } });

    await expect(owner.update({ workflow, expectedHash: digest(legacy), yaml: legacy })).rejects.toMatchObject({
      code: 'invalid_input', details: { issues: [{ code: 'legacy_run_when_requires_manual_migration', blockId: 'cleanup' }] },
    });
    expect(await readFile(absolutePath, 'utf8')).toBe(legacy);
  });

  it.each(['agent', 'mcp'] as const)('leaves %s-written bytes for review even with existing person approval', async surface => {
    const { open, rootPath, rows } = await fixture();
    const delegated: ActionExecutorContext = { surface, authority: 'account_automation',
      presentUserApproval: { actionId: 'workflow.definition.update', requestId: 'request', inputDigest: 'verified', decidingAccountId: 'requester' } };
    await expect(open('requester', delegated).update({ workflow, expectedHash: digest(initial), yaml: changed }))
      .resolves.toMatchObject({ consent: 'review_required', digest: digest(changed) });
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(changed);
    expect(rows.size).toBe(0);
    await expect(open('requester', person).get(workflow)).resolves.toMatchObject({ consent: 'review_required', digest: digest(changed) });
  });

  it('trusts the guarded write receipt for its author and leaves the peer requiring review', async () => {
    const { open, rootPath, rows } = await fixture();
    const owner = open('author', person);
    const opened = await owner.get(workflow);
    const details = { title: 'Repository review', description: 'Read this first.\nThen continue.' };
    const saved = await owner.update(WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse({
      workflow, expectedHash: opened.digest, definition: opened.document.definition, ...details,
    }));
    expect(saved).toMatchObject({ consent: 'trusted', digest: digest(await readFile(join(rootPath, path), 'utf8')) });
    expect(rows.get('Bearer author')).toEqual({ t: 'plain', v: { project, digestsByPath: { [path]: saved.digest } } });
    await expect(open('author', person).get(workflow)).resolves.toMatchObject({
      consent: 'trusted', document: { ...details, definition: opened.document.definition },
    });
    await expect(open('peer', person).get(workflow)).resolves.toMatchObject({ consent: 'review_required' });
  });

  it('preserves the writer conflict and grants no trust for a stale save', async () => {
    const { open, rootPath, rows } = await fixture();
    await writeFile(join(rootPath, path), document('Concurrent checkout edit'));
    await expect(open('author', person).update({ workflow, expectedHash: digest(initial), yaml: changed }))
      .rejects.toMatchObject({ code: 'currentness_conflict', details: { errorCode: 'hash_mismatch' } });
    expect(rows.size).toBe(0);
    expect(await readFile(join(rootPath, path), 'utf8')).toBe(document('Concurrent checkout edit'));
  });

  it('keeps unchanged trusted bytes and preserves the writer’s missing-file conflict', async () => {
    const { open, rootPath } = await fixture();
    const absolutePath = join(rootPath, path);
    const yamlWithByteOrderMark = `\uFEFF${changed}`;
    await open('author', person).update({ workflow, expectedHash: digest(initial), yaml: yamlWithByteOrderMark });
    const saved = await open('author', person).get(workflow);
    expect(saved.yaml).toBe(yamlWithByteOrderMark);
    const unchanged = { workflow, expectedHash: saved.digest, yaml: saved.yaml };
    const earlier = new Date('2001-01-01T00:00:00Z');
    await utimes(absolutePath, earlier, earlier);

    await expect(open('author', person).update(unchanged)).resolves.toMatchObject({ consent: 'trusted' });
    expect((await stat(absolutePath)).mtime).toEqual(earlier);

    await rm(absolutePath);
    await expect(open('author', person).update(unchanged))
      .rejects.toMatchObject({ code: 'currentness_conflict', details: { errorCode: 'expected_file_missing' } });
  });

  it('returns a save conflict when a descriptionless Workflow is deleted after opening', async () => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const opened = WorkflowRepositoryDefinitionGetResultV1Schema.parse(await execute({
      actionId: 'workflow.definition.get', input: { workflow }, context: person,
    }));
    expect(opened.document.description).toBeUndefined();
    await rm(join(rootPath, path));

    await expect(execute({ actionId: 'workflow.definition.update', context: person,
      input: WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse({
        workflow, expectedHash: opened.digest, definition: opened.document.definition,
      }) }))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_missing' } });
    await expect(stat(join(rootPath, path))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads repository workflow files concurrently during list while preserving order and per-file refusal', async () => {
    const { rootPath } = await fixture();
    const names = Array.from({ length: 12 }, (_, idx) => `wf-${String(idx).padStart(2, '0')}.yaml`);
    await Promise.all(names.map((name, idx) => writeFile(
      join(rootPath, '.happier/workflows', name),
      idx === 4 ? 'not: [valid: yaml' : document(`Workflow ${idx}`),
    )));
    let inFlight = 0;
    let peakInFlight = 0;
    const repo = createRepositoryWorkflowDefinitions({
      rootPath,
      project,
      trust: createProjectSetupTrustClient({ credentials: { token: 'author', encryption: null }, serverHttpBaseUrl: 'https://home.example' }),
      context: person,
      executeFilesystem: async ({ actionId, input }) => {
        if (actionId === 'daemon.filesystem.listDirectory') {
          return {
            success: true,
            entries: names.map(name => ({ name, type: 'file' as const })),
            truncated: false,
          };
        }
        if (actionId === 'daemon.filesystem.readFile') {
          const targetPath = (input as { path: string }).path;
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          try {
            await new Promise(resolve => setTimeout(resolve, 15));
            if (targetPath.endsWith('wf-07.yaml')) {
              return { success: false, error: 'Permission denied', errorCode: 'EACCES' };
            }
            const content = await readFile(join(rootPath, targetPath));
            return { success: true, content: content.toString('base64') };
          } finally {
            inFlight -= 1;
          }
        }
        throw new Error(`Unexpected actionId: ${actionId}`);
      },
    });

    const listed = await repo.list();
    expect(peakInFlight).toBeGreaterThan(1);
    expect(listed.entries.map(e => e.path)).toEqual(names.map(name => `.happier/workflows/${name}`));
    expect(listed.entries[4]?.status).toBe('invalid');
    expect(listed.entries[7]).toMatchObject({ status: 'unavailable', errorCode: 'EACCES' });
    expect(listed.entries[0]?.status).toBe('available');
  });

  it.each(['inline', 'repository'] as const)('validates supplied inputs for a %s Workflow definition', async sourceKind => {
    const { action, rootPath } = await fixture();
    const execute = action('author', person);
    const definition = {
      version: 1 as const,
      inputs: [
        { name: 'scope', valueType: 'string', required: true, enum: ['local', 'project'] },
        { name: 'count', valueType: 'number', required: false, default: 1 },
      ],
      blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }],
    };
    await writeFile(join(rootPath, path), JSON.stringify({ kind: 'happier.workflow', version: 1, definition }));
    const source = sourceKind === 'inline' ? { definition } : { workflow };
    const validate = (inputs?: Record<string, string>) => execute({
      actionId: 'workflow.validate', context: person,
      input: { ...source, ...(inputs === undefined ? {} : { inputs }) },
    });
    await expect(validate()).resolves.toMatchObject({ valid: true, issues: [], targetValidation: 'not_requested' });
    await expect(validate({ scope: 'local' })).resolves.toMatchObject({ valid: true, issues: [] });
    for (const { inputs, name, code } of [
      { inputs: { scope: 'remote' }, name: 'scope', code: 'invalid_input' },
      { inputs: { scope: 'local', count: 'one' }, name: 'count', code: 'invalid_input' },
      { inputs: { scope: 'local', extra: 'unexpected' }, name: 'extra', code: 'invalid_input' },
      { inputs: {}, name: 'scope', code: 'missing_reference' },
    ] as const) {
      await expect(validate(inputs)).resolves.toMatchObject({
        valid: false, issues: [{ code, path: `/inputs/${name}`, severity: 'error' }],
      });
    }
  });

  it('refuses invalid YAML and invalid UTF-8 in get() and returns the strict DTO for valid files', async () => {
    const { open, rootPath } = await fixture();
    const valid = await open('author', person).get(workflow);
    expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(valid)).toEqual(valid);

    const invalidYaml = 'kind: happier.workflow\nversion: 1\nversion: 1\n';
    await writeFile(join(rootPath, path), invalidYaml);
    await expect(open('author', person).get(workflow)).rejects.toMatchObject({
      code: 'invalid_input',
      details: { code: 'workflow_document_invalid_yaml', yaml: invalidYaml, yamlLocation: { line: 3, column: 1 } },
    });

    await writeFile(join(rootPath, path), Buffer.from([0xff, 0xfe]));
    await expect(open('author', person).get(workflow)).rejects.toMatchObject({
      code: 'invalid_input',
      details: { code: 'workflow_document_invalid_yaml', issues: [] },
    });
  });
});
