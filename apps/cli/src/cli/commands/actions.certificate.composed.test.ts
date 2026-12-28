import { createHash } from 'node:crypto';
import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';

import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { addServerProfile, setActiveServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { withTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureStdout } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from './actions';
import { handleAuthCommand } from './auth';

const terminal = vi.hoisted(() => ({ confirm: vi.fn<(question: string) => Promise<boolean>>(), interactive: true }));
vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({ promptConfirmYesNo: terminal.confirm }));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  isInteractiveTerminal: () => terminal.interactive,
}));
vi.mock('ink', () => ({ render: vi.fn() }));

afterEach(() => {
  terminal.interactive = true;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
  reloadConfiguration();
  process.exitCode = undefined;
});

it.each([
  { operation: 'connect', policy: 'default', allow: true, entry: 'actions' },
  { operation: 'connect', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'connect', policy: 'ask', allow: true, entry: 'security' },
  { operation: 'replace', policy: 'ask', allow: false, entry: 'security' },
  { operation: 'disconnect', policy: 'default', allow: true, entry: 'security' },
  { operation: 'connect', policy: 'ask', allow: true, yes: true, entry: 'actions' },
  { operation: 'replace', policy: 'ask', allow: true, yes: true, entry: 'security' },
  // A script or an Agent's shell has no terminal to ask in; `--yes` or a saved permission is the answer there.
  { operation: 'connect', policy: 'default', allow: true, yes: true, headless: true, entry: 'actions' },
  { operation: 'replace', policy: 'allow', allow: true, headless: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'default', allow: true, yes: true, headless: true, entry: 'security' },
  { operation: 'connect', policy: 'default', allow: false, headless: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, yes: true, entry: 'security' },
  { operation: 'disconnect', policy: 'ask', allow: true, entry: 'security' },
  { operation: 'replace', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'replace', policy: 'allow', allow: true, entry: 'actions' },
  { operation: 'replace', policy: 'deny', allow: false, entry: 'actions' },
  { operation: 'replace', policy: 'ask', allow: true, losesClaimAcknowledgement: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, entry: 'actions' },
  { operation: 'disconnect', policy: 'ask', allow: true, isLastRoute: true, entry: 'actions' },
] as const)('executes $operation through $entry with $policy', async scenario => {
  await withTempDir('happier-cli-certificate-action-', async homeDir => {
    const origin = 'https://account.test';
    const base = `${origin}/managed`;
    const yes = 'yes' in scenario ? ['--yes'] : [];
    terminal.interactive = !('headless' in scenario);
    const actionId = scenario.operation === 'disconnect' ? 'account.identity.disconnect' : 'account.identity.connect';
    const token = `e30.${Buffer.from(JSON.stringify({
      sub: 'account-1', sid: 'terminal-sign-in', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.fixture`;
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', base);
    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', base);
    vi.stubEnv('HAPPIER_WEBAPP_URL', base);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_TOKEN', undefined);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } },
    })));
    reloadConfiguration();
    await addServerProfile({ name: 'Account Home', serverUrl: base, webappUrl: base, use: true });
    const saved = await setActiveServerProfileHomeConnectionDescriptor({
      v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: base, revision: 1,
      endpoints: [{ kind: 'https', url: base }],
    });
    const app = fastify();
    const events: string[] = [];
    let shownConfirmation: string | undefined;
    const verifiedName = 'Verified certificate holder';
    terminal.confirm.mockImplementation(async question => {
      if (scenario.operation !== 'disconnect') expect(question).toContain(verifiedName);
      shownConfirmation = question;
      events.push('review');
      return scenario.allow;
    });
    const actionsSettingsV1 = setActionApprovalOverride({
      settings: normalizeActionsSettingsV1({ v: 1, actions: scenario.policy === 'deny' ? { [actionId]: { enabled: false } } : {} }),
      actionId, surface: 'cli', approvalRequired: scenario.policy === 'default' || scenario.policy === 'deny' ? null : scenario.policy === 'ask',
    });
    app.get('/managed/v2/account/settings', async () => AccountSettingsV2GetResponseSchema.parse({
      version: 1, content: { t: 'plain', v: { actionsSettingsV1 } },
    }));
    let proofHash = '';
    app.post<{ Body: { purpose: string; proofHash: string } }>('/managed/v1/auth/mtls', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body.purpose).toBe(`account_identity_${scenario.operation}`);
      proofHash = request.body.proofHash;
      events.push('preview');
      return { success: true, pending: 'pending-synthetic', intent: scenario.operation, identity: { displayName: verifiedName } };
    });
    app.post<{ Body: { purpose: string; code: string; proof: string } }>('/managed/v1/auth/mtls/claim', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body).toMatchObject({ purpose: `account_identity_${scenario.operation}`, code: 'pending-synthetic' });
      expect(createHash('sha256').update(request.body.proof).digest('hex')).toBe(proofHash);
      events.push('claim');
      if ('losesClaimAcknowledgement' in scenario) return reply.code(502).send({ error: 'bad_gateway' });
      return { success: true, connected: true };
    });
    app.delete('/managed/v1/connect/external/mtls', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      events.push('disconnect');
      if ('isLastRoute' in scenario) return reply.code(409).send({ error: 'identity-management-denied', reason: 'last_login_method' });
      return { success: true };
    });
    const restore = installAxiosFastifyAdapter({ app, origin });
    const output = captureStdout();
    try {
      await runWithServerProfileSelection(saved.id, async () => {
        await writeCredentialsTokenOnly({ token });
        if (scenario.entry === 'security') {
          await handleAuthCommand(['security', `${scenario.operation}-certificate`, ...yes, '--json']);
        } else {
          const input = scenario.operation === 'disconnect' ? { provider: 'mtls' } : { provider: 'mtls', intent: scenario.operation };
          await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), ...yes, '--json']);
        }
      });
      const unanswered = 'headless' in scenario && scenario.policy === 'default' && !yes.length;
      const expectedEvents = scenario.policy === 'deny' || unanswered ? []
        : scenario.operation === 'disconnect' ? [...(yes.length ? [] : ['review']), 'disconnect']
        : ['preview', ...(!yes.length && (scenario.policy === 'ask' || scenario.policy === 'default') ? ['review'] : []), ...(scenario.allow ? ['claim'] : [])];
      expect(events).toEqual(expectedEvents);
      if (scenario.operation === 'disconnect' && !yes.length) {
        expect(shownConfirmation).toMatch(/a Home allowing certificate enrollment.+could create a new Account/i);
      }
      const envelope = JSON.parse(output.text());
      if ('isLastRoute' in scenario) expect(envelope).toMatchObject({ ok: false, error: { code: 'last_login_method' } });
      else if ('losesClaimAcknowledgement' in scenario) expect(envelope).toMatchObject({ ok: false, error: { code: 'outcome_unknown' } });
      else if (scenario.policy === 'deny') expect(envelope).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
      else if (unanswered) expect(envelope).toMatchObject({ ok: false, error: { code: 'action_interactive_review_required' } });
      else expect(envelope).toMatchObject({ ok: scenario.allow });
      expect(output.text()).not.toContain('pending-synthetic');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });
});
