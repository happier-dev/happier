import { renderPortableMarkdownHtml } from '../../markdown/portableMarkdownHtml';

/** A Community listing's Markdown under the Store page's own section headings. */
export function renderCommunityListingMarkdown(markdown: unknown) {
    return renderPortableMarkdownHtml(markdown, { headingTag: level => level <= 2 ? 'h3' : 'h4' });
}
