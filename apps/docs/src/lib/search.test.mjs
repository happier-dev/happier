import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loader } from 'fumadocs-core/source';
import { createDocsSearch } from './search.ts';

test('static search serves reference titles and headings and guide excerpts with bounded rows per section', async () => {
  const source = loader({
    baseUrl: '',
    source: {
      files: [
        {
          type: 'page',
          path: 'sessions/resume.mdx',
          data: {
            title: 'Resume a session',
            structuredData: {
              headings: [{ id: 'restore', content: 'Restore a workspace' }],
              contents: [
                { heading: undefined, content: 'Reconnect the machine' },
                { heading: 'restore', content: 'Recover a checkpoint' },
                { heading: 'restore', content: 'More steps for the same section' },
              ],
            },
          },
        },
        {
          type: 'page',
          path: 'plugins/api/host-actions.mdx',
          data: {
            title: 'Host actions',
            structuredData: {
              headings: [{ id: 'sessionstatuses', content: 'Session statuses' }],
              contents: Array.from({ length: 9_356 }, (_, index) => ({
                heading: 'sessionstatuses',
                content: `Generated schema field ${index}`,
              })),
            },
          },
        },
      ],
    },
  });
  const search = createDocsSearch(source);
  const response = await search.staticGET();
  assert.equal(response.status, 200);
  const index = await response.json();
  assert.equal(index.type, 'advanced');

  for (const [query, expectedUrl] of [
    ['checkpoint', '/sessions/resume#restore'],
    ['reconnect', '/sessions/resume'],
    ['host actions', '/plugins/api/host-actions'],
    ['session statuses', '/plugins/api/host-actions#sessionstatuses'],
  ]) {
    const results = await search.search(query);
    assert.ok(results.some((result) => result.url === expectedUrl), `${query} should find ${expectedUrl}`);
  }

  assert.equal(index.docs.count, 6);
});

test('builds breadcrumbs in a single page-tree walk per locale matching findPath with folders, index pages, and separators', async () => {
  const { findPath } = await import('fumadocs-core/page-tree');
  const files = [
    {
      type: 'meta',
      path: 'meta.json',
      data: {
        title: 'Docs',
        pages: ['index', '---Guides---', 'guides', '---Reference---', 'reference'],
      },
    },
    {
      type: 'page',
      path: 'index.mdx',
      data: {
        title: 'Home',
        structuredData: { headings: [], contents: [{ heading: undefined, content: 'Welcome.' }] },
      },
    },
    {
      type: 'meta',
      path: 'guides/meta.json',
      data: {
        title: 'Guides',
        pages: ['index', ...Array.from({ length: 60 }, (_, i) => `guide-${i}`)],
      },
    },
    {
      type: 'page',
      path: 'guides/index.mdx',
      data: {
        title: 'Guides overview',
        structuredData: { headings: [], contents: [{ heading: undefined, content: 'Overview.' }] },
      },
    },
    ...Array.from({ length: 60 }, (_, i) => ({
      type: 'page',
      path: `guides/guide-${i}.mdx`,
      data: {
        title: `Guide ${i}`,
        structuredData: { headings: [], contents: [{ heading: undefined, content: `Guide ${i} summary.` }] },
      },
    })),
    {
      type: 'meta',
      path: 'reference/meta.json',
      data: {
        title: 'Reference',
        pages: Array.from({ length: 60 }, (_, i) => `ref-${i}`),
      },
    },
    ...Array.from({ length: 60 }, (_, i) => ({
      type: 'page',
      path: `reference/ref-${i}.mdx`,
      data: {
        title: `Ref ${i}`,
        structuredData: { headings: [], contents: [{ heading: undefined, content: `Ref ${i} summary.` }] },
      },
    })),
  ];

  const source = loader({ baseUrl: '', source: { files } });
  let getPageTreeCalls = 0;
  const origGetPageTree = source.getPageTree.bind(source);
  source.getPageTree = (locale) => {
    getPageTreeCalls += 1;
    return origGetPageTree(locale);
  };

  const search = createDocsSearch(source);
  const response = await search.staticGET();
  assert.equal(response.status, 200);
  const index = await response.json();

  // Cost contract: 122 pages should traverse the page tree ONCE (O(N)), not 122 times (O(P*N)).
  assert.equal(getPageTreeCalls, 1);

  // Equivalence check: every indexed page's breadcrumbs match findPath exactly.
  const tree = origGetPageTree(undefined);
  const docsByUrl = new Map();
  for (const doc of Object.values(index.docs.docs)) {
    if (doc && doc.type === 'page' && typeof doc.url === 'string') {
      docsByUrl.set(doc.url, doc.breadcrumbs);
    }
  }
  for (const page of source.getPages()) {
    const path = findPath(tree.children, (node) => node.type === 'page' && node.url === page.url);
    const expected = path
      ? [tree.name, ...path.slice(0, -1).map((node) => node.name)].filter(
          (name) => typeof name === 'string' && name.length > 0,
        )
      : undefined;
    assert.deepEqual(docsByUrl.get(page.url), expected, `breadcrumbs mismatch for ${page.url}`);
  }
});
