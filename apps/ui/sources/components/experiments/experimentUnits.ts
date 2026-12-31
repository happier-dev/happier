import { t } from '@/text';
import { formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

/** The units of time as people and agents write them. Every other unit is a word of the person's own. */
const TIME_UNITS: Readonly<Record<string, 'millisecond' | 'second' | 'minute'>> = {
    ms: 'millisecond', millisecond: 'millisecond', milliseconds: 'millisecond',
    s: 'second', sec: 'second', secs: 'second', second: 'second', seconds: 'second',
    min: 'minute', mins: 'minute', minute: 'minute', minutes: 'minute',
};
const SYMBOLS = { millisecond: 'ms', second: 's', minute: 'min' } as const;

function formatNumber(value: number, unit?: 'millisecond' | 'second' | 'minute'): string {
    return formatWithCachedNumberFormatter(value, getAppFormattingLocale(), {
        maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2,
        ...(unit === undefined ? {} : { style: 'unit' as const, unit, unitDisplay: 'long' as const }),
    });
}

type ExperimentNumberFormat = Readonly<{ /** What is measured is a time. */ isTime?: boolean; formatBare: (value: number) => string; format: (value: number) => string; formatSpelled: (value: number) => string }>;

/** A share of visitors, which the site counts from 0 to 1: "3 of 100". */
export function createExperimentShareFormat(): ExperimentNumberFormat {
    const formatBare = (value: number) => formatNumber(value * 100);
    const format = (value: number) => t('visitorVersions.ofHundred', { count: formatBare(value) });
    return { formatBare, format, formatSpelled: format };
}

/** A number of an experiment: alone, with its unit short beside a figure, and spelled out inside a sentence. */
export function createExperimentNumberFormat(unit: string | undefined): ExperimentNumberFormat {
    const formatBare = (value: number) => formatNumber(value);
    const word = unit?.trim() ?? '';
    const time = TIME_UNITS[word.toLowerCase()];
    if (time !== undefined) return { isTime: true, formatBare, format: (value) => `${formatBare(value)} ${SYMBOLS[time]}`, formatSpelled: (value) => formatNumber(value, time) };
    const format = (value: number) => word === '' ? formatBare(value) : word === '%' ? `${formatBare(value)}%` : `${formatBare(value)} ${word}`;
    return { formatBare, format, formatSpelled: format };
}
