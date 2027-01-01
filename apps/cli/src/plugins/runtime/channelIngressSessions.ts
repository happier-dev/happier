import { isPluginActionApprovalRequestCreated, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createPluginSessionsInventory } from '@/session/services/pluginSessionsInventory';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

type ExactInventory = ReturnType<typeof createPluginSessionsInventory>;
type ChannelIngressSessions = Awaited<ReturnType<NonNullable<PluginServices['sessions']['forChannelIngress']>>>;

export function createChannelIngressSessions(input: Readonly<{
  homeUrl: string;
  boundSessionId?: string;
  createExactInventory: (sessionId: string) => ExactInventory;
  runAtHome: typeof runWithServerHttpBaseUrl;
  executeAction: ActionsService['execute'];
}>): ChannelIngressSessions {
  const bindExactSession = (id: string) => {
    const exact = input.createExactInventory(id);
    const read = async (options?: Parameters<typeof exact.get>[1]) => {
      const result = await input.runAtHome(input.homeUrl, () => exact.readChannelIngressSession(id, options));
      if (!result) return null;
      const { session, latestTurnId } = result;
      return Object.freeze({ latestTurnId, session: Object.freeze({
        summary: session.summary,
        send: (...args: Parameters<typeof session.send>) => input.runAtHome(input.homeUrl, () => session.send(...args)),
      }) });
    };
    let admitted: ReturnType<typeof read> | undefined;
    return (options?: Parameters<typeof exact.get>[1]) => admitted ??= read(options);
  };
  const boundSession = input.boundSessionId === undefined
    ? undefined : { id: input.boundSessionId, get: bindExactSession(input.boundSessionId) };
  let spawnedSession: Readonly<{ id: string; get: ReturnType<typeof bindExactSession> }> | undefined;
  const selected = (target?: 'bound' | 'spawned') => target === 'spawned' ? spawnedSession : boundSession;
  return Object.freeze({
    async get(options, target) {
      return (await selected(target)?.get(options))?.session ?? null;
    },
    async readLatestTurn(options) {
      return (await boundSession?.get(options))?.latestTurnId ?? null;
    },
    async spawn(spawnInput, options) {
      const result = await input.runAtHome(input.homeUrl, () =>
        input.executeAction(SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput, options));
      if (!isPluginActionApprovalRequestCreated(result) && result.type === 'success') {
        spawnedSession = { id: result.sessionId, get: bindExactSession(result.sessionId) };
      }
      return result;
    },
    async unarchive(options, target) {
      const selectedSession = selected(target);
      if (!selectedSession || !await selectedSession.get(options)) {
        throw new PluginError({ code: 'permission_denied', message: 'This Session does not belong to the Channel Account' });
      }
      return await input.runAtHome(input.homeUrl, () =>
        input.executeAction('session.unarchive', { sessionId: selectedSession.id }, options));
    },
    async readSpawnedTranscript(transcriptInput, options) {
      const spawned = spawnedSession;
      if (!spawned || !await spawned.get(options)) {
        throw new PluginError({ code: 'permission_denied', message: 'The Channel has not started an available Session' });
      }
      return await input.runAtHome(input.homeUrl, () =>
        input.executeAction(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { ...transcriptInput, sessionId: spawned.id }, options));
    },
  });
}
