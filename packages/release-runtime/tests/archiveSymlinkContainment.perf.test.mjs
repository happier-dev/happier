import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ArchiveSymlinkTargetOutsideRootError,
  resolveArchiveSymlinkTargets,
} from '@happier-dev/release-runtime/archiveSymlinkContainment';

test('resolveArchiveSymlinkTargets resolves deep chains without Array.shift or ASCII String.normalize', () => {
  const map = new Map();
  // Build a 25-hop nested symlink chain plus 150 deep-path symlinks.
  for (let i = 0; i < 25; i += 1) {
    const link = `chain/d0/d1/d2/d3/hop-${i}`;
    const target = i === 24 ? '../../../../real/target/file.txt' : `hop-${i + 1}`;
    map.set(link, target);
  }
  for (let i = 0; i < 150; i += 1) {
    map.set(`pkg/a/b/c/d/e/f/g/h/link-${i}`, '../../../../../../../x/y/z/file.js');
  }

  let shiftCalls = 0;
  let normalizeCalls = 0;
  const origShift = Array.prototype.shift;
  const origNormalize = String.prototype.normalize;
  Array.prototype.shift = function (...args) {
    shiftCalls += 1;
    return origShift.apply(this, args);
  };
  String.prototype.normalize = function (...args) {
    normalizeCalls += 1;
    return origNormalize.apply(this, args);
  };

  let resolved;
  try {
    resolved = resolveArchiveSymlinkTargets(map);
  } finally {
    Array.prototype.shift = origShift;
    String.prototype.normalize = origNormalize;
  }

  assert.equal(resolved.get('chain/d0/d1/d2/d3/hop-0'), 'chain/real/target/file.txt');
  assert.equal(resolved.get('pkg/a/b/c/d/e/f/g/h/link-0'), 'pkg/a/x/y/z/file.js');
  assert.equal(shiftCalls, 0);
  assert.equal(normalizeCalls, 0);
});

test('resolveArchiveSymlinkTargets preserves Unicode NFC case-folding and escape containment', () => {
  const nfcMap = new Map([
    ['dir/Caf\u00e9', 'inside/ok.txt'],
    ['dir/alias', 'CAFE\u0301'],
  ]);
  const resolved = resolveArchiveSymlinkTargets(nfcMap);
  assert.equal(resolved.get('dir/alias'), 'dir/inside/ok.txt');

  assert.throws(
    () => resolveArchiveSymlinkTargets(new Map([
      ['a/b/hop', '../..'],
      ['a/b/escape', 'hop/../../outside'],
    ])),
    ArchiveSymlinkTargetOutsideRootError,
  );
});
