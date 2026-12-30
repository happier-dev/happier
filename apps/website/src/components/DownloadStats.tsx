import { RollingNumber } from './RollingNumber';
import { formatStatCount, readCount, statsUrl, usePublicStat } from './publicStats';
import { rich } from '../i18n/rich';
import { DOWNLOAD_TOTAL } from '../data/downloads';
import { useSiteData } from '../i18n/siteData';

type DownloadStatsPayload = {
    totalDownloads: number;
};

export function parseDownloadStats(value: unknown): DownloadStatsPayload | null {
    const totalDownloads = readCount(value, 'totalDownloads');
    if (totalDownloads === null) return null;
    return { totalDownloads };
}

type DownloadStatsProps = {
    className?: string;
    fallbackTotal?: number;
    url?: string;
};

export function DownloadStats({
    className = '',
    fallbackTotal = DOWNLOAD_TOTAL,
    url = import.meta.env.VITE_DOWNLOAD_STATS_URL ?? statsUrl('downloads.json'),
}: DownloadStatsProps) {
    const { pageProse: { PAGE_PROSE } } = useSiteData();

    const { totalDownloads } = usePublicStat(url, parseDownloadStats, {
        totalDownloads: fallbackTotal,
    });

    return (
        <span
            className={`inline-flex items-center whitespace-nowrap text-[13px] font-medium leading-none md:text-[14px] ${className}`}
            style={{ color: 'var(--muted)' }}
            title={`${formatStatCount(totalDownloads)} downloads`}
        >
            <RollingNumber value={formatStatCount(totalDownloads)} />
            <span className="ml-1">{rich(PAGE_PROSE.downloadStats.p0)}</span>
        </span>
    );
}
