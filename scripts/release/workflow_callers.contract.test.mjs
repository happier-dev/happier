import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import YAML from 'yaml';

// GitHub rejects the whole file, and every workflow that calls it, when a calling job carries another key.
const callerKeys = new Set(['name', 'uses', 'with', 'secrets', 'strategy', 'needs', 'if', 'concurrency', 'permissions']);

test('jobs that call a reusable workflow use only the keys GitHub accepts', () => {
  const directory = new URL('../../.github/workflows/', import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.yml'))) {
    const { jobs = {} } = YAML.parse(readFileSync(new URL(file, directory), 'utf8'));
    for (const [id, job] of Object.entries(jobs)) {
      if (!job.uses) continue;
      assert.deepEqual(Object.keys(job).filter((key) => !callerKeys.has(key)), [], `${file}: ${id}`);
    }
  }
});
