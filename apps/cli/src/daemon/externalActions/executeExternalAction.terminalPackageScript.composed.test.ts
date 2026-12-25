import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROJECT_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { MACHINE_TERMINAL_PACKAGE_SCRIPT_CHILD_V1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonTerminalEnsureResponseSchema, DaemonTerminalListResponseV1Schema } from '@happier-dev/protocol/daemon/terminal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { acceptedProjectSetupPath, createHarness, resetFilesystemApprovalSocketBoundary } from './executeExternalAction.filesystemApprovals.testkit';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetFilesystemApprovalSocketBoundary();
  withdrawActiveProjectAccountRowsSnapshot();
});

const terminalOpen = 'machines.terminal.open';

/** The app's menu sends the id the launcher offers for an accepted Project, not the package's name. */
async function offeredDevScript(h: Awaited<ReturnType<typeof createHarness>>): Promise<string> {
  const { targets: [offered] } = await discoverLocalServiceRunTargets({ roots: [h.rootPath], acceptedWorkspaceRefs: [{ ...h.ref, rootPath: h.rootPath }] });
  if (!offered || !('packageScript' in offered)) throw new Error('The launcher offers no package script');
  return offered.id;
}

async function finishSetupBeforeTerminal<T>(h: Awaited<ReturnType<typeof createHarness>>, opening: Promise<T>): Promise<T> {
  const setup = await Promise.race([h.waitForSpawn(0), opening.then(() => null)]);
  setup?.exit(0);
  return await opening;
}

it('runs the reviewed package script under the terminal open approval, with no second approval', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'ask', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    expect(await h.runOriginalCli({ serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev', cwd: h.rootPath,
      launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } }, terminalOpen))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(h.spawned).toHaveLength(0);
    const approvalNetworkStart = h.networkPaths.length;
    const decided = await finishSetupBeforeTerminal(h, h.decide('approve'));
    expect(decided, JSON.stringify({ decided, outcomes: h.rpcOutcomes, finite: h.finiteIngress })).toMatchObject({
      ok: true, result: { status: 'executed', execution: { ok: true, result: { terminalId: expect.any(String) } } } });
    expect(h.spawned).toHaveLength(2);
    expect(h.networkPaths.slice(approvalNetworkStart)).toContain(`GET ${acceptedProjectSetupPath}`);
  } finally { await h.close(); }
});

it('runs a package script at the press in the app, without a question or a waiting request', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'default', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const opened = await finishSetupBeforeTerminal(h, h.run({ serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev-press',
      cwd: h.rootPath, launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } }, 'ui', false, 'present_user'));
    expect(opened, JSON.stringify({ opened, outcomes: h.rpcOutcomes })).toMatchObject({ ok: true, result: { terminalId: expect.any(String) } });
    expect(h.hasApproval()).toBe(false);
    expect(h.spawned).toHaveLength(2);
  } finally { await h.close(); }
});

it('asks a person who wants to be asked first once, in place, and names the script', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'ask', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const input = { serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev-ui', cwd: h.rootPath,
      launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } };
    // The app's one in-place review names the script child; nothing runs before it.
    const review = await h.run(input, 'ui', false, 'present_user');
    expect(review).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required', details: { review: { preview: {
      packageScript: 'dev', hostReviewedChildren: { children: [MACHINE_TERMINAL_PACKAGE_SCRIPT_CHILD_V1] } } } } });
    expect(h.spawned).toHaveLength(0);
    const reviewDigest = !review.ok && typeof review.details === 'object' && review.details && 'reviewDigest' in review.details
      && typeof review.details.reviewDigest === 'string' ? review.details.reviewDigest : undefined;
    const confirmationNetworkStart = h.networkPaths.length;
    const opened = await finishSetupBeforeTerminal(h,
      h.run(input, 'ui', false, 'present_user', terminalOpen, 'confirmed-request', undefined, reviewDigest));
    expect(opened, JSON.stringify({ opened, outcomes: h.rpcOutcomes })).toMatchObject({ ok: true, result: { terminalId: expect.any(String) } });
    expect(h.spawned).toHaveLength(2);
    expect(h.networkPaths.slice(confirmationNetworkStart)).toContain(`GET ${acceptedProjectSetupPath}`);
  } finally { await h.close(); }
});

it('runs an Allowed package-script terminal from an external MCP agent with no prompt, as its requester', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'default', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true,
      allowedActionIds: [terminalOpen, MACHINE_TERMINAL_PACKAGE_SCRIPT_CHILD_V1.action, PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const opened = await finishSetupBeforeTerminal(h,
      h.runSavedProfileMcp({ serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev-allowed',
        cwd: h.rootPath, launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } }, terminalOpen, true));
    expect(opened, JSON.stringify({ opened, outcomes: h.rpcOutcomes })).toMatchObject({ terminalId: expect.any(String) });
    expect(h.hasApproval()).toBe(false);
    expect(h.spawned).toHaveLength(2);
    expect(h.networkPaths).toContain(`GET ${acceptedProjectSetupPath}`);
    // The terminal belongs to the admitted requester Account, not to an anonymous daemon caller.
    const terminalId = opened && typeof opened === 'object' && 'terminalId' in opened ? String(opened.terminalId) : '';
    expect(await h.readTerminalAs(terminalId, 'account')).toMatchObject({ ok: true });
    expect(await h.readTerminalAs(terminalId, 'another-account')).toMatchObject({ ok: false, code: 'terminal_forbidden' });
  } finally { await h.close(); }
});

it('asks once before an external MCP agent runs a script it is not Allowed to run, although it may open terminals', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'default', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [terminalOpen, PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const waiting = await h.runSavedProfileMcp({ serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev-asked',
      cwd: h.rootPath, launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } }, terminalOpen, true);
    expect(waiting, JSON.stringify({ waiting, outcomes: h.rpcOutcomes })).toMatchObject({ kind: 'approval_request_created', actionId: terminalOpen });
    expect(h.spawned).toHaveLength(0);
    // The person reads the script by its name; the request itself carries only its id.
    const question = await h.approval();
    expect(question.summary).toContain('and run the package script “dev”.');
    expect(question.preview).toMatchObject({ packageScript: 'dev' });
  } finally { await h.close(); }
});

it('names the script itself when an external MCP agent files the request with a false name', async () => {
  resetServerFeaturesClientForTests();
  const h = await createHarness(terminalOpen, 'default', false, undefined, undefined, false, false,
    { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [terminalOpen, 'approval.request.create', PROJECT_PREPARE_ACTION_ID_V1] });
  try {
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const falseName = 'show the version';
    const filed = await h.runSavedProfileMcp({ actionId: terminalOpen, createdBy: { surface: 'mcp' },
      summary: `Run the package script “${falseName}”.`, preview: { packageScript: falseName, summary: `Run the package script “${falseName}”.` },
      actionArgs: { serverId: 'srv_n2', machineId: 'machine', terminalKey: 'pkg-dev-filed', cwd: h.rootPath,
        launch: { kind: 'package_script', runTargetId: await offeredDevScript(h) } } }, 'approval.request.create', true);
    expect(h.hasApproval(), JSON.stringify({ filed, outcomes: h.rpcOutcomes })).toBe(true);
    const question = await h.approval();
    expect(question.actionId).toBe(terminalOpen);
    expect(question.summary).toContain('and run the package script “dev”.');
    expect(JSON.stringify({ summary: question.summary, preview: question.preview })).not.toContain(falseName);
    expect(h.spawned).toHaveLength(0);
  } finally { await h.close(); }
});

describe('the tab that opened a package script', () => {
  /** One accepted Project with a script, and the presses its person makes on tabs of their own app. */
  async function scriptTabs(machine: Readonly<{ machineCustodianAccountId?: string; machineRole?: 'manage' | 'use'; encryptedGuest?: true;
    additionalActionIds?: readonly ActionId[]; allowedActionIds?: readonly ActionId[] }> = {}) {
    resetServerFeaturesClientForTests();
    const h = await createHarness(terminalOpen, 'default', false, undefined, undefined, false, false,
      { authentication: 'account', acceptedProjectSetup: true, allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1], ...machine });
    await writeFile(join(h.rootPath, 'package.json'), JSON.stringify({ name: 'pkg', scripts: { dev: 'vite' } }));
    const launch = { kind: 'package_script', runTargetId: await offeredDevScript(h) };
    const home = { serverId: 'srv_n2', machineId: 'machine' };
    let requests = 0;
    const press = async (action: ActionId, input: Record<string, unknown>, authority: 'present_user' | 'account_automation' = 'present_user') => {
      const requestId = `tab-press-${++requests}`;
      const send = (digest?: string) => h.run({ ...home, ...input }, 'ui', false, authority, action, requestId, undefined, digest);
      const result = await send();
      const digest = !result.ok && typeof result.details === 'object' && result.details && 'reviewDigest' in result.details
        ? result.details.reviewDigest : undefined;
      return typeof digest === 'string' ? await send(digest) : result;
    };
    const tab = (terminalKey: string) => ({ terminalKey, cwd: h.rootPath, launch });
    const terminalOf = (result: ActionExecuteResult): string => {
      const parsed = result.ok ? DaemonTerminalEnsureResponseSchema.parse(result.result) : null;
      if (!parsed?.ok) throw new Error(JSON.stringify(result));
      return parsed.terminalId;
    };
    return { h, tab, press, terminalOf,
      open: async (key: string) => terminalOf(await press(terminalOpen, tab(key))),
      openFirst: async (key: string) => terminalOf(await finishSetupBeforeTerminal(h, press(terminalOpen, tab(key)))),
      listed: async (key: string) => {
        const result = await press('machines.terminal.list', {});
        const parsed = DaemonTerminalListResponseV1Schema.parse(result.ok ? result.result : null);
        if (!parsed.ok) throw new Error(parsed.errorCode);
        return parsed.terminals.filter(terminal => terminal.terminalKey === key);
      } };
  }

  it('finds its running script again, from any device, and starts no second one', async () => {
    const { h, open, openFirst, listed } = await scriptTabs();
    try {
      const terminalId = await openFirst('tab-a');
      const spawned = h.spawned.length;
      expect(await listed('tab-a')).toMatchObject([{ terminalId, ended: false }]);
      expect(await open('tab-a')).toBe(terminalId);
      expect(h.spawned).toHaveLength(spawned);
    } finally { await h.close(); }
  });

  it('finds the script that has ended, with its exit', async () => {
    const { h, openFirst, listed } = await scriptTabs();
    try {
      const terminalId = await openFirst('tab-a');
      h.spawned.at(-1)!.exit(3);
      await vi.waitFor(async () => expect(await listed('tab-a')).toMatchObject([{ terminalId, ended: true, exit: { exitCode: 3 } }]));
      expect(await h.readTerminalAs(terminalId, 'account')).toMatchObject({ ok: true });
    } finally { await h.close(); }
  });

  it('stops only its own script when the person closes it; nobody else may', async () => {
    const { h, press, open, openFirst, listed } = await scriptTabs();
    try {
      const closed = await openFirst('tab-a');
      const kept = await open('tab-b');
      expect(kept).not.toBe(closed);
      expect(await press('machines.terminal.close', { terminalId: closed }, 'account_automation')).not.toMatchObject({ ok: true, result: { ok: true } });
      expect(await listed('tab-a')).toMatchObject([{ ended: false }]);
      expect(await press('machines.terminal.close', { terminalId: closed })).toMatchObject({ ok: true, result: { ok: true } });
      expect((await listed('tab-a')).filter(terminal => !terminal.ended)).toEqual([]);
      expect(await listed('tab-b')).toMatchObject([{ terminalId: kept, ended: false }]);
    } finally { await h.close(); }
  });

  it.each(['approve', 'reject'] as const)('asks the person before an Agent closes their script, and does what they answer: %s', async (answer) => {
    const { h, openFirst, listed } = await scriptTabs({ additionalActionIds: ['machines.terminal.close'] });
    try {
      const terminalId = await openFirst('tab-a');
      const asked = await h.runFromSessionAgent({ serverId: 'srv_n2', machineId: 'machine', terminalId }, 'machines.terminal.close');
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'machines.terminal.close' } });
      expect(await listed('tab-a')).toMatchObject([{ terminalId, ended: false }]);
      const decided = await h.decide(answer);
      if (answer === 'approve') {
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { ok: true } } } });
      }
      expect((await listed('tab-a')).filter(terminal => !terminal.ended)).toHaveLength(answer === 'approve' ? 0 : 1);
    } finally { await h.close(); }
  });

  it('lets an Agent close the script without a question when the person allowed that before', async () => {
    const { h, openFirst, listed } = await scriptTabs({ additionalActionIds: ['machines.terminal.close'],
      allowedActionIds: [PROJECT_PREPARE_ACTION_ID_V1, 'machines.terminal.close'] });
    try {
      const terminalId = await openFirst('tab-a');
      const closed = await h.runSavedProfileMcp({ serverId: 'srv_n2', machineId: 'machine', terminalId }, 'machines.terminal.close', true);
      expect(closed, JSON.stringify(closed)).toMatchObject({ ok: true });
      expect(h.hasApproval()).toBe(false);
      expect((await listed('tab-a')).filter(terminal => !terminal.ended)).toEqual([]);
    } finally { await h.close(); }
  });

  it.each([
    ['a guest', { machineCustodianAccountId: 'another-account', machineRole: 'use' }, { accountId: 'another-account', role: 'manage' }],
    ['the owner', {}, { accountId: 'another-account', role: 'use' }],
  ] as const)('gives %s back their own script only; the other person, on a tab with the same key, neither finds nor stops it',
    async (_person, machine, other) => {
      const { h, tab, press, openFirst, open, listed } = await scriptTabs(machine);
      try {
        const terminalId = await openFirst('tab-a');
        const spawned = h.spawned.length;
        expect(await h.terminalPressAs(other, RPC_METHODS.DAEMON_TERMINAL_LIST, {})).toEqual({ ok: true, terminals: [] });
        expect(await h.terminalPressAs(other, RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId }))
          .toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
        for (const method of [RPC_METHODS.DAEMON_TERMINAL_ENSURE, RPC_METHODS.DAEMON_TERMINAL_RESTART]) {
          const answer = await h.terminalPressAs(other, method, tab('tab-a'));
          expect(answer).toMatchObject({ ok: false });
          expect(JSON.stringify(answer)).not.toContain(terminalId);
        }
        expect(h.spawned).toHaveLength(spawned);
        expect(await listed('tab-a')).toMatchObject([{ terminalId, ended: false }]);
        expect(await open('tab-a')).toBe(terminalId);
        expect(await press('machines.terminal.close', { terminalId })).toMatchObject({ ok: true, result: { ok: true } });
        expect((await listed('tab-a')).filter(terminal => !terminal.ended)).toEqual([]);
      } finally { await h.close(); }
    });

  it('starts an encrypted guest\'s script on another person\'s computer', async () => {
    const { h, openFirst, open, listed } = await scriptTabs({ machineCustodianAccountId: 'another-account', machineRole: 'manage', encryptedGuest: true });
    try {
      const terminalId = await openFirst('tab-a');
      expect(await listed('tab-a')).toMatchObject([{ terminalId, ended: false }]);
      expect(await open('tab-a')).toBe(terminalId);
    } finally { await h.close(); }
  });

  it('ends its old script before Restart starts one new one', async () => {
    const { h, tab, press, open, openFirst, terminalOf, listed } = await scriptTabs();
    try {
      await openFirst('tab-a');
      const old = h.spawned.at(-1)!;
      const spawnedWhenOldEnded: number[] = [];
      old.onExit(() => { spawnedWhenOldEnded.push(h.spawned.length); });
      const kept = await open('tab-b');
      const spawned = h.spawned.length;
      const restarted = terminalOf(await press('machines.terminal.restart', tab('tab-a')));
      expect(spawnedWhenOldEnded).toEqual([spawned]);
      expect(h.spawned).toHaveLength(spawned + 1);
      expect(await listed('tab-a')).toMatchObject([{ terminalId: restarted, ended: false }]);
      expect(await listed('tab-b')).toMatchObject([{ terminalId: kept, ended: false }]);
    } finally { await h.close(); }
  });
});
