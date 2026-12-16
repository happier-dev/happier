import { expect, it } from 'vitest';

import { fillLaunchShell, readLaunchShell } from './buildLaunchShellTheme.mjs';

it("carries the shell's theme script and canvas as built from the theme owner (regenerate: node tools/launch/buildLaunchShellTheme.mjs)", async () => {
  const page = await readLaunchShell();
  expect(page).toBe(await fillLaunchShell(page));
});
