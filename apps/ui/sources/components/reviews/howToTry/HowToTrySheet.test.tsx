// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { createScmCapabilities } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmRepositoryFilesCurrentBranchInputV1Schema, ScmRepositoryFilesPullRequestInputV1Schema } from '@happier-dev/protocol/scm/repositoryFilesPullRequest';
import { repositoryFilesPullRequestGitIdentity, repositoryFilesPullRequestProposal } from '../../../../../../packages/protocol/src/scm/repositoryFilesPullRequest.testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const machine = vi.hoisted(() => ({ read: (_method: string, _input: Record<string, unknown>): unknown => undefined,
  act: (_actionId: string, _input: Record<string, unknown>): unknown => undefined, calls: [] as { actionId: string; input: Record<string, unknown>; timeoutMs?: number }[] }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

// SCM uses the Machine RPC carrier. Workspace file Actions use the authenticated Home carrier.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
  machineRpcWithServerScope: async ({ method, payload, timeoutMs }: { method: string; payload: Record<string, unknown>; timeoutMs?: number }) => {
    switch (method) {
      case RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES:
      case RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES: {
        const input = (payload.kind === 'targeted_action_rpc' ? payload.input : payload) as Record<string, unknown>;
        machine.calls.push({ actionId: method, input, timeoutMs });
        return machine.act(method, input);
      }
      default: return machine.read(method, payload);
    }
  },
}));

const { HowToTrySheet } = await import('./HowToTrySheet');
const { storage } = await import('@/sync/domains/state/storage');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');

const SERVER_URL = 'https://how-to-try.test';

const PATH = '.agents/skills/try-ledger/SKILL.md';
const ROOT = '/work/ledger';
const OID = { branch: 'a'.repeat(40), main: 'b'.repeat(40), made: 'c'.repeat(40) };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const base64 = (text: string) => Buffer.from(text).toString('base64');
const capabilities = createScmCapabilities({ writeCommit: true, writeCommitPathSelection: true, writeCommitExpectedBase: true });
const provider = { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'acme/ledger', urlSafety: { allowedSchemes: ['https:'] } };

/** The repository on the Machine: what lies in each folder, and what `origin/main` holds. */
let folders: Record<string, string | null>;
let onMain: string | null;
let branch: { head: string | null; headOid?: string; detached: boolean };
let refuse: Record<string, unknown>;
/** The Git refusal after the Machine wrote the file. */
let commitRefusal: string | null;
/** The commit was made, and the Machine couldn't finish what comes after it. */
let afterCommit: string | null;
let lifetime: ServerAccountScopeLifetime;
const folderOf = (path: unknown) => Object.keys(folders).sort((a, b) => b.length - a.length).find(folder => String(path).startsWith(`${folder}/`))!;

beforeEach(async () => {
  await homes.reset();
  await loadSyncSingletonForTests();
  storage.setState(storage.getInitialState(), true);
  const serverId = await homes.addHome({ name: 'Test Home', serverUrl: SERVER_URL,
    accountId: 'alice', serverIdentityId: 'srv_how_to_try', currentAccount: true });
  for (const actionId of ['daemon.filesystem.readFile'] as const) {
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'laptop', actionId, tokenEpoch: 0,
      execute: input => machine.act(actionId, input as Record<string, unknown>),
    });
    homes.answer(serverId, '/v1/machines', { body: [boundary.machine] });
  }
  homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1,
    content: { t: 'plain', v: { scmGitIdentity: repositoryFilesPullRequestGitIdentity } } } });
  await restoreConnectionToActiveServer({ token: homes.findByServerUrl(SERVER_URL)!.token! });
  const scope = getActiveServerAccountScope();
  if (!scope) throw new Error('Expected the requester Account to be restored');
  storage.getState().applySettingsForScope(scope, { ...storage.getState().settings, scmGitIdentity: repositoryFilesPullRequestGitIdentity }, 1);
  folders = { [ROOT]: null }; onMain = null; refuse = {}; commitRefusal = null; afterCommit = null; machine.calls = [];
  branch = { head: 'feat/saved-filters', headOid: OID.branch, detached: false };
  lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
  seedMachine();
  machine.read = (method, input) => {
    switch (method) {
      case RPC_METHODS.SCM_BACKEND_DESCRIBE: return { success: true, backendId: 'git', isRepo: true, capabilities };
      case 'scm.status.snapshot': return { success: true, snapshot: { projectKey: 'laptop:/work/ledger', fetchedAt: 1, capabilities,
        repo: { isRepo: true, rootPath: ROOT, backendId: 'git', mode: '.git', defaultBranch: 'main', defaultRef: 'origin/main', worktrees: [], remotes: [] },
        branch: { upstream: null, ahead: 0, behind: 0, ...branch }, hostingProvider: provider, hasConflicts: false, entries: [],
        totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } } };
      case 'statFile': { const text = folders[folderOf(input.path)]; return text === null ? { success: true, exists: false } : { success: true, exists: true, kind: 'file', sizeBytes: text!.length }; }
      case 'scm.log.list': return { success: true, entries: [], revisionRange: { kind: 'revisionRange', historyComplete: true, baseOid: OID.branch, headOid: OID.main, headRef: 'origin/main' } };
      case 'scm.file.read': return onMain === null ? { success: false, errorCode: 'not_found' } : { success: true, contentBase64: base64(onMain), sizeBytes: onMain.length, sha256: sha(onMain) };
      default: throw new Error(`Unexpected read ${method}`);
    }
  };
  machine.act = (actionId, input) => {
    if (refuse[actionId]) return refuse[actionId];
    switch (actionId) {
      case 'daemon.filesystem.readFile': return { success: true, content: base64(folders[folderOf(input.path)]!) };
      // As the Machine does: branch and commit first, then the file, then the write, then the commit.
      case RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES: {
        const request = ScmRepositoryFilesCurrentBranchInputV1Schema.parse(input);
        const file = request.files[0]!;
        const refused = (stage: 'write' | 'commit', errorCode: string, writtenPaths: string[] = []) => ({ kind: 'partial', stage, errorCode, writtenPaths });
        if (request.baseBranch !== branch.head || request.baseCommit !== branch.headOid) return refused('write', 'COMMIT_HEAD_CHANGED');
        const there = folders[request.cwd];
        if (file.expectedHash !== (there === null ? null : sha(there!))) return refused('write', file.expectedHash === null ? 'expected_file_absent' : 'hash_mismatch');
        folders[request.cwd] = String(file.content);
        if (afterCommit) return { ...refused('commit', afterCommit, [file.path]), headCommit: OID.made };
        return commitRefusal ? refused('commit', commitRefusal, [file.path]) : { kind: 'commit', headCommit: OID.made, branchName: branch.head };
      }
      case 'scm.pullRequest.openForFiles': return { kind: 'pullRequest', headCommit: OID.made, branchName: 'try-ledger',
        pullRequest: { provider, number: 12, title: 'Add how to try Ledger', url: 'https://github.com/acme/ledger/pull/12', baseBranch: 'main', headBranch: 'try-ledger', state: 'open' } };
      default: throw new Error(`Unexpected Action ${actionId}`);
    }
  };
});
afterEach(async () => {
  await standardCleanup();
  await disconnectActiveServerConnection();
  await homes.reset();
});

function seedMachine(accountId = lifetime.scope.accountId) {
  const scope = lifetime.scope;
  const fixture = createHydratedPlainMachineFixture({ id: 'laptop', accountId,
    machine: { active: true, isShared: accountId !== scope.accountId } });
  storage.getState().applyMachines([fixture], false, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
}

const REPORT: ReviewTryItReportV1 = { ...buildReviewTryItReportFixture({ story: 'passed', named: true }), targets: [{ targetId: 'desktop', kind: 'browser', viewport: { width: 1440, height: 900 } }],
  howToTry: 'Start with `pnpm dev --port 5173`. Sign in with `LEDGER_TEST_PASSWORD`.' };
const CHECKOUT = { machineId: 'laptop', directory: ROOT };
async function open(report: ReviewTryItReportV1 = REPORT) {
  const reports = [report];
  const screen = await renderScreen(<HowToTrySheet reports={reports} checkout={CHECKOUT} lifetime={lifetime} onClose={vi.fn()} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:loading')).toBeNull());
  return screen;
}
const acted = () => machine.calls.map(call => call.actionId);
const inputOf = (actionId: string) => machine.calls.find(call => call.actionId === actionId)?.input;
const fileOf = (call: number) => (machine.calls[call]?.input.files as { content: string; expectedHash: string | null }[])[0]!;
const enabled = (screen: Awaited<ReturnType<typeof open>>) => { const { props } = screen.findHostByTestId('how-to-try:save')!; return !(props.disabled || props['aria-disabled'] || props.accessibilityState?.disabled); };

it('writes and commits the new file only after the press, on the branch it names', async () => {
  const screen = await open();
  expect(screen.getTextContent()).toContain(PATH);
  expect(screen.getTextContent()).toContain('New file');
  expect(screen.getTextContent()).toContain('ledger-dev');
  expect(acted()).toEqual([]);
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(acted()).toEqual([RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES]);
  expect(folders[ROOT]).toContain('name: try-ledger');
  expect(folders[ROOT]).toContain('Start with `pnpm dev --port 5173`. Sign in with `LEDGER_TEST_PASSWORD`.');
  expect(folders[ROOT]).toContain('http://localhost:5173');
  expect(inputOf(RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES)).toMatchObject({ cwd: ROOT, baseBranch: 'feat/saved-filters', baseCommit: OID.branch, files: [{ path: PATH, expectedHash: null }] });
});

it('uses the setup instructions and sanitized address, while excluding other review prose and URL operands', async () => {
  const report: ReviewTryItReportV1 = { ...REPORT, notCovered: ['hunter2-not-covered'], scenarios: REPORT.scenarios.map(scenario => ({ ...scenario, title: 'hunter2-scenario' })),
    steps: REPORT.steps.map(step => ({ ...step, title: 'hunter2-title', observed: 'hunter2-observed', pageUrl: 'http://localhost:5173/transactions?q=hunter2-query#hunter2-hash' })) };
  const screen = await open(report);
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(folders[ROOT]).not.toBeNull());
  expect(folders[ROOT]).toContain('http://localhost:5173/transactions');
  expect(folders[ROOT]).not.toContain('hunter2');
});

const THERE = '---\nname: try-ledger\ndescription: ours\n---\n\n# Trying Ledger\n\n## Start\n\n- Run `pnpm dev`.\n';
it('shows the change against the file that is there and keeps every line of it', async () => {
  const existing = THERE.replaceAll('\n', '\r\n') + '\r\n  \r\n';
  folders[ROOT] = existing;
  const screen = await open();
  expect(screen.findHostByTestId('how-to-try:changes')).not.toBeNull();
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  const written = folders[ROOT]!;
  expect(written).toContain('- Run `pnpm dev`.\r\n\r\n  \r\n');
  expect(written).toContain('description: ours\r\n---\r\n\r\n# Trying Ledger');
  expect(written.replaceAll('\r\n', '')).not.toContain('\n');
  expect(folders[ROOT]).toContain('ledger-dev');
});

it('does not overwrite a file that changed meanwhile, and reads it again', async () => {
  folders[ROOT] = THERE;
  const screen = await open();
  const theirs = `${THERE}- Seed it with \`pnpm db:seed\`.\n`;
  folders[ROOT] = theirs;
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:problem')).not.toBeNull());
  expect(folders[ROOT]).toBe(theirs);
  expect(enabled(screen)).toBe(false);
  await screen.pressByTestIdAsync('how-to-try:read-again');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:changes')).not.toBeNull());
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(folders[ROOT]).toContain('pnpm db:seed');
});

it('has nothing to commit when the file already says it all', async () => {
  const first = await open();
  await first.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(first.findHostByTestId('how-to-try:saved')).not.toBeNull());
  await first.unmount();
  const again = await open();
  expect(again.findHostByTestId('how-to-try:status')).not.toBeNull();
  expect(enabled(again)).toBe(false);
});

it('changes nothing when the folder was switched to another branch meanwhile, and reads it again', async () => {
  folders[ROOT] = THERE;
  const screen = await open();
  branch = { head: 'other', headOid: 'd'.repeat(40), detached: false };
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:problem')).not.toBeNull());
  expect(folders[ROOT]).toBe(THERE);
  expect(enabled(screen)).toBe(false);
  await screen.pressByTestIdAsync('how-to-try:read-again');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:changes')).not.toBeNull());
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(machine.calls.at(-1)?.input).toMatchObject({ baseBranch: 'other', baseCommit: 'd'.repeat(40) });
});

it('commits the file it already wrote when the commit was refused', async () => {
  commitRefusal = 'COMMIT_IDENTITY_REQUIRED';
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:problem')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('errors.scmCommitIdentityRequired'));
  expect(screen.getTextContent()).toContain(`was left uncommitted: ${PATH}`);
  commitRefusal = null;
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(fileOf(1).expectedHash).toBe(sha(folders[ROOT]!));
});

it('keeps the commit it made and says what went wrong after it, without writing again', async () => {
  afterCommit = 'COMMAND_FAILED';
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(screen.getTextContent()).toContain('ccccccc');
  expect(screen.findHostByTestId('how-to-try:warning')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewTests.howToTry.afterCommit'));
  expect(screen.findHostByTestId('how-to-try:save')).toBeNull();
  expect(acted()).toEqual([RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES]);
});

it('leaves a later edit alone when retrying a refused commit', async () => {
  commitRefusal = 'COMMIT_IDENTITY_REQUIRED';
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:problem')).not.toBeNull());
  folders[ROOT] = '# A later edit\n';
  commitRefusal = null;
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:read-again')).not.toBeNull());
  expect(folders[ROOT]).toBe('# A later edit\n');
});

it('opens a pull request from the default branch on a shared machine with the requester identity', async () => {
  seedMachine('machine-owner');
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:place:pullRequest');
  await screen.pressByTestIdAsync('how-to-try:edit');
  await act(async () => screen.changeTextByTestId('how-to-try:text', repositoryFilesPullRequestProposal.files[0]!.content));
  await screen.pressByTestIdAsync('how-to-try:save');
  const request = inputOf(RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES);
  expect(request).toMatchObject({ cwd: ROOT, baseCommit: OID.main, baseBranch: 'main', outcomeVersion: 1, ...repositoryFilesPullRequestProposal });
  expect(ScmRepositoryFilesPullRequestInputV1Schema.parse(request)).toMatchObject({ gitIdentity: repositoryFilesPullRequestGitIdentity });
  expect(machine.calls[0]?.timeoutMs).toBeGreaterThan(30_000);
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(folders[ROOT]).toBeNull();
  expect(acted()).toEqual([RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES]);
  expect(screen.getTextContent()).toContain('Pull request #12');
  expect(screen.findHostByTestId('how-to-try:leftover')).toBeNull();
});

it('shows a typed Machine refusal with its own reason', async () => {
  refuse[RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES] = { success: false, errorCode: 'REMOTE_AUTH_REQUIRED' };
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:place:pullRequest');
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Remote authentication is required.'));
});

it('keeps the open pull request and names the folder when that cannot be removed', async () => {
  const resolve = machine.act;
  machine.act = (id, input) => ({ ...Object(resolve(id, input)), leftoverWorktreePath: `${ROOT}/.dev/worktree/try-ledger` });
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:place:pullRequest');
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:leftover')).not.toBeNull());
  expect(screen.getTextContent()).toContain('Pull request #12');
  expect(screen.getTextContent()).toContain('.dev/worktree/try-ledger');
});

it('shows the failed pull request and continues the committed worktree', async () => {
  const prior = { kind: 'partial', stage: 'pullRequest', errorCode: 'REMOTE_AUTH_REQUIRED', headCommit: OID.made,
    worktree: { path: `${ROOT}/.dev/worktree/try-ledger`, branchName: 'try-ledger' }, writtenPaths: [PATH] };
  refuse['scm.pullRequest.openForFiles'] = prior;
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:place:pullRequest');
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:problem')).not.toBeNull());
  expect(screen.getTextContent()).toContain(prior.worktree.path);
  expect(screen.getTextContent()).toContain('Remote authentication is required.');
  expect(folders[ROOT]).toBeNull();
  const original = (machine.calls[0]?.input.files as { content: string }[])[0]!.content;
  await screen.pressByTestIdAsync('how-to-try:edit');
  await act(async () => screen.changeTextByTestId('how-to-try:text', '# A later proposal\n'));
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(`The folder ${prior.worktree.path} holds the earlier text.`));
  expect(machine.calls).toHaveLength(1);
  await screen.pressByTestIdAsync('how-to-try:edit');
  await act(async () => screen.changeTextByTestId('how-to-try:text', original));
  refuse = {};
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('how-to-try:saved')).not.toBeNull());
  expect(machine.calls[1]?.input.continuation).toEqual({
    worktree: prior.worktree, headCommit: prior.headCommit, writtenPaths: prior.writtenPaths,
  });
  expect(machine.calls[1]?.input.files).toEqual(machine.calls[0]?.input.files);
});

it('offers no commit where the folder stands on no branch', async () => {
  branch = { head: null, headOid: OID.branch, detached: true };
  const screen = await open();
  expect(screen.findHostByTestId('how-to-try:place:commit')).toBeNull();
  expect(screen.findHostByTestId('how-to-try:place:pullRequest')).not.toBeNull();
});

it('saves the person’s own words', async () => {
  const screen = await open();
  await screen.pressByTestIdAsync('how-to-try:edit');
  await act(async () => screen.changeTextByTestId('how-to-try:text', '# Mine\n'));
  await screen.pressByTestIdAsync('how-to-try:save');
  await vi.waitFor(() => expect(folders[ROOT]).toBe('# Mine\n'));
});
