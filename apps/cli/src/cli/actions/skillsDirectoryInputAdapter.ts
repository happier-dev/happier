import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { skillFileFromBytesV1 } from '@happier-dev/protocol/prompts/library/skills/skillZipV1';
import type { SkillFileInputV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';

/** File preparation only; validation, naming and mutation stay with the compiled Action. */
export async function readSkillDirectoryInputV1(directory: string): Promise<SkillFileInputV1[]> {
  const root = resolve(expandHomeDirPath(directory));
  async function walk(path: string, prefix: string): Promise<SkillFileInputV1[]> {
    const entries = (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        throw Object.assign(new Error(`Cannot import symbolic link: ${rel}`), { code: 'unsupported_entry' });
      }
    }
    const groups = await Promise.all(entries.map(async (entry): Promise<SkillFileInputV1[]> => {
      const absolute = join(path, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        return await walk(absolute, relative);
      }
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) {
        throw Object.assign(new Error(`Cannot import symbolic link: ${relative}`), { code: 'unsupported_entry' });
      }
      if (stat.isDirectory()) return await walk(absolute, relative);
      if (stat.isFile()) {
        return [skillFileFromBytesV1(relative, await readFile(absolute), stat.mode & 0o7777)];
      }
      return [];
    }));
    const files: SkillFileInputV1[] = [];
    for (const group of groups) {
      for (const file of group) files.push(file);
    }
    return files;
  }
  return await walk(root, '');
}
