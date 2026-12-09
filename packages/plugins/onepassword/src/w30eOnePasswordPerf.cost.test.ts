import { describe, expect, it } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { listOnePasswordFields } from './read.js';

const encode = (value: string) => new TextEncoder().encode(value);
const okResult = (value: unknown): PluginProcessResult => ({
  stdout: encode(JSON.stringify(value)),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
});
const failResult = (stderr: string): PluginProcessResult => ({
  stdout: new Uint8Array(),
  stderr: encode(stderr),
  stdoutTruncated: false,
  stderrTruncated: false,
  termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
});

describe('1Password listOnePasswordFields concurrency cost contract (W30-E)', () => {
  it('overlaps vault list + item list and bounds concurrent item get spawns while preserving deterministic order', async () => {
    const itemCount = 18;
    const itemSummaries = Array.from({ length: itemCount }, (_, i) => ({
      id: `item-${String(i).padStart(2, '0')}`,
      title: `Secret ${i}`,
      vault: { id: 'vault-1', name: 'Work' },
    }));

    let listInFlight = 0;
    let maxListInFlight = 0;
    let itemGetInFlight = 0;
    let maxItemGetInFlight = 0;

    const exec: Pick<ExecService, 'run'> = {
      async run(request) {
        const [noun, verb, target] = request.args;
        if (verb === 'list') {
          listInFlight += 1;
          maxListInFlight = Math.max(maxListInFlight, listInFlight);
          await new Promise(resolve => setTimeout(resolve, 15));
          listInFlight -= 1;
          return okResult(noun === 'vault' ? [{ id: 'vault-1', name: 'Work' }] : itemSummaries);
        }
        if (noun === 'item' && verb === 'get') {
          itemGetInFlight += 1;
          maxItemGetInFlight = Math.max(maxItemGetInFlight, itemGetInFlight);
          // Deliberately invert completion delay so out-of-order resolution would fail ordering checks.
          const index = Number(String(target).slice(5));
          await new Promise(resolve => setTimeout(resolve, 25 - (index % 5) * 4));
          itemGetInFlight -= 1;
          return okResult({
            id: target,
            title: `Secret ${index}`,
            vault: { id: 'vault-1', name: 'Work' },
            fields: [
              { id: 'password', type: 'CONCEALED', label: 'Password', value: `secret-${index}` },
            ],
          });
        }
        throw new Error(`Unexpected op args: ${request.args.join(' ')}`);
      },
    };

    const result = await listOnePasswordFields({ account: 'work' }, { exec }, new AbortController().signal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Cost contracts:
    // 1. vault list + item list overlap concurrently (1 -> 2).
    expect(maxListInFlight).toBe(2);
    // 2. item get runs with bounded concurrency (1 -> 4..6).
    expect(maxItemGetInFlight).toBeGreaterThanOrEqual(4);
    expect(maxItemGetInFlight).toBeLessThanOrEqual(6);

    // Determinism & zero secret disclosure:
    expect(result.fields.map(f => f.item.id)).toEqual(itemSummaries.map(item => item.id));
    expect(JSON.stringify(result)).not.toContain('secret-');
  });

  it('preserves earliest-item error precedence when multiple item get calls fail concurrently', async () => {
    const itemSummaries = Array.from({ length: 8 }, (_, i) => ({
      id: `item-${i}`,
      title: `Secret ${i}`,
      vault: { id: 'vault-1', name: 'Work' },
    }));

    const exec: Pick<ExecService, 'run'> = {
      async run(request) {
        const [noun, verb, target] = request.args;
        if (noun === 'vault' && verb === 'list') return okResult([{ id: 'vault-1', name: 'Work' }]);
        if (noun === 'item' && verb === 'list') return okResult(itemSummaries);
        if (noun === 'item' && verb === 'get') {
          // item-2 fails later than item-3, but item-2 precedes item-3 in list order.
          if (target === 'item-2') {
            await new Promise(resolve => setTimeout(resolve, 20));
            return failResult('vault is locked');
          }
          if (target === 'item-3') {
            await new Promise(resolve => setTimeout(resolve, 5));
            return failResult('item not found');
          }
          return okResult({
            id: target,
            title: String(target),
            vault: { id: 'vault-1', name: 'Work' },
            fields: [],
          });
        }
        throw new Error(`Unexpected op args: ${request.args.join(' ')}`);
      },
    };

    const result = await listOnePasswordFields({ account: 'work' }, { exec }, new AbortController().signal);
    expect(result).toEqual({ ok: false, code: 'authentication_required', repair: 'unlock' });
  });
});
