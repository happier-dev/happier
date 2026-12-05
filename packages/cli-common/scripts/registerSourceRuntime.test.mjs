import { expect, it } from 'vitest';

it('registers the source runtime through Vitest SSR without import.meta.resolve', async () => {
  expect(import.meta.resolve).toBeUndefined();
  await expect(import('../registerSourceRuntime.mjs')).resolves.toBeDefined();
});
