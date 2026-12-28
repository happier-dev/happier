import { openZipEntriesV1, writeZipEntriesV1 } from '../../../archives/zipEntriesV1.js';
import { decodeBase64, encodeBase64 } from '../../../crypto/base64.js';
import { createPortablePathCollisionRegistry } from '../../../filesystem/portablePathSegment.js';
import type { SkillFileInputV1 } from './skillActionSchemasV1.js';

export function skillFileFromBytesV1(path: string, bytes: Uint8Array, unixMode?: number): SkillFileInputV1 {
  let contentKind: 'utf8' | 'binary' = 'binary';
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); contentKind = 'utf8'; } catch {}
  return { path, contentBase64: encodeBase64(bytes, 'base64'), contentKind, ...(unixMode === undefined ? {} : { unixMode }) };
}

export async function readSkillZipFilesV1(bytes: Uint8Array): Promise<SkillFileInputV1[]> {
  const archive = await openZipEntriesV1(bytes);
  try {
    const files: SkillFileInputV1[] = [];
    for (const entry of archive.entries) {
      if (!entry.directory) files.push(skillFileFromBytesV1(entry.path, await entry.read(), entry.unixMode));
    }
    return files;
  } finally { await archive.close(); }
}

/** One portable archive producer for both UI downloads and CLI exports. */
export async function exportSkillBundlesAsZipV1(items: readonly Readonly<{ name: string; sourceFolderName?: string; files: readonly SkillFileInputV1[] }>[]) {
  const folders = createPortablePathCollisionRegistry();
  // Reserve source folders before assigning fallbacks, so a fallback cannot displace a linked sibling.
  const preferredFolders = items.map(item => {
    const folderName = item.sourceFolderName ?? item.name;
    return folders.add(folderName, 'directory') ? undefined : folderName;
  });
  const bytes = await writeZipEntriesV1((function* () {
    for (const [index, item] of items.entries()) {
      let folderName = preferredFolders[index];
      if (folderName === undefined) {
        folderName = item.name;
        for (let suffix = 2; folders.add(folderName, 'directory'); suffix += 1) folderName = `${item.name}-${suffix}`;
      }
      for (const file of item.files) {
        yield { path: `${folderName}/${file.path}`, bytes: decodeBase64(file.contentBase64, 'base64'), unixMode: file.unixMode ?? undefined };
      }
    }
  })());
  return { fileName: items.length === 1 ? `${items[0]!.name}.zip` : 'skills.zip', bytes: encodeBase64(bytes, 'base64') };
}
