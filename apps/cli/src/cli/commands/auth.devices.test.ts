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
  run: (fixture: {
    devices: readonly AccountSignIn[];
    requestedRevokeIds: readonly string[];
    createdArtifactIds: readonly string[];
  }) => Promise<void>,
  { requireApproval = false } = {},
): Promise<void> {
  const accountId = 'devices-account';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const devices: AccountSignIn[] = [
    { id: 'current', kind: 'terminal', method: null, label: null,
      createdAt: 100, lastSeenAt: 300, machineId: 'paired-machine', current: true },
    { id: 'laptop', kind: 'account', method: 'password', label: 'Laptop',
      createdAt: 200, lastSeenAt: null, machineId: null, current: false },
  ];
  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_auth_devices',
    settings: accountSettingsParse(requireApproval ? { actionsSettingsV1: { v: 1, actions: {
      [ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1]: { approvalRequiredSurfaces: ['cli'] },
    } } } : {}) });
  registerPlainArtifactRoutes(app, accountId);
  app.get('/v1/features', async () => features);
  app.get('/v1/features/authenticated', async () => features);
  const createdArtifactIds: string[] = [];
  const requestedRevokeIds: string[] = [];
  app.addHook('preHandler', async request => {
    if (request.method === 'POST' && request.url === '/v1/artifacts' && request.body
      && typeof request.body === 'object' && 'id' in request.body && typeof request.body.id === 'string') {
      createdArtifactIds.push(request.body.id);
    }
  });
  app.post(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    return { signIns: devices, legacySignIns: 'none' };
  });
  app.post(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    const { signInId } = AccountSignInsRevokeInputSchema.parse(request.body);
    requestedRevokeIds.push(signInId);
    return reply.code(403).send({ error: 'present_user_required' });
  });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    await withConfiguredDaemonTestHome({
      prefix: 'happier-auth-devices-',
      env: { HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin,
        HAPPIER_ACCOUNT_SETTINGS_MODE: requireApproval ? 'blocking' : 'never' },
    }, async () => {
      await writeCredentialsTokenOnly({ token });
      await run({ devices, requestedRevokeIds, createdArtifactIds });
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

  it('lists devices and preserves the Home present-user refusal after CLI confirmation', async () => {
    await withDevicesHome(async ({ devices, requestedRevokeIds }) => {
      expect(await devicesCommand(['list'])).toMatchObject({ ok: true, data: { signIns: devices } });

      expect(await devicesCommand(['sign-out', 'laptop'])).toMatchObject({
        ok: false, error: { code: 'confirmation_declined' },
      });
      expect(requestedRevokeIds).toEqual([]);

      expect(await devicesCommand(['sign-out', 'laptop', '--yes'])).toMatchObject({
        ok: false, error: { code: 'present_user_required' },
      });
      expect(requestedRevokeIds).toEqual(['laptop']);
      expect(await devicesCommand(['list'])).toMatchObject({ ok: true, data: { signIns: devices } });
    });
  }, 120_000);

  it('reports the saved CLI Ask as pending while the device remains signed in', async () => {
    await withDevicesHome(async ({ requestedRevokeIds, createdArtifactIds }) => {
      const output = captureConsoleText();
      try {
        await handleAuthCommand(['devices', 'sign-out', 'laptop', '--yes']);
        expect(createdArtifactIds, output.text()).toHaveLength(1);
        expect(requestedRevokeIds).toEqual([]);
        expect(output.text()).toContain(createdArtifactIds[0]);
      } finally {
        output.restore();
      }
    }, { requireApproval: true });
  }, 120_000);
});
