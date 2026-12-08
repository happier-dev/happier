import { isMap, parseDocument } from 'yaml';

/** Design documents may carry a Stitch YAML frontmatter followed by human-readable guidance. */
export function readDesignMdDocumentV1(markdown: string): Readonly<{
  markdown: string;
  frontmatter: ReadonlyMap<unknown, unknown> | null;
}> {
  const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/mu.exec(markdown);
  if (!frontmatter || frontmatter.index !== 0) return { markdown, frontmatter: null };
  try {
    const yaml = parseDocument(frontmatter[1]);
    if (!yaml.errors.length && isMap(yaml.contents)) {
      return { markdown: markdown.slice(frontmatter[0].length), frontmatter: yaml.toJS({ mapAsMap: true, maxAliasCount: 0 }) };
    }
  } catch {
    // Keep an unreadable frontmatter in the prose projection.
  }
  return { markdown, frontmatter: null };
}
