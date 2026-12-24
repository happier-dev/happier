import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { storePlainAccountSettingsDbValue } from '../../../../server/sources/app/encryption/accountSettingsStorage';
import { initializeServerIdentityCache } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import type { Fastify } from '../../../../server/sources/app/api/types';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const callers = {
  'an automation at the CLI': 'cli', 'an Agent': 'agent',
} as const;
const choices = {
  Off: { enabled: false }, Ask: { approvalRequiredSurfaces: ['cli', 'agent'] }, 'no choice': null,
} as const;
const asked = { ok: true, result: { kind: 'approval_request_created' } };

// Real authenticated HTTP, SQLite and CLI composition. Only the settings request fails, at the network boundary.
describe('a Session on a real Home while the Account settings cannot be read', () => {
  let sqlite: Awaited<ReturnType<typeof createLightSqliteHarness>>;
  beforeAll(async () => {
    sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-unread-home-', initAuth: true, initEncrypt: true,
      env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  }, 0);
  afterAll(async () => { if (sqlite) await sqlite.close(); });

  async function openHome(row: (typeof choices)[keyof typeof choices], surface: 'cli' | 'agent') {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });
    const rows = row ? { 'session.archive': row, 'session.title.set': row } : {};
    await db.account.update({ where: { id: account.id }, data: {
      settings: storePlainAccountSettingsDbValue({ accountId: account.id, content: { t: 'plain', v: { actionsSettingsV1: { v: 1, actions: rows } } } }) } });
    const createSession = (tag: string) => db.session.create({ data: { accountId: account.id, tag, encryptionMode: 'plain', active: false,
      metadata: JSON.stringify({ path: '/repo', host: 'host', summary: { text: 'Old title', updatedAt: 1 } }) } });
    const [archiveTarget, titleTarget] = [await createSession('archive'), await createSession('title')];
    const serverIdentityId = await initializeServerIdentityCache();
    if (!serverIdentityId) throw new Error('Missing Home identity');

    const app = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
    onTestFinished(() => app.close());
    let answersSettings = false;
    app.addHook('onRequest', async (request, reply) => {
      if (!answersSettings && request.url.startsWith('/v2/account/settings')) return reply.code(503).send({ error: 'account_settings_storage_unavailable' });
    });
    accountRoutes(app); artifactsRoutes(app); sessionRoutes(app); featuresRoutes(app);
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    onTestFinished(() => { env.restore(); reloadConfiguration(); resetInMemoryAccountSettingsContextForTests(); });
    env.patch({ HAPPIER_HOME_DIR: `${sqlite.baseDir}/${account.id}`, HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url });
    reloadConfiguration(); resetInMemoryAccountSettingsContextForTests();

    const token = await auth.createToken(account.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
    const executor = createCliActionExecutorFromCredentials({ serverId: serverIdentityId, serverIdentityId, serverApiUrl: url,
      credentials: { token, credentialProvenance: 'stored_session', encryption: null } });
    const contextFor = (sessionId: string): ActionExecutorContext => surface === 'cli'
      ? { surface, authority: 'account_automation', actionRequestId: `request-${sessionId}` }
      : { surface, authority: 'account_automation', serverId: serverIdentityId, serverIdentityId, runtimeAccountId: account.id, defaultSessionId: sessionId,
        actionRequestId: `request-${sessionId}`, approvalProfileId: null, callerPermissionMode: 'yolo',
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } };
    return {
      answerSettings: () => { answersSettings = true; resetInMemoryAccountSettingsContextForTests(); },
      change: async () => ({
        archive: await executor.execute('session.archive', { sessionId: archiveTarget.id }, contextFor(archiveTarget.id)),
        rename: await executor.execute('session.title.set', { sessionId: titleTarget.id, title: 'New title' }, contextFor(titleTarget.id)),
      }),
      readHome: async () => ({
        archived: (await db.session.findUniqueOrThrow({ where: { id: archiveTarget.id } })).archivedAt !== null,
        renamed: (await db.session.findUniqueOrThrow({ where: { id: titleTarget.id } })).metadata.includes('New title'),
      }),
    };
  }

  it.each(Object.entries(callers).flatMap(([caller, surface]) => Object.entries(choices).map(([choice, row]) => ({ caller, surface, choice, row }))))(
    'changes nothing for $caller with $choice until the settings are read', async ({ surface, choice, row }) => {
      const home = await openHome(row, surface);
      const unread = await home.change();
      expect({ home: await home.readHome(), unread }).toMatchObject({ home: { archived: false, renamed: false },
        unread: { archive: { ok: false, errorCode: 'server_unreachable' }, rename: { ok: false, errorCode: 'server_unreachable' } } });

      home.answerSettings();
      const read = await home.change();
      expect({ home: await home.readHome(), read }).toMatchObject({
        Off: { home: { archived: false, renamed: false }, read: { archive: { errorCode: 'action_disabled' }, rename: { errorCode: 'action_disabled' } } },
        Ask: { home: { archived: false, renamed: false }, read: { archive: asked, rename: asked } },
        'no choice': { home: { archived: true, renamed: true }, read: { archive: { ok: true }, rename: { ok: true } } },
      }[choice]!);
    });
});
