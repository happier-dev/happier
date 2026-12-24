/**
 * Large modules that vitestSetup's mock factories need only when a test imports the mocked package.
 *
 * Before a test file starts, Vitest loads everything it imports and skips `import()` targets, except in
 * a file that calls `vi.mock`: there it can't tell the two apart. Written in vitestSetup itself, this
 * import made every App test load about 3,800 App modules first.
 */
export const loadServerAccountConnectionHarness = () => import('./testkit/harness/serverAccountConnectionHarness');
