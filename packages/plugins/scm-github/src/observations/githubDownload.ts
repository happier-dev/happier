import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { GithubApiMediaClientV1 } from './githubApiClient.js';
import {
  classifyGithubResponseFailure, classifyGithubTransportFailure, describeGithubRateLimitFailure,
} from './githubResponseFailure.js';

export function acquireGithubDownloadBytes(client: GithubApiMediaClientV1, url: string, context: PluginInvocationContext, message: string) {
  return async function* (signal: AbortSignal): AsyncIterable<Uint8Array> {
    const response = await client.requestMediaStream(url, signal).catch(error => {
      signal.throwIfAborted();
      throw new PluginError({ code: classifyGithubTransportFailure(error).code, message });
    });
    try {
      if (response.status !== 200) {
        const failure = classifyGithubResponseFailure({
          status: response.status, headers: response.headers, body: response.failureBody ?? new Uint8Array(),
          ...(client.requestId === undefined ? {} : { requestId: client.requestId }),
        }, Date.now());
        throw new PluginError({
          code: failure.code,
          message: [failure.class === 'rateLimit' ? describeGithubRateLimitFailure(failure.retryNotBeforeMs) : message,
            failure.detail].filter(Boolean).join(' '),
          retryable: failure.class === 'rateLimit' || failure.class === 'transient',
          details: {
            ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
            ...(failure.retryNotBeforeMs === undefined ? {} : { retryNotBeforeMs: failure.retryNotBeforeMs }),
          },
        });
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
