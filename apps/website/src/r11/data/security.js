// Security and encryption. Live scenes (../scenes/security) tell it: a stork without hands, your own words beside their row, a server at a crystal
// ball, an ice lolly among gulls, a buried bone, a newspaper on the tram, a coconut, a pharmacy counter and a kitchen with a window.
// The exact part follows them: what the relay holds and does not hold, keys, pairing, storage, notifications, source, questions.
//
// What the page may say: the texts of the exact part come from ../../data/security.ts, whose head names the source of every claim. Read it before
// you change a word. No certification, no audit and no hint of one. The words under "Post-quantum protections" stay as they are, no stronger and
// no weaker. What a server can still read is as visible as what it can't. Plaintext is a mode a Home can offer, and the page says so.
import { GITHUB_REPO_URL, LICENSE_URL } from '../../data/downloads';
import { SECURITY_DIAGRAM_CAPTION, SECURITY_DOCS_URL, SECURITY_HOPS, SECURITY_INVISIBLE, SECURITY_KEYS, SECURITY_NOTIFICATIONS, SECURITY_PAIRING, SECURITY_SELF_HOST, SECURITY_SOURCE, SECURITY_STORAGE, SECURITY_VISIBLE } from '../../data/security';
import { PAGE_PROSE } from '../../data/pageProse';
import { facts } from '../scenes/markup.js';
import * as bone from '../scenes/security/bone.js';
import * as coconut from '../scenes/security/coconut.js';
import * as counter from '../scenes/security/counter.js';
import * as lolly from '../scenes/security/lolly.js';
import * as noses from '../scenes/security/noses.js';
import * as paper from '../scenes/security/paper.js';
import * as seer from '../scenes/security/seer.js';
import * as storks from '../scenes/security/storks.js';
import * as wire from '../scenes/security/wire.js';

const say = PAGE_PROSE.securityPage;
const away = (href, text, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${href}" target="_blank" rel="noreferrer">${text}</a>`;
const more = (links) => `<nav class="ed-more" aria-label="More about this">${links.map(([href, text]) => (href.startsWith('http') ? away(href, text) : `<a href="${href}">${text}</a>`)).join('')}</nav>`;
/** A link inside a text of data/pageProse.ts, which marks it as <1>…</1>. */
const linked = (text, open) => text.replace('<1>', open).replace('</1>', '</a>');
const entry = ({ title, body }) => `<b class="se-dt">${title}</b><span class="se-dd">${body}</span>`;

/** What docs security/index.mdx adds to the list for encrypted Accounts: names and paths some features store readable. */
const NAMES = {
  title: 'Names and paths that some features need',
  body: 'Device names and Team names. The email addresses, organisation identifiers and display names of connected AI accounts, and the names of account groups. The source and destination folders of Workspace Sync, and the names of shared folders. The machine identifier and project folder of a Review comment. Traffic from a private preview of a local service, while it passes through your Home.',
};

const PLUS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
/** One topic of the exact part: its first paragraph leads, the rest is one press away. */
const topic = ({ icon, name, title, texts: [lead, ...rest], extra = '', after = '' }) => `<li class="ed-bn__item" data-section="${name}"><div class="ed-bn__head"><canvas data-dot-icon="${icon}" data-size="22" aria-hidden="true"></canvas><h3>${title}</h3></div><p>${lead}</p>${rest.length || extra ? `<details class="ed-qa"><summary><span>More detail</span>${PLUS}</summary><div class="ed-qa__a">${rest.map((p) => `<p>${p}</p>`).join('')}${extra && `<p>${extra}</p>`}</div></details>` : ''}${after}</li>`;

export default {
  look: 'scenes',
  styles: ['scenes'],
  docs: SECURITY_DOCS_URL,
  /** This page is not in the features catalogue, so it brings its own name, icon and sky. */
  feature: { label: 'Security', icon: 'key', sky: 'calm', palette: 'indigo' },

  hero: {
    layout: 'center',
    title: 'End-to-end encrypted.<br>We can’t open&nbsp;it.',
    lede: say.p5,
    scene: `${storks.html}${more([['#relay-ledger', 'What the relay sees'], ['/features/self-hosting', 'Run your own relay: Self-hosting →'], ['/enterprise', 'For organisations &amp; teams: Enterprise →']])}`,
    mount: storks.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'path',
      title: 'Type something.<br>This is what we&nbsp;get.',
      lede: 'How a message is encrypted between your phone and your computer. It happens here in your browser, and what you type is sent nowhere.',
      html: `${wire.html}${facts(SECURITY_HOPS.map((hop) => [`${hop.label} · ${hop.verb}`, hop.body]))}<p class="se-cap">${SECURITY_DIAGRAM_CAPTION}</p>`,
      mount: wire.mount,
    },
    {
      type: 'custom',
      id: 'what-we-see',
      title: 'We know when you wrote.<br>Not what you&nbsp;wrote.',
      lede: 'On an encrypted Account the relay still sees times, sizes and ids. Ask it anything.',
      html: `${seer.html}${facts([
        ['What stays in the open', 'Account, device and session ids, timestamps, sizes, which side wrote, counters for unread and pending, and token counts and costs. <a href="#relay-ledger">Read the whole list</a>'],
        ['Encrypted is the default', 'A fresh standalone relay requires end-to-end encrypted storage and refuses plaintext writes.'],
        ['Plaintext is a choice', 'A Home can offer plaintext mode. Then its server can read the transcript, and that is the point of the setting. <a href="#architecture">How the storage policy works</a>'],
      ])}`,
      mount: seer.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'pairing',
      title: 'A pairing code doesn’t&nbsp;last.<br>Keep it close&nbsp;anyway.',
      lede: 'You add a phone by showing it a code. There is a short moment in which somebody could look over your shoulder.',
      html: `${lolly.html}${facts([
        ['One device, one Home', 'The code is bound to the exact Home, the joining device’s temporary key and its expiry. The first valid request uses it up.'],
        ['Seen by the wrong person?', 'Let it run out and show a new one. An expired code opens nothing.'],
        ['The code isn’t the key', 'It doesn’t carry the final sign-in. That comes sealed for the joining device, and so do your keys.'],
        ['Want to say yes yourself?', 'For new devices that come through a sign-in service, a Home can ask a device you already use to approve.'],
      ])}`,
      mount: lolly.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'your-key',
      title: 'We can’t recover your&nbsp;key.<br>So keep a second way&nbsp;in.',
      lede: 'Your secret key is made on your device, and we never had it. That is why nobody can get it from us.',
      html: `${bone.html}${facts([
        ['Do it now, it takes a minute', 'Save the secret key somewhere that isn’t this device, set a password, or sign in on a second device.'],
        ['A new browser shows nothing old', 'Signing in proves who you are. Reading older encrypted sessions needs the key, and your Home doesn’t have it to send.'],
        ['Backups off site', 'Eligible Homes can add <a href="/plans#addons">Backup Vault</a> with recovery material that you hold.'],
      ])}`,
      mount: bone.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'sharing',
      title: 'Share one session.<br>Not the whole&nbsp;house.',
      lede: 'Somebody you invite to an encrypted session gets a protected copy of that session’s key. The others stay shut.',
      html: `${paper.html}${facts([
        ['One key, one session', 'A session key doesn’t open your other sessions, and it isn’t your account’s secret key.'],
        ['When you remove somebody', 'Their next request is refused. What they already received can’t be erased, and a key they kept still fits what was encrypted with it.'],
        ['The computer reads along', 'The computer that runs your agent can read what you send it. On somebody else’s computer its owner can see it, too, and on a cloud computer from your Home, so can the people who run that Home.'],
        ['More about sharing', '<a href="/features/teams">Teams and sharing</a>, and <a href="/features/secrets#boundaries">what stopping does for a secret</a>.'],
      ])}`,
      mount: paper.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'post-quantum',
      title: 'Post-quantum protections',
      lede: 'Happier protects Session keys with post-quantum-ready encryption. In the own-Account format, your devices protect the keys to your Sessions with symmetric keys derived from your Account’s secret key. A hybrid wrap for a verified, eligible recipient combines X25519 and ML-KEM-768.',
      html: `${coconut.html}${facts([
        ['Two protections in a hybrid wrap', 'X-Wing combines a classical key exchange with a post-quantum one when the recipient is verified and eligible.'],
        ['Signed on your devices', 'Enrolled Accounts can use ML-DSA-65 for Account proofs. Other sign-in methods and network connections use their own protections.'],
        ['Existing Session keys', 'See the <a href="#architecture">storage policy</a> for what ordinary upgrades mean for existing Session keys and earlier key wraps.'],
        ['Under the hood.', `<span class="se-nb">AES-256-GCM</span> for content encrypted with a separate Session key. ${away(`${GITHUB_REPO_URL}/tree/main/packages/protocol/src/crypto`, 'Read the code →')}`],
        ['Who can read the content.', 'The computer that runs your agent can read what you send it for that work. Hosted services you turn on can process the data they receive, including Happier Voice and Always-On inbound payloads.'],
      ])}`,
      mount: coconut.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'notifications',
      title: 'Your phone buzzes.<br>Nobody learns&nbsp;why.',
      lede: 'A lock screen has readers, and so does the way to it. By default a notification says that something needs you.',
      html: `${counter.html}${facts([
        ['Who carries them', 'Mobile alerts go through Expo to Apple or Google. They can read the routing details, and any text that isn’t encrypted.'],
        ['One switch for generic text', 'Turn on “Only send encrypted notification content”, and text that can’t be encrypted is replaced by generic text.'],
        ['Previews are yours to choose', 'Request previews start switched off. When you turn them on, a command or a question can show on the lock screen.'],
      ])}`,
      mount: counter.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'read-the-code',
      title: 'Don’t take our word&nbsp;for&nbsp;it.<br>Read the&nbsp;code.',
      lede: 'The source is public, and you can read it before you run anything. Four places to start.',
      html: noses.html,
      mount: noses.mount,
      bleed: true,
    },

    /* From here on: the exact part. */
    {
      type: 'contrast',
      id: 'relay-ledger',
      title: say.p13,
      lede: say.p2,
      left: { label: say.p14, items: [...SECURITY_VISIBLE, NAMES].map(entry) },
      right: { label: say.p15, accent: true, items: SECURITY_INVISIBLE.map(entry) },
    },
    {
      type: 'custom',
      id: 'architecture',
      title: 'Keys, pairing, storage policy, and verifiable&nbsp;source.',
      lede: 'The public repository contains the source for the storage and pairing mechanisms below.',
      html: `<ul class="ed-bn se-arch" style="--bn-cols:3" data-quiet>${[
        { icon: 'key', name: 'security-keys', title: say.p6, texts: SECURITY_KEYS },
        { icon: 'devices', name: 'security-pairing', title: say.p7, texts: SECURITY_PAIRING, extra: '<a href="/features/self-hosting#linked-homes">On a new device, find your linked Homes →</a>' },
        { icon: 'database', name: 'security-storage', title: say.p8, texts: SECURITY_STORAGE, extra: linked(say.p0, '<a href="/enterprise">') },
        { icon: 'bell', name: 'security-notifications', title: say.p9, texts: SECURITY_NOTIFICATIONS },
        { icon: 'cloud', name: 'security-selfhost', title: say.p10, texts: SECURITY_SELF_HOST, after: '<p>Explore the <a href="/features/self-hosting">self-hosting and Personal Home architecture</a>, or inspect <a href="/features/secrets">credentials and secrets handling</a> for connected accounts.</p>' },
        { icon: 'file', name: 'security-source', title: say.p11, texts: SECURITY_SOURCE, extra: linked(say.p1, `<a href="${SECURITY_DOCS_URL}" target="_blank" rel="noreferrer">`), after: `<div class="ed-acts">${away(GITHUB_REPO_URL, 'Inspect source on GitHub →', 'btn btn--ghost')}${away(LICENSE_URL, 'Licensing →', 'ed-quiet')}</div>` },
      ].map(topic).join('')}</ul>`,
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Security questions, answered plainly',
      items: [
        ['What cryptographic primitives does Happier use?', 'Encrypted Accounts derive keys from a device-generated root secret through an HMAC-SHA-512 key tree. Sessions with a separate Session key use AES-256-GCM with a 32-byte random key and a fresh nonce per message. Happier 0.3 introduces symmetric own-Account key wrapping, X-Wing for verified, eligible recipients, and ML-DSA-65 for proofs from enrolled Accounts.'],
        ['Can Happier recover my sessions if I lose all signed-in devices and my secret key?', 'Happier can’t, but a password you set for your Account still opens them. If that is gone too, encrypted sessions cannot be recovered by us or by anyone else. A relay or Home that could hand them back would be one that could read them. Re-pairing an existing Machine preserves its identity separately from device sign-out, and eligible Homes can add <a href="/plans#addons">Backup Vault</a> with customer-held recovery material.'],
        ['Why can a brand-new browser sign in and still not read older encrypted sessions?', 'Signing in proves your identity to the Home, but the Home does not hold your decryption key. Reading previous encrypted sessions requires restoring the device from a device that already holds the key, from the secret key you saved, or with a password you set.'],
        ['Do you have a SOC 2 certification or third-party security audit?', `No. There is no certification or third-party audit to report on this page, and we do not imply one. Instead, the implementation is public and inspectable directly in ${away(GITHUB_REPO_URL, 'happier-dev/happier')}: <code>packages/protocol/src/crypto</code>, <code>apps/cli/src/api/encryption.ts</code>, the server <code>GET /v1/features</code> endpoint, and the database schema.`],
        ['How are connected provider credentials and secrets protected?', 'Connected provider credentials are sealed on your device under a key derived specifically for that purpose from your account secret before upload. The relay stores only the sealed envelope and returns it to your own devices. See <a href="/features/secrets">Credentials and secrets</a> for how runtime injection and approvals work.'],
        ['Can we self-host the relay or configure storage policy for an organisation?', 'Yes. You can keep the relay’s Session identifiers, timestamps and traffic records on your own hardware. External services you use can still receive the data sent to them. See <a href="/features/self-hosting">Self-hosting</a> for deployment and <a href="/enterprise">Enterprise</a> for retention and storage policy controls. Who gets in, and from which devices, is part of <a href="/features/managed-sign-in">Company sign-in</a>.'],
      ],
    },
    {
      type: 'custom',
      id: 'next-steps',
      label: 'Next steps',
      html: more([['/features/self-hosting', 'Self-hosting →'], ['/features/managed-sign-in', 'Company sign-in →'], ['/features/secrets', 'Credentials &amp; secrets →'], ['/enterprise', 'Enterprise controls →'], [GITHUB_REPO_URL, 'GitHub source →'], ['/download', 'Download Happier →']]),
    },
  ],

  close: {
    title: 'You don’t have to trust&nbsp;us.',
    text: 'Read the code, run the relay yourself, or let us carry what we can’t open.',
    guide: SECURITY_DOCS_URL,
  },
};
