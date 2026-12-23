// Machine paths a Windows child process needs to start programs and shells.
// User and native-login homes are not here: the launch owns those.
const WINDOWS_SYSTEM_ENV_KEYS: ReadonlySet<string> = new Set([
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'WINDIR',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'COMMONPROGRAMFILES',
  'COMMONPROGRAMFILES(X86)',
  'COMMONPROGRAMW6432',
  'PROGRAMDATA',
  'ALLUSERSPROFILE',
  'PUBLIC',
  'COMPUTERNAME',
  'OS',
  'PROCESSOR_ARCHITECTURE',
]);

/** Windows environment names are case-insensitive; other platforms have no such keys. */
export function isWindowsSystemEnvKey(key: string, platform: string): boolean {
  return platform === 'win32' && WINDOWS_SYSTEM_ENV_KEYS.has(key.toUpperCase());
}
