import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { makeEvent } from './eventStore';
import { importLegacyS0Data } from './legacyImport';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(): Promise<{
  root: string;
  source: string;
  stateDir: string;
  stateFile: string;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'happier-legacy-s0-'));
  roots.push(root);
  const source = path.join(root, 'SourcePet Desktop');
  const stateDir = path.join(root, 'happier-state');
  await mkdir(source, { recursive: true });
  return { root, source, stateDir, stateFile: path.join(stateDir, 'legacy-s0-import.json') };
}

async function snapshotTree(root: string): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  async function visit(directory: string, prefix: string): Promise<void> {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(full, relative);
      } else if (entry.isFile()) {
        output[relative] = createHash('sha256').update(await readFile(full)).digest('hex');
      }
    }
  }
  await visit(root, '');
  return output;
}

const sources = [
  { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: true },
];
const session = {
  id: 'codex\0session-1',
  sourceId: 'codex',
  sessionId: 'session-1',
  runId: 'run-1',
  sequence: 2,
  kind: 'completed' as const,
  updatedAt: 1700000000,
  retiredRuns: [],
  eventIds: ['event-1'],
  title: 'Synthetic',
};
const preferences = {
  width: 144,
  x: 12,
  y: 34,
  capsuleOpacity: 0.55,
  theme: 'dark',
  animationSpeeds: { idle: 0.5, running: 2 },
  petDirectory: '/Users/example/Library/Pets/mochi',
  inboxes: { codex: '/Users/example/Shared/Inbox' },
  monitoring: {
    staleAfterSeconds: 120,
    profiles: { codex: { entrypoint: 'desktop' } },
    manualEnds: {},
  },
  experience: {
    aliases: { 'codex\0session-1': 'My task' },
    notifications: { enabled: false, attention: true, terminal: true, showTitles: false },
    terminalRead: { 'codex\0session-1': { runId: 'run-1', kind: 'completed' } },
    baselineEstablished: true,
  },
};

async function writeFullLegacyRoot(source: string): Promise<void> {
  await writeFile(path.join(source, 'desktop-preferences.json'), JSON.stringify(preferences));
  await writeFile(path.join(source, 'sources.json'), JSON.stringify(sources));
  await writeFile(path.join(source, 'sessions.json'), JSON.stringify({
    version: 1,
    sessions: [session],
    pending: [],
  }));
  await writeFile(path.join(source, 'notifications.json'), JSON.stringify({
    version: 1,
    keys: [JSON.stringify(['codex', 'session-1', 'run-1', 'completed'])],
  }));
  await mkdir(path.join(source, 'inbox'), { recursive: true });
  await writeFile(path.join(source, 'inbox', 'a.json'), JSON.stringify(makeEvent({
    sourceId: 'codex',
    sessionId: 'session-2',
    runId: 'run-2',
    sequence: 1,
    kind: 'started',
    occurredAt: 1700000100,
    eventId: 'inbox-event-1',
  })));
  await writeFile(path.join(source, 'inbox', 'bad.json'), 'not json');
}

describe('importLegacyS0Data', () => {
  it('imports preferences, sources, sessions, read state, events and notification ledger without touching source files', async () => {
    const { source, stateFile } = await fixture();
    await writeFullLegacyRoot(source);
    const before = await snapshotTree(source);

    const result = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 1_000 });

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.state).toMatchObject({
      version: 1,
      sourceRoot: await import('node:fs/promises').then((fs) => fs.realpath(source)),
      updatedAt: 1_000,
      data: {
        preferences,
        sources,
        sessions: [session],
        notificationKeys: [JSON.stringify(['codex', 'session-1', 'run-1', 'completed'])],
      },
      stages: {
        preferences: { present: true, schemaVersion: 'legacy', imported: 1, rejected: 0 },
        sources: { present: true, schemaVersion: 'legacy', imported: 1, rejected: 0 },
        sessions: { present: true, schemaVersion: 1, imported: 1, rejected: 0 },
        notifications: { present: true, schemaVersion: 1, imported: 1, rejected: 0 },
        inbox: { present: true, imported: 1, rejected: 1 },
      },
    });
    expect(result.state.data.events).toHaveLength(1);
    expect(result.state.data.events[0]?.eventId).toBe('inbox-event-1');
    expect(await snapshotTree(source)).toEqual(before);
    if (process.platform !== 'win32') {
      expect((await stat(stateFile)).mode & 0o777).toBe(0o600);
    }
  });

  it('is idempotent across repeated imports and preserves the same state bytes', async () => {
    const { source, stateFile } = await fixture();
    await writeFullLegacyRoot(source);
    const first = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 1_000 });
    const stateBytes = await readFile(stateFile);
    const stateStats = await stat(stateFile);

    const second = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 5_000 });

    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);
    expect(second.state).toEqual(first.state);
    expect(await readFile(stateFile)).toEqual(stateBytes);
    expect((await stat(stateFile)).mtimeMs).toBe(stateStats.mtimeMs);
  });

  it('merges updated legacy data without duplicating sessions, events or read markers', async () => {
    const { source, stateFile } = await fixture();
    await writeFullLegacyRoot(source);
    await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 1_000 });

    const updatedSession = {
      ...session,
      runId: 'run-1b',
      sequence: 3,
      kind: 'waiting' as const,
      updatedAt: 1700000200,
      eventIds: ['event-2'],
    };
    await writeFile(path.join(source, 'sessions.json'), JSON.stringify({
      version: 1,
      sessions: [session, updatedSession],
      pending: [],
    }));
    await writeFile(path.join(source, 'desktop-preferences.json'), JSON.stringify({
      ...preferences,
      experience: {
        ...preferences.experience,
        aliases: { 'codex\0session-1': 'Renamed' },
        terminalRead: {},
      },
    }));
    await writeFile(path.join(source, 'inbox', 'b.json'), JSON.stringify(makeEvent({
      sourceId: 'codex',
      sessionId: 'session-2',
      runId: 'run-2',
      sequence: 2,
      kind: 'completed',
      occurredAt: 1700000300,
      eventId: 'inbox-event-2',
    })));

    const result = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 2_000 });

    expect(result.changed).toBe(true);
    expect(result.state.data.sessions).toHaveLength(1);
    expect(result.state.data.sessions[0]).toMatchObject({ runId: 'run-1b', sequence: 3, kind: 'waiting' });
    expect(result.state.data.events.map((event) => event.eventId).sort()).toEqual(['inbox-event-1', 'inbox-event-2']);
    expect((result.state.data.preferences.experience as { aliases: Record<string, string> }).aliases)
      .toEqual({ 'codex\0session-1': 'Renamed' });
    expect(result.state.data.notificationKeys).toHaveLength(1);
    expect(result.state.stages.sessions?.completedAt).toBe(2_000);
  });

  it('records invalid and future-version files without modifying them or discarding previously imported data', async () => {
    const { source, stateFile } = await fixture();
    await writeFullLegacyRoot(source);
    const first = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 1_000 });

    const future = '{"configVersion":2,"width":200}';
    await writeFile(path.join(source, 'desktop-preferences.json'), future);
    await writeFile(path.join(source, 'notifications.json'), '{"version":2,"keys":[]}');
    const result = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 2_000 });

    expect(result.changed).toBe(true);
    expect(result.diagnostics).toEqual([
      { file: 'preferences', code: 'future-version' },
      { file: 'notifications', code: 'future-version' },
    ]);
    expect(result.state.data.preferences).toEqual(first.state.data.preferences);
    expect(result.state.data.notificationKeys).toEqual(first.state.data.notificationKeys);
    expect(await readFile(path.join(source, 'desktop-preferences.json'), 'utf8')).toBe(future);

    await writeFile(path.join(source, 'sources.json'), '{"configVersion":1,"sources":[{"id":"bad"}]}');
    const invalid = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 3_000 });
    expect(invalid.diagnostics).toEqual(expect.arrayContaining([
      { file: 'preferences', code: 'future-version' },
      { file: 'sources', code: 'invalid' },
      { file: 'notifications', code: 'future-version' },
    ]));
    expect(invalid.state.data.sources).toEqual(first.state.data.sources);
    expect(await readFile(path.join(source, 'sources.json'), 'utf8')).toBe('{"configVersion":1,"sources":[{"id":"bad"}]}');
  });

  it('rejects symlinked source files and inbox directories without following their targets', async () => {
    const { root, source, stateFile } = await fixture();
    const outside = path.join(root, 'outside.json');
    const content = JSON.stringify(sources);
    await writeFile(outside, content);
    await symlink(outside, path.join(source, 'sources.json'), 'file');
    const targetDir = path.join(root, 'outside-inbox');
    await mkdir(targetDir);
    await writeFile(path.join(targetDir, 'event.json'), JSON.stringify(makeEvent({
      sourceId: 'codex',
      sessionId: 'outside',
      runId: 'r',
      sequence: 1,
      kind: 'started',
    })));
    await symlink(targetDir, path.join(source, 'inbox'), process.platform === 'win32' ? 'junction' : 'dir');

    const result = await importLegacyS0Data({ sourceRoot: source, stateFile, now: () => 1_000 });

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      { file: 'sources', code: 'unsafe' },
      { file: 'inbox', code: 'unsafe' },
    ]));
    expect(result.state.data.sources).toEqual([]);
    expect(result.state.data.events).toEqual([]);
    expect(await readFile(outside, 'utf8')).toBe(content);
    expect(await readFile(path.join(targetDir, 'event.json'), 'utf8')).toContain('outside');
  });

  it('refuses to place state inside the source root or overwrite corrupt state', async () => {
    const { source, stateDir, stateFile } = await fixture();
    await writeFullLegacyRoot(source);
    await expect(importLegacyS0Data({
      sourceRoot: source,
      stateFile: path.join(source, 'legacy-import.json'),
    })).rejects.toThrow(/outside the read-only source root/);

    await mkdir(stateDir, { recursive: true });
    await writeFile(stateFile, '{broken');
    await expect(importLegacyS0Data({ sourceRoot: source, stateFile }))
      .rejects.toThrow(/invalid/);
    expect(await readFile(stateFile, 'utf8')).toBe('{broken');
    expect((await readdir(source)).sort()).toContain('desktop-preferences.json');
  });

  it('bounds inbox scanning to 256 files while recording rejected entries', async () => {
    const { source, stateFile } = await fixture();
    await mkdir(path.join(source, 'inbox'), { recursive: true });
    await Promise.all(Array.from({ length: 260 }, (_, index) => writeFile(
      path.join(source, 'inbox', `${String(index).padStart(3, '0')}.json`),
      index < 256
        ? JSON.stringify(makeEvent({
          sourceId: 'codex',
          sessionId: `s-${index}`,
          runId: 'r',
          sequence: 1,
          kind: 'started',
          occurredAt: index,
          eventId: `event-${index}`,
        }))
        : JSON.stringify(makeEvent({
          sourceId: 'codex',
          sessionId: `late-${index}`,
          runId: 'r',
          sequence: 1,
          kind: 'started',
          occurredAt: index,
          eventId: `late-${index}`,
        })),
    )));
    const result = await importLegacyS0Data({ sourceRoot: source, stateFile });
    expect(result.state.data.events).toHaveLength(256);
    expect(result.state.data.events.some((event) => event.eventId === 'late-259')).toBe(false);
    expect(result.state.stages.inbox?.imported).toBe(256);
  });
});
