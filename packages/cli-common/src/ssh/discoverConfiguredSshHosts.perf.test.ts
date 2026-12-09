import type { Dirent } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { discoverConfiguredSshHosts, type DiscoverConfiguredSshHostsFs } from './discoverConfiguredSshHosts.js';

describe('discoverConfiguredSshHosts perf cost contracts (W30-C)', () => {
  it('overlaps independent ~/.ssh/config and ~/.ssh/known_hosts filesystem reads concurrently', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const resolvers = new Map<string, () => void>();
    const startedPaths: string[] = [];

    const fs: DiscoverConfiguredSshHostsFs = {
      readFile: (path) => {
        startedPaths.push(path);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        return new Promise<string>((resolve) => {
          resolvers.set(path, () => {
            inFlight -= 1;
            if (path.endsWith('/config')) {
              resolve('Host alpha\n  HostName alpha.example.com\n  User alice\n');
            } else {
              resolve('beta.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest\n');
            }
          });
          if (resolvers.size === 2) {
            for (const finish of resolvers.values()) finish();
          }
        });
      },
    };

    const timeout = setTimeout(() => {
      for (const finish of resolvers.values()) finish();
    }, 50);

    try {
      const hosts = await discoverConfiguredSshHosts({
        homeDir: '/home/tester',
        fs,
      });
      expect(peakInFlight).toBe(2);
      expect(hosts.map((h) => h.alias)).toEqual(['alpha', 'beta.example.com']);
    } finally {
      clearTimeout(timeout);
    }
  });

  it('compiles a glob segment RegExp once per directory instead of once per directory entry', async () => {
    const entryCount = 80;
    const fakeEntries = Array.from({ length: entryCount }, (_, i) => ({
      name: `host-${i}.conf`,
      isFile: () => true,
      isDirectory: () => false,
    })) as unknown as Dirent[];

    const fs: DiscoverConfiguredSshHostsFs = {
      readFile: async (path) => {
        if (path === '/home/tester/.ssh/config') {
          return 'Include ~/.ssh/config.d/*.conf\n';
        }
        if (path === '/home/tester/.ssh/known_hosts') {
          return '';
        }
        const match = /host-(\d+)\.conf$/u.exec(path);
        if (match) {
          return `Host srv-${match[1]}\n  HostName srv-${match[1]}.internal\n`;
        }
        return '';
      },
      readdir: async (path) => (path === '/home/tester/.ssh/config.d' ? fakeEntries : []),
    };

    const OriginalRegExp = globalThis.RegExp;
    let globRegexCompiles = 0;
    const RegExpProxy = new Proxy(OriginalRegExp, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'string' && args[0].includes('.*\\.conf')) {
          globRegexCompiles += 1;
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('RegExp', RegExpProxy);
    try {
      const hosts = await discoverConfiguredSshHosts({
        homeDir: '/home/tester',
        fs,
      });
      expect(hosts).toHaveLength(entryCount);
      expect(globRegexCompiles).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
