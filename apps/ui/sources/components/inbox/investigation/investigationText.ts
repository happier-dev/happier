import { t } from '@/text';

import { readFinding, readInvestigationSources, readInvestigationWords } from './investigation';

const FINDING_LINE = /^investigation-finding\r?$/mu;

/** Whether an Agent's message carries a finding, also while its lines still arrive. */
export function carriesFinding(text: string): boolean {
    return FINDING_LINE.test(text);
}

/** The words above a finding, without the code fence an Agent may have opened for it. */
export function readWordsAboveFinding(text: string): string {
    return readInvestigationWords(text).replace(/\n?`{3,}\w*$/u, '').trim();
}

/**
 * A start or a finding as a person reads it, wherever a message is only text: a title, a preview, a copy, a search.
 * `null` for every other message.
 */
export function readInvestigationText(text: string): string | null {
    const sources = readInvestigationSources(text);
    if (sources) return t('investigation.question', { count: sources.length });
    if (!carriesFinding(text)) return null;
    const finding = readFinding(text, Number.MAX_SAFE_INTEGER);
    const words = readWordsAboveFinding(text);
    if (!finding) return words;
    return [words || (finding.cause ?? t('investigation.nothingInCommon', { count: 2 })), ...finding.proposals.values()].filter(Boolean).join('\n\n');
}
