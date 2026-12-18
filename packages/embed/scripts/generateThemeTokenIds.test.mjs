import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { checkThemeTokenIds, renderThemeTokenIds } from './generateThemeTokenIds.mjs';

test('canonical token changes change the host projection and current generated types match', async () => {
  const source = await readFile(new URL('../../protocol/src/account/settings/themeProfileTokens.ts', import.meta.url), 'utf8');
  const changed = source.replace("id: 'background.canvas'", "id: 'background.replacement'");
  assert.notEqual(renderThemeTokenIds(source), renderThemeTokenIds(changed));
  assert.match(renderThemeTokenIds(source), /"background\.canvas"/u);
  await checkThemeTokenIds();
});
