import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/** A line that a program keeps in a note everybody writes to: `mark` names it. It is replaced where it stands, and gone
 *  without a `text`. Everything else in the note stays as it is. */
export function writeOwnLine(file, mark, text) {
  if (!existsSync(file)) return;
  const note = readFileSync(file, 'utf8').split('\n');
  const at = note.findIndex(line => line.includes(mark));
  const own = `${mark} ${text?.replaceAll('\r', '').replace(/\s*\n\s*/gu, ' | ')}`;
  if (text ? at >= 0 && note[at].endsWith(own) : at < 0) return;
  note.splice(at < 0 ? 1 : at, at < 0 ? 0 : 1, ...text ? [`- ${new Date().toISOString().slice(11, 16)}Z ${own}`] : []);
  writeFileSync(`${file}.${process.pid}`, note.join('\n'));
  renameSync(`${file}.${process.pid}`, file);
}
