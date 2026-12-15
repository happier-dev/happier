import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

test('web deployment and mobile recovery consume release notes without writing the graph assets', async () => {
  for (const workflow of ['promote-ui.yml', 'build-ui-mobile-local.yml']) {
    const raw = await loadWorkflow(workflow);
    assert.match(raw, /(?:sources\/scripts\/parseReleaseNotes\.ts|project-release-notes\.mjs)/);
    assert.doesNotMatch(raw, /publish-release-notes-assets\.mjs/);
    assert.doesNotMatch(raw, /release_notes_assets_token/);
  }
});
