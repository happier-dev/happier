import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionUpdatePostInputV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { logger } from '@/ui/logger';
import { reloadConfiguration } from '@/configuration';

const sessionId = 'c123456789012345678901234';

describe('files a worker lists in its report', () => {
  let folder: string;
  let home: ReturnType<typeof createPlainAccountArtifactHttpBoundary>;
  let fromRunStep: boolean;
  let committed: { report: SessionUpdatePostInputV1; eventId?: string }[];
  const file = (path: string, title?: string) => ({ kind: 'workspace_file' as const, sessionId, path, ...(title ? { title } : {}) });
  const post = async (deliverables: SessionUpdatePostInputV1['deliverables'], request: ActionExecutorContext = { actionRequestId: 'return-1' }, throughExecutor = false, feature?: SessionUpdatePostInputV1['appFeature']) => {
    const metadata = JSON.stringify({ machineId: 'local-machine', path: folder });
    const params = { token: home.credentials.token, credentials: home.credentials, sessionId, mode: 'plain' as const, ctx: null,
      rawSession: { machineId: 'local-machine', path: folder, metadata },
      postSessionUpdate: async (report: SessionUpdatePostInputV1, eventId?: string) => {
        committed.push({ report, eventId });
        return { persisted: true, localId: 'report-1' };
      } };
    const input = { summary: 'The sale page is ready.', deliverables, ...(feature ? { appFeature: feature } : {}) };
    const context: ActionExecutorContext = { surface: 'agent', defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, ...request };
    return throughExecutor
      ? await createCliActionExecutor(params).execute(SESSION_UPDATE_POST_ACTION_ID_V1, input, context)
      : await createCliActionDeps(params).sessionUpdatePost!({ ...input, context });
  };
  const entryOf = (index = 0) => {
    const item = committed.at(-1)?.report.deliverables?.[index];
    if (item?.kind !== 'artifact') throw new Error(`Expected a kept entry, got ${JSON.stringify(item)}`);
    return item;
  };
  const textOf = (artifactId: string) => decodePlainArtifactStoredContent(String(home.rows.get(artifactId)?.body));

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'keep-report-files-'));
    fromRunStep = false;
    committed = [];
    home = createPlainAccountArtifactHttpBoundary();
    const readHome = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(url).pathname === `/v2/sessions/${sessionId}`
      ? { status: 200, data: { session: { ...createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}' }),
        manager: { sessionId: 'lead-session' }, projectKey: 'shop',
        ...(fromRunStep ? { origin: { kind: 'run_step', runId: 'run-1' } } : {}) } } }
      : readHome(url, config));
    await updateMachineRegistration(() => ({ machineId: 'local-machine', accountId: 'owner' }));
  });
  afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); await rm(folder, { recursive: true, force: true }); });

  it('commits individual app discoveries from a Try it worker and keeps prior rows when it stops', async () => {
    fromRunStep = true;
    const sale = { page: { name: 'sale', title: 'Sale', way: ['Open Sale'], tests: [] },
      evidence: { requestId: 'sale-open', targetId: 'shop' } };
    const again = { ...sale, page: { ...sale.page, title: 'Sale and offers' } };
    const checkout = { page: { name: 'checkout', title: 'Checkout', way: [], tests: [],
      notReached: 'Requires payment access' } };

    for (const [index, feature] of [sale, again, checkout].entries()) {
      await expect(post(undefined, { actionRequestId: `feature-${index}` }, true, feature))
        .resolves.toMatchObject({ ok: true, result: { persisted: true } });
      expect(committed.map(row => row.report.appFeature)).toEqual([sale, again, checkout].slice(0, index + 1));
    }
    await expect(post([file('sale.html')], { actionRequestId: 'run-step-file' }, true, sale))
      .resolves.toMatchObject({ ok: false, errorCode: 'session_update_run_step_requires_publish_draft' });
    expect(committed).toHaveLength(3);
  });

  it('are kept before the report is committed, and one that cannot be kept does not hold up the others', async () => {
    await writeFile(join(folder, 'sale.html'), '<h1>Sale</h1>');
    await mkdir(join(folder, 'site'));
    await writeFile(join(folder, 'site', 'index.html'), '<h1>Site</h1>');
    await expect(post([file('sale.html', 'Sale page'), file('site'), file('gone.csv'), { kind: 'preview_url', url: 'https://shop.test/' }]))
      .resolves.toMatchObject({ persisted: true });
    expect(committed[0]?.report.deliverables).toEqual([
      { kind: 'artifact', artifactId: expect.any(String), bodyVersion: 1, title: 'Sale page', mime: 'text/html', sourcePath: 'sale.html' },
      { kind: 'artifact', artifactId: expect.any(String), bodyVersion: 1, mime: expect.any(String), sourcePath: 'site' },
      { ...file('gone.csv'), notKept: { code: expect.any(String) } },
      { kind: 'preview_url', url: 'https://shop.test/' },
    ]);
    expect(entryOf(1).artifactId).not.toBe(entryOf(0).artifactId);
    const artifactId = entryOf().artifactId;
    const row = home.rows.get(artifactId);
    expect(decodePlainArtifactStoredContent(String(row?.header))).toMatchObject({ title: 'Sale page' });
    expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 1, provenance: String(row?.provenance) }))
      .toMatchObject({ projectKey: 'shop', returned: { by: { kind: 'session', id: sessionId }, forSessionId: 'lead-session' } });
  });

  it('keeps a file at the copy limit and tells the posting worker why larger files and folders stayed behind', async () => {
    const limit = 64;
    vi.stubEnv('HAPPIER_FILES_DOWNLOAD_MAX_FILE_BYTES', String(limit));
    reloadConfiguration();
    await writeFile(join(folder, 'at-limit.txt'), 'a'.repeat(limit));
    await writeFile(join(folder, 'too-large.txt'), 'b'.repeat(limit + 1));
    await mkdir(join(folder, 'site'));
    await writeFile(join(folder, 'site', 'index.html'), '<h1>Site</h1>');
    await writeFile(join(folder, 'site', 'details.html'), 'c'.repeat(limit + 1));
    const reply = await post([file('at-limit.txt'), file('too-large.txt'), file('site'), file('gone.txt')], undefined, true);
    expect(reply).toMatchObject({ ok: true, result: { persisted: true } });
    expect(textOf(entryOf().artifactId)).toEqual({ body: 'a'.repeat(limit) });
    expect(committed[0]?.report.deliverables?.slice(1)).toEqual([
      { ...file('too-large.txt'), notKept: { code: 'download_too_large' } },
      { ...file('site'), notKept: { code: 'download_too_large' } },
      { ...file('gone.txt'), notKept: { code: 'ENOENT' } },
    ]);
    expect(reply).toMatchObject({ result: { filesNotKept: [
      { path: 'too-large.txt', code: 'download_too_large', message: expect.stringContaining(`${limit} bytes`) },
      { path: 'site', code: 'download_too_large', message: expect.stringContaining(`${limit} bytes`) },
      { path: 'gone.txt', code: 'ENOENT' },
    ] } });

    // A person's older App still expects the original strict receipt over Session RPC.
    await expect(post([file('too-large.txt')], { surface: 'rpc', actionRequestId: 'return-from-app' }))
      .resolves.toEqual({ sessionId, localId: 'report-1', persisted: true });
  });

  it.each(['changed', 'deleted', 'renamed'] as const)('stay one entry with the first bytes when the same return is repeated after the file was %s', async after => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    await post([file('notes.txt')]);
    const first = entryOf();
    if (after === 'changed') await writeFile(join(folder, 'notes.txt'), 'second');
    else await rm(join(folder, 'notes.txt'));
    const path = after === 'renamed' ? 'renamed.txt' : 'notes.txt';
    await post([file(path)]);
    expect(entryOf()).toEqual({ ...first, sourcePath: path });
    expect(committed[1]?.eventId).toBe(committed[0]?.eventId);
    expect([...home.rows.keys()]).toEqual([first.artifactId]);
    expect(textOf(first.artifactId)).toEqual({ body: 'first' });
  });

  it('are saved with what the worker checked on them', async () => {
    await writeFile(join(folder, 'sale.html'), '<h1>Sale</h1>');
    const checks = [{ name: 'Opened on a phone', outcome: 'passed' as const }, { name: 'Links', outcome: 'failed' as const }];
    await post([{ ...file('sale.html'), checks }, { ...file('gone.csv'), checks }]);
    expect(committed[0]?.report.deliverables).toMatchObject([{ kind: 'artifact', bodyVersion: 1, checks }, { kind: 'workspace_file', checks, notKept: {} }]);
    const { artifactId } = entryOf();
    expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 1, provenance: String(home.rows.get(artifactId)?.provenance) }))
      .toMatchObject({ checks: { by: { kind: 'agent', sessionId }, items: checks } });
    expect(home.writes).toHaveBeenCalledTimes(1);
  });

  it('are not taken as kept when the entry belongs to somebody who shared it', async () => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    await post([file('notes.txt')]);
    const { artifactId } = entryOf();
    home.rows.set(artifactId, { ...home.rows.get(artifactId), ownerAccountId: 'somebody-else', access: 'view' });
    await post([file('notes.txt')]);
    expect(committed.at(-1)?.report.deliverables).toEqual([{ ...file('notes.txt'), notKept: { code: 'conflict' } }]);
  });

  it('get their own entry in a later return, and cost nothing when none is listed', async () => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    await post([file('notes.txt')]);
    const first = entryOf();
    await post([file('notes.txt')], { actionRequestId: 'return-2' });
    expect(entryOf().artifactId).not.toBe(first.artifactId);
    home.writes.mockClear();
    await post(undefined, { actionRequestId: 'return-3' });
    expect(home.writes).not.toHaveBeenCalled();
    expect(committed.at(-1)?.report).toEqual({ summary: 'The sale page is ready.', deliverables: undefined });
  });

  it('leave the class of an unexpected failure in the log, never its message', async () => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    home.writes.mockImplementation(async () => { throw new SyntaxError('private: first'); });
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => undefined);
    await post([file('notes.txt')]);
    expect(committed[0]?.report.deliverables).toEqual([{ ...file('notes.txt'), notKept: { code: 'artifact_action_failed' } }]);
    expect(log.mock.calls).toEqual([[expect.any(String), expect.objectContaining({ actionId: 'artifact.publish_from_file', errorClass: 'SyntaxError' })]]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('private');
  });

  it('commits the report when Home accepts a byte-free lookup and never answers', async () => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    const readHome = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation((url, config) =>
      new URL(url).pathname.startsWith('/v1/artifacts/')
        ? new Promise(() => {}) : readHome(url, config));
    vi.stubEnv('HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS', '1000');
    reloadConfiguration();
    await expect(post([file('notes.txt')])).resolves.toMatchObject({ persisted: true });
    expect(committed[0]?.report).toMatchObject({
      summary: 'The sale page is ready.',
      deliverables: [{ ...file('notes.txt'), notKept: { code: 'transport_timeout' } }],
    });
    expect(home.writes).not.toHaveBeenCalled();
  });

  it('end with the return when it is cancelled', async () => {
    await writeFile(join(folder, 'notes.txt'), 'first');
    const cancel = new AbortController();
    home.writes.mockImplementation(async () => { cancel.abort(); throw new Error('closed'); });
    await expect(post([file('notes.txt')], { actionRequestId: 'return-1', signal: cancel.signal })).rejects.toBeDefined();
    expect(committed).toEqual([]);
  });
});
