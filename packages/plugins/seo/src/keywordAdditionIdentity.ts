// Operation membership travels in the opaque term IDs already retained by the list.
export const KEYWORD_ADDITION_TERM_PREFIX = 'seo-ai:';

export function keywordAdditionTermPrefix(operationId: string): string {
    return `${KEYWORD_ADDITION_TERM_PREFIX}${operationId}:`;
}
