// Every download URL and platform on this page. A copy of apps/website/src/data/downloads.ts and the detection in
// apps/website/src/components/usePlatform.ts + DownloadBadges.tsx: nothing here is invented, and the live site's owner wins on any drift.
const DESKTOP_ASSET_BASE = 'https://github.com/happier-dev/happier/releases/download/ui-desktop-stable';
export const DESKTOP_RELEASES_PAGE = 'https://github.com/happier-dev/happier/releases/tag/ui-desktop-stable';
export const LINUX_APPIMAGE_REQUIREMENTS_URL = 'https://docs.happier.dev/getting-started/get-the-apps#linux-appimage-prerequisites';
const asset = (f) => `${DESKTOP_ASSET_BASE}/${f}`;
export const DESKTOP_PLATFORMS = [
  { id: 'mac-arm64', label: 'macOS', sublabel: 'Apple Silicon', href: asset('happier-ui-desktop-darwin-aarch64.dmg') },
  { id: 'mac-x86_64', label: 'macOS', sublabel: 'Intel', href: asset('happier-ui-desktop-darwin-x86_64.dmg') },
  { id: 'win-x86_64', label: 'Windows', sublabel: 'x64 · .exe installer', href: asset('happier-ui-desktop-windows-x86_64.exe') },
  { id: 'linux-x86_64', label: 'Linux', sublabel: 'x64 · AppImage', href: asset('happier-ui-desktop-linux-x86_64.AppImage') },
  { id: 'linux-x86_64-deb', label: 'Linux', sublabel: 'x64 · DEB', href: asset('happier-ui-desktop-linux-x86_64.deb') },
  { id: 'linux-x86_64-rpm', label: 'Linux', sublabel: 'x64 · RPM', href: asset('happier-ui-desktop-linux-x86_64.rpm') },
];
export const APP_STORE_URL = 'https://apps.apple.com/app/happier-claude-codex-opencode/id6758554297';
export const ANDROID_PLAY_URL = 'https://play.google.com/store/apps/details?id=dev.happier.app';
export const ANDROID_APK_URL = 'https://github.com/happier-dev/happier/releases/download/ui-mobile-stable/happier-android.apk';
export const WEB_APP_URL = 'https://cloud.happier.dev/';
export const INSTALL_COMMAND_UNIX = 'curl -fsSL https://happier.dev/install | bash';
export const INSTALL_COMMAND_WINDOWS = 'iwr https://happier.dev/install.ps1 -useb | iex';
// stats.happier.dev/downloads.json, read 2026-11-28: totalDownloads 40456. Same document /download reads (components/publicStats.ts).
// That host only answers CORS for happier.dev, so anywhere else (lab, localhost) keeps this snapshot as the fallback.
export const DOWNLOAD_TOTAL = 40456;
const DOWNLOADS_URL = 'https://stats.happier.dev/downloads.json';
/** The live total, or DOWNLOAD_TOTAL when the stats host is unreachable or answers something unreadable. */
export async function fetchDownloadTotal() {
  try {
    const res = await fetch(DOWNLOADS_URL, { headers: { accept: 'application/json' } });
    if (!res.ok) return DOWNLOAD_TOTAL;
    const n = (await res.json())?.totalDownloads;
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : DOWNLOAD_TOTAL;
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
