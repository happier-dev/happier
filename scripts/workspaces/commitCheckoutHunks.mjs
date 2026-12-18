export function textHunks(diff) {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n(.*?)(?=^@@ |$(?![\s\S]))/gms)]
    .map(([, oldLine, oldCount, newLine, newCount, body]) => ({
      oldLine: Number(oldLine), oldCount: Number(oldCount ?? 1),
      newLine: Number(newLine), newCount: Number(newCount ?? 1), body,
      added: body.split('\n').filter((line) => line.startsWith('+')).map((line) => line.slice(1)),
      removed: body.split('\n').filter((line) => line.startsWith('-')).map((line) => line.slice(1)),
    }));
}

// Both diffs share HEAD as their reference: the right side of the landed diff
// is the left side of the checkout diff. Compare only those lines and modes.
export function missingHunk(landed, checkout) {
  if (!landed || !checkout) return null;
  const mode = /^(?:new file|deleted file|old|new) mode |^Binary files .* differ$/m;
  if (mode.test(landed) && (mode.test(checkout) || /^Binary files .* differ$/m.test(landed))) {
    return 'file content or mode differs from the landed change';
  }
  const checkoutHunks = textHunks(checkout);
  for (const hunk of textHunks(landed)) {
    const missing = missingTextHunk(hunk, checkoutHunks);
    if (missing) return missing;
  }
  return null;
}

export function missingTextHunk(hunk, checkoutHunks) {
  for (const edit of checkoutHunks) {
    const line = Math.max(hunk.newLine, edit.oldLine);
    if (hunk.newCount && edit.oldCount && line < Math.min(hunk.newLine + hunk.newCount, edit.oldLine + edit.oldCount)) {
      return `${line}: missing landed hunk`;
    }
    if (!hunk.newCount && coversDeletion(edit, hunk) && edit.added.some(line => hunk.removed.includes(line))) {
      return `${hunk.newLine}: restored text removed by the landed hunk`;
    }
  }
  return null;
}

export const nonTextChange = /^(?:new file|deleted file|old|new) mode |^Binary files .* differ$/m;

function oldStart(hunk) {
  return hunk.oldLine - Number(hunk.oldCount > 0);
}

export function coversDeletion(edit, deletion) {
  const start = oldStart(edit);
  return start <= deletion.newLine && deletion.newLine <= start + edit.oldCount;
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
