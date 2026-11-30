import { afterEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
  ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
  AccountSignInsRevokeInputSchema,
  type AccountSignIn,
} from '@happier-dev/protocol/auth/accountSignIns';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeCredentialsTokenOnly } from '@/persistence';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { handleAuthCommand } from './auth';

async function withDevicesHome(
  run: (devices: Map<string, AccountSignIn>, createdArtifactIds: string[]) => Promise<void>,
  { requireApproval = false } = {},
): Promise<void> {
  const accountId = 'devices-account';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const devices = new Map<string, AccountSignIn>([
    ['current', { id: 'current', kind: 'terminal', method: null, label: null,
      createdAt: 100, lastSeenAt: 300, machineId: 'paired-machine', current: true }],
    ['password-cli', { id: 'password-cli', kind: 'account', method: 'password', label: 'Laptop',
      createdAt: 200, lastSeenAt: null, machineId: null, current: false }],
  ]);
  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_auth_devices',
    settings: accountSettingsParse(requireApproval ? { actionsSettingsV1: { v: 1, actions: {
      [ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1]: { approvalRequiredSurfaces: ['cli'] },
    } } } : {}) });
  registerPlainArtifactRoutes(app, accountId);
  app.get('/v1/features', async () => features);
  app.get('/v1/features/authenticated', async () => features);
  const createdArtifactIds: string[] = [];
  app.addHook('preHandler', async request => {
    if (request.method === 'POST' && request.url === '/v1/artifacts' && request.body
      && typeof request.body === 'object' && 'id' in request.body && typeof request.body.id === 'string') {
      createdArtifactIds.push(request.body.id);
    }
  });
  app.post(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}` || !devices.has('current')) {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    return { signIns: [...devices.values()], legacySignIns: 'none' };
  });
  app.post(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}` || !devices.has('current')) {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    const { signInId } = AccountSignInsRevokeInputSchema.parse(request.body);
    if (!devices.delete(signInId)) return reply.code(404).send({ error: 'sign_in_not_found' });
    return { status: 'signed_out' };
  });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    await withConfiguredDaemonTestHome({
      prefix: 'happier-auth-devices-',
      env: { HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
        HAPPIER_ACCOUNT_SETTINGS_MODE: requireApproval ? 'blocking' : 'never' },
    }, async () => {
      await writeCredentialsTokenOnly({ token });
      await run(devices, createdArtifactIds);
    });
  } finally {
    await app.close();
  }
}

async function devicesCommand(args: string[]): Promise<unknown> {
  const output = captureStdoutJsonOutput<unknown>();
  const unexpectedExit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('Auth command exited without a JSON result'); });
  try {
    await handleAuthCommand(['devices', ...args, '--json']);
    return output.json();
  } finally {
    unexpectedExit.mockRestore();
    output.restore();
  }
}

describe('happier auth devices', () => {
  afterEach(() => { process.exitCode = undefined; });

  it('lists the signed-in devices with the current device first and signs out the selected device after confirmation', async () => {
    await withDevicesHome(async devices => {
      expect(await devicesCommand(['list'])).toMatchObject({ ok: true, data: { signIns: [...devices.values()] } });

      expect(await devicesCommand(['sign-out', 'password-cli'])).toMatchObject({
        ok: false, error: { code: 'confirmation_declined' },
      });
      expect(devices.has('password-cli')).toBe(true);

      expect(await devicesCommand(['sign-out', 'password-cli', '--yes'])).toMatchObject({
        ok: true, data: { status: 'signed_out' },
      });
      expect(await devicesCommand(['list'])).toMatchObject({ ok: true, data: { signIns: [devices.get('current')] } });
      expect(devices.has('password-cli')).toBe(false);

      expect(await devicesCommand(['sign-out', 'current', '--yes'])).toMatchObject({ ok: true });
      expect(await devicesCommand(['list'])).toMatchObject({ ok: false, error: { code: 'action_home_signed_out' } });
    });
  }, 120_000);

  it('preserves the Home refusal for a device that has already been signed out', async () => {
    await withDevicesHome(async () => {
      expect(await devicesCommand(['sign-out', 'already-signed-out', '--yes'])).toMatchObject({
        ok: false, error: { code: 'sign_in_not_found' },
      });
    });
  }, 120_000);

  it('reports the saved CLI Ask as pending while the device remains signed in', async () => {
    await withDevicesHome(async (devices, createdArtifactIds) => {
      const output = captureConsoleText();
      try {
        await handleAuthCommand(['devices', 'sign-out', 'password-cli', '--yes']);
        expect(createdArtifactIds, output.text()).toHaveLength(1);
        expect(devices.has('password-cli')).toBe(true);
        expect(output.text()).toContain(createdArtifactIds[0]);
      } finally {
        output.restore();
      }
    }, { requireApproval: true });
  }, 120_000);
});
