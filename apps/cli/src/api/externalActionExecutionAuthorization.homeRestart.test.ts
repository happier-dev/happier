import axios, { AxiosError } from 'axios';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, expect, it, vi } from 'vitest';
import { dispatchOriginalAccountAction } from './externalActionExecutionAuthorization';
import { mapUnknownErrorToControlError } from '@/cli/control/controlErrorMapping';

afterEach(() => vi.restoreAllMocks());

const machineKey = new Uint8Array(32).fill(21);
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 1,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
const away = {
  'answers 503': async () => ({ status: 503, data: { error: 'service_unavailable' } }),
  'drops the connection': async () => { throw new AxiosError('socket hang up', 'ECONNRESET'); },
} as const;

type Row = readonly [mode: 'plain' | 'e2ee', read: '/v1/account/encryption' | 'currentness', failure: keyof typeof away];
const title = 'says Home is unreachable when a restart interrupts a %s Session start (%s %s)';

it.each<Row>([
  ['plain', '/v1/account/encryption', 'drops the connection'],
  ['e2ee', '/v1/account/encryption', 'drops the connection'],
])(title, startDuringRestart);

// Today these say `content_unavailable`: prepareOriginalAccountAction drops the reason of both reads.
it.fails.each<Row>([
  ['plain', '/v1/account/encryption', 'answers 503'],
  ['e2ee', '/v1/account/encryption', 'answers 503'],
  ['e2ee', 'currentness', 'answers 503'],
  ['e2ee', 'currentness', 'drops the connection'],
])(title, startDuringRestart);

/** Home goes away during the named Account read; every other read still answers. */
async function startDuringRestart(...[mode, read, failure]: Row) {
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
  const settled = await dispatchOriginalAccountAction({ actionId: 'session.spawn_new',
    input: { path: '/work', agentId: 'opencode' }, requestId: 'start-request', target: { kind: 'machine', machineId: 'machine' },
    credentials: { token, encryption: mode === 'e2ee' ? { type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey) } : null },
    serverIdentityId: 'srv_restarting_home', serverHttpBaseUrl: 'https://restarting-home.test' })
    .catch((error: unknown) => error);
  const code = settled && typeof settled === 'object' && 'ok' in settled && settled.ok === false && 'errorCode' in settled
    ? settled.errorCode : mapUnknownErrorToControlError(settled).code;
  expect(interrupted).toBeGreaterThan(0);
  expect(code).toBe('server_unreachable');
}
