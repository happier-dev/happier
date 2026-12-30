import { describe, expect, it } from 'vitest';
import { type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { FileDownloadResultV1ProtocolSchema, type FileDownloadResultV1 } from '@happier-dev/plugin-sdk/protocol';
import { executeGithubReleaseOperationV1 } from './operations.js';
import { classifyGithubResponseFailure, describeGithubRateLimitFailure } from '../observations/githubResponseFailure.js';
import { createGithubNativeApiClient } from '../observations/githubApiClient.js';
import { type StubHttpResponse, createStubGithubTransport } from '../triage/testkit/githubTriage.test-support.js';

const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
const input = { repository, repositoryId: '42', releaseId: '7', assetId: '9', destination: { destinationId: 'opaque-receiver' } };
const bytes = new Uint8Array([0, 255, 128, 1]);
const asset = { id: 9, name: 'release.zip', label: null, content_type: 'application/zip', size: bytes.length, state: 'uploaded' };
const receipt: FileDownloadResultV1 = { success: true, status: 'accepted', operationId: 'host-operation', destinationId: input.destination.destinationId,
  prepared: { transferId: 'host-transfer', name: asset.name, sizeBytes: bytes.length,
    manifestHash: `sha256:${'a'.repeat(64)}`, expiresAt: 1, endpointCandidates: [] } };
function harness(options: { redirect?: boolean; member?: boolean; publicationError?: boolean; signal?: AbortSignal; refusal?: StubHttpResponse } = {}) {
  const published: unknown[] = [];
  const h = createStubGithubTransport({ signal: options.signal,
    nativeMaterialization: { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } },
    respond: request => {
      const url = new URL(request.url);
      if (url.pathname === '/repos/acme/widgets') return { status: 200, body: { id: 42, full_name: 'acme/widgets', private: true } };
      if (url.pathname === '/repos/acme/widgets/releases/7') return { status: 503, body: {} };
      if (url.pathname === '/repos/acme/widgets/releases/7/assets') return { status: 200, body: options.member === false ? [] : [asset] };
      if (url.pathname === '/repos/acme/widgets/releases/assets/9' && options.refusal) return options.refusal;
      if (url.pathname === '/repos/acme/widgets/releases/assets/9') return options.redirect
        ? { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/download/opaque?signature=fixture' } }
        : { status: 200, rawBody: bytes };
      if (url.origin === 'https://release-assets.githubusercontent.com') return { status: 200, rawBody: bytes };
      throw new Error('Unexpected provider request');
    } });
  const context: PluginInvocationContext = { ...h.context, services: { ...h.context.services, fs: { ...h.context.services.fs,
    async prepareDownload(acquired) {
      const chunks = typeof acquired.bytes === 'function' ? acquired.bytes(h.context.signal) : [acquired.bytes];
      const data: Uint8Array[] = [];
      for await (const chunk of chunks) data.push(chunk);
      published.push({ ...acquired, bytes: Uint8Array.from(Buffer.concat(data)) });
      if (options.publicationError) throw new Error('Publication response lost');
      return receipt;
    },
  } } };
  return { ...h, context, published };
}

describe('release asset acquisition consumes canonical file custody', () => {
  it.each([false, true])('passes binary bytes and the opaque destination through the canonical receipt (%s redirect)', async redirect => {
    const h = harness({ redirect });
    expect(await executeGithubReleaseOperationV1('downloadAsset', input, h.context)).toEqual(receipt);
    expect(FileDownloadResultV1ProtocolSchema.safeParse(receipt).success).toBe(true);
    expect(h.requests.map(request => new URL(request.url).pathname)).toContain('/repos/acme/widgets/releases/7/assets');
    expect(h.requests.map(request => new URL(request.url).pathname)).not.toContain('/repos/acme/widgets/releases/7');
    expect(h.published).toEqual([{ name: asset.name, bytes, destination: input.destination, expectedSizeBytes: bytes.length }]);
    expect(h.requests.filter(request => request.url.includes('/releases/assets/9'))).toHaveLength(1);
    expect(h.requests.find(request => request.url.includes('/releases/assets/9'))?.headers.Accept).toBe('application/octet-stream');
    const storage = h.requests.find(request => new URL(request.url).origin === 'https://release-assets.githubusercontent.com');
    if (redirect) expect(Object.keys(storage!.headers).some(name => name.toLowerCase() === 'authorization')).toBe(false);
    expect(JSON.stringify(receipt)).not.toContain('signature=');
  });

  it('reports the same reason and retry time as an ordinary GitHub refusal', async () => {
    const refusal = {
      status: 403,
      headers: { 'x-github-request-id': 'ABC1:123', 'retry-after': new Date(Date.now() + 120_000).toUTCString() },
      body: { message: 'You have exceeded a secondary rate limit.' },
    };
    const download = harness({ refusal });
    const ordinary = harness({ refusal });
    const client = await createGithubNativeApiClient(ordinary.context);
    const response = await client.request({ url: 'https://api.github.com/repos/acme/widgets/releases/assets/9' });
    const failure = classifyGithubResponseFailure(response, Date.now());
    expect(failure).toMatchObject({ class: 'rateLimit', code: 'github_secondary_rate_limited', detail: 'GitHub request ID: ABC1:123' });
    await expect(executeGithubReleaseOperationV1('downloadAsset', input, download.context)).rejects.toMatchObject({
      code: failure.code,
      message: `${describeGithubRateLimitFailure(failure.retryNotBeforeMs)} ${failure.detail}`,
      data: { details: { retryNotBeforeMs: failure.retryNotBeforeMs } },
    });
    expect(download.published).toHaveLength(0);
    expect(download.requests.filter(request => request.url.endsWith('/assets/9'))).toHaveLength(1);
    const countAfterRefusal = download.requests.length;
    const subsequentClient = await createGithubNativeApiClient(download.context);
    const subsequent = await subsequentClient.request({ url: 'https://api.github.com/repos/acme/widgets/releases/7' });
    expect(classifyGithubResponseFailure(subsequent, Date.now())).toMatchObject({
      class: 'rateLimit', retryNotBeforeMs: failure.retryNotBeforeMs,
    });
    expect(download.requests).toHaveLength(countAfterRefusal);
  });

  it('refuses an asset outside the selected release before requesting its bytes', async () => {
    const h = harness({ member: false });
    expect(await executeGithubReleaseOperationV1('downloadAsset', input, h.context)).toMatchObject({
      success: false, status: 'failed', errorCode: 'github_release_asset_not_found',
    });
    expect(h.published).toHaveLength(0);
    expect(h.requests.some(request => request.url.includes('/releases/assets/9'))).toBe(false);
  });

  it('does not reinterpret uncertain publication as a safe acquisition failure or replay it', async () => {
    const h = harness({ publicationError: true });
    await expect(executeGithubReleaseOperationV1('downloadAsset', input, h.context)).rejects.toThrow('Publication response lost');
    expect(h.published).toHaveLength(1);
  });
});
