import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EMBED_PLACEHOLDER_THEME_OUTPUT, readEmbedPlaceholderTheme, renderEmbedPlaceholderTheme,
} from '../../../apps/ui/scripts/generateEmbedPlaceholderTheme.mjs';
import placeholderThemeInputs from '../../../apps/ui/scripts/embedPlaceholderThemeInputs.json' with { type: 'json' };

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const chipHeight = 'export const AGENT_INPUT_ACTION_CHIP_HEIGHT_PX = 28;';

async function withComposer(t, replacement) {
  const root = await mkdtemp(join(tmpdir(), 'embed-placeholder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of placeholderThemeInputs) await cp(join(repoRoot, path), join(root, path), { recursive: true });
  const composer = join(root, placeholderThemeInputs.find(path => dirname(path).endsWith('agentInput/components')));
  const source = await readFile(composer, 'utf8');
  assert.ok(source.includes(chipHeight));
  await writeFile(composer, source.replace(chipHeight, replacement));
  return root;
}

test('the published placeholder matches the app it stands in for', async () => {
  assert.equal(await readFile(join(repoRoot, EMBED_PLACEHOLDER_THEME_OUTPUT), 'utf8'), await renderEmbedPlaceholderTheme());
});

test('a composer change reaches the placeholder', async t => {
  const root = await withComposer(t, 'export const AGENT_INPUT_ACTION_CHIP_HEIGHT_PX = 34;');
  assert.equal((await readEmbedPlaceholderTheme({ root })).height, (await readEmbedPlaceholderTheme()).height + 6);
});

test('a value that moves to a file the generator does not read fails by name', async t => {
  const root = await withComposer(t,
    `import { AGENT_INPUT_ACTION_CHIP_HEIGHT_PX } from '@/elsewhere';\nexport { AGENT_INPUT_ACTION_CHIP_HEIGHT_PX };`);
  await assert.rejects(readEmbedPlaceholderTheme({ root }), /placeholder's height/u);
});
