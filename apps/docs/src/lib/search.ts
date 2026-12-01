import { findPath } from 'fumadocs-core/page-tree';
import { createFromSource } from 'fumadocs-core/search/server';
import type { source as docsSource } from './source';

// These catalog pages account for most of the reference body rows. Their
// section headings still match action IDs and configuration topics.
const referencePages = new Set([
  '/extras/feature-flags',
  '/plugins/api/host-actions',
  '/plugins/api/surface',
  '/plugins/manifest/availability',
  '/self-hosting/env',
  '/self-hosting/feature-env',
]);
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

export function createDocsSearch(source: typeof docsSource) {
  return createFromSource(source, {
    language: 'english',
    // Fumadocs ranks full-text matches by relevance.
    sort: { enabled: false },
    buildIndex(page) {
      const { title, description, structuredData } = page.data;
      const { headings, contents } = structuredData;
      const excerpts = new Map<string | undefined, (typeof contents)[number]>();
      if (!referencePages.has(page.url)) {
        for (const paragraph of contents) {
          if (excerpts.has(paragraph.heading)) continue;
          const firstSentence = sentences.segment(paragraph.content)[Symbol.iterator]().next().value;
          excerpts.set(paragraph.heading, {
            heading: paragraph.heading,
            content: firstSentence?.segment.trimEnd() ?? paragraph.content,
          });
        }
      }

      const tree = source.getPageTree(page.locale);
      const path = findPath(tree.children, (node) => node.type === 'page' && node.url === page.url);
      const breadcrumbs = path
        ? [tree.name, ...path.slice(0, -1).map((node) => node.name)]
            .filter((name): name is string => typeof name === 'string' && name.length > 0)
        : undefined;

      return {
        id: page.url,
        url: page.url,
        title,
        description,
        breadcrumbs,
        structuredData: { headings, contents: [...excerpts.values()] },
      };
    },
  });
}
