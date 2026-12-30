import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, accountSettingsParse } from '@happier-dev/protocol';
import { COMMUNITY_INDEX_ACTION_IDS_V1 as action } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { actionCliCommandInputArgv, composeActionCliInput, parseActionCliInput } from '@/cli/actions/parseCommandInput';
import { stripTransportTokens } from '@/cli/actions/executeCommand';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountServerActionDeps } from './accountServerActionDeps';

afterEach(() => { vi.restoreAllMocks(); });

it('executes verification grant and revoke from the CLI through the credentialed Home transport', async () => {
  const home = { serverId: 'verification-home', serverHttpBaseUrl: 'https://verification-home.example.test' };
  const accountId = 'operator-account';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`;
  const app = fastify();
  const writes: unknown[] = [];
  // The remote Home HTTP boundary is substituted; the real executor, policy,
  // caller stamping, Action binder, credential headers and result mapper run.
  for (const operation of ['grant', 'revoke'] as const) app.post(`/v1/community-index/operator/listings/:slug/verification/${operation}`, request => {
    writes.push({ operation, authorization: request.headers.authorization, params: request.params, body: request.body });
    return { ok: true };
  });
  const restore = installAxiosFastifyAdapter({ app, origin: home.serverHttpBaseUrl });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = new Request(url, init);
    expect(request.url).toBe(`${home.serverHttpBaseUrl}/v1/features`);
    expect(request.method).toBe('GET');
    expect(request.headers.get('authorization')).toBeNull();
    return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
  });
  let settings = normalizeActionsSettingsV1({ v: 1 });
  for (const actionId of [action.verificationGrant, action.verificationRevoke]) {
    for (const surface of ['cli'] as const) settings = setActionApprovalOverride({ settings, actionId, surface, approvalRequired: false });
  }
  const executor = createCliActionExecutor({ ...home, token, credentials: { token, encryption: null },
    sessionId: 'operator-session', mode: 'plain', ctx: null, admittedAccountEncryptionMode: 'plain',
    accountServerActionDeps: createAccountServerActionDeps({ ...home, token }),
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: settings }) }),
  });
  try {
    // Public argv must discover the generated leaf, compile its real schema,
    // and carry the parsed input into the same credentialed Action executor.
    const reviewedPublication = { version: '2', publisherByline: 'Release author' };
    for (const [operation, actionId, reason] of [
      ['grant', action.verificationGrant, 'Reviewed source'],
      ['revoke', action.verificationRevoke, 'CLI review withdrawn'],
    ] as const) {
      const argv = ['operator', 'community-index', 'listing', 'verification', operation,
        '--slug', 'reviewed-pack', '--reason', reason,
        ...(operation === 'grant' ? ['--reviewed-publication-json', JSON.stringify(reviewedPublication)] : []),
        '--server-id', home.serverId, '--json'];
      const command = await resolveAdmittedActionCliCommand(argv);
      expect(command?.actionId).toBe(actionId);
      if (!command) throw new Error('Expected the public verification CLI command');
      const parsed = parseActionCliInput(command, stripTransportTokens(command, actionCliCommandInputArgv(command, argv)));
      expect(parsed.ok, parsed.ok ? undefined : parsed.message).toBe(true);
      if (!parsed.ok) throw new Error(parsed.message);
      const bound = composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
        callerSchema: command.callerSchema, wholeInputSchema: command.wholeInputSchema,
        bindInput: command.spec.cli?.bindInput, deferServerId: true,
        context: { actionId, invocationId: `verification-${operation}`, commandPath: command.path } });
      expect(bound).toMatchObject({ ok: true, input: { slug: 'reviewed-pack', reason, ...(operation === 'grant' ? { reviewedPublication } : {}) } });
      if (!bound.ok) throw new Error(bound.message);
      expect(await executor.execute(command.actionId, bound.input, { surface: 'cli' }))
        .toMatchObject({ ok: true, result: { ok: true } });
    }
    expect(writes).toEqual([
      { operation: 'grant', authorization: `Bearer ${token}`, params: { slug: 'reviewed-pack' }, body: { reason: 'Reviewed source', reviewedPublication } },
      { operation: 'revoke', authorization: `Bearer ${token}`, params: { slug: 'reviewed-pack' }, body: { reason: 'CLI review withdrawn' } },
    ]);
  } finally { restore(); await app.close(); }
});
