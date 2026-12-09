import { createFromSource } from 'fumadocs-core/search/server';
import type { source as docsSource } from './source';

type PageTreeRoot = ReturnType<typeof docsSource.getPageTree>;
type PageTreeNode = PageTreeRoot['children'][number];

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

function nonEmptyName(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Single-pass O(N) breadcrumb index matching `findPath()` (including ancestor
 * folders, folder index pages, and preceding section separators).
 */
function buildBreadcrumbsByUrl(tree: PageTreeRoot): Map<string, string[]> {
  const byUrl = new Map<string, string[]>();
  const rootName = nonEmptyName(tree.name);
  const rootPrefix = rootName ? [rootName] : [];

  const walk = (nodes: PageTreeNode[], prefix: string[]) => {
    let separatorName: string | undefined;
    for (const node of nodes) {
      if (node.type === 'separator') {
        separatorName = nonEmptyName(node.name);
        continue;
      }
      if (node.type === 'page') {
        if (!byUrl.has(node.url)) {
          byUrl.set(node.url, separatorName ? [...prefix, separatorName] : prefix);
        }
        continue;
      }
      if (node.type === 'folder') {
        const folderName = nonEmptyName(node.name);
        const folderPrefix =
          separatorName || folderName
            ? [...prefix, ...(separatorName ? [separatorName] : []), ...(folderName ? [folderName] : [])]
            : prefix;
        if (node.index && !byUrl.has(node.index.url)) {
          byUrl.set(node.index.url, folderPrefix);
        }
        walk(node.children, folderPrefix);
      }
    }
  };

  walk(tree.children, rootPrefix);
  return byUrl;
}

export function createDocsSearch(source: typeof docsSource) {
  const breadcrumbsByLocale = new Map<string | undefined, Map<string, string[]>>();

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

      let byUrl = breadcrumbsByLocale.get(page.locale);
      if (!byUrl) {
        byUrl = buildBreadcrumbsByUrl(source.getPageTree(page.locale));
        breadcrumbsByLocale.set(page.locale, byUrl);
      }
      const breadcrumbs = byUrl.get(page.url);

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
