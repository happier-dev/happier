import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

// test-policy-boundary: the controlling terminal is an OS device; a CLI child with
// stdin from /dev/null and no /dev/tty is the non-interactive shape under test.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: () => {
      throw Object.assign(new Error('ENXIO'), { code: 'ENXIO' });
    },
  };
});

// Load presentation before the tests replace process terminal streams.
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';

import { describeActionSummaryPrompt } from './approvalPrompt';
import { createCliActionApprovalPresenter } from './createCliActionApprovalPresenter';
import { printActionCliSuccessWarning } from './commandPresentation';

it('puts Project variable names in the CLI approval question', async () => {
  const prompt = await describeActionSummaryPrompt('projects.setup.set', () => ({
    projectRef: { serverId: 'home', projectKey: 'project' },
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' },
    expectedRevision: 'absent',
    intent: { kind: 'addVariableNames', names: ['BUILD_KEY', 'DEPLOY_TOKEN'] },
  }), 'Approve this Action?');
  expect(prompt).toContain('BUILD_KEY, DEPLOY_TOKEN');
  expect(prompt).not.toContain('addVariableNames');
});

it('reports names already present alongside the successful setup result', async () => {
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  await printActionCliSuccessWarning('projects.setup.set', {
    ok: true, revision: 1, addedNames: [],
    alreadyPresentNames: ['BUILD_KEY'],
  });
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining('BUILD_KEY'));
});

const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stderrTty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
const stdin = Object.getOwnPropertyDescriptor(process, 'stdin');
const stderr = Object.getOwnPropertyDescriptor(process, 'stderr');

function installInteractiveTerminal(input: PassThrough, output: PassThrough): void {
  Object.defineProperties(process, {
    stdin: { configurable: true, value: input },
    stderr: { configurable: true, value: output },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  if (stdin) Object.defineProperty(process, 'stdin', stdin);
  else Reflect.deleteProperty(process, 'stdin');
  if (stderr) Object.defineProperty(process, 'stderr', stderr);
  if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
  if (stderrTty) Object.defineProperty(process.stderr, 'isTTY', stderrTty);
  else Reflect.deleteProperty(process.stderr, 'isTTY');
});

describe('CLI Action approval presenter', () => {
  it('shows the reviewed Project inheritance consequence before accepting a terminal answer', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
    const present = createCliActionApprovalPresenter({
      actionId: 'projects.setup.set', json: false, envelopeKind: 'actions_invoke', approve: true,
    });
    let written = '';
    try {
      const prompted = new Promise<'prompt'>(resolve => output.on('data', (chunk: Buffer) => {
        written += chunk.toString();
        if (written.includes('[y/N]')) resolve('prompt');
      }));
      const pending = present('approval_setup', controller.signal, decide, async () => ({
        summary: "BUILD_KEY.\n\nIf the Project has other keys, they will be used again.",
        actionArgs: { intent: { kind: 'addVariableNames', names: ['BUILD_KEY'] } },
      }));
      expect(await Promise.race([prompted, Promise.resolve(pending).then(() => 'settled')])).toBe('prompt');
      expect(stripVTControlCharacters(written)).toContain("If the Project has other keys, they will be used again.");
      expect(written).toContain('BUILD_KEY');
      expect(decide).not.toHaveBeenCalled();
      input.write('y\r');
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  const workflowReview = {
    actionId: 'workflow.run.start' as const,
    input: { runId: 'the-reviewed-run' },
    context: {},
    preview: {
      requesterCredentialDisclosure: {
        machineId: 'selected-machine', custodian: { accountId: 'other-account', displayName: 'Machine operator' },
        fullSignIn: true,
      },
    },
  };

  it('uses --yes only for a prepared Workflow Start with its exact disclosure', async () => {
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    const present = createCliActionApprovalPresenter({
      actionId: workflowReview.actionId, json: false, envelopeKind: 'actions_invoke', approve: true,
    }).presentPreparedWorkflowStart;
    expect(present, 'prepared Workflow confirmation').toBeTypeOf('function');
    await expect(present?.(workflowReview)).resolves.toBe(true);
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/the-reviewed-run.*selected-machine.*Machine operator/));
    expect(output).toHaveBeenLastCalledWith(expect.stringContaining('your full sign-in'));
    const { requesterCredentialDisclosure } = workflowReview.preview;
    await expect(present?.({ ...workflowReview, preview: {
      requesterCredentialDisclosure: { ...requesterCredentialDisclosure, fullSignIn: false } } })).resolves.toBe(true);
    expect(output).toHaveBeenLastCalledWith(expect.stringContaining('a sign-in limited to this Run'));
    await expect(present?.({ ...workflowReview, preview: undefined }))
      .rejects.toMatchObject({ errorCode: 'approval_context_unavailable' });
  });

  it('tells an unattended caller how to review a changed repository Workflow', async () => {
    const present = createCliActionApprovalPresenter({
      actionId: workflowReview.actionId, json: false, envelopeKind: 'actions_invoke', approve: true,
    }).presentPreparedWorkflowStart;
    expect(present, 'prepared Workflow confirmation').toBeTypeOf('function');
    const path = '.happier/workflows/release.yaml';
    const file = {
      workflow: `repo:${path}`, path, digest: 'b'.repeat(64), consent: 'changed_since_approved',
      document: { kind: 'happier.workflow', version: 1, definition: { version: 1,
        blocks: [{ kind: 'wait', id: 'check', document: { text: 'Review the revised plan' } }] } },
      yaml: 'kind: happier.workflow\n',
    };
    await expect(present?.({ ...workflowReview, preview: {
      ...workflowReview.preview,
      hostReviewedContent: { repositoryWorkflowReview: { files: [file] } },
    } })).rejects.toMatchObject({
      errorCode: 'action_interactive_review_required',
      effectAttempted: false,
      message: expect.stringMatching(/review.*(?:file|workflow).*--yes/i),
    });
  });

  it.each([workflowReview.actionId, 'review.start'])('asks before confirming the Workflow Start prepared by %s and accepts an ordinary terminal y', async actionId => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    try {
      const present = createCliActionApprovalPresenter({
        actionId, json: false, envelopeKind: 'actions_invoke',
      }).presentPreparedWorkflowStart;
      expect(present, 'prepared Workflow confirmation').toBeTypeOf('function');
      let written = '';
      const prompted = new Promise<'prompt'>(resolve => output.on('data', chunk => {
        written += chunk.toString();
        if (stripVTControlCharacters(written).includes('[y/N]')) resolve('prompt');
      }));
      const pending = present?.({ ...workflowReview, context: { signal: controller.signal } });
      expect(await Promise.race([prompted, Promise.resolve(pending).then(() => 'settled')])).toBe('prompt');
      input.write('y\r');
      await expect(pending).resolves.toBe(true);
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  it.each([
    {
      review: { platformRollback: {
        environment: { id: 'env', name: 'Production' },
        revision: { kind: 'repository', sha: 'a'.repeat(40) },
        replaces: { deploymentId: 'serving', revision: { kind: 'repository', sha: 'b'.repeat(40) } },
        platformName: 'Vercel', providerResourceId: 'project', providerEnvironment: 'production', data: 'keep',
      }, providerReview: {} },
      target: /Vercel.*project.*production/s, data: 'Keep current data',
    },
    {
      review: {
        inspection: 'complete', services: [], risks: [],
        machineId: 'own-machine', environment: { id: 'env', name: 'Production' },
        revision: { kind: 'repository', sha: 'a'.repeat(40) },
        replaces: { deploymentId: 'serving', revision: { kind: 'repository', sha: 'b'.repeat(40) } },
        target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
        rollbackData: 'restoreBackup',
      },
      target: /own-machine/, data: 'Replace current data with the selected backup',
    },
  ])('shows Rollback versions, target and $data before asking', async ({ review, target, data }) => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let written = '';
    output.on('data', (chunk: Buffer) => { written += chunk.toString(); });
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
    const present = createCliActionApprovalPresenter({
      actionId: 'deployments.rollback', json: false, envelopeKind: 'actions_invoke',
    });
    try {
      const prompted = new Promise<'prompt'>(resolve => {
        output.on('data', () => {
          if (written.includes('[y/N]')) resolve('prompt');
        });
      });
      const pending = present('approval_rollback', controller.signal, decide, async () => ({ deploymentReview: review }));
      const observed = await Promise.race([prompted, Promise.resolve(pending).then(() => 'settled')]);
      const displayed = stripVTControlCharacters(written);
      const decisionsBeforeAnswer = decide.mock.calls.length;
      if (observed === 'prompt') input.write('y\r');
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(displayed).toMatch(/Production.*aaaaaaa.*bbbbbbb/s);
      expect(displayed).toMatch(target);
      expect(displayed).toContain(data);
      expect(decisionsBeforeAnswer).toBe(0);
      expect(decide).toHaveBeenCalledWith('approve');
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  it.each(['machines.managed.delete', 'machines.reboot'])('shows partial Machine references before asking for %s', async actionId => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
    const present = createCliActionApprovalPresenter({ actionId, json: false, envelopeKind: 'actions_invoke' });
    const partial = { homeId: 'home', coverage: 'partial', references: [], failureCause: {
      phase: 'project.requester_admission', errorClass: 'Error', errorCode: 'project_requester_authority_unavailable',
      httpStatus: null, nativeErrorReason: 'signed_root_projection',
    } };
    const preview = actionId === 'machines.managed.delete'
      ? { machineReferences: { ...partial, machineId: null, unavailable: ['requester_authority'] } }
      : { machineRebootReview: { kind: 'machineReboot', deploymentReferences: { ...partial, machineId: 'machine', nextCursor: null } } };
    let written = '';
    try {
      const prompted = new Promise<void>(resolve => output.on('data', (chunk: Buffer) => {
        written += chunk.toString();
        if (written.includes('[y/N]')) resolve();
      }));
      const pending = present('approval_references', controller.signal, decide, async () => preview);
      await prompted;
      const displayed = stripVTControlCharacters(written);
      expect(decide).not.toHaveBeenCalled();
      input.write('y\r');
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(displayed).toContain('Machine references could not be fully checked');
      expect(displayed).toContain('project_requester_authority_unavailable');
      expect(displayed).toContain('signed_root_projection');
      expect(decide).toHaveBeenCalledWith('approve');
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  it('prints owned shared Environment losses before a CLI approval', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(message => { logs.push(String(message)); });
    const decide = vi.fn(async () => {
      expect(logs.join('\n')).toContain('Shared staging will be deleted. 1 other member will lose access.');
      return { ok: true as const, result: {} };
    });
    const present = createCliActionApprovalPresenter({ actionId: 'home.accounts.delete', json: false,
      envelopeKind: 'actions_invoke', approve: true });
    await expect(present('erasure', new AbortController().signal, decide, async () => ({
      accountErasure: { sharedEnvironments: [{ environmentId: 'staging', name: 'Shared staging', memberCount: 1 }] },
    }))).resolves.toMatchObject({ ok: true });
    expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
  });

  it('says which deployed apps stay behind before a CLI approval of the person’s own Account deletion', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(message => { logs.push(String(message)); });
    const decide = vi.fn(async () => {
      expect(logs).toContain('Shop · Production may keep running on computer machine-1.');
      expect(logs).toContain('Blog · Production may stay at Vercel and keep costing money.');
      expect(logs.filter(line => line.includes('Docker'))).toHaveLength(1);
      return { ok: true as const, result: {} };
    });
    const present = createCliActionApprovalPresenter({ actionId: 'account.delete', json: false,
      envelopeKind: 'actions_invoke', approve: true });
    await expect(present('erasure', new AbortController().signal, decide, async () => ({
      accountErasure: { sharedEnvironments: [], remainingDeployments: [
        { environmentId: 'shop', targetLinkId: 'l1', targetKind: 'ownServer', name: 'Shop · Production', place: 'computer', machineIds: ['machine-1'] },
        { environmentId: 'blog', targetLinkId: 'l2', targetKind: 'vercel', name: 'Blog · Production', place: 'platform' },
      ] },
    }))).resolves.toMatchObject({ ok: true });
    expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
  });

  it('tells an administrator, before and after, that another person’s apps may stay, without advice for a computer that isn’t theirs', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(message => { logs.push(String(message)); });
    const present = createCliActionApprovalPresenter({ actionId: 'home.accounts.delete', json: false,
      envelopeKind: 'actions_invoke', approve: true });
    await present('erasure', new AbortController().signal, async () => ({ ok: true as const, result: {} }), async () => ({}));
    await printActionCliSuccessWarning('home.accounts.delete', { status: 'deleted', deploymentsMayRemain: true });
    expect(logs.filter(line => line.includes('Apps this person deployed may keep running'))).toHaveLength(2);
    expect(logs.join('\n')).not.toContain('Docker');
  });

  it('says after account.delete that deployed apps may still run', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(message => { logs.push(String(message)); });
    await printActionCliSuccessWarning('account.delete', { status: 'deleted', unconfirmedExternalSteps: [] });
    expect(logs).toEqual([]);
    await printActionCliSuccessWarning('account.delete', { status: 'deleted', deploymentsMayRemain: true });
    expect(logs.join('\n')).toContain('Deployed apps may still be running');
  });

  it.each(['home.accounts.disable', 'teams.directory.sources.remove', 'teams.members.remove', 'teams.members.suspend', 'teams.members.role.set'] as const)(
    'prints the encrypted Team items that lock before a CLI approval of %s', async actionId => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(message => { logs.push(String(message)); });
    const decide = vi.fn(async () => {
      expect(logs).toContain('After this, nobody who manages Studio can open 1 encrypted item. It opens again when the person who holds the key is back.');
      expect(logs).toContain('  item artifact-1');
      return { ok: true as const, result: {} };
    });
    const present = createCliActionApprovalPresenter({ actionId, json: false,
      envelopeKind: 'actions_invoke', approve: true });
    await expect(present('disable', new AbortController().signal, decide, async () => ({ teamArtifactCustody: {
      status: 'known', items: [{ artifactId: 'artifact-1', teamId: 'team-1', kind: null }], teamNames: { 'team-1': 'Studio' } },
    }))).resolves.toMatchObject({ ok: true });
    expect(decide).toHaveBeenCalledExactlyOnceWith('approve');
  });

  it('cancels the originating wait on terminal Ctrl+C without deciding the durable approval', async () => {
    // Exercise the real readline/confirmation path over the stdio boundary.
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: { done: true } }));
    const present = createCliActionApprovalPresenter({
      actionId: 'session.stop', json: false, envelopeKind: 'actions_invoke',
    });
    const answer = async (value: string) => {
      const prompted = new Promise<void>(resolve => output.once('data', () => resolve()));
      const pending = present('approval_ctrl_c', controller.signal, decide);
      await prompted;
      input.write(value);
      return await pending;
    };

    try {
      // The same terminal can answer normally before the interruption case.
      await expect(answer('y\r')).resolves.toEqual({ ok: true, result: { done: true } });
      expect(decide).toHaveBeenCalledWith('approve');
      decide.mockClear();

      await expect(answer('\u0003')).resolves.toEqual({
        ok: false, errorCode: 'cancelled', error: 'cancelled',
      });
      expect(controller.signal.aborted).toBe(false);
      expect(decide).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  it('names what can’t be undone in its one question, without sending the person to the App', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ask = async (actionId: string, actionInput: unknown, answer: string) => {
      let shown = '';
      const prompted = new Promise<void>(resolve => output.on('data', chunk => {
        shown += String(chunk);
        if (shown.includes('[y/N]')) resolve();
      }));
      const pending = createCliActionApprovalPresenter({ actionId, json: false, envelopeKind: 'secrets_delete',
        getInput: () => actionInput,
        readTargetName: async reference => reference.kind === 'savedSecret' ? 'Work key' : undefined,
      })('approval_1', new AbortController().signal, async decision => ({ ok: true, result: { decision } }));
      await prompted;
      input.write(answer);
      const outcome = await pending;
      output.removeAllListeners('data');
      return { shown: stripVTControlCharacters(shown), outcome };
    };
    try {
      const secret = await ask('secrets.delete', { secretId: 'secret-1', expectedUpdatedAt: 4 }, 'y\r');
      expect(secret.shown).toContain('Work key');
      expect(secret.outcome).toEqual({ ok: true, result: { decision: 'approve' } });
      const environment = await ask('deployments.environments.delete', { environmentId: 'staging-1', serverId: 'home', expectedRevision: 2 }, 'n\r');
      expect(environment.shown).toContain('staging-1');
      expect(environment.outcome).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
      expect(stderr).not.toHaveBeenCalled();
    } finally { input.destroy(); output.destroy(); }
  });

  it('says what network and which Actions a page gets before a person says yes', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    const ask = async (actionId: string, prepared: unknown, typed: unknown = prepared) => {
      let shown = '';
      const prompted = new Promise<void>(resolve => output.on('data', chunk => {
        shown += String(chunk);
        if (shown.includes('[y/N]')) resolve();
      }));
      const pending = createCliActionApprovalPresenter({ actionId, json: false, envelopeKind: 'approval', getInput: () => typed,
      })('approval_1', new AbortController().signal, async decision => ({ ok: true, result: { decision } }), async () => ({ actionId, actionArgs: prepared }));
      await prompted;
      input.write('n\r');
      await pending;
      output.removeAllListeners('data');
      return stripVTControlCharacters(shown);
    };
    const page = (requestedCapabilities: unknown) => ({ kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<p>Messages</p>'), requestedCapabilities });
    const visual = (source: unknown) => ({ sessionId: 'session-1', destination: 'board', itemId: 'look-up', item: { title: 'Look up messages', source } });
    try {
      // A copied visual names only its source; the Home fills in the page.
      const acting = await ask('session.board.item.upsert', visual(page({ network: 'none', hostMethods: ['executeAction'], actions: ['session.messages.recent.get', 'session.archive'] })),
        { sessionId: 'session-1', destination: 'board', itemId: 'look-up', copySource: { sessionId: 'session-2', itemId: 'look-up' } });
      expect(acting).toContain('Look up messages');
      expect(acting).toContain('Network: No network access');
      expect(acting).toContain('Actions: Archive Session \u00b7 Get recent messages');
      const reading = await ask('session.board.item.upsert', visual(page({ network: 'none' })));
      expect(reading).toContain('Network: No network access');
      expect(reading).not.toContain('Actions:');
      const saved = await ask('widgets.definition.create', { definition: { name: 'Look up', body: page({ network: 'none', hostMethods: ['executeAction'], actions: ['session.archive'] }) } });
      expect(saved).toContain('Actions: Archive Session');
      const placed = await ask('home.hub.layout.update', { intent: { kind: 'widget_add', instance: { v: 1, id: 'look-up', bindings: {},
        definition: { kind: 'artifact', artifactId: 'saved' }, networkOverride: { network: 'open' } } },
        expectedPages: [{ artifactId: 'saved', network: { network: 'open' }, requestedCapabilities: { hostMethods: ['executeAction'], actions: ['session.archive'] } }] });
      expect(placed).toContain('Network: Any site');
      expect(placed).toContain('Actions: Archive Session');
      // Without the prepared page nobody is asked here; the App shows it.
      const notice = vi.spyOn(console, 'error').mockImplementation(() => {});
      const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
      await expect(createCliActionApprovalPresenter({ actionId: 'session.board.item.upsert', json: false, envelopeKind: 'approval',
        getInput: () => visual(page({ network: 'none' })) })('approval_2', new AbortController().signal, decide, async () => undefined)).resolves.toBeUndefined();
      expect(notice).toHaveBeenCalledWith(expect.stringContaining('approval_2'));
      expect(decide).not.toHaveBeenCalled();
    } finally { input.destroy(); output.destroy(); }
  });

  it('leaves the approval open for another surface when no terminal can answer it', async () => {
    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      configurable: true,
    });
    Object.defineProperty(process.stderr, 'isTTY', {
      value: false,
      configurable: true,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));

    const outcome = await createCliActionApprovalPresenter({
      actionId: 'session.stop',
      json: true,
      envelopeKind: 'actions_invoke',
    })('approval_1', new AbortController().signal, decide);

    // No decision is recorded: the request stays pending and decidable elsewhere.
    expect(decide).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });

  it.each(['machines.access.grant.set', 'machines.access.grant.remove', 'machines.access.leave', MACHINE_REMOVE_ACTION_ID_V1])(
    'leaves %s pending for the owner when a terminal credential passes --yes', async actionId => {
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
      const claims = { sub: 'owner', tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } };
      const credentialToken = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
      const options = { actionId, credentialToken, json: false, envelopeKind: 'actions_invoke', approve: true };
      const present = createCliActionApprovalPresenter(options);

      await expect(present('approval_machine_access', new AbortController().signal, decide)).resolves.toBeUndefined();
      expect(decide).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/Awaiting approval approval_machine_access.*approve in the app/));
    },
  );

  it('records an explicit approval without prompting when the caller passed --yes', async () => {
    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      configurable: true,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const decide = vi.fn(async () => ({
      ok: true as const,
      result: { done: true },
    }));

    await expect(
      createCliActionApprovalPresenter({
        actionId: 'session.stop',
        json: false,
        envelopeKind: 'actions_invoke',
        approve: true,
      })('approval_2', new AbortController().signal, decide),
    ).resolves.toEqual({ ok: true, result: { done: true } });
    expect(decide).toHaveBeenCalledWith('approve');
  });

  it('renders the canonical approval summary (command, target, cwd, env keys without values) above Approve this Action? for projects.compute.exec', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let written = '';
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
    const present = createCliActionApprovalPresenter({
      actionId: 'projects.compute.exec',
      json: false,
      envelopeKind: 'project_compute_exec',
      getInput: () => ({
        workspace: { serverId: 'home-1', workspaceId: 'ws-1', machineId: 'primary-1', rootPath: '/repo' },
        executable: 'pnpm',
        argv: ['test', '--run'],
        cwd: '/repo/apps/cli',
        env: { CI: 'secret-value-must-not-appear', NODE_ENV: 'test' },
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-nl1' } },
      }),
    });
    try {
      const prompted = new Promise<void>(resolve => output.on('data', (chunk: Buffer) => {
        written += chunk.toString();
        if (written.includes('[y/N]')) resolve();
      }));
      const pending = present('approval_compute', controller.signal, decide);
      await prompted;
      const displayed = stripVTControlCharacters(written);
      expect(displayed).toContain('pnpm test --run');
      expect(displayed).toContain('worker-nl1');
      expect(displayed).toContain('/repo/apps/cli');
      expect(displayed).toContain('"CI"');
      expect(displayed).toContain('"NODE_ENV"');
      expect(displayed).not.toContain('secret-value-must-not-appear');
      expect(displayed).toContain('Approve this Action?');
      input.write('y\r');
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(decide).toHaveBeenCalledWith('approve');
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });

  it('names what a restore removes, from the host review', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    installInteractiveTerminal(input, output);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let written = '';
    const controller = new AbortController();
    const decide = vi.fn(async () => ({ ok: true as const, result: {} }));
    const typed = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation', targetLinkId: 'runtime',
      expectedRevision: 1, source: { kind: 'repository', snapshotId: 'b'.repeat(64) }, mode: 'confirm', prepareOperationId: 'prepared' };
    const present = createCliActionApprovalPresenter({ actionId: 'deployments.backups.restore', json: false,
      envelopeKind: 'deployments_backups_restore', getInput: () => typed });
    try {
      const prompted = new Promise<void>(resolve => output.on('data', (chunk: Buffer) => {
        written += chunk.toString();
        if (written.includes('[y/N]')) resolve();
      }));
      const pending = present('approval_restore', controller.signal, decide, async () => ({ actionArgs: { ...typed,
        earlierCopies: [{ name: 'happier_1_old', restoredAt: '2026-12-01T10:00:00.000Z' }] } }));
      await prompted;
      expect(stripVTControlCharacters(written)).toContain('this removes happier_1_old, the copy kept by the restore of 2026-12-01T10:00:00.000Z');
      input.write('n\r');
      await expect(pending).resolves.toMatchObject({ errorCode: 'approval_rejected' });
      expect(decide).toHaveBeenCalledWith('reject');
    } finally {
      controller.abort();
      input.destroy();
      output.destroy();
    }
  });
});
