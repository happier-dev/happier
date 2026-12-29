// Your own words, and what the relay gets of them. The field encrypts what is typed with the same steps as a Session with its own key: 32 random
// bytes for the key, a fresh 12-byte nonce for every message, AES-256-GCM, and the bundle version, nonce, ciphertext and tag in base64.
// It happens on this page and is sent nowhere. Beside it stands what stays in the open: the time, the size, the side it came from.
import { STILL, set, timeline } from '../scene.js';
import { WORDS } from './parts.js';

/** What the row says before a script runs: these words, encrypted once with a key nobody kept. */
const FIRST = 'APU0Y/Ji2r91qX9hyfOPJQw1frKQObrDp0vgbSUkO6H2lfHl7wk2LciPBt+O3P6xom4ca3swLZ5BmWhNh7+T9h8D/jfrhdg6+42pNdR2L7LrtJ1Dh0pefAInCLE2te2I/8c0DEC1XVpRv0Q0Z5NyeQ==';
const record = (text) => new TextEncoder().encode(JSON.stringify({ role: 'user', content: { type: 'text', text }, meta: {} }));
/** Bytes of the bundle: the record, a version byte, the nonce and the tag. */
export const weight = (text) => record(text).length + 29;

export const html = `<div class="se se-wir"><div class="se-wir__a"><label for="se-wir-in">Your phone</label><textarea id="se-wir-in" class="ph-no-capture" rows="3" maxlength="140" spellcheck="false" autocomplete="off">${WORDS}</textarea><p>Type over it.</p></div>
  <div class="se-wir__b"><b>The relay</b><p class="se-wir__c" aria-label="What the relay stores of the message"><span>{ t: "encrypted", c: "</span><em>${FIRST}</em><span>" }</span></p><dl><div><dt>role</dt><dd>user</dd></div><div><dt>seq</dt><dd class="se-wir__q">42</dd></div><div><dt>time</dt><dd class="se-wir__t">09:41:07</dd></div><div><dt>size</dt><dd class="se-wir__z">${weight(WORDS)} bytes</dd></div></dl></div>
  <div class="se-wir__d"><b>Your computer</b><p class="se-wir__o">${WORDS}</p><p>Opened with the Session’s key.</p></div></div>`;

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));

export function mount(host) {
  const el = host.querySelector('.se-wir'), q = (s) => el.querySelector(s), field = q('textarea'), cipher = q('em'), seq = q('.se-wir__q'), time = q('.se-wir__t'), size = q('.se-wir__z'), opened = q('.se-wir__o'), subtle = globalThis.crypto?.subtle;
  const secret = subtle?.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), 'AES-GCM', false, ['encrypt', 'decrypt']);
  let n = 41, turn = 0, from = '', to = cipher.textContent, k = 1;
  const seal = async () => {
    const text = field.value, mine = ++turn;
    if (!text.trim() || !subtle) return;
    const key = await secret, iv = crypto.getRandomValues(new Uint8Array(12)), sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, record(text))), plain = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed)));
    if (mine !== turn) return;
    from = to; to = base64(new Uint8Array([0, ...iv, ...sealed])); k = STILL ? 1 : 0; n += 1;
    set(seq, String(n)); set(time, new Date().toLocaleTimeString('en-GB')); set(size, `${sealed.length + 13} bytes`); set(opened, plain.content.text); if (STILL) set(cipher, to);
  };
  field.addEventListener('input', seal); seal();
  // A new message is a new nonce, so every letter of the row changes. It runs through once, from left to right.
  timeline({ el, still: 0, frame(_, dt) { if (k >= 1) { set(cipher, to); return; } k = Math.min(1, k + dt / 0.5); const at = Math.round(to.length * k); set(cipher, to.slice(0, at) + from.slice(at, to.length)); } });
}
