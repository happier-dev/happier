import { constants as osConstants } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import {
  applyBackgroundChildPriority,
  prepareBackgroundSpawn,
  resolveBackgroundSearchThreadCount,
} from './backgroundProcessPriority';

describe('backgroundProcessPriority', () => {
  it('caps background search threads to at most 2', () => {
    expect(resolveBackgroundSearchThreadCount(1)).toBe(1);
    expect(resolveBackgroundSearchThreadCount(2)).toBe(2);
    expect(resolveBackgroundSearchThreadCount(16)).toBe(2);
    expect(resolveBackgroundSearchThreadCount(64)).toBe(2);
  });

  it('wraps Linux spawns with ionice idle class (-c 3 -t) when available and falls back cleanly', () => {
    const wrapped = prepareBackgroundSpawn({
      command: '/usr/bin/rg',
      args: ['--json', 'needle', '.'],
      platform: 'linux',
      resolveExecutable: (name) => (name === 'ionice' ? '/usr/bin/ionice' : null),
    });
    expect(wrapped).toEqual({
      command: '/usr/bin/ionice',
      args: ['-c', '3', '-t', '--', '/usr/bin/rg', '--json', 'needle', '.'],
    });

    const fallback = prepareBackgroundSpawn({
      command: '/usr/bin/rg',
      args: ['--json', 'needle', '.'],
      platform: 'linux',
      resolveExecutable: () => null,
    });
    expect(fallback).toEqual({ command: '/usr/bin/rg', args: ['--json', 'needle', '.'] });

    const mac = prepareBackgroundSpawn({
      command: '/opt/homebrew/bin/rg',
      args: ['needle'],
      platform: 'darwin',
      resolveExecutable: () => '/usr/bin/ionice',
    });
    expect(mac).toEqual({ command: '/opt/homebrew/bin/rg', args: ['needle'] });
  });

  it('applies PRIORITY_LOW across Linux, macOS, and Windows and invokes taskpolicy -b on macOS', () => {
    const setPriority = vi.fn();
    const unref = vi.fn();
    const on = vi.fn();
    const spawnHelper = vi.fn(() => ({ on, unref } as unknown as ReturnType<typeof import('node:child_process').spawn>)) as unknown as typeof import('node:child_process').spawn;

    applyBackgroundChildPriority(1234, { platform: 'linux', setPriority, spawnHelper });
    expect(setPriority).toHaveBeenLastCalledWith(1234, osConstants.priority.PRIORITY_LOW);
    expect(spawnHelper).not.toHaveBeenCalled();

    applyBackgroundChildPriority(5678, { platform: 'win32', setPriority, spawnHelper });
    expect(setPriority).toHaveBeenLastCalledWith(5678, osConstants.priority.PRIORITY_LOW);
    expect(spawnHelper).not.toHaveBeenCalled();

    applyBackgroundChildPriority(9012, {
      platform: 'darwin',
      setPriority,
      resolveExecutable: (name) => (name === 'taskpolicy' ? '/usr/sbin/taskpolicy' : null),
      spawnHelper,
    });
    expect(setPriority).toHaveBeenLastCalledWith(9012, osConstants.priority.PRIORITY_LOW);
    expect(spawnHelper).toHaveBeenCalledWith('/usr/sbin/taskpolicy', ['-b', '-p', '9012'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('swallows OS priority errors cleanly without breaking the caller', () => {
    expect(() => applyBackgroundChildPriority(42, {
      platform: 'linux',
      setPriority: () => { throw new Error('EPERM'); },
    })).not.toThrow();
    expect(() => applyBackgroundChildPriority(undefined, {
      platform: 'linux',
      setPriority: () => { throw new Error('should not run'); },
    })).not.toThrow();
  });
});
