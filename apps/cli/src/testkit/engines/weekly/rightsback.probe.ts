import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { expect, test } from 'vitest';

import { withReal } from './kit';
import { selected } from './selection';
import { where, writeTool } from './tools';

test.skipIf(!selected('pi', 'restore-tool-loadout'))('Pi restores the native tools in Sessions and kept Runs', () =>
  withReal('pi', 'restore-tool-loadout', async r => {
    const modes = [
      ['read-only', 'default'],
      ['read-only', 'yolo'],
      ['plan', 'default'],
      ['plan', 'yolo'],
    ] as const;
    const restrictedNames = ['find', 'grep', 'ls', 'read'];
    const normalNames = ['bash', 'read', 'write'];
    const builtinNames = new Set([...restrictedNames, ...normalNames, 'edit']);
    const loadout = (tools: readonly string[]) => tools.filter(name => builtinNames.has(name)).sort();
    const seen = new Set<string>();
    const fileFor = (mark: string) => join(r.cwd, mark + '.txt');

    for (const [surface, startMark] of [['session', 'MSGA'], ['run', 'MSGL']] as const) {
      r.model.answer = q => {
        if (q.side) return { text: 'Title.' };
        const { last } = where(q);
        if (!last || last === startMark || seen.has(last)) return { text: 'Done.' };
        seen.add(last);
        return { tool: writeTool('pi', fileFor(last), last) };
      };
      const session = surface === 'session' ? await r.session(startMark) : undefined;
      const run = surface === 'run' ? await r.run(startMark, { permissionMode: 'yolo' }) : undefined;
      const conversation = (session ?? run)!;
      const firstRequest = (mark: string) => r.model.main.find(q => where(q).last === mark);
      const send = async (text: string, mode: typeof modes[number][number]) => {
        if (session) {
          await session.choosePermission(mode);
          await session.send(text, mode);
        } else {
          expect(await run!.sendAppRun(text, undefined, undefined, {
            kind: 'admittedSessionInputV1', admittedPermissionCeiling: executionRunPermissionIntentV1(mode),
          })).toMatchObject({ ok: true });
        }
        expect(await r.outcome(conversation)).toMatchObject({ status: 'completed' });
        return loadout(firstRequest(text)?.tools ?? []);
      };
      try {
        expect(await r.outcome(conversation)).toMatchObject({ status: 'completed' });
        expect(loadout(firstRequest(startMark)?.tools ?? [])).toEqual(normalNames);
        const firstTurn = startMark.charCodeAt(3);
        for (const [index, [restricted, restored]] of modes.entries()) {
          const denied = 'MSG' + String.fromCharCode(firstTurn + 2 * index + 1);
          const allowed = 'MSG' + String.fromCharCode(firstTurn + 2 * index + 2);
          expect(await send(denied, restricted)).toEqual(restrictedNames);
          expect(existsSync(fileFor(denied))).toBe(false);
          expect(await send(allowed, restored)).toEqual(normalNames);
          expect(readFileSync(fileFor(allowed), 'utf8')).toBe(allowed);
          r.say(`${surface} ${restricted} to ${restored}: ${denied} denied, ${allowed} wrote`);
        }
        r.say(`${surface} passed all four transitions`);
      } finally { await conversation.dispose(); }
    }
  }, { piSettings: { defaultTools: ['-edit'] } }), 600_000);
