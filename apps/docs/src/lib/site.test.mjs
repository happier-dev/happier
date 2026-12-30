import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../../../', import.meta.url));

function readLinks(overrides) {
  return JSON.parse(execFileSync(process.execPath, [
    '--conditions=happier-source',
    '--import', './packages/cli-common/registerSourceRuntime.mjs',
    '--input-type=module', '-e', `
      import { absoluteUrl } from './apps/docs/src/lib/site.ts';
      import { githubEditUrl } from './apps/docs/src/lib/site-links.ts';
      console.log(JSON.stringify({
        canonical: absoluteUrl('/preview-only'),
        image: absoluteUrl('/og.png'),
        source: githubEditUrl('preview-only.mdx'),
      }));
    `,
  ], {
    cwd: workspace,
    encoding: 'utf8',
    env: { ...process.env, HAPPIER_NEXT_DEPLOYMENT: '', NEXT_PUBLIC_SITE_URL: '', HAPPIER_DOCS_SOURCE_REVISION: '', ...overrides },
  }));
}

test('Open in GitHub uses the revision containing the published page', () => {
  const revision = '1234567890abcdef1234567890abcdef12345678';
  assert.equal(readLinks({ HAPPIER_DOCS_SOURCE_REVISION: revision }).source,
    `https://github.com/happier-dev/happier/blob/${revision}/apps/docs/content/docs/preview-only.mdx`);
  assert.match(readLinks({}).source, /\/blob\/main\//);
});

test('docs page and image URLs use the deployment origin by default', () => {
  for (const [next, origin] of [['', 'https://docs.happier.dev'], ['true', 'https://docs.next.happier.dev']]) {
    const { canonical, image } = readLinks({ HAPPIER_NEXT_DEPLOYMENT: next });
    assert.equal(canonical, `${origin}/preview-only`);
    assert.equal(image, `${origin}/og.png`);
  }
  assert.equal(readLinks({ HAPPIER_NEXT_DEPLOYMENT: 'true', NEXT_PUBLIC_SITE_URL: 'https://docs.example.test/' }).canonical,
    'https://docs.example.test/preview-only');
});
