/** @moduleRealm daemon */
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** Execute Linux guest filesystem commands through the host's real OS boundary. */
export function createLinuxGuestEnvironment(directory: string): Readonly<{ HOME: string; PATH: string }> {
    const guestBin = join(directory, 'bin');
    mkdirSync(guestBin, { recursive: true });
    if (process.platform === 'darwin') {
        // GNU chmod accepts an option terminator after the mode; BSD chmod
        // treats it as a filename. Preserve the real permission change.
        writeFileSync(join(guestBin, 'chmod'), '#!/bin/sh\nmode=$1; shift\nif [ "$1" = -- ]; then shift; fi\nexec /bin/chmod "$mode" "$@"\n', { mode: 0o755 });
    }
    return { HOME: directory,
        PATH: [guestBin, process.env.PATH, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(delimiter) };
}
