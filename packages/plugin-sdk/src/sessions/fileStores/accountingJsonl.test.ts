import { createHash } from 'node:crypto';
import { createReadStream as fsCreateReadStream, rmSync } from 'node:fs';
import { appendFile, lstat, mkdir, mkdtemp, opendir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { AgentExternalSessionAccountingSourceSchema } from '@happier-dev/protocol/sessions/external/accounting';
import { discoverAgentAccountingJsonlSource, readAgentAccountingJsonlSource } from './accountingJsonl.js';

vi.mock('node:fs', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs')>();
  return { ...filesystem, createReadStream: vi.fn(filesystem.createReadStream) };
});
const createReadStream = vi.mocked(fsCreateReadStream);

vi.mock('node:fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return { ...filesystem, lstat: vi.fn(filesystem.lstat), opendir: vi.fn(filesystem.opendir), realpath: vi.fn(filesystem.realpath), stat: vi.fn(filesystem.stat) };
});

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const line = (id: string, total: number) => `${JSON.stringify({ id, total })}\n`;
// This filesystem-only fixture has no admitted process or managed API service.
const unavailableService = async () => { throw new Error('External service unavailable in JSONL fixture'); };
async function setup(failProjection?: () => boolean, updateState?: (id: string, state: Record<string, string>) => Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'happier-accounting-frontier-')); roots.push(root);
  const file = join(root, 'native.jsonl');
  await writeFile(file, line('first', 10));
  const read = (cursor?: string, changedFiles?: readonly string[], maxSerializedBytes?: number, projection?: string) => {
    const observation = changedFiles === undefined ? {} : { changedFiles };
    return readAgentAccountingJsonlSource({ roots: [root], sourceKey: root, ...(projection === undefined ? {} : { projection }),
    invocation: {
      ...observation,
      ...(maxSerializedBytes === undefined ? {} : { maxSerializedBytes }),
      signal: new AbortController().signal,
      managedEndpointRead: unavailableService,
      exec: {
        agentCli: { checkReadiness: unavailableService },
        systemTools: { resolve: unavailableService },
        prepareNativeSocketDirectory: unavailableService,
        withSpawnAdmission: unavailableService,
        run: unavailableService,
        spawn: unavailableService,
        clients: { spawn: unavailableService, connectJsonRpc: unavailableService },
      },
      ripgrep: { run: unavailableService },
    }, ...(cursor ? { cursor } : {}),
    projectRecord(record, state) {
      if (failProjection?.()) throw new Error('Transient native dependency failure');
      if (!record || typeof record !== 'object' || !('id' in record) || typeof record.id !== 'string'
        || !('total' in record) || typeof record.total !== 'number') return { state, observations: [], incomplete: true };
      // This fixture grammar is the helper's real caller-supplied projection seam.
      return { state: updateState?.(record.id, state) ?? state, observations: [{ nativeSessionId: 'native-session', observedAt: 1000,
        inferenceId: record.id, observation: { provider: 'fixture', source: 'native-jsonl', scope: 'turn_delta' as const,
          key: record.id, modelId: null,
          tokens: { input: record.total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: record.total }, cost: null,
          contextUsedTokens: null, contextWindowTokens: null } }] };
    },
    });
  };
  return { root, file, read };
}

it.skipIf(process.platform === 'win32')('lists the source beside a file whose name no observation can carry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-accounting-names-')); roots.push(root);
  for (const name of ['native.jsonl', 'padded-session\n  .jsonl']) await writeFile(join(root, name), line('first', 10));
  const inventory = await discoverAgentAccountingJsonlSource([root], new AbortController().signal);
  expect(AgentExternalSessionAccountingSourceSchema.safeParse({ resourceKey: 'claude:accounting:root', rootPath: root,
    changeObservation: 'watch_file_changes', watchFileChanges: { files: [...inventory.files], topologyDirectories: [...inventory.topologyDirectories] } }).success).toBe(true);
  expect(inventory.files).toEqual([join(root, 'native.jsonl')]);
});

it('lists the source when one of its folders is removed while it is being listed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-accounting-inventory-')); roots.push(root);
  const projects = ['one', 'two'].map(name => join(root, name));
  for (const project of projects) { await mkdir(project); await writeFile(join(project, 'native.jsonl'), line('first', 10)); }
  const inventory = await discoverAgentAccountingJsonlSource([root], new AbortController().signal, path => {
    // The other folder is already in the listing when its owner removes it.
    for (const project of projects) if (!path.startsWith(project)) rmSync(project, { recursive: true, force: true });
    return path;
  });
  expect(inventory).toMatchObject({ available: true, files: [expect.stringMatching(/native\.jsonl$/)] });
  expect(inventory.topologyDirectories).toHaveLength(2);
});

it('rereads the whole source once when its projection changes, without reporting a gap', async () => {
  const { root, file, read } = await setup();
  const second = join(root, 'second.jsonl');
  await writeFile(second, line('second', 20));
  const advance = async (...args: Parameters<typeof read>) => {
    const result = await read(...args);
    if (!result.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { ids: result.value.observations.map(row => row.inferenceId).sort(), cursor: result.value.nextCursor, coverage: result.value.coverage };
  };
  const original = await advance();

  // Only one file changed since, but every record was projected the old way.
  await appendFile(file, line('appended', 30));
  const corrected = await advance(original.cursor, [file], undefined, 'next');
  expect(corrected).toMatchObject({ ids: ['appended', 'first', 'second'], coverage: { complete: true } });
  await expect(read(corrected.cursor, undefined, undefined, 'next')).resolves.toMatchObject({ ok: true, value: { outcome: 'unchanged' } });

  // What was read of a log stays counted when the log goes, whether it goes before the change or with it.
  await rm(second);
  expect(await advance(corrected.cursor, undefined, undefined, 'later')).toMatchObject({ ids: ['appended', 'first'], coverage: { complete: true } });
  const before = await advance(corrected.cursor, undefined, undefined, 'next');
  expect(await advance(before.cursor, undefined, undefined, 'later')).toMatchObject({ ids: ['appended', 'first'], coverage: { complete: true } });
});

it('calls a history incomplete only while a log that went or was rewritten had not been read to its end', async () => {
  const { root, file, read } = await setup();
  const long = join(root, 'long.jsonl');
  const records = Array.from({ length: 2500 }, (_, index) => line(`long-${index}`, 1)).join('');
  const unread = { complete: false, reason: 'native_history_left_unread' };
  const advance = async (cursor?: string, changed?: readonly string[], projection?: string) => {
    const result = await read(cursor, changed, undefined, projection);
    if (!result.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { ids: result.value.observations.map(row => row.inferenceId!), cursor: result.value.nextCursor, coverage: result.value.coverage };
  };
  await writeFile(long, records);
  const half = await advance();
  expect(half.coverage).toEqual({ complete: false, reason: 'reading' });

  // It goes with its other half. No later read of another log, and no reread of the source, hides that.
  await rename(long, `${long}.away`);
  const gone = await advance(half.cursor);
  expect(gone).toMatchObject({ ids: ['first'].filter(id => !half.ids.includes(id)), coverage: unread });
  await appendFile(file, line('second', 20));
  const appended = await advance(gone.cursor, [file]);
  expect(appended).toMatchObject({ ids: ['second'], coverage: unread });
  expect((await advance(appended.cursor, undefined, 'next')).coverage).toEqual(unread);

  // It comes back, and the rest is read.
  await rename(`${long}.away`, long);
  const whole = await advance(appended.cursor);
  expect(whole.coverage).toEqual({ complete: true });
  const ids = [...half.ids, ...whole.ids].filter(id => id.startsWith('long-'));
  expect(ids).toHaveLength(2500); expect(new Set(ids).size).toBe(2500);

  // Rewritten when half of it was read, or after all of it was.
  await writeFile(long, line('rewritten', 1));
  expect(await advance(whole.cursor)).toMatchObject({ ids: ['rewritten'], coverage: { complete: true } });
  expect(await advance(half.cursor)).toMatchObject({ ids: expect.arrayContaining(['rewritten']), coverage: unread });
  // Replaced by another log while a new declaration rereads the source: its unread half is still missing.
  await writeFile(`${long}.next`, line('replaced', 1));
  await rename(`${long}.next`, long);
  expect(await advance(half.cursor, undefined, 'next')).toMatchObject({ ids: expect.arrayContaining(['replaced']), coverage: unread });
});

it('reads a long log to its end whatever its time says', async () => {
  const { root, file, read } = await setup();
  await rm(file);
  const long = join(root, 'long.jsonl');
  await writeFile(long, Array.from({ length: 2500 }, (_, index) => line(`long-${index}`, 1)).join(''));
  await utimes(long, new Date(0), new Date(0));
  let cursor: string | undefined; let reason: string | undefined; let rows = 0; let pages = 0;
  do {
    const result = await read(cursor);
    if (!result.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    ({ nextCursor: cursor, coverage: { reason } } = result.value); rows += result.value.observations.length; pages += 1;
  } while (reason === 'reading');
  expect({ rows, reason, isPaged: pages > 1 }).toEqual({ rows: 2500, reason: undefined, isPaged: true });
});

it('drops the mark an older reader left for a log that was only gone, without reading anything again', async () => {
  const { read } = await setup();
  const first = await read();
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  const saved = JSON.parse(Buffer.from(first.value.nextCursor, 'base64url').toString());
  const marked = Buffer.from(JSON.stringify({ ...saved, incomplete: true, incompleteReason: 'native_source_history_unavailable' })).toString('base64url');
  expect(await read(marked)).toEqual({ ok: true, value: { outcome: 'advanced', observations: [], coverage: { complete: true }, nextCursor: first.value.nextCursor } });
});

it('misses nothing in a last line that was cut off, also when its log goes', async () => {
  const { file, read } = await setup();
  await appendFile(file, '{"id":"second","tot');
  const first = await read();
  expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'first' }], coverage: { complete: true } } });
  if (!first.ok || first.value.outcome !== 'advanced') return;
  expect(await read(first.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  // Its Agent takes the broken line away and goes on.
  await writeFile(file, line('first', 10) + line('third', 30));
  expect(await read(first.value.nextCursor)).toMatchObject({ ok: true, value: { observations: [{ inferenceId: 'third' }], coverage: { complete: true } } });
  await rm(file);
  expect(await read(first.value.nextCursor)).toMatchObject({ ok: true, value: { observations: [], coverage: { complete: true } } });
});

it('lists the source again only for a change that can add or remove a log', async () => {
  const { root, file, read } = await setup();
  const first = await read();
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected initial page');
  const { nextCursor } = first.value;
  const listings = vi.mocked(opendir);
  const listed = async (...changed: string[]) => {
    listings.mockClear();
    const result = await read(nextCursor, changed);
    return { result, listed: listings.mock.calls.length > 0 };
  };
  const unchanged = { ok: true, value: { outcome: 'unchanged' } };

  const output = join(root, 'tool-output.txt');
  await writeFile(output, 'output');
  await expect(listed(output, join(root, 'second.jsonl.tmp'))).resolves.toEqual({ result: unchanged, listed: false });

  // A log that got its real name last, together with the name it had before.
  const second = join(root, 'second.jsonl');
  await writeFile(`${second}.tmp`, line('second', 20));
  await rename(`${second}.tmp`, second);
  await expect(listed(`${second}.tmp`, second)).resolves.toMatchObject({ listed: false,
    result: { ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'second' }] } } });
  await rm(second);

  // Only the folder is named; its log is found.
  const folder = join(root, 'helpers');
  await mkdir(folder);
  await writeFile(join(folder, 'third.jsonl'), line('third', 30));
  await expect(listed(folder)).resolves.toMatchObject({ listed: true,
    result: { ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'third' }] } } });
  await rm(folder, { recursive: true });

  await rm(file);
  await expect(listed(file)).resolves.toMatchObject({ listed: true,
    result: { ok: true, value: { outcome: 'advanced', observations: [], coverage: { complete: true } } } });
});

it('lists a long history once for all its pages and once more at its end, missing nothing that changed meanwhile', async () => {
  const { root, file, read } = await setup();
  const folder = join(root, 'project'); await mkdir(folder);
  const many = (name: string) => Array.from({ length: 1500 }, (_, index) => line(`${name}-${index}`, 1)).join('');
  for (const name of ['a', 'b', 'c', 'd']) await writeFile(join(folder, `${name}.jsonl`), many(name));
  const listings = vi.mocked(opendir); listings.mockClear();
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const page = await read(cursor);
    if (!page.ok || page.value.outcome !== 'advanced') throw new Error(`Page ${pages}: ${JSON.stringify(page)}`);
    ids.push(...page.value.observations.map(({ inferenceId }) => inferenceId!));
    cursor = page.value.nextCursor;
    pages++;
    if (page.value.coverage.reason !== 'reading') {
      expect(page.value.coverage).toEqual({ complete: true });
      break;
    }
    if (pages === 1) {
      await appendFile(join(folder, 'a.jsonl'), line('grew', 1));
      await writeFile(join(folder, '0-earlier-name.jsonl'), line('appeared', 1));
      await rm(file);
    }
  }
  expect(pages).toBeGreaterThan(3);
  // The root and its one folder: at the start and at the end.
  expect(listings).toHaveBeenCalledTimes(4);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(expect.arrayContaining(['grew', 'appeared', 'd-1499']));
  expect(ids.length).toBe(4 * 1500 + 3);
});

it('reaches the end of a long history when logs it has read are touched, shortened, rewritten or replaced meanwhile', async () => {
  const { root, file, read } = await setup();
  const many = (name: string, count: number) => Array.from({ length: count }, (_, index) => line(`${name}-${index}`, 1)).join('');
  const log = (name: string) => join(root, `${name}.jsonl`);
  // In the order of their names, so that the first five are read when the long ones follow.
  for (const name of ['1-touched', '2-shortened', '3-rewritten', '4-replaced', '5-restless']) await writeFile(log(name), many(name, 3));
  for (const name of ['a', 'b', 'c', 'd']) await writeFile(log(name), many(name, 1500));
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const page = await read(cursor);
    if (!page.ok || page.value.outcome !== 'advanced') throw new Error(`Page ${pages}: ${JSON.stringify(page)}`);
    ids.push(...page.value.observations.map(({ inferenceId }) => inferenceId!));
    cursor = page.value.nextCursor;
    pages++;
    if (page.value.coverage.reason !== 'reading') {
      expect(page.value.coverage).toEqual({ complete: true });
      break;
    }
    if (pages > 20) throw new Error('The read does not end');
    if (pages === 1) {
      expect(ids).toContain('5-restless-2');
      await writeFile(log('2-shortened'), line('2-shortened-0', 1));
      await writeFile(log('3-rewritten'), many('3-rewrote', 3));
      await writeFile(log('replacement'), many('4-other', 2));
      await rename(log('replacement'), log('4-replaced'));
    }
    // These two change at every page.
    await utimes(log('1-touched'), new Date(), new Date(2_000_000_000_000 + pages * 1000));
    await writeFile(log('5-restless'), many(`5-restless-${pages}`, pages % 2 + 1));
  }
  const unchanged = ids.filter(id => /^(1-touched|[a-d])-/.test(id));
  expect(unchanged.length).toBe(4 * 1500 + 3);
  expect(new Set(unchanged).size).toBe(unchanged.length);
  expect(ids.filter(id => id.startsWith('2-shortened')).sort()).toEqual(['2-shortened-0', '2-shortened-0', '2-shortened-1', '2-shortened-2']);
  expect(ids).toEqual(expect.arrayContaining(['3-rewrote-0', '3-rewrote-1', '3-rewrote-2', '4-other-0', '4-other-1', `5-restless-${pages - 1}-0`]));
  // The next change is read alone.
  await appendFile(file, line('appended', 1));
  expect(await read(cursor)).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'appended' }] } });
});

it.each(['a full look at the source', 'its own change'])('keeps its place in a log that only got a new time, seen by %s', async seenBy => {
  const { file, read } = await setup();
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  const hint = seenBy === 'its own change' ? [file] : undefined;
  await utimes(file, new Date(2_000_000_000_000), new Date(2_000_000_000_000));
  const touched = await read(initial.value.nextCursor, hint);
  expect(touched).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [], coverage: { complete: true } } });
  if (!touched.ok || touched.value.outcome !== 'advanced') return;
  expect(await read(touched.value.nextCursor, hint)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
});

it('pages around an oversized observation once while retaining the explicit whole-result limit', async () => {
  const { file, read } = await setup();
  const oversized = 'x'.repeat(524_288);
  await appendFile(file, line(oversized, 20) + line('last', 30));

  const first = await read();
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected initial page');
  expect(first.value.observations).toHaveLength(1);
  expect(first.value.observations[0]?.inferenceId).toBe('first');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  await expect(read(first.value.nextCursor, undefined, 32 * 1024)).resolves.toMatchObject({
    ok: false, code: 'agent_error', retryable: false,
  });

  const oversizedPage = await read(first.value.nextCursor);
  if (!oversizedPage.ok || oversizedPage.value.outcome !== 'advanced') throw new Error('Expected oversized page');
  expect(oversizedPage.value.observations.map(row => row.inferenceId?.length)).toEqual([oversized.length]);
  expect(oversizedPage.value.coverage).toEqual({ complete: false, reason: 'reading' });
  expect(oversizedPage.value.nextCursor).not.toBe(first.value.nextCursor);

  const last = await read(oversizedPage.value.nextCursor);
  if (!last.ok || last.value.outcome !== 'advanced') throw new Error('Expected final page');
  expect(last.value.observations.map(row => row.inferenceId)).toEqual(['last']);
  expect(last.value.coverage).toEqual({ complete: true });
  await expect(read(last.value.nextCursor)).resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
});

it('retries a transient projection failure without acknowledging or losing an appended Usage record', async () => {
  let fail = false;
  const { file, read } = await setup(() => { const current = fail; fail = false; return current; });
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  await appendFile(file, line('second', 20));
  fail = true;
  expect(await read(initial.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'read_failed' } });
  const retry = await read(initial.value.nextCursor);
  expect(retry).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'second' }] } });
  if (!retry.ok || retry.value.outcome !== 'advanced') throw new Error('Accounting retry failed');
  expect(retry.value.observations).toHaveLength(1);
  expect(await read(retry.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
});
it('reads a larger same-inode rewrite from its beginning instead of treating its suffix as appended accounting', async () => {
  const { file, read } = await setup();
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  expect(initial.value.observations[0]?.observation.tokens?.total).toBe(10);
  const before = await stat(file);
  await writeFile(file, line('rewritten-first', 20) + line('rewritten-second', 30));
  const after = await stat(file);
  expect(after.ino).toBe(before.ino);
  expect(after.size).toBeGreaterThan(before.size);
  expect(await read(initial.value.nextCursor)).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: true }, observations: [
    { inferenceId: 'rewritten-first', observation: { tokens: { total: 20 } } },
    { inferenceId: 'rewritten-second', observation: { tokens: { total: 30 } } },
  ] } });
});
it('conserves ordinary append and a completed partial tail without replaying retained records', async () => {
  const { file, read } = await setup();
  await appendFile(file, '{"id":"second","total":20');
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  expect(initial.value.observations.map((row) => row.inferenceId)).toEqual(['first']);
  await appendFile(file, '}\n' + line('third', 30));
  const appended = await read(initial.value.nextCursor);
  expect(appended).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [
    { inferenceId: 'second' }, { inferenceId: 'third' },
  ] } });
  if (!appended.ok || appended.value.outcome !== 'advanced') return;
  expect(await read(appended.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
});
it('does not open a new hinted JSONL file outside the admitted inventory', async () => {
  const { root, read } = await setup();
  const sibling = root + '-sibling';
  await mkdir(sibling); roots.push(sibling);
  const outside = join(sibling, 'outside.jsonl');
  await writeFile(outside, line('outside', 20));
  const link = join(root, 'linked');
  await symlink(sibling, link, 'junction');
  const nonJsonl = join(root, 'unrelated.txt');
  await writeFile(nonJsonl, line('unrelated', 30));
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  for (const hint of [outside, nonJsonl, join(link, 'outside.jsonl')]) {
    expect(await read(initial.value.nextCursor, [hint])).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  }
});
it.each(['append', 'create'] as const)('stats only the witnessed JSONL %s after an initial inventory census', async kind => {
  const { root, file, read } = await setup();
  await Promise.all(Array.from({ length: 499 }, (_, index) =>
    writeFile(join(root, `history-${index}.jsonl`), line(`past-${index}`, 10))));
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  const changedFile = kind === 'create' ? join(root, 'session.jsonl') : file;
  await appendFile(changedFile, line('live', 20));
  vi.mocked(stat).mockClear();
  vi.mocked(lstat).mockClear();
  vi.mocked(realpath).mockClear();
  const actual = await read(initial.value.nextCursor, [changedFile]);
  const hintedStats = vi.mocked(stat).mock.calls.length + vi.mocked(lstat).mock.calls.length;
  const canonicalizationReads = vi.mocked(realpath).mock.calls.length;
  const full = await read(initial.value.nextCursor);
  expect(actual).toEqual(full);
  expect(actual).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'live' }] } });
  expect(hintedStats).toBe(1);
  expect(canonicalizationReads).toBe(kind === 'create' ? 2 : 0);

  if (!actual.ok || actual.value.outcome !== 'advanced') throw new Error('Named change was not captured');
  await rm(changedFile);
  const removed = await read(actual.value.nextCursor, [changedFile]);
  expect(removed).toEqual(await read(actual.value.nextCursor));
  expect(removed).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [], coverage: { complete: true } } });
});

it('sizes bounded appends without re-encoding the retained inventory for each record', async () => {
  const { root, file, read } = await setup();
  await Promise.all(Array.from({ length: 499 }, (_, index) =>
    writeFile(join(root, `history-${index}.jsonl`), line(`past-${index}`, 10))));
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  const ids = Array.from({ length: 20 }, (_, index) => `append-${index}`);
  await appendFile(file, ids.map(id => line(id, 20)).join(''));

  const stringify = JSON.stringify;
  let serializedBytes = 0;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
    const serialized = stringify(value);
    if (serialized !== undefined) serializedBytes += Buffer.byteLength(serialized);
    return serialized;
  });
  const result = await read(initial.value.nextCursor, [file], 1024 * 1024).finally(() => spy.mockRestore());

  expect(result).toEqual(await read(initial.value.nextCursor, [file]));
  expect(result.ok && result.value.outcome === 'advanced' && result.value.observations.map(row => row.inferenceId)).toEqual(ids);
  // One census and a constant number of result encodes are allowed per page.
  expect(serializedBytes).toBeLessThan(4 * Buffer.byteLength(stringify(result)));
});

it('fits bounded pages and resumes exactly at the first unread multibyte observation', async () => {
  const { file, read } = await setup();
  const ids = Array.from({ length: 12 }, (_, index) => `append-${index}-発行-🗃`);
  await appendFile(file, ids.map(id => line(id, 20)).join(''));
  const all = await read();
  if (!all.ok || all.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  const budget = Buffer.byteLength(JSON.stringify(all)) - 1;
  const first = await read(undefined, undefined, budget);
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected a bounded accounting page');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  expect(first.value.observations).toHaveLength(all.value.observations.length - 1);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(budget);
  const resumed = await read(first.value.nextCursor, undefined, budget);
  expect(resumed).toMatchObject({ ok: true, value: {
    outcome: 'advanced', coverage: { complete: true }, observations: [{ inferenceId: ids.at(-1) }],
  } });
  if (resumed.ok && resumed.value.outcome === 'advanced') {
    expect([...first.value.observations, ...resumed.value.observations]).toEqual(all.value.observations);
    expect(resumed.value.nextCursor).toBe(all.value.nextCursor);
  }
  expect(await read(undefined, undefined, 1)).toMatchObject({ ok: false, code: 'agent_error', retryable: false });
});

it('drains a bounded sibling file while the last line of another is still being written', async () => {
  const { root, file, read } = await setup();
  const sibling = join(root, 'sibling.jsonl');
  const ids = Array.from({ length: 12 }, (_, index) => `sibling-${index}`);
  await appendFile(file, '{"id":"tail","total":20');
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Expected initial accounting');
  expect(initial.value.coverage).toEqual({ complete: true });
  await writeFile(sibling, ids.map(id => line(id, 20)).join(''));
  const all = await read();
  if (!all.ok || all.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  expect(all.value.coverage).toEqual({ complete: true });
  expect(await read(initial.value.nextCursor, [sibling])).toMatchObject({ ok: true, value: {
    outcome: 'advanced', coverage: all.value.coverage, observations: all.value.observations.slice(1),
  } });
  const budget = Buffer.byteLength(JSON.stringify(all)) - 100;
  const first = await read(undefined, undefined, budget);
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected bounded accounting');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  expect(first.value.observations.length).toBeLessThan(all.value.observations.length);
  const remaining = await read(first.value.nextCursor, undefined, budget);
  if (!remaining.ok || remaining.value.outcome !== 'advanced') throw new Error('Expected remaining accounting');
  expect(remaining.value.coverage).toEqual(all.value.coverage);
  expect([...first.value.observations, ...remaining.value.observations]).toEqual(all.value.observations);
  expect(await read(remaining.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
  await appendFile(file, '}\n');
  expect(await read(remaining.value.nextCursor, [file])).toMatchObject({ ok: true, value: {
    outcome: 'advanced', coverage: { complete: true }, observations: [{ inferenceId: 'tail' }],
  } });
});

it('avoids per-line envelope serialization across non-usage records and multi-chunk lines while preserving last-record witness checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-accounting-line-cost-')); roots.push(root);
  const file = join(root, 'session.jsonl');
  const lines: string[] = [];
  for (let i = 0; i < 200; i += 1) lines.push(JSON.stringify({ kind: 'progress', index: i, text: 'x'.repeat(120) }));
  lines.push(JSON.stringify({ kind: 'tool_result', content: 'y'.repeat(150_000) }));
  for (let i = 0; i < 10; i += 1) lines.push(JSON.stringify({ kind: 'usage', id: `u-${i}`, total: 10 + i }));
  await writeFile(file, `${lines.join('\n')}\n`);

  const readFile = (cursor?: string, maxSerializedBytes?: number) => readAgentAccountingJsonlSource({
    roots: [root], sourceKey: root,
    invocation: {
      ...(maxSerializedBytes === undefined ? {} : { maxSerializedBytes }),
      signal: new AbortController().signal,
      managedEndpointRead: unavailableService,
      exec: {
        agentCli: { checkReadiness: unavailableService },
        systemTools: { resolve: unavailableService },
        prepareNativeSocketDirectory: unavailableService,
        withSpawnAdmission: unavailableService,
        run: unavailableService,
        spawn: unavailableService,
        clients: { spawn: unavailableService, connectJsonRpc: unavailableService },
      },
      ripgrep: { run: unavailableService },
    },
    ...(cursor ? { cursor } : {}),
    projectRecord(record, state) {
      if (record && typeof record === 'object' && 'kind' in record && record.kind === 'usage'
        && 'id' in record && typeof record.id === 'string' && 'total' in record && typeof record.total === 'number') {
        return { state, observations: [{ nativeSessionId: 'native-session', observedAt: 1000,
          inferenceId: record.id, observation: { provider: 'fixture', source: 'native-jsonl', scope: 'turn_delta' as const,
            key: record.id, modelId: null,
            tokens: { input: record.total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: record.total }, cost: null,
            contextUsedTokens: null, contextWindowTokens: null } }] };
      }
      return { state, observations: [] };
    },
  });

  const stringify = JSON.stringify;
  let stringifyCalls = 0;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
    stringifyCalls += 1;
    return stringify(value);
  });
  const first = await readFile(undefined, 1024 * 1024).finally(() => spy.mockRestore());
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected advanced accounting page');
  expect(first.value.observations.map(row => row.inferenceId)).toEqual(Array.from({ length: 10 }, (_, i) => `u-${i}`));
  // Serialization count scales with emitted observations + constant envelope overhead, not total JSONL lines (211).
  expect(stringifyCalls).toBeLessThan(60);

  // Verify the deferred last-record witness still accepts appends and notices same-inode rewrites.
  await appendFile(file, `${JSON.stringify({ kind: 'usage', id: 'u-10', total: 20 })}\n`);
  const appended = await readFile(first.value.nextCursor, 1024 * 1024);
  expect(appended).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'u-10' }] } });
  if (!appended.ok || appended.value.outcome !== 'advanced') throw new Error('Expected appended observation');
  await writeFile(file, `${lines.join('\n')}\n${JSON.stringify({ kind: 'usage', id: 'rewritten', total: 99 })}\n${JSON.stringify({ kind: 'usage', id: 'extra', total: 1 })}\n`);
  const rewritten = await readFile(appended.value.nextCursor, 1024 * 1024);
  if (!rewritten.ok || rewritten.value.outcome !== 'advanced') throw new Error('Expected the rewritten log');
  expect(rewritten.value.coverage).toEqual({ complete: true });
  expect(rewritten.value.observations.map(row => row.inferenceId)).toEqual([...Array.from({ length: 10 }, (_, i) => `u-${i}`), 'rewritten', 'extra']);
});

it('continues an unchanged log without rereading a large record before the saved offset', async () => {
  const { file, read } = await setup();
  const previous = await read();
  if (!previous.ok || previous.value.outcome !== 'advanced') throw new Error('Expected initial frontier');

  const part = line('second', 20);
  const largeRecord = JSON.stringify({ id: 'wide', total: 30, output: 'w'.repeat(1024 * 1024) }) + '\n';
  const last = line('third', 40);
  await appendFile(file, part + largeRecord + last);
  const all = await read(previous.value.nextCursor, [file]);
  if (!all.ok || all.value.outcome !== 'advanced') throw new Error('Expected all appended rows');
  const budget = Buffer.byteLength(JSON.stringify(all)) - 1;
  const first = await read(previous.value.nextCursor, [file], budget);
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected first page');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  expect(first.value.observations.map(row => row.inferenceId)).toEqual(['second', 'wide']);

  const streams: Array<{ bytesRead: number }> = [];
  const original = createReadStream.getMockImplementation()!;
  createReadStream.mockImplementation((...params) => {
    const stream = original(...params);
    streams.push(stream);
    return stream;
  });
  const remaining = await read(first.value.nextCursor, undefined, budget).finally(() => createReadStream.mockImplementation(original));
  expect(remaining).toMatchObject({ ok: true, value: {
    outcome: 'advanced', coverage: { complete: true }, observations: [{ inferenceId: 'third' }],
  } });
  expect(streams.reduce((sum, stream) => sum + stream.bytesRead, 0)).toEqual(Buffer.byteLength(last));
  // The completed read consumed the in-memory pause. The same saved cursor
  // still resumes through its durable witness, as after restarting.
  expect(await read(first.value.nextCursor, undefined, budget)).toEqual(remaining);
});

it('pages an exact file hint within its budget while another log ends in an unfinished line', async () => {
  const { root, file, read } = await setup();
  const sibling = join(root, 'sibling.jsonl');
  await appendFile(file, '{"id":"tail","total":20');
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Expected initial accounting');
  await writeFile(sibling, line('sibling-1', 20) + line('sibling-2', 30));

  const unbounded = await read(initial.value.nextCursor, [sibling]);
  if (!unbounded.ok || unbounded.value.outcome !== 'advanced') throw new Error('Expected unbounded sibling append');
  expect(unbounded.value.coverage).toEqual({ complete: true });

  const budget = Buffer.byteLength(JSON.stringify(unbounded)) - 1;
  const first = await read(initial.value.nextCursor, [sibling], budget);
  expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: false, reason: 'reading' } } });
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected bounded sibling append');
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(budget);
  const last = await read(first.value.nextCursor, [sibling], budget);
  if (!last.ok || last.value.outcome !== 'advanced') throw new Error('Expected remaining sibling accounting');
  expect(last.value.coverage).toEqual(unbounded.value.coverage);
  expect([...first.value.observations, ...last.value.observations]).toEqual(unbounded.value.observations);
  expect(Buffer.byteLength(JSON.stringify(last))).toBeLessThanOrEqual(budget);
});

it('pages complete observations when the changed file ends in an incomplete append', async () => {
  const { file, read } = await setup();
  const initial = await read();
  if (!initial.ok || initial.value.outcome !== 'advanced') throw new Error('Expected initial accounting');

  await appendFile(file, line('second', 20) + line('third', 30) + '{"id":"tail","total":40');
  const unbounded = await read(initial.value.nextCursor, [file]);
  if (!unbounded.ok || unbounded.value.outcome !== 'advanced') throw new Error('Expected appended accounting');
  expect(unbounded.value.coverage).toEqual({ complete: true });

  const budget = Buffer.byteLength(JSON.stringify(unbounded)) - 1;
  const first = await read(initial.value.nextCursor, [file], budget);
  expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: false, reason: 'reading' } } });
  if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected first accounting page');
  const last = await read(first.value.nextCursor, [file], budget);
  if (!last.ok || last.value.outcome !== 'advanced') throw new Error('Expected final accounting page');
  expect(last.value.coverage).toEqual(unbounded.value.coverage);
  expect([...first.value.observations, ...last.value.observations]).toEqual(unbounded.value.observations);
  expect(await read(last.value.nextCursor, [file], budget)).toEqual({ ok: true, value: { outcome: 'unchanged' } });
});

it.each([undefined, 1024 * 1024])('limits paid record work to changed keys (combined budget %s)', async budget => {
  let walks = 0;
  const seed = Object.fromEntries(Array.from({ length: 4_000 }, (_, i) => [`historic:${i}`, 'parent']));
  const { file, read } = await setup(undefined, (id, state) => {
    if (id === 'first') return new Proxy(seed, {
      ownKeys(target) { walks++; return Reflect.ownKeys(target); },
    });
    state[id] = 'child';
    return state;
  });
  const ids = Array.from({ length: 80 }, (_, i) => `paid:${i}`);
  await appendFile(file, ids.map(id => line(id, 20)).join(''));
  const stringify = JSON.stringify;
  let serializedBytes = 0;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
    const serialized = stringify(value);
    if (serialized !== undefined) serializedBytes += Buffer.byteLength(serialized);
    return serialized;
  });
  const result = await read(undefined, undefined, budget).finally(() => spy.mockRestore());
  if (!result.ok || result.value.outcome !== 'advanced') throw new Error('Expected accounting page');
  expect(result.value.observations.map(row => row.inferenceId)).toEqual(['first', ...ids]);
  expect(walks).toBeLessThan(8);
  expect(serializedBytes).toBeLessThan(5 * Buffer.byteLength(stringify(result)));
});

it('matches a full frontier measurement and rolls back state at the exact page boundary', async () => {
  const values = ['a"\\\n漢😀', 'u\u0000\ud800', '', '漢'.repeat(48)];
  const ids = ['replace', 'overwrite', 'delete', 'clear', 'regrow'];
  const { file, read } = await setup(undefined, (id, state) => {
    switch (id) {
      case 'first': return state;
      case 'replace': return { '2': values[0]!, 'escaped"\\': values[1]!, ['__proto__']: values[1]!, last: '' };
      case 'overwrite': state.last = values[2]!; state['2'] = values[3]!; return state;
      case 'delete': delete state['escaped"\\']; delete state['__proto__']; return state;
      case 'clear': delete state['2']; delete state.last; return state;
      case 'regrow': state['new😀'] = values[0]!; return state;
      default: throw new Error(id);
    }
  });
  await appendFile(file, ids.map(id => line(id, 20)).join(''));
  const all = await read();
  if (!all.ok || all.value.outcome !== 'advanced') throw new Error('Expected unbounded accounting');
  const decoded = JSON.parse(Buffer.from(all.value.nextCursor, 'base64url').toString('utf8'));
  const key = Object.keys(decoded.files)[0]!;
  const expectedStates = [{}, { '2': values[0], 'escaped"\\': values[1], ['__proto__']: values[1], last: '' },
    { '2': values[3], 'escaped"\\': values[1], ['__proto__']: values[1], last: '' }, { '2': values[3], last: '' }, {}, { 'new😀': values[0] }];
  const info = await stat(file);
  let offset = 0;
  const records = [line('first', 10), ...ids.map(id => line(id, 20))];
  for (const [i, record] of records.entries()) {
    const start = offset;
    offset += Buffer.byteLength(record);
    const frontier = { ...decoded.files[key], mtime: info.mtimeMs, offset, state: expectedStates[i],
      lastRecord: { start, end: offset, hash: createHash('sha256').update(record).digest('base64url') } };
    const exact = { ok: true, value: { ...all.value, coverage: { complete: false, reason: 'reading' },
      nextCursor: Buffer.from(JSON.stringify({ ...decoded, files: { [key]: frontier } })).toString('base64url'),
      observations: all.value.observations.slice(0, i + 1) } };
    const budget = Buffer.byteLength(JSON.stringify(exact));
    const page = await read(undefined, undefined, budget);
    if (i === ids.length) {
      expect(page).toEqual(all);
      continue;
    }
    const pausedCursor = Buffer.from(JSON.stringify({ ...decoded, files: { [key]: { ...frontier, mtime: 0 } } })).toString('base64url');
    if (ids[i] === 'delete') {
      // Restoring an erased key may place it later in the serialized state.
      if (!page.ok || page.value.outcome !== 'advanced') throw new Error('Expected accounting page');
      expect({ ...page.value, nextCursor: JSON.parse(Buffer.from(page.value.nextCursor, 'base64url').toString('utf8')) })
        .toEqual({ ...exact.value, nextCursor: JSON.parse(Buffer.from(pausedCursor, 'base64url').toString('utf8')) });
    } else {
      expect(page).toEqual({ ok: true, value: { ...exact.value, nextCursor: pausedCursor } });
    }
    // Another read displaces the process-local pause. The saved cursor must now reopen via its durable witness.
    expect(await read(all.value.nextCursor)).toMatchObject({ ok: true, value: { outcome: 'unchanged' } });
    expect(await read(pausedCursor)).toEqual({ ok: true, value: { ...all.value,
      observations: all.value.observations.slice(i + 1) } });
    const under = await read(undefined, undefined, budget - 1);
    expect(under.ok && under.value.outcome === 'advanced' ? under.value.observations.length : 0).toBe(i);
  }
});
