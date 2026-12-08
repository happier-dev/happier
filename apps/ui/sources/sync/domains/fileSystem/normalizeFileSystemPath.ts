import { normalizeLiteralFileSystemPath } from '@happier-dev/protocol';

import { readNonBlankPath } from '@/utils/path/pathUtils';

export function normalizeFileSystemPath(
    value: unknown,
    options?: Readonly<{ preserveLiteralCharacters: boolean }>,
): string | null {
    const path = readNonBlankPath(value);
    if (!path) {
        return null;
    }

    const normalizedSeparators = options?.preserveLiteralCharacters
        ? normalizeLiteralFileSystemPath(path)
        : path.trim().replace(/\\/g, '/');
    const normalizedDevicePath = normalizedSeparators.startsWith('//?/UNC/')
        ? `//${normalizedSeparators.slice('//?/UNC/'.length)}`
        : normalizedSeparators.startsWith('//?/')
            ? normalizedSeparators.slice('//?/'.length)
            : normalizedSeparators;
    const normalizedWindowsPath = /^[A-Za-z]:\//.test(normalizedDevicePath) || normalizedDevicePath.startsWith('//')
        ? normalizedDevicePath.toLowerCase()
        : normalizedDevicePath.replace(/^([A-Z]):/, (_match, driveLetter: string) => `${driveLetter.toLowerCase()}:`);
    const trimmedTrailingSeparators = normalizedWindowsPath.replace(/\/+$/, '');
    return trimmedTrailingSeparators.length > 0 ? trimmedTrailingSeparators : normalizedWindowsPath;
}
