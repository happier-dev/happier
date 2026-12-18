import { renderPortableMarkdownHtml } from '../markdown/portableMarkdownHtml';
import { artifactDocumentMarkdown, resolveArtifactCodeLanguage } from './artifactCodeLanguage';

/**
 * Shared text as a public link shows it: a document reads the way its Artifact page reads it (code as code, prose as
 * Markdown), and a message as Markdown. The result is escaped HTML.
 */
export function renderPublicTextHtml(text: string, document?: Readonly<{ title: string; mime: unknown }>): string {
    return renderPortableMarkdownHtml(document ? artifactDocumentMarkdown(text, resolveArtifactCodeLanguage(document)) : text,
        { headingTag: level => (['h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const)[level - 1]! });
}
