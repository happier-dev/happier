import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ActionRequestAttributionV1Schema, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { TurnRequester } from '@/agent/runtime/session/turn/turnRequester';

/** Reopen the requester in a new process with only the delivered wake and access to Home. */
export async function resolveReopenedTurnRequester(input: Readonly<{
  wake: Parameters<TurnRequester['resolve']>[0];
  serverUrl: string;
  persona: Readonly<{ serverId: string; sessionId: string }>;
  ownAccountId: string;
  token: string;
}>): Promise<ActionRequestAttributionV1 | undefined> {
  const cli = resolve(import.meta.dirname, '../../..');
  const script = `
    import { readFileSync } from 'node:fs';
    import { createTurnRequester } from './src/agent/runtime/session/turn/turnRequester.ts';
    import { readWhetherOthersWrote } from './src/session/services/transcript/typedSender.ts';
    import { runWithServerHttpBaseUrl } from './src/api/client/serverHttpBaseUrl.ts';
    const { wake, serverUrl, persona, ownAccountId, token } = JSON.parse(readFileSync(0, 'utf8'));
    const { sessionId, serverId } = persona;
    const requester = createTurnRequester({
      createdHere: false, sessionId, ownAccountId, getServerIdentityId: () => serverId,
      readLastTypedSender() { throw new Error('The wake must keep the original requester'); },
      didOthersWrite: signal => readWhetherOthersWrote({ mode: 'plain', ctx: null, token, sessionId, ownAccountId, signal }),
    });
    const attribution = await runWithServerHttpBaseUrl(serverUrl, () => requester.resolve(wake));
    console.log(JSON.stringify(attribution ?? null));
  `;
  const child = promisify(execFile)(process.execPath, [
    '--conditions=happier-source', '--import', '../../packages/cli-common/registerSourceRuntime.mjs', '--input-type=module',
    '-e', script,
  ], { cwd: cli, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(cli, 'tsconfig.json') } });
  child.child.stdin?.end(JSON.stringify(input));
  const { stdout } = await child;
  const attribution: unknown = JSON.parse(stdout);
  return attribution === null ? undefined : ActionRequestAttributionV1Schema.parse(attribution);
}
