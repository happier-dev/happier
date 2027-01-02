import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/**
 * Writes a generated file in one step. The generators run side by side and read each other's files: on 2 January 2027
 * one read half of a file that another was writing, and the round stopped.
 */
export function writeFileIfChanged(path, content) {
  try {
    if (readFileSync(path, 'utf8') === content) return false;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const staged = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(staged, content);
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
  return true;
}
