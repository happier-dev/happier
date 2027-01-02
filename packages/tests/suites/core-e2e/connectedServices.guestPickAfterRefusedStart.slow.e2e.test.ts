import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  installBundledPluginUiDeclarationsForTests,
  installPersonFirstUseAnswerBoundary,
  installPersonTransientConfirmationBoundary,
  pickUiGuestSessionConnectedAccount,
  saveUiConnectedAccountCredential,
  submitUiSessionSpawnNew,
} from '@happier-tests/ui-action-client';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { parsePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { startFakeTokenServer } from '../../src/testkit/connectedServicesCodexDaemon';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, action: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const answer = await person.executeAsPerson(action, input);
  if (!answer.ok) throw new Error(`${action} refused: ${answer.errorCode}`);
  return answer.result;
}

it.each(['plain', 'e2ee'] as const)('uses the guest’s account after a signed-out start and a daemon restart (%s)', async encryption => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const declarations = await Promise.all(['opencode', 'openai'].map(plugin => {
    const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
      join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests', `${plugin}.json`)));
    return projectBundledPluginUiDeclaration({
      packageName: `@happier-dev/plugins-${plugin}`, packageVersion: manifest.version, manifest, artifactGraphs: [],
    });
  }));
  onTestFinished(installBundledPluginUiDeclarationsForTests(declarations));

  const profileId = 'guest-openai';
  const apiKey = 'sk-test-guest-openai';
  const modelId = 'openai/gpt-4.1-mini';
  const firstPrompt = 'Start on the signed-out computer';
  const requests: { signIn: 'none' | 'guest' | 'other'; prompt: string; answer?: string }[] = [];
  const vendor = await startFakeTokenServer({ respond: ({ path, body }) => {
    if (path !== '/responses') return { status: 404, body: {} };
    const request = JSON.parse(body) as { apiKey: string | null; input: string };
    const signIn = request.apiKey === null ? 'none' : request.apiKey === apiKey ? 'guest' : 'other';
    if (signIn !== 'guest') {
      requests.push({ signIn, prompt: request.input });
      return { status: 401, body: { error: { code: 'invalid_api_key' } } };
    }
    const answer = `vendor-answer-${randomUUID()}`;
    requests.push({ signIn, prompt: request.input, answer });
    return { status: 200, body: { output: [{ content: [{ text: answer }] }] } };
  } });
  onTestFinished(() => vendor.stop());

  const testDir = createRunDirs({ runLabel: 'guest-pick-after-refused-start' }).testDir(encryption);
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(encryption === 'plain' ? { serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    } } : {}),
  });
  onTestFinished(() => fixture.stop());
  const accountMode = encryption === 'plain' ? { encryptionMode: 'plain' as const } : {};
  const owner = await fixture.createAccount('owner', accountMode);
  const guest = await fixture.createAccount('guest', accountMode);
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: readAccountIdFromToken(owner.auth.token), requestKey: randomUUID() }));
  const guestId = readAccountIdFromToken(guest.auth.token);
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing' });

  const baseUrl = fixture.server.baseUrl;
  const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;
  const serviceKey = buildQualifiedPluginContributionKey(service);

  const agentDir = join(testDir, 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(agentDir, { keepConversations: true,
    nativeVendor: { modelId, url: new URL('/responses', vendor.tokenUrl).href },
  });
  const machine = await fixture.enrollDaemon(owner, { env: {
    HAPPIER_OPENCODE_BACKEND_MODE: 'server', HAPPIER_OPENCODE_PATH: join(agentDir, 'opencode'),
  } });
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
  });
  await accept(owner, 'machines.access.prepareKeys', machine.target);

  const updatedAtMs = Date.now();
  expect((await fetchSessionsV2(baseUrl, guest.auth.token)).sessions).toEqual([]);
  const start = await submitUiSessionSpawnNew({
    ...fixture.personActionConnection, accountSecret: guest.auth.accountSigningSeed,
    ...(encryption === 'plain' ? { accountEncryptionMode: 'plain' as const } : {}),
    machineHomeDir: machine.homeDir, userAttemptId: randomUUID(),
    input: {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
      permissionMode: 'read-only', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' },
      configuration: { mode: { value: null, updatedAtMs },
        model: { value: modelId, updatedAtMs, selectionSource: 'explicit' },
        permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
      initialInput: { text: firstPrompt },
    },
  });
  if (!start.ok) throw new Error(`App Start was refused: ${start.errorCode}`);
  const created = SessionSpawnNewResultV1Schema.parse(start.result);
  if (created.type !== 'success') throw new Error(`App Start did not retain a Session: ${created.type}`);
  const { sessionId } = created;
  await waitForApi(async () => {
    const issue = (await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).lastRuntimeIssue;
    return issue?.failureCause?.failureReason === 'authentication_required' && issue.failureCause.httpStatus === 401;
  }, { context: 'the first turn is refused on the signed-out computer', timeoutMs: 90_000, failFast: true });
  expect(requests).toEqual([{ prompt: expect.stringContaining(firstPrompt), signIn: 'none' }]);

  try {
    await guest.withPersonActionClient(async (execute, compose, openSession) => {
      await saveUiConnectedAccountCredential({ service, accountId: profileId }, 'api-key', {
        v: 1, values: { token: apiKey },
      });
      const picked = await pickUiGuestSessionConnectedAccount({ sessionId, machineId: machine.target.machineId,
        routing: { agentId: 'opencode', selectedServiceId: serviceKey,
          bindings: { v: 2, bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'profile', profileId } } },
        },
      }, execute);
      expect(picked).toMatchObject({ ok: true });

      const page = encryption === 'e2ee' ? await openSession(sessionId) : undefined;
      const transcriptPath = buildSessionMessagesPath({ sessionId, scope: 'main', afterSeq: 0, role: 'agent' });
      try {
        const send = async (message: string) => {
          const submitted = await compose(sessionId, message);
          expect(submitted).toMatchObject({ type: 'success' });
          const findRequest = () => requests.find(request => request.prompt.includes(message));
          try {
            await waitForApi(() => !!findRequest(), { context: 'the vendor receives the next prompt', timeoutMs: 90_000 });
          } catch (error) {
            const [session, queue] = await Promise.all([
              fetchSessionV2(baseUrl, guest.auth.token, sessionId),
              listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId }),
            ]);
            const state = {
              switchAction: picked.ok ? picked.action : undefined,
              deferredSelection: picked.ok && picked.deferredGuestSelectionUpdatedAt !== undefined,
              active: session.active,
              wake: submitted.wake.state,
              wakeAttempted: submitted.wake.attempted,
              turn: session.latestTurnStatus,
              issue: session.lastRuntimeIssue?.code,
              cause: session.lastRuntimeIssue?.failureCause?.failureReason,
              pending: queue.data.pending?.map(item => {
                const delivery = parsePendingDeliveryStatusV1('deliveryStatus' in item ? item.deliveryStatus : undefined);
                return {
                  submitted: item.localId === submitted.localId,
                  status: item.status,
                  delivery: delivery?.status,
                  reason: delivery && 'reason' in delivery ? delivery.reason : undefined,
                  issue: delivery && 'runtimeIssueV1' in delivery ? delivery.runtimeIssueV1?.code : undefined,
                };
              }),
            };
            throw new Error(`The next prompt did not reach the vendor (${JSON.stringify(state)})`, { cause: error });
          }
          expect(requests.filter(request => request.prompt.includes(message)).map(request => request.signIn)).toEqual(['guest']);
          const answer = findRequest()?.answer;
          if (!answer) throw new Error('The vendor did not return an answer for this prompt');
          await waitForApi(async () => {
            if (page) return page.text().includes(answer);
            const response = await fetchJson<unknown>(new URL(transcriptPath, baseUrl).href, {
              headers: { Authorization: `Bearer ${guest.auth.token}` },
            });
            expect(response.status).toBe(200);
            return SessionMessagesPageV1Schema.parse(response.data).messages.some(({ content }) =>
              content.t === 'plain' && JSON.stringify(content.v).includes(answer));
          }, { context: 'the guest can read the vendor answer in the Session', timeoutMs: 30_000 });
        };
        await send(`Before daemon restart ${randomUUID()}`);
        await machine.restart();
        await send(`After daemon restart ${randomUUID()}`);
      } finally {
        page?.close();
      }
    });
  } catch (error) {
    const { stdout, stderr, internal } = await readDaemonDiagnostics(machine.daemon);
    console.warn('Machine diagnostics', { stdout, stderr, internal });
    throw error;
  }
});
