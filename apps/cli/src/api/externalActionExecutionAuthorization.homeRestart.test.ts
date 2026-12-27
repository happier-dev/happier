import axios, { AxiosError } from 'axios';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, expect, it, vi } from 'vitest';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';
import {
  normalizeActionExecuteResult,
  normalizeCliActionThrownError,
  projectCliActionFailure,
} from '@/cli/commands/session/shared/normalizeActionExecuteResult';

afterEach(() => vi.restoreAllMocks());

const machineKey = new Uint8Array(32).fill(21);
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
const away = {
  'answers 503': async () => ({ status: 503, data: { error: 'service_unavailable' } }),
  'drops the connection': async () => { throw new AxiosError('socket hang up', 'ECONNRESET'); },
  'returns malformed content': async () => ({ status: 200, data: {} }),
  'refuses sign-in': async () => ({ status: 401, data: { error: 'invalid_token' } }),
} as const;

type Row = readonly [mode: 'plain' | 'e2ee', read: '/v1/account/encryption' | 'currentness', failure: keyof typeof away];
const title = 'says Home is unreachable when a restart interrupts a %s Session start (%s %s)';

it.each<Row>([
  ['plain', '/v1/account/encryption', 'drops the connection'],
  ['e2ee', '/v1/account/encryption', 'drops the connection'],
  ['plain', '/v1/account/encryption', 'answers 503'],
  ['e2ee', '/v1/account/encryption', 'answers 503'],
  ['e2ee', 'currentness', 'answers 503'],
  ['e2ee', 'currentness', 'drops the connection'],
])(title, startDuringRestart);

it('says Home is unreachable when a Workflow started with a Preset cannot read Account mode', async () => {
  const failure = await startWithInterruptedAccountRead('plain', '/v1/account/encryption', 'answers 503', {
    actionId: 'workflow.run.start',
    input: { runId: '82111111-1111-4111-8111-111111111111',
      source: { kind: 'saved', definitionId: 'saved-workflow', revision: { headerVersion: 1, bodyVersion: 1 } } },
    target: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/work',
      sessionPlacement: { kind: 'preset', homeId: 'srv_restarting_home', presetId: 'preset' } } },
  });
  expect(failure).toMatchObject({ code: 'server_unreachable', effectAttempted: false });
});

it.each([
  ['/v1/account/encryption', 'returns malformed content', 'content_unavailable'],
  ['currentness', 'returns malformed content', 'content_unavailable'],
  ['/v1/account/encryption', 'refuses sign-in', 'not_authenticated'],
] as const)('preserves the original refusal when %s %s', async (read, failure, code) => {
  expect(await startWithInterruptedAccountRead('e2ee', read, failure)).toMatchObject({ code });
});

async function startDuringRestart(...row: Row) {
  expect(await startWithInterruptedAccountRead(...row)).toMatchObject({
    code: 'server_unreachable',
    message: expect.stringMatching(/Home.*reach/i),
  });
}

async function startWithInterruptedAccountRead(
  mode: Row[0],
  read: Row[1],
  failure: Row[2],
  start: Pick<Parameters<typeof dispatchOriginalAccountAction>[0], 'actionId' | 'input' | 'target'> = {
    actionId: 'session.spawn_new', input: { path: '/work', agentId: 'opencode' }, target: { kind: 'machine', machineId: 'machine' },
  },
) {
  let interrupted = 0;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (read === 'currentness' ? path.includes('currentness') : path === read) {
      interrupted++;
      return await away[failure]();
    }
    if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
    if (path === '/v1/machines/machine') return { status: 200, data: { machine: { id: 'machine',
      installationId: 'installation', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      accessClass: 'full', access: { custodian: { accountId: 'person', displayName: 'Person' }, role: 'manage', resourceMode: mode, accessState: 'ready' } } } };
    throw new Error(`Unexpected read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async () => await away[failure]());
  const settled = await dispatchOriginalAccountAction({ ...start, requestId: 'start-request',
    credentials: { token, encryption: mode === 'e2ee' ? { type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey) } : null },
    serverIdentityId: 'srv_restarting_home', serverHttpBaseUrl: 'https://restarting-home.test' })
    .then(result => normalizeActionExecuteResult(result), (error: unknown) => ({ ok: false as const, ...normalizeCliActionThrownError(error).failure }));
  expect(interrupted).toBeGreaterThan(0);
  expect(settled.ok).toBe(false);
  if (!settled.ok) return projectCliActionFailure(settled);
  throw new Error('Expected the start to fail');
}
