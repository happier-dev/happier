export function textHunks(diff) {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n(.*?)(?=^@@ |$(?![\s\S]))/gms)]
    .map(([, oldLine, oldCount, newLine, newCount, body]) => ({
      oldLine: Number(oldLine), oldCount: Number(oldCount ?? 1),
      newLine: Number(newLine), newCount: Number(newCount ?? 1), body,
      added: body.split('\n').filter((line) => line.startsWith('+')).map((line) => line.slice(1)),
      removed: body.split('\n').filter((line) => line.startsWith('-')).map((line) => line.slice(1)),
    }));
}

export const nonTextChange = /^(?:new file|deleted file|old|new) mode |^Binary files .* differ$/m;

function oldStart(hunk) {
  return hunk.oldLine - Number(hunk.oldCount > 0);
}

// Translate a landed hunk only through disjoint working-tree edits. Then check
// the actual merge delta against those exact old coordinates and bytes.
export function checkoutHunksMatch(landed, dirty, update) {
  const expected = [];
  for (const hunk of landed) {
    const start = oldStart(hunk);
    const end = start + hunk.oldCount;
    let offset = 0;
    let present = false;
    for (const edit of dirty) {
      const editStart = oldStart(edit);
      if (editStart === start && edit.oldCount === hunk.oldCount) {
        if (edit.body !== hunk.body) return false;
        present = true;
        break;
      }
      if (editStart + edit.oldCount <= start) {
        offset += edit.newCount - edit.oldCount;
      } else if (editStart >= end && editStart !== start) {
        break;
      } else {
        return false;
      }
    }
    if (!present) expected.push({ oldLine: hunk.oldLine + offset, body: hunk.body });
  }
  return update.length === expected.length && update.every((hunk, i) =>
    hunk.oldLine === expected[i].oldLine && hunk.body === expected[i].body);
}

// A clean three-way merge can still insert a draft twice. Compare only whole
// new blocks in disjoint insertions, not replacements or punctuation alone.
export function duplicatesNewInsertion(dirty, update, readParent) {
  const insertions = dirty.filter(edit => !edit.oldCount).map(edit => '\n' + edit.body);
  if (!insertions.length) return false;
  let parent;
  for (const hunk of update) {
    if (hunk.oldCount || !insertions.some(body => body.includes('\n' + hunk.body))) continue;
    const block = hunk.added.join('\n');
    if (!/[\p{L}\p{N}]/u.test(Buffer.from(block, 'latin1').toString('utf8'))) continue;
    parent ??= '\n' + readParent() + '\n';
    if (!parent.includes('\n' + block + '\n')) return true;
  }
  return false;
}
