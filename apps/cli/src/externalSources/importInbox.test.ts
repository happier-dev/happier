import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CoreStore, makeEvent } from './eventStore';
import { importInbox } from './importInbox';

const source = { id: 'cowork', name: 'Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: true };

async function roots(): Promise<{
  root: string;
  external: string;
  destination: string;
  cleanup: () => Promise<void>;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sourcepet-import-'));
  const external = path.join(root, 'shared');
  const destination = path.join(root, 'host');
  await mkdir(path.join(external, 'inbox'), { recursive: true });
  return { root, external, destination, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('imports configured source durably, strips fields, removes only published source event', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    const event = makeEvent({ sourceId: source.id, sessionId: 'synthetic', runId: 'r', sequence: 1, kind: 'started' });
    await writeFile(path.join(external, 'inbox', 'own.json'), JSON.stringify({ ...event, prompt: 'do-not-import' }));
    assert.deepEqual(await importInbox(external, source.id, destination), { imported: 1, rejected: 0 });
    assert.deepEqual(await readdir(path.join(external, 'inbox')), []);
    const received = await readdir(path.join(destination, 'inbox'));
    const raw = await readFile(path.join(destination, 'inbox', received[0]!), 'utf8');
    assert.ok(!raw.includes('do-not-import'));
    assert.equal(JSON.parse(raw).eventId, event.eventId);
    assert.equal((await new CoreStore(destination).consumeEvents([source]))[0]?.kind, 'started');
  } finally {
    await cleanup();
  }
});

test('foreign, malformed, oversized and directory entries remain untouched', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    const inbox = path.join(external, 'inbox');
    await writeFile(path.join(inbox, 'foreign.json'), JSON.stringify(makeEvent({
      sourceId: 'other', sessionId: 's', runId: 'r', sequence: 1, kind: 'started',
    })));
    await writeFile(path.join(inbox, 'bad.json'), 'not json');
    await writeFile(path.join(inbox, 'large.json'), 'x'.repeat(65537));
    await mkdir(path.join(inbox, 'folder.json'));
    await writeFile(path.join(inbox, 'folder.json', 'keep'), 'keep');
    await writeFile(path.join(external, 'outside.json'), 'outside');
    assert.deepEqual(await importInbox(external, source.id, destination), { imported: 0, rejected: 4 });
    assert.equal(await readFile(path.join(inbox, 'bad.json'), 'utf8'), 'not json');
    assert.equal(await readFile(path.join(inbox, 'folder.json', 'keep'), 'utf8'), 'keep');
    assert.equal(await readFile(path.join(external, 'outside.json'), 'utf8'), 'outside');
    assert.equal((await readdir(inbox)).length, 4);
  } finally {
    await cleanup();
  }
});

test('symlinks are rejected without following or removing their targets', async () => {
  const { root, external, destination, cleanup } = await roots();
  try {
    const target = path.join(root, 'outside.json');
    await writeFile(target, JSON.stringify(makeEvent({
      sourceId: source.id, sessionId: 's', runId: 'r', sequence: 1, kind: 'started',
    })));
    try {
      await symlink(target, path.join(external, 'inbox', 'link.json'), 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    assert.deepEqual(await importInbox(external, source.id, destination), { imported: 0, rejected: 1 });
    assert.ok((await readdir(path.join(external, 'inbox'))).includes('link.json'));
    assert.ok((await readFile(target, 'utf8')).includes(source.id));
  } finally {
    await cleanup();
  }
});

test('same root is skipped and replay after restart is deduplicated by destination', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    const event = makeEvent({ sourceId: source.id, sessionId: 's', runId: 'r', sequence: 1, kind: 'started' });
    await writeFile(path.join(external, 'inbox', 'event.json'), JSON.stringify(event));
    assert.deepEqual(await importInbox(external, source.id, external), { imported: 0, rejected: 0 });
    assert.equal((await readdir(path.join(external, 'inbox'))).length, 1);
    await importInbox(external, source.id, destination);
    await new CoreStore(destination).consumeEvents([source]);
    await writeFile(path.join(external, 'inbox', 'replayed.json'), JSON.stringify(event));
    await importInbox(external, source.id, destination);
    const store = new CoreStore(destination);
    assert.equal((await store.consumeEvents([source])).length, 1);
    assert.equal(store.sessions[0]?.sequence, 1);
  } finally {
    await cleanup();
  }
});

test('each batch examines at most 256 files', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    await Promise.all(Array.from({ length: 260 }, (_, i) => writeFile(
      path.join(external, 'inbox', `${i.toString().padStart(3, '0')}.json`),
      JSON.stringify(makeEvent({
        sourceId: source.id, sessionId: `s${i}`, runId: 'r', sequence: 1, kind: 'started',
      })),
    )));
    assert.deepEqual(await importInbox(external, source.id, destination), {
      imported: 256, rejected: 0, nextCursor: '255.json',
    });
    assert.equal((await readdir(path.join(external, 'inbox'))).length, 4);
    assert.deepEqual(await importInbox(external, source.id, destination, '255.json'), {
      imported: 4, rejected: 0,
    });
  } finally {
    await cleanup();
  }
});

test('cursor reaches valid events beyond a retained invalid batch', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    const inbox = path.join(external, 'inbox');
    await Promise.all(Array.from({ length: 256 }, (_, i) => writeFile(
      path.join(inbox, `${i.toString().padStart(3, '0')}.json`),
      'invalid',
    )));
    const event = makeEvent({ sourceId: source.id, sessionId: 'reachable', runId: 'r', sequence: 1, kind: 'started' });
    await writeFile(path.join(inbox, 'zz-valid.json'), JSON.stringify(event));
    const first = await importInbox(external, source.id, destination);
    assert.deepEqual(first, { imported: 0, rejected: 256, nextCursor: '255.json' });
    assert.deepEqual(await importInbox(external, source.id, destination, first.nextCursor), {
      imported: 1, rejected: 0,
    });
    assert.equal((await readdir(inbox)).length, 256);
    assert.equal((await new CoreStore(destination).consumeEvents([source]))[0]?.sessionId, 'reachable');
  } finally {
    await cleanup();
  }
});

test('cursor wraps after the last file and new earlier arrivals remain reachable', async () => {
  const { external, destination, cleanup } = await roots();
  try {
    const inbox = path.join(external, 'inbox');
    await writeFile(path.join(inbox, '500-retained.json'), 'invalid');
    const event = makeEvent({ sourceId: source.id, sessionId: 'new-arrival', runId: 'r', sequence: 1, kind: 'started' });
    await writeFile(path.join(inbox, '000-new.json'), JSON.stringify(event));
    await writeFile(path.join(inbox, '900-later.json'), JSON.stringify(makeEvent({
      sourceId: source.id, sessionId: 'later-arrival', runId: 'r', sequence: 1, kind: 'started',
    })));
    const tail = await importInbox(external, source.id, destination, '500-retained.json');
    assert.deepEqual(tail, { imported: 1, rejected: 0 });
    assert.deepEqual(await importInbox(external, source.id, destination, tail.nextCursor), {
      imported: 1, rejected: 1,
    });
    await writeFile(path.join(inbox, '000-new.json'), JSON.stringify(event));
    assert.deepEqual(await importInbox(external, source.id, destination, '500-retained.json'), {
      imported: 1, rejected: 1,
    });
    assert.deepEqual(await readdir(inbox), ['500-retained.json']);
    assert.deepEqual(
      (await new CoreStore(destination).consumeEvents([source])).map((session) => session.sessionId).sort(),
      ['later-arrival', 'new-arrival'],
    );
  } finally {
    await cleanup();
  }
});

test('symlinked inbox is not traversed and root aliases cannot delete their own events', async () => {
  const { root, external, destination, cleanup } = await roots();
  try {
    const other = path.join(root, 'other');
    await mkdir(other);
    await writeFile(path.join(other, 'event.json'), 'untouched');
    await rm(path.join(external, 'inbox'), { recursive: true });
    try {
      await symlink(other, path.join(external, 'inbox'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    assert.deepEqual(await importInbox(external, source.id, destination), { imported: 0, rejected: 1 });
    assert.equal(await readFile(path.join(other, 'event.json'), 'utf8'), 'untouched');
    const alias = path.join(root, 'alias');
    await symlink(external, alias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.deepEqual(await importInbox(alias, source.id, external), { imported: 0, rejected: 0 });
  } finally {
    await cleanup();
  }
});

test('failed destination publication keeps the original event', async () => {
  const { root, external, cleanup } = await roots();
  try {
    const destination = path.join(root, 'not-a-directory');
    await writeFile(destination, 'keep');
    const event = makeEvent({ sourceId: source.id, sessionId: 's', runId: 'r', sequence: 1, kind: 'started' });
    await writeFile(path.join(external, 'inbox', 'event.json'), JSON.stringify(event));
    await assert.rejects(importInbox(external, source.id, destination));
    assert.equal(
      JSON.parse(await readFile(path.join(external, 'inbox', 'event.json'), 'utf8')).eventId,
      event.eventId,
    );
  } finally {
    await cleanup();
  }
});
