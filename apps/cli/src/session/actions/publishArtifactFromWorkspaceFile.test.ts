import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { ArtifactBlobReferenceV1Schema, ArtifactBlobWriteV1Schema, decodePlainArtifactStoredContent, decodeBase64 } from '@happier-dev/protocol';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, ArtifactHtmlBundleV1Schema } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createEnrolledAccountFixture } from '@/testkit/auth/enrolledAccount';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import type { ResourceDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import { mayRecognizeOwnedResourceIdV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { decryptWithDataKey } from '@/api/encryption';
import { openResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { publishArtifactFromWorkspaceFile, readArtifactWorkspaceFile } from './publishArtifactFromWorkspaceFile';

const http = { post: vi.fn(), get: vi.fn() };

describe('explicit Artifact publication from the caller workspace', () => {
  let root: string;
  const homeId = 'srv_publication_home';
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
  let owner: Awaited<ReturnType<typeof createEnrolledAccountFixture>>;
  let sealCurrentness: Awaited<ReturnType<typeof createAccountSealCurrentnessFixture>>;
  beforeAll(async () => {
    owner = await createEnrolledAccountFixture({ homeId, accountId: 'owner', recoverySecret: randomBytes(32) });
    sealCurrentness = await createAccountSealCurrentnessFixture({ token, encryption: owner.encryption }, homeId);
  });
  const store = (mode: 'plain' | 'e2ee' = 'plain') => createAccountArtifactStore({ serverIdentityId: homeId,
    credentials: { token, encryption: mode === 'plain' ? null : owner.encryption }, savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'session' }, getAccountEncryptionMode: async () => mode });
  const openDataKey = async (envelope: unknown, purpose: ResourceDataKeyPurpose = 'artifact') =>
    (await owner.openDataKey(String(envelope), purpose))!;
  const open = async (value: unknown, envelope?: unknown, purpose?: ResourceDataKeyPurpose) => envelope
    ? decryptWithDataKey(decodeBase64(String(value)), await openDataKey(envelope, purpose))
    : decodePlainArtifactStoredContent(String(value));
  const openManagerDetails = async (mode: 'plain' | 'e2ee', written: Readonly<Record<string, unknown>>) => {
    const part = readArtifactRevisionDetailsFrameV1({ mode, provenance: String(written.provenance) })?.managers;
    return part?.t === 'encrypted' ? await open(part.c, written.provenanceDataEncryptionKey, 'artifact-provenance') : part?.v;
  };
  beforeEach(async () => {
    // Replace HTTP effects while retaining the real client's redirect configuration.
    vi.spyOn(axios, 'post').mockImplementation(http.post);
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => String(url).endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)
      ? { status: 200, data: sealCurrentness } : http.get(url, config));
    root = await mkdtemp(join(tmpdir(), 'artifact-publication-'));
    await mkdir(join(root, 'workspace'));
    http.post.mockReset();
    http.get.mockReset();
    http.post.mockImplementation(async (_url: string, wire: Record<string, unknown> | Buffer) => ({ status: 200,
      data: { id: readCarrierMutation(wire).id, headerVersion: 1, bodyVersion: 1 } }));
  });
  afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

  it.each(['text/html', 'application/vnd.happier.html-bundle+json'])('publishes %s as exact html kind and preserves all source bytes', async (mime) => {
    const text = mime === 'text/html' ? '<h1>HTML</h1>' : JSON.stringify({ v: 1, entrypoint: 'pages/index.html', files: {
      'pages/index.html': { mime: 'text/html', contentBase64: Buffer.from('<img src="../assets/icon.svg">').toString('base64') },
      'assets/icon.svg': { mime: 'image/svg+xml', contentBase64: Buffer.from('<svg/>').toString('base64') },
    } });
    await writeFile(join(root, 'workspace', 'document'), text);
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: { url: `https://isolated.example/a/${url.split('/').at(-2)}` } }));
    const result = await publishArtifactFromWorkspaceFile({ store: store(), caller: { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') }, input: { path: 'document', mime } });
    expect(result).toEqual({ artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } });
    const payload = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    expect(decodePlainArtifactStoredContent(String(payload.header))).toMatchObject({ kind: 'html', mime });
    if (mime === 'text/html') expect(decodePlainArtifactStoredContent(String(payload.body))).toEqual({ body: text });
    else expect(ArtifactBlobWriteV1Schema.parse(payload.blob).content).toEqual({ t: 'plain', v: Buffer.from(text).toString('base64') });
  });

  it('infers HTML filenames only without conflicting caller declarations', async () => {
    await writeFile(join(root, 'workspace', 'document.HTML'), '<h1>HTML</h1>');
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: { url: `https://isolated.example/a/${url.split('/').at(-2)}` } }));
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    for (const input of [{ path: 'document.HTML' }, { path: 'document.HTML', kind: 'published.v1' },
      { path: 'document.HTML', mime: 'text/plain' }, { path: 'document.HTML', mime: 'text/html; charset=utf-8' }]) {
      const result = await publishArtifactFromWorkspaceFile({ store: store(), caller, input });
      const header = decodePlainArtifactStoredContent(http.post.mock.calls.at(-1)?.[1].header);
      const isHtml = !('kind' in input) && (!('mime' in input) || input.mime?.startsWith('text/html'));
      expect(header).toMatchObject({ kind: isHtml ? 'html' : 'published.v1' });
      expect(result).not.toHaveProperty('previewUrl');
      expect(result).not.toHaveProperty('previewError');
    }
  });

  it('refuses changed binary content before the Artifact write and acknowledges a matching digest', async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 25]);
    await writeFile(join(root, 'workspace', 'attachment.png'), bytes);
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    const input = { path: 'attachment.png', mime: 'image/png', expectedSha256: '0'.repeat(64) };
    await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input }))
      .rejects.toMatchObject({ code: 'artifact_source_digest_mismatch' });
    expect(http.post).toHaveBeenCalledTimes(0);
    const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
    const matching = { ...input, expectedSha256 };
    await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input: matching }))
      .resolves.toMatchObject({ artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } });
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.get).toHaveBeenCalledTimes(0);
  });

  it.each(['plain', 'e2ee'] as const)('publishes a declared HTML folder on %s Accounts with exact JS, CSS, image, font and resource bytes', async mode => {
    const directory = join(root, 'workspace', 'site');
    await mkdir(join(directory, 'pages'), { recursive: true });
    await mkdir(join(directory, 'assets'));
    const assets = {
      'pages/index.html': { mime: 'text/html', bytes: Buffer.from('<script type="module" src="../assets/main.mjs"></script>') },
      'assets/main.mjs': { mime: 'text/javascript', bytes: Buffer.from('import "./dep.js"; fetch("../data.json")') },
      'assets/dep.js': { mime: 'text/javascript', bytes: Buffer.from('document.body.dataset.loaded = "yes"') },
      'assets/style.css': { mime: 'text/css', bytes: Buffer.from('@font-face {src:url("./font.woff2")}') },
      'assets/icon.png': { mime: 'image/png', bytes: Buffer.from([137, 80, 78, 71, 0, 255]) },
      'assets/font.woff2': { mime: 'font/woff2', bytes: Buffer.from([119, 79, 70, 50, 0, 255]) },
      'data.json': { mime: 'application/json', bytes: Buffer.from('{"result":42}') },
    };
    for (const [path, asset] of Object.entries(assets)) await writeFile(join(directory, path), asset.bytes);
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    const acquired = await readArtifactWorkspaceFile({ caller, path: 'site', entrypoint: 'pages/index.html' });
    const expected = { v: 1, entrypoint: 'pages/index.html', files: Object.fromEntries(Object.entries(assets)
      .map(([path, asset]) => [path, { mime: asset.mime, contentBase64: asset.bytes.toString('base64') }])) };
    expect(acquired.bundle).toEqual(expected);
    expect(acquired.path).toBe('site');
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: { url: `https://isolated.example/a/${url.split('/').at(-2)}` } }));
    const result = await publishArtifactFromWorkspaceFile({ store: store(mode), caller,
      input: { path: 'site', entrypoint: 'pages/index.html', title: 'Experiment', mime: 'text/html', kind: 'html', requestedCapabilities: { network: 'none' } } });
    expect(result).toEqual({ artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } });
    const payload = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    const envelope = mode === 'e2ee' ? payload.dataEncryptionKey : undefined;
    expect(await open(payload.header, envelope)).toMatchObject({ title: 'Experiment', kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 });
    const blob = ArtifactBlobWriteV1Schema.parse(payload.blob);
    const openedBody: unknown = await open(payload.body, envelope);
    if (!openedBody || typeof openedBody !== 'object' || !('body' in openedBody)) throw new Error('Expected publication body');
    const reference = ArtifactBlobReferenceV1Schema.parse(openedBody.body);
    const dataKey = mode === 'e2ee'
      ? await openDataKey(envelope) : null;
    const publishedBytes = await openResourceBinaryContent({ mode, dataKey }, reference, blob.content);
    expect(ArtifactHtmlBundleV1Schema.parse(JSON.parse(Buffer.from(publishedBytes).toString('utf8')))).toEqual({ ...expected, requestedCapabilities: { network: 'none' } });
  });

  it('returns the canonical one-file bundle when acquiring HTML without creating an Artifact', async () => {
    await writeFile(join(root, 'workspace', 'index.html'), '<h1>Hello</h1>');
    const acquired = await readArtifactWorkspaceFile({ caller: { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') }, path: 'index.html' });
    expect(acquired.bundle).toEqual({ v: 1, entrypoint: 'index.html', files: { 'index.html': {
      mime: 'text/html', contentBase64: Buffer.from('<h1>Hello</h1>').toString('base64'),
    } } });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refuses a missing or invalid folder entrypoint before publication', async () => {
    await mkdir(join(root, 'workspace', 'site'));
    await writeFile(join(root, 'workspace', 'site', 'index.html'), '<h1>Hello</h1>');
    await writeFile(join(root, 'workspace', 'site', 'main.js'), 'export {}');
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    for (const entrypoint of [undefined, '../site/index.html', '/index.html', 'pages\\index.html', 'missing.html', 'main.js']) {
      await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input: { path: 'site', entrypoint } }))
        .rejects.toMatchObject({ code: 'artifact_source_forbidden' });
    }
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refuses folder symlinks, asset symlinks and symlink ancestors even when their destinations stay inside the workspace', async () => {
    const outsideFolder = 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.';
    await mkdir(join(root, 'workspace', 'site'));
    await writeFile(join(root, 'workspace', 'site', 'index.html'), '<h1>Hello</h1>');
    await symlink(join(root, 'workspace', 'site'), join(root, 'workspace', 'linked-site'), process.platform === 'win32' ? 'junction' : 'dir');
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    for (const input of [{ path: 'linked-site', entrypoint: 'index.html' }, { path: 'linked-site/index.html' }]) {
      await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input })).rejects.toMatchObject({ code: 'artifact_source_forbidden', error: outsideFolder });
    }
    await symlink(join(root, 'workspace', 'site', 'index.html'), join(root, 'workspace', 'site', 'linked.html'));
    await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input: { path: 'site', entrypoint: 'index.html' } }))
      .rejects.toMatchObject({ code: 'artifact_source_forbidden', error: outsideFolder });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('publishes a completed %s multi-chunk text copy without public source disclosure', async mode => {
    const text = 'Published output\n'.repeat(40_000);
    await writeFile(join(root, 'workspace', 'result.md'), text);
    await expect(publishArtifactFromWorkspaceFile({ store: store(mode), caller: {
      sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace'), runId: 'run',
    }, input: { path: 'result.md', title: 'Result', mime: 'text/markdown' } }))
      .resolves.toMatchObject({ revision: { headerVersion: 1, bodyVersion: 1 } });
    const payload = http.post.mock.calls[0]?.[1];
    expect(await open(payload.header, mode === 'e2ee' ? payload.dataEncryptionKey : undefined)).toMatchObject({ title: 'Result', kind: 'published.v1', mime: 'text/markdown', sizeBytes: Buffer.byteLength(text) });
    expect(await open(payload.header, mode === 'e2ee' ? payload.dataEncryptionKey : undefined)).not.toHaveProperty('source');
    expect(await openManagerDetails(mode, payload)).toMatchObject({ facts: { source: {
        sessionId: 'session', runId: 'run', machineId: 'machine', path: 'result.md',
        sha: createHash('sha256').update(text).digest('hex'),
      } } });
    expect(await open(payload.body, mode === 'e2ee' ? payload.dataEncryptionKey : undefined)).toEqual({ body: text });
  });

  it('refuses parent traversal and symlink escapes before Artifact creation', async () => {
    await writeFile(join(root, 'private.txt'), 'outside');
    await symlink(join(root, 'private.txt'), join(root, 'workspace', 'escape.txt'));
    for (const path of ['../private.txt', 'escape.txt']) {
      await expect(publishArtifactFromWorkspaceFile({ store: store(), caller: {
        sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace'),
      }, input: { path } })).rejects.toMatchObject({ code: 'artifact_source_forbidden' });
    }
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([{ mode: 'plain' as const, mime: 'image/png', bytes: Buffer.from([0xff, 0xfe, 0, 42]) },
    { mode: 'e2ee' as const, mime: 'image/png', bytes: Buffer.from([0xff, 0xfe, 0, 42]) },
    { mode: 'plain' as const, mime: 'application/pdf', bytes: Buffer.from('%PDF-1.7\n1 0 obj\nendobj\n%%EOF') }])
  ('publishes $mode $mime files as private blob content with workspace provenance', async ({ mode, bytes, mime }) => {
    await writeFile(join(root, 'workspace', 'binary'), bytes);
    await expect(publishArtifactFromWorkspaceFile({ store: store(mode), caller: {
      sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace'),
    }, input: { path: 'binary', mime } })).resolves.toMatchObject({ revision: { bodyVersion: 1 } });
    const payload = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    const blob = ArtifactBlobWriteV1Schema.parse(payload.blob);
    expect(blob.content).toMatchObject(mode === 'plain' ? { t: 'plain', v: bytes.toString('base64') } : { t: 'encrypted' });
    expect(await open(payload.body, mode === 'e2ee' ? payload.dataEncryptionKey : undefined)).toMatchObject({ body: {
      blobId: blob.blobId, mime, sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    } });
    expect(await open(payload.header, mode === 'e2ee' ? payload.dataEncryptionKey : undefined)).not.toHaveProperty('source');
    expect(await openManagerDetails(mode, payload)).toMatchObject({ facts: { source: { path: 'binary', sessionId: 'session' } } });
  });

  const keepingHome = () => {
    const home = createKeepingArtifactHome('owner', {});
    http.post.mockImplementation(async (url: string, body: unknown, config) => {
      const { pathname } = new URL(url);
      return home.handle('POST', pathname === ARTIFACT_UPLOAD_PATH_V1 ? '/v1/artifacts' : pathname, body, config);
    });
    http.get.mockImplementation(async (url: string, config) => {
      const { pathname } = new URL(url);
      return pathname.includes('/blobs/') ? { status: 200, data: home.rows.get(pathname.split('/')[3]!)?.blob }
        : home.handle('GET', pathname, undefined, config);
    });
    return home;
  };
  const publishReturned = (target: ReturnType<typeof store>, path: string, outputIndex: number) => publishArtifactFromWorkspaceFile({ store: target,
    caller: { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') }, input: { path },
    returnPublication: { eventId: 'report-1', outputIndex, returned: { v: 1, at: 1, by: { kind: 'session', id: 'session' } } } });

  it('opens a returned text, picture and page folder again on an encrypted Account, and finds them when the return is repeated', async () => {
    const home = keepingHome();
    const workspace = join(root, 'workspace');
    const picture = Buffer.from([137, 80, 78, 71, 0, 255]);
    await writeFile(join(workspace, 'notes.txt'), 'first');
    await writeFile(join(workspace, 'photo.png'), picture);
    await mkdir(join(workspace, 'site'));
    await writeFile(join(workspace, 'site', 'index.html'), '<img src="photo.png">');
    await writeFile(join(workspace, 'site', 'photo.png'), picture);
    const paths = ['notes.txt', 'photo.png', 'site'];
    const first: string[] = [];
    for (const [index, path] of paths.entries()) first.push((await publishReturned(store('e2ee'), path, index)).artifactId);
    // Only a library id makes an opener ask for the Account's own key copy; the App asks the same question.
    expect(first.map(mayRecognizeOwnedResourceIdV1)).toEqual([false, false, false]);

    await writeFile(join(workspace, 'notes.txt'), 'second');
    await writeFile(join(workspace, 'photo.png'), 'second');
    await rm(join(workspace, 'site'), { recursive: true });
    const reopen = store('e2ee');
    const bytesOf = async (artifactId: string) => reopen.readBinary({ artifactId, body: (await reopen.read(artifactId))!.body! });
    expect(await reopen.read(first[0]!)).toMatchObject({ body: 'first', header: { title: 'notes.txt' } });
    expect(Buffer.from(await bytesOf(first[1]!))).toEqual(picture);
    expect(JSON.parse(Buffer.from(await bytesOf(first[2]!)).toString('utf8'))).toMatchObject({ entrypoint: 'index.html',
      files: { 'photo.png': { contentBase64: picture.toString('base64') } } });
    for (const [index, path] of paths.entries()) expect(await publishReturned(reopen, path, index)).toMatchObject({ artifactId: first[index] });
    expect([...home.rows.keys()]).toEqual(first);
  });

  it.each(['session', 'execution_run'] as const)('finds the first output of a repeated %s report by its position when the host can only seal for the requester', async kind => {
    const home = keepingHome();
    const workspace = join(root, 'workspace');
    await writeFile(join(workspace, 'notes.txt'), 'first');
    const sealing = () => createAccountArtifactStore({ serverIdentityId: homeId,
      credentials: { token, encryption: null, accountXWingPublicKey: owner.xWingPublicKey },
      savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'session' }, getAccountEncryptionMode: async () => 'e2ee' });
    const submit = (path: string) => publishArtifactFromWorkspaceFile({ store: sealing(),
      caller: { sessionId: 'session', machineId: 'machine', directory: workspace, runId: 'run' }, input: { path },
      returnPublication: { eventId: 'report-1', outputIndex: 0, returned: { v: 1, at: 1, by: { kind, id: 'reporter' } } } });

    const { artifactId } = await submit('notes.txt');
    expect(await store('e2ee').read(artifactId)).toMatchObject({ body: 'first', header: { title: 'notes.txt' } });
    await rm(join(workspace, 'notes.txt'));
    await writeFile(join(workspace, 'renamed.txt'), 'changed');
    expect(await submit('renamed.txt')).toMatchObject({ artifactId });
    expect([...home.rows.keys()]).toEqual([artifactId]);
    expect(await store('e2ee').read(artifactId)).toMatchObject({ body: 'first', header: { title: 'notes.txt' } });
  });

  it('does not create an Artifact when transfer fails or cancellation precedes it', async () => {
    const caller = { sessionId: 'session', machineId: 'machine', directory: join(root, 'workspace') };
    await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input: { path: 'missing' } })).rejects.toBeDefined();
    await writeFile(join(root, 'workspace', 'binary'), Buffer.from([0xff, 0xfe]));
    const controller = new AbortController();
    controller.abort();
    await expect(publishArtifactFromWorkspaceFile({ store: store(), caller, input: { path: 'binary' }, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(http.post).not.toHaveBeenCalled();
  });
});
