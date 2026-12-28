import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { GithubApiMediaClientV1 } from './githubApiClient.js';
import { classifyGithubResponseFacts, classifyGithubTransportFailure } from './githubResponseFailure.js';

export function acquireGithubDownloadBytes(client: GithubApiMediaClientV1, url: string, context: PluginInvocationContext, message: string) {
  return async function* (signal: AbortSignal): AsyncIterable<Uint8Array> {
    const response = await client.requestMediaStream(url, signal).catch(error => {
      signal.throwIfAborted();
      throw new PluginError({ code: classifyGithubTransportFailure(error).code, message });
    });
    try {
      if (response.status !== 200) {
        const failure = classifyGithubResponseFacts({ status: response.status, headers: response.headers, messages: [] }, Date.now());
        throw new PluginError({ code: failure.code, message });
      }
      try {
        yield* response.chunks;
      } catch (error) {
        signal.throwIfAborted();
        throw new PluginError({ code: classifyGithubTransportFailure(error).code, message });
      }
    } finally {
      await response.dispose().catch(() => context.services.logger.warn('GitHub download response cleanup failed'));
    }
  };
}
