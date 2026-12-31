import { readMarkdownFrontmatter } from '../../markdown/readMarkdownFrontmatter.js';

/** Design documents may carry YAML frontmatter followed by human-readable guidance. */
export function readDesignMdDocumentV1(markdown: string): Readonly<{
  markdown: string;
  frontmatter: ReadonlyMap<unknown, unknown> | null;
}> {
  const { body, document } = readMarkdownFrontmatter(markdown);
  if (document) {
    try {
      return { markdown: body, frontmatter: document.toJS({ mapAsMap: true, maxAliasCount: 0 }) };
    } catch {
      // Keep an unreadable frontmatter in the prose projection.
    }
  }
  return { markdown, frontmatter: null };
}
