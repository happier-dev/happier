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
