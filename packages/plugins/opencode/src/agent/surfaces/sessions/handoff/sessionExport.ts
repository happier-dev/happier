import { projectPluginFailureText, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';

import type { OpenCodeSystemToolId } from '../../../systemTool.js';
import type { resolveOpenCodeManagedServerDialect } from '../../../runtime/server/managedServerDialect.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import { readOpenCodeV2Data, readOpenCodeV2SessionListPage } from '../../../runtime/server/openCodeV2Wire.js';
import { OPEN_CODE_MANAGED_SERVER_STARTUP_TIMEOUT_MS } from '../../../runtime/server/timeoutPolicy.js';
import type { OpenCodeExternalSessionSource } from '../external/client.js';
import {
  resolveOpenCodeExternalSessionsDialect,
  resolveOpenCodeSessionReadService,
} from '../external/managedServer.js';

/** A clean-up that fails is told in the log. It never replaces what the move already produced. */
export async function cleanUpAfterHandoff(
  context: PluginInvocationContext,
  cleanUp: () => void | Promise<void>,
): Promise<void> {
  try {
    await cleanUp();
  } catch (error) {
    context.services.logger.warn('OpenCode handoff clean-up failed', { error: projectPluginFailureText(error) });
  }
}

/**
 * One whole conversation as OpenCode's own export document, plus the generation
 * that answered. `exportJson` is `null` when OpenCode does not have it. `hasChildren`:
 * OpenCode 2 deletes the conversations its Agents started here together with it.
 *
 * It is read from the server, not from the export command: OpenCode 1.x exits
 * before a pipe has taken more than its buffer and reports success for the cut
 * document (1.14.41 and 1.19.6: 3.2 MB conversation, 64 to 440 KB received).
 */
export async function readOpenCodeSessionFromServer(params: Readonly<{
  context: PluginInvocationContext;
  source: OpenCodeExternalSessionSource;
  sessionId: string;
  systemToolId?: OpenCodeSystemToolId;
  resolvedDialect?: Awaited<ReturnType<typeof resolveOpenCodeManagedServerDialect>>;
}>): Promise<Readonly<{ dialect: OpenCodeServerDialect; exportJson: string | null; hasChildren?: boolean }>> {
  const { exec, managedServices } = params.context.services;
  const { signal } = params.context;
  const declaration = await resolveOpenCodeSessionReadService({
    source: params.source, systemToolId: params.systemToolId, resolvedDialect: params.resolvedDialect, exec, signal,
  });
  if (!declaration) throw new Error('The OpenCode server address of this conversation is not usable');
  const { spec, ownedDialect } = declaration;
  const server = await managedServices.supervise({ ...spec, id: `handoff/${spec.id}` }, { signal });
  try {
    await server.waitUntilHealthy({ timeoutMs: OPEN_CODE_MANAGED_SERVER_STARTUP_TIMEOUT_MS, signal });
    const dialect = ownedDialect ?? await resolveOpenCodeExternalSessionsDialect({
      source: params.source,
      managedEndpointRead: async (request) => await server.request({ ...request, method: 'GET', signal }),
      signal,
    });
    const read = async (pathAndQuery: string): Promise<unknown> => {
      const response = toManagedServiceResponse(await server.request({ pathAndQuery, method: 'GET', signal }));
      if (response.ok) return await response.json() as unknown;
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw new Error(`OpenCode could not read the conversation (HTTP ${response.status})`);
    };
    const id = encodeURIComponent(params.sessionId);
    if (dialect === 'v2') {
      const response = await read(`/api/experimental/session/${id}/export`);
      if (response === null) return { dialect, exportJson: null };
      const children = readOpenCodeV2SessionListPage(await read(`/api/session?parentID=${id}`));
      return { dialect, exportJson: JSON.stringify(readOpenCodeV2Data(response)), hasChildren: children.sessions.length > 0 };
    }
    const info = await read(`/session/${id}`);
    const messages = info === null ? null : await read(`/session/${id}/message`);
    return { dialect, exportJson: messages === null ? null : JSON.stringify({ info, messages }) };
  } finally {
    await cleanUpAfterHandoff(params.context, async () => await server.dispose());
  }
}
