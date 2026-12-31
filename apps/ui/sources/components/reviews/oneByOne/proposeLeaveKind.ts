import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';

import { t } from '@/text';

const INLINE_CODE = /(?:\b(?:in|at|from|by)\s+)?(`+)(?!`)[^`\r\n]+\1(?!`)/g;
const FILE_REFERENCE = /(?:\b(?:in|at|from)\s+)?\b(?:[\w.-]+(?:[/\\][\w.-]+)+|[\w-]+(?:\.[\w-]+)*\.[a-z][a-z0-9]*)\b/gi;
const CODE_REFERENCE = /`|\b[\w$]+\([^)]*\)|=>/;

export function proposeLeaveKind(
    finding: Pick<ReviewFinding, 'title'>,
    personName?: string,
): string | null {
    const name = personName?.trim().toLowerCase();
    const title = firstMarkdownProse(finding.title.replace(INLINE_CODE, ' '))
        .replace(FILE_REFERENCE, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s/\\:,-]+|[\s/\\:,-]+$/g, '');

    if (!title || CODE_REFERENCE.test(title) || (name && title.toLowerCase().includes(name))) return null;
    return t('reviewOneByOne.leaveKindProposal', { title });
}
