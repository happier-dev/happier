import { execFileSync } from 'node:child_process';

export function writeZipFixture(archivePath, cwd, entries) {
  // Python is already used by the release contracts to build IPA fixtures.
  // Keep the relative entry names and real compression without needing Info-ZIP's writer.
  execFileSync('python3', ['-c', `
import sys
from zipfile import ZipFile, ZIP_DEFLATED

with ZipFile(sys.argv[1], 'w', compression=ZIP_DEFLATED) as archive:
    for entry in sys.argv[2:]:
        archive.write(entry)
`, archivePath, ...entries], { cwd });
}
