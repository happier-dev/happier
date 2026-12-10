import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { afterEach } from 'node:test';
import { createTestTempDirectory } from '../../../scripts/testing/process/temporaryDirectories.mjs';

import {
  checkCliCommandCoverage,
  checkFeatureEnvCoverage,
  checkInternalLinks,
  checkHubCoverage,
  checkNavCoverage,
  checkRouteCodeSpans,
  checkAgentPageCoverage,
  checkUiLabels,
  routeForFile,
  slugifyHeading,
} from './checkContent.mjs';

const fixtureCleanups = new Set();
afterEach(() => {
  for (const cleanup of fixtureCleanups) cleanup();
  fixtureCleanups.clear();
});

function fixture(files) {
  // These fixtures are read in this process; no subprocess receives the root.
  const temporary = createTestTempDirectory('docs-check-');
  fixtureCleanups.add(temporary.cleanup);
  const root = temporary.root;
  for (const [path, body] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body, 'utf8');
  }
  return root;
}

test('a section index maps to its bare route, which is why relative links break there', () => {
  const root = '/content/docs';
  assert.equal(routeForFile(root, '/content/docs/index.mdx'), '/');
  assert.equal(routeForFile(root, '/content/docs/features/index.mdx'), '/features');
  assert.equal(routeForFile(root, '/content/docs/features/git.mdx'), '/features/git');
});

test('heading slugs do not collapse whitespace runs', () => {
  // `+` is stripped but the spaces around it are not merged, so this really is
  // a double hyphen. A collapsing slugger reports false failures here.
  assert.equal(
    slugifyHeading('WebSockets (required for realtime + “machine online”)'),
    'websockets-required-for-realtime--machine-online',
  );
});

test('rejects every non-canonical link form and resolves the canonical one', () => {
  const root = fixture({
    'features/index.mdx': [
      '[relative](./git)',
      '[parent](../server/auth)',
      '[legacy](/docs/features/git)',
      '[canonical](/features/git)',
      '[external](https://happier.dev)',
    ].join('\n'),
    'features/git.mdx': '# Git\n',
    'server/auth.mdx': '# Auth\n',
  });

  const problems = checkInternalLinks({ contentRoot: root });
  assert.deepEqual(
    problems.map((p) => p.target),
    ['./git', '../server/auth', '/docs/features/git'],
  );
  assert.match(problems[0].reason, /relative link/);
  assert.match(problems[2].reason, /legacy \/docs prefix/);
});

test('reports links to pages and headings that do not exist', () => {
  const root = fixture({
    'a.mdx': '[gone](/nowhere)\n[bad anchor](/b#not-a-heading)\n[good](/b#real-heading)\n',
    'b.mdx': '## Real heading\n',
  });

  const problems = checkInternalLinks({ contentRoot: root });
  assert.equal(problems.length, 2);
  assert.match(problems[0].reason, /no page at this route/);
  assert.match(problems[1].reason, /no heading "#not-a-heading"/);
});

test('flags a navigation path naming a label the app does not render', () => {
  const root = fixture({
    'p.mdx': 'Open **Settings → Features → Git operations** to enable it.\n',
  });
  const translations = join(fixture({ 'en.ts': "  sourceControl: 'Source control operations',\n" }), 'en.ts');

  const problems = checkUiLabels({ contentRoot: root, translationsFile: translations });
  assert.deepEqual(problems.map((p) => p.label), ['Git operations']);
});

test('accepts a navigation path whose segments all ship', () => {
  const root = fixture({
    'p.mdx': 'Open **Settings → AI backends → Claude**.\n',
  });
  const translations = join(
    fixture({ 'en.ts': "  title: 'AI backends',\n  claude: 'Claude',\n" }),
    'en.ts',
  );

  assert.deepEqual(checkUiLabels({ contentRoot: root, translationsFile: translations }), []);
});

test('accepts a navigation label supplied by an imported translation module', () => {
  const root = fixture({
    'p.mdx': 'Open **Settings → Account → API tokens**.\n',
  });
  const translationsRoot = fixture({
    'en.ts': [
      "import { accountTranslations } from './accountTranslations';",
      "  account: 'Account',",
      '  ...accountTranslations,',
    ].join('\n'),
    'accountTranslations.ts': "export const accountTranslations = { apiTokens: 'API tokens' };\n",
  });

  assert.deepEqual(
    checkUiLabels({ contentRoot: root, translationsFile: join(translationsRoot, 'en.ts') }),
    [],
  );
});

test('accepts a navigation label supplied by the bundled plugin translation projection', () => {
  const root = fixture({
    'p.mdx': 'Open **Settings → Agents → Plugin Agent**.\n',
  });
  const translationsRoot = fixture({
    'en.ts': "export const en = { settings: 'Settings', agents: 'Agents' };\n",
    'en.generated.ts': [
      'export const BUNDLED_PLUGIN_TRANSLATIONS = Object.freeze({',
      '  "agentInput.agent.plugin": "Plugin Agent",',
      '});',
    ].join('\n'),
  });

  assert.deepEqual(checkUiLabels({
    contentRoot: root,
    translationFiles: [
      join(translationsRoot, 'en.ts'),
      join(translationsRoot, 'en.generated.ts'),
    ],
  }), []);
});

test('finds a label declared in an inline multi-property object', () => {
  // The end-anchored extractor this replaced only saw a value at the end of a
  // line, so a label written alongside a sibling property was invisible and the
  // check called correct documentation wrong. Five real pages were accused this
  // way before it was noticed.
  const root = fixture({
    'p.mdx': 'Open **Settings → Session → Mobile session layout**.\n',
  });
  const translations = join(
    fixture({
      'en.ts': "  session: 'Session',\n  mobileLayout: { title: 'Mobile session layout', footer: 'Choose the layout.' },\n",
    }),
    'en.ts',
  );

  assert.deepEqual(checkUiLabels({ contentRoot: root, translationsFile: translations }), []);
});

test('an apostrophe inside a translation does not de-sync the rest of the file', () => {
  // The whole-file tokenizer this replaced lost every string after the first
  // `don't`, so thousands of real labels read as missing.
  const root = fixture({ 'p.mdx': 'Open **Settings → Relays**.\n' });
  const translations = join(
    fixture({ 'en.ts': "  warn: 'This machine isn't online',\n  relays: 'Relays',\n" }),
    'en.ts',
  );

  assert.deepEqual(checkUiLabels({ contentRoot: root, translationsFile: translations }), []);
});

test("another product's settings menu is not a claim about Happier's UI", () => {
  const root = fixture({
    'p.mdx': 'In GitHub, go to **Settings → Developer settings → OAuth Apps**.\n',
  });
  const translations = join(fixture({ 'en.ts': "  a: 'unrelated',\n" }), 'en.ts');

  assert.deepEqual(checkUiLabels({ contentRoot: root, translationsFile: translations }), []);
});

test('a missing translations file skips the label check rather than failing the build', () => {
  const root = fixture({ 'p.mdx': 'Open **Settings → Whatever**.\n' });
  assert.deepEqual(
    checkUiLabels({ contentRoot: root, translationsFile: '/does/not/exist/en.ts' }),
    [],
  );
});

test('ignores arrow notation that is not a Happier settings path', () => {
  // All real, all written with the same arrow: an ElevenLabs API-key
  // permission, a form field and its option, and a SwiftBar menu.
  const root = fixture({
    'p.mdx': [
      'The key needs **Voices → Read** permission.',
      'Set **Applies to → One machine**.',
      'Open **Components → Git cache**.',
    ].join('\n'),
  });
  const translations = join(fixture({ 'en.ts': "  a: 'unrelated',\n" }), 'en.ts');

  assert.deepEqual(checkUiLabels({ contentRoot: root, translationsFile: translations }), []);
});

test('reports the line the problem is on, counting lines inside code fences', () => {
  const root = fixture({
    'p.mdx': ['intro', '```bash', 'echo one', 'echo two', '```', 'Open **Settings → Gone**.'].join('\n'),
  });
  const translations = join(fixture({ 'en.ts': "  a: 'unrelated',\n" }), 'en.ts');

  const [problem] = checkUiLabels({ contentRoot: root, translationsFile: translations });
  assert.equal(problem.at, 'p.mdx:6');
});

test('an undocumented server feature variable fails the check', () => {
  const schemaDir = fixture({
    'featureEnvSchema.ts': [
      "export const FEATURE_ENV_KEYS = {",
      "  documented: 'HAPPIER_FEATURE_DOCUMENTED__ENABLED',",
      "  forgotten: 'HAPPIER_FEATURE_FORGOTTEN__ENABLED',",
      "};",
    ].join('\n'),
  });
  const contentRoot = fixture({
    'env.mdx': '- `HAPPIER_FEATURE_DOCUMENTED__ENABLED` (default `1`)\n',
  });

  const problems = checkFeatureEnvCoverage({
    contentRoot,
    featureEnvSchemaPath: join(schemaDir, 'featureEnvSchema.ts'),
  });
  assert.deepEqual(problems.map((p) => p.label), ['HAPPIER_FEATURE_FORGOTTEN__ENABLED']);
});

test('a missing server workspace skips the coverage check', () => {
  const contentRoot = fixture({ 'env.mdx': 'nothing here\n' });
  assert.deepEqual(
    checkFeatureEnvCoverage({ contentRoot, featureEnvSchemaPath: '/does/not/exist.ts' }),
    [],
  );
});

test('an undocumented CLI command fails the check, and aliases are exempt', () => {
  const registryDir = fixture({
    'commandRegistry.ts': [
      'const commandRegistry = {',
      '  doctor: handleDoctorCliCommand,',
      '  ghost: handleGhostCliCommand,',
      '  sessions: handleSessionCliCommand,',
      '};',
    ].join('\n'),
  });
  const contentRoot = fixture({ 'cli.mdx': 'Run `happier doctor` to check things.\n' });

  const problems = checkCliCommandCoverage({
    contentRoot,
    registryPath: join(registryDir, 'commandRegistry.ts'),
  });
  // `sessions` is a documented plural alias; `ghost` is genuinely missing.
  assert.deepEqual(problems.map((p) => p.label), ['happier ghost']);
});

test('an ASCII-arrow settings path is checked like a real one', () => {
  // The site mostly writes `→`, but two dozen pages used `->` and were
  // invisible to this check — including one naming a row by the wrong label.
  const root = fixture({ 'p.mdx': 'Open **Settings -> Features -> Gone** to enable it.\n' });
  const translations = join(fixture({ 'en.ts': "  a: 'Features',\n" }), 'en.ts');

  const problems = checkUiLabels({ contentRoot: root, translationsFile: translations });
  assert.deepEqual(problems.map((p) => p.label), ['Gone']);
});

test('a page missing from meta.json is reported as unreachable', () => {
  // The exact bug this guards: a generator wrote to a stale path after a move,
  // leaving valid MDX that no sidebar referenced.
  const root = fixture({
    'sessions/meta.json': JSON.stringify({ title: 'Sessions', pages: ['permissions'] }),
    'sessions/permissions.mdx': '# Permissions\n',
    'sessions/orphan.mdx': '# Left behind by a stale OUTPUT_PATH\n',
  });
  const problems = checkNavCoverage({ contentRoot: root });
  assert.deepEqual(problems.map((p) => p.label), ['orphan']);
});

test('a meta.json entry with no file is reported too', () => {
  const root = fixture({
    'code/meta.json': JSON.stringify({ title: 'Code', pages: ['git', 'deleted-page'] }),
    'code/git.mdx': '# Git\n',
  });
  const problems = checkNavCoverage({ contentRoot: root });
  assert.deepEqual(problems.map((p) => p.label), ['deleted-page']);
});

test('flags an agent that ships in the app with no page', () => {
  // A missing page breaks no link, so every other check here is blind to it.
  const definitions = join(
    fixture({
      'defs.ts': '  "claude": Object.freeze(({\n  "cursor": Object.freeze(({\n',
    }),
    'defs.ts',
  );
  const contentRoot = fixture({ 'agents/claude.mdx': '# Claude\n' });

  const problems = checkAgentPageCoverage({ contentRoot, agentDefinitionsFile: definitions });
  assert.deepEqual(problems.map((p) => p.label), ['cursor']);
});

test('accepts agents and review engines whose pages are deliberately named differently', () => {
  const definitions = join(fixture({ 'defs.ts': '  "auggie": Object.freeze(({\n  "clawpatch": Object.freeze(({\n  "roborev": Object.freeze(({\n' }), 'defs.ts');
  const contentRoot = fixture({
    'agents/augment.mdx': '# Auggie\n',
    'agents/clawpatch.mdx': '# clawpatch\n',
    'agents/roborev.mdx': '# roborev\n',
  });

  assert.deepEqual(checkAgentPageCoverage({ contentRoot, agentDefinitionsFile: definitions }), []);
});

test('a missing agents section fails loudly instead of silently passing', () => {
  // This is the bug the `providers` -> `agents` rename caused: the directory
  // moved, `readdirSync` threw, the catch returned no problems, and the check
  // read green while inspecting nothing. Skipping is right for an unbuilt
  // sibling workspace and wrong for a directory inside this package.
  const definitions = join(fixture({ 'defs.ts': '  "claude": Object.freeze(({\n' }), 'defs.ts');
  const contentRoot = fixture({ 'sessions/index.mdx': '# Sessions\n' });

  const problems = checkAgentPageCoverage({ contentRoot, agentDefinitionsFile: definitions });
  assert.deepEqual(problems.map((p) => p.label), ['agents section']);
});

test('a cross-reference written as a code span is caught, but a repo file path is not', () => {
  // Twenty-five of these shipped. `checkInternalLinks` rejects the /docs prefix
  // inside a real link, and saw none of them, because none of them was a link.
  const root = fixture({
    'hstack/setup.mdx': [
      'See `/docs/hstack/paths-and-env` for precedence.',
      'Implementation notes live in `/docs/tool-normalization.md` in the repository.',
      '```',
      'curl /docs/example',
      '```',
      '',
    ].join('\n'),
  });
  const problems = checkRouteCodeSpans({ contentRoot: root });
  assert.deepEqual(problems.map((p) => p.label), ['/docs/hstack/paths-and-env']);
});

test('a section landing page that skips its own pages is a dead end, even with a complete sidebar', () => {
  // `apps/index.mdx` shipped linking two of its twelve pages; the sidebar was
  // complete, so checkNavCoverage passed and nothing else looked.
  const root = fixture({
    'self-hosting/meta.json': JSON.stringify({ title: 'Self-hosting', pages: ['index', 'docker', 'auth-oidc'] }),
    'self-hosting/index.mdx': 'Start with [Docker](/self-hosting/docker).\n',
    'self-hosting/docker.mdx': '# Docker\n',
    'self-hosting/auth-oidc.mdx': '# OIDC\n',
  });
  const problems = checkHubCoverage({ contentRoot: root });
  assert.deepEqual(problems.map((p) => p.label), ['/self-hosting/auth-oidc']);
});

test('a hub reaches a subsection through any page inside it', () => {
  const root = fixture({
    'plugins/meta.json': JSON.stringify({ title: 'Plugins', pages: ['index', 'api'] }),
    'plugins/index.mdx': 'Jump straight to [hooks](/plugins/api/hooks).\n',
    'plugins/api/meta.json': JSON.stringify({ title: 'API', pages: ['index', 'hooks'] }),
    'plugins/api/index.mdx': 'See [Hooks](/plugins/api/hooks).\n',
    'plugins/api/hooks.mdx': '# Hooks\n',
  });
  assert.deepEqual(checkHubCoverage({ contentRoot: root }), []);
});

test('checkInternalLinks and runContentChecks read each MDX file at most once and avoid statSync', async () => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { runContentChecks } = await import('./checkContent.mjs');

  const files = {
    'meta.json': JSON.stringify({ title: 'Docs', pages: ['index', 'section'] }),
    'index.mdx': '# Home\nSee [Section](/section).\n',
    'section/meta.json': JSON.stringify({
      title: 'Section',
      pages: ['index', ...Array.from({ length: 10 }, (_, i) => `page-${i}`)],
    }),
    'section/index.mdx':
      '# Section\n' +
      Array.from({ length: 10 }, (_, i) => `- [Page ${i}](/section/page-${i})`).join('\n') +
      '\nHAPPIER_FEATURE_TEST_FLAG\nhappier status\n',
  };
  for (let i = 0; i < 10; i += 1) {
    files[`section/page-${i}.mdx`] =
      `# Page ${i}\n## Details\nOpen **Settings → General** and see [Home](/).\n`;
  }
  const contentRoot = fixture(files);
  const supportRoot = fixture({
    'en.ts': "  general: 'General',\n",
    'featureEnvSchema.ts': "export const X = 'HAPPIER_FEATURE_TEST_FLAG';\n",
    'commandRegistry.ts': '  status: handleStatus,\n',
    'agents.ts': '  "claude": Object.freeze({ displayName: "Claude" }),\n',
  });
  const totalMdxFiles = 12;

  const measure = async (fn) => {
    let mdxReads = 0;
    let mdxStats = 0;
    const origRead = fs.readFileSync;
    const origStat = fs.statSync;
    fs.readFileSync = function (filePath, ...rest) {
      if (String(filePath).startsWith(contentRoot) && String(filePath).endsWith('.mdx')) {
        mdxReads += 1;
      }
      return origRead.call(this, filePath, ...rest);
    };
    fs.statSync = function (filePath, ...rest) {
      if (String(filePath).startsWith(contentRoot)) {
        mdxStats += 1;
      }
      return origStat.call(this, filePath, ...rest);
    };
    syncBuiltinESMExports();
    try {
      const result = await fn();
      return { result, mdxReads, mdxStats };
    } finally {
      fs.readFileSync = origRead;
      fs.statSync = origStat;
      syncBuiltinESMExports();
    }
  };

  // 1) Standalone checkInternalLinks: 1 read per MDX file (was 2x) and 0 statSync calls.
  const linksRun = await measure(() => checkInternalLinks({ contentRoot }));
  assert.deepEqual(linksRun.result, []);
  assert.equal(linksRun.mdxReads, totalMdxFiles);
  assert.equal(linksRun.mdxStats, 0);

  // 2) Full runContentChecks: at most 1 read per MDX file across all checks combined (was 6x = 72+ reads) and 0 statSync calls.
  const fullRun = await measure(() =>
    runContentChecks({
      contentRoot,
      translationsFile: join(supportRoot, 'en.ts'),
      featureEnvSchemaPath: join(supportRoot, 'featureEnvSchema.ts'),
      registryPath: join(supportRoot, 'commandRegistry.ts'),
      agentDefinitionsFile: join(supportRoot, 'missing-agents.ts'),
      generators: [],
    }),
  );
  assert.deepEqual(fullRun.result.links, []);
  assert.deepEqual(fullRun.result.labels, []);
  assert.ok(
    fullRun.mdxReads <= totalMdxFiles,
    `expected <= ${totalMdxFiles} MDX reads across runContentChecks, got ${fullRun.mdxReads}`,
  );
  assert.equal(fullRun.mdxStats, 0);
});
