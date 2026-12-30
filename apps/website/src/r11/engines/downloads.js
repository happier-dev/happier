// What Home needs to offer a download: the files and the count, both owned by data/downloads.ts, and what this visitor's computer is.
// The detection follows components/usePlatform.ts and DownloadBadges.tsx.
import { readCount, statsUrl } from '../../components/publicStats';
import { DOWNLOAD_TOTAL } from '../../data/downloads';

export { ANDROID_APK_URL, ANDROID_PLAY_URL, APP_STORE_URL, DESKTOP_PLATFORMS, DESKTOP_RELEASES_PAGE, DOWNLOAD_TOTAL, LINUX_APPIMAGE_REQUIREMENTS_URL, WEB_APP_URL } from '../../data/downloads';

/** The live total, or DOWNLOAD_TOTAL when the stats host is unreachable or answers something unreadable. */
export async function fetchDownloadTotal() {
  try {
    const res = await fetch(statsUrl('downloads.json'), { headers: { accept: 'application/json' } });
    return (res.ok ? readCount(await res.json(), 'totalDownloads') : null) ?? DOWNLOAD_TOTAL;
  } catch { return DOWNLOAD_TOTAL; }
}

const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search); // Home's build-time render reads this module too
export function detectPlatform() {
  if (q.get('os')) return q.get('os'); // lab: ?os=mac|windows|linux|ios|ipados|android|unknown
  const ua = navigator.userAgent, lower = ua.toLowerCase(), platform = (navigator.platform || '').toLowerCase(), touch = navigator.maxTouchPoints || 0;
  if (/android/.test(lower)) return 'android';
  if (/iphone|ipod/.test(lower)) return 'ios';
  const claimsMac = /macintosh|mac os x/.test(lower) || platform.includes('mac');
  if (/ipad/.test(lower) || (claimsMac && touch > 1)) return 'ipados';
  if (claimsMac) return 'mac';
  if (/win/.test(lower) || platform.includes('win')) return 'windows';
  if (/linux|x11|cros/.test(lower)) return 'linux';
  return 'unknown';
}
export async function readArchitecture() {
  if (q.get('arch')) return q.get('arch');
  const reported = `${navigator.userAgent} ${navigator.platform || ''}`.toLowerCase();
  const direct = /aarch64|arm64/.test(reported) ? 'arm64' : /x86_64|wow64|win64|x64/.test(reported) ? 'x86_64' : 'unknown';
  const data = navigator.userAgentData;
  if (!data?.getHighEntropyValues) return direct;
  try { const v = await data.getHighEntropyValues(['architecture']); if (v?.architecture === 'arm') return 'arm64'; if (v?.architecture === 'x86') return 'x86_64'; } catch {}
  return direct;
}
