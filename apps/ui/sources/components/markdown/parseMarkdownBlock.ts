import { markdownUiLinkPolicy } from './enriched/enrichedMarkdownLinkHandling';
import { applyEnrichedMarkdownImagePolicy } from './enriched/enrichedMarkdownLinkHandling';
import {
    parseMarkdownBlock as parseMarkdownBlockCore,
    parseMarkdownBlockContent as parseMarkdownBlockContentCore,
    parseMarkdownCodeSources as parseMarkdownCodeSourcesCore,
    parseMarkdownTableSources as parseMarkdownTableSourcesCore,
} from './parseMarkdownBlockCore';
import { splitMarkdownIntoBlockSources } from './streaming/splitMarkdownIntoBlockSources';

export type {
    MarkdownCodeSource,
    MarkdownTableCellSource,
    MarkdownTableSource,
} from './parseMarkdownBlockCore';
export { readMarkdownOption } from './parseMarkdownBlockCore';

const markdownUiImagePolicy = {
    apply: applyEnrichedMarkdownImagePolicy,
    split: splitMarkdownIntoBlockSources,
};

/** The app facade retains its configured app-link and workspace-file policies. */
export function parseMarkdownTableSources(markdown: string) {
    return parseMarkdownTableSourcesCore(markdown, markdownUiLinkPolicy);
}

export function parseMarkdownBlock(markdown: string, options: Readonly<{ imagesEnabled?: boolean; optionsEnabled?: boolean }> = {}) {
    return parseMarkdownBlockCore(markdown, options, markdownUiLinkPolicy, markdownUiImagePolicy);
}

export function parseMarkdownCodeSources(markdown: string) {
    return parseMarkdownCodeSourcesCore(markdown, markdownUiLinkPolicy);
}

export function parseMarkdownBlockContent(
    markdown: string,
    options: Readonly<{ includeCodeSources?: boolean; includeTableSources?: boolean; imagesEnabled?: boolean; optionsEnabled?: boolean }> = {},
) {
    return parseMarkdownBlockContentCore(markdown, options, markdownUiLinkPolicy, markdownUiImagePolicy);
}
