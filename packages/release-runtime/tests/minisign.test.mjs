import test from 'node:test';
import assert from 'node:assert/strict';

import { verifyMinisign } from '../dist/minisign.js';
import {
  CHECKSUMS_TEXT,
  LEGACY_PUBLIC_KEY_FILE,
  LEGACY_SIGNATURE_FILE,
  PUBLIC_KEY_FILE,
  SIGNATURE_FILE,
  UNRELATED_PUBLIC_KEY_FILE,
  replaceSignatureLine,
} from './fixtures/minisignVectors.mjs';

const verify = (overrides = {}) => verifyMinisign({
  message: CHECKSUMS_TEXT, pubkeyFile: PUBLIC_KEY_FILE, sigFile: SIGNATURE_FILE, ...overrides,
});

/** The same file with some bytes of its key or signature line changed. */
function editLine(file, edit) {
  const bytes = Buffer.from(file.split('\n')[1], 'base64');
  edit(bytes);
  return replaceSignatureLine(file, 1, bytes.toString('base64'));
}

test('a signature made by the minisign 2.0.1 program verifies, for text and for bytes', () => {
  assert.equal(verify(), true);
  assert.equal(verify({ message: new TextEncoder().encode(CHECKSUMS_TEXT) }), true);
});

test('another file is refused', () => {
  assert.equal(verify({ message: CHECKSUMS_TEXT.replace('a172b3b5', 'a172b3b6') }), false);
  assert.equal(verify({ message: '' }), false);
});

test('another trusted comment is refused', () => {
  assert.equal(verify({ sigFile: replaceSignatureLine(SIGNATURE_FILE, 2, 'trusted comment: another comment') }), false);
  assert.equal(verify({ sigFile: replaceSignatureLine(SIGNATURE_FILE, 2, SIGNATURE_FILE.split('\n')[2].slice('trusted comment: '.length)) }), false);
});

test('another key is refused, also under the same key id', () => {
  assert.equal(verify({ pubkeyFile: UNRELATED_PUBLIC_KEY_FILE }), false);
  const keyId = Buffer.from(PUBLIC_KEY_FILE.split('\n')[1], 'base64').subarray(2, 10);
  assert.equal(verify({ pubkeyFile: editLine(UNRELATED_PUBLIC_KEY_FILE, (bytes) => keyId.copy(bytes, 2)) }), false);
  assert.equal(verify({ pubkeyFile: editLine(PUBLIC_KEY_FILE, (bytes) => { bytes[2] ^= 0xff; }) }), false);
});

test('a changed signature is refused', () => {
  assert.equal(verify({ sigFile: editLine(SIGNATURE_FILE, (bytes) => { bytes[4000] ^= 1; }) }), false);
});

test('the .minisig file that 0.2 reads is refused with its own key and with the current one', () => {
  assert.equal(verify({ sigFile: LEGACY_SIGNATURE_FILE }), false);
  assert.equal(verify({ sigFile: LEGACY_SIGNATURE_FILE, pubkeyFile: LEGACY_PUBLIC_KEY_FILE }), false);
  // Relabelling the old key does not make it a minisign 2 key.
  assert.equal(verify({
    sigFile: LEGACY_SIGNATURE_FILE,
    pubkeyFile: editLine(LEGACY_PUBLIC_KEY_FILE, (bytes) => { bytes.write('SL'); }),
  }), false);
});

test('missing, truncated and malformed files are refused without throwing', () => {
  assert.equal(verify({ sigFile: '' }), false);
  assert.equal(verify({ sigFile: 'bad\nsig\nfile\n' }), false);
  assert.equal(verify({ sigFile: SIGNATURE_FILE.split('\n').slice(0, 2).join('\n') }), false);
  assert.equal(verify({ sigFile: replaceSignatureLine(SIGNATURE_FILE, 1, 'AAAA') }), false);
  assert.equal(verify({ pubkeyFile: '' }), false);
});
