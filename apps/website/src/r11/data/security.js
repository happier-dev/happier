// Security and encryption. Live scenes (../scenes/security) tell it: a stork without hands, your own words beside their row, a server at a crystal
// ball, an ice lolly among gulls, a buried bone, a newspaper on the tram, a pharmacy counter and a kitchen with a window. Post-quantum has four
// chapters: why (a little brother who keeps what he can't read), how (the wrapped key, byte by byte), the coconut, and what is covered.
// The exact part follows them: what the relay holds and does not hold, keys, pairing, storage, notifications, source, questions.
//
// What the page may say: the texts of the exact part come from ../../data/security.ts, whose head names the source of every claim. Read it before
// you change a word. No certification, no audit and no hint of one. Post-quantum: "ready", for new Session keys, for an eligible recipient (never "verified": the check relies on what the Home says),
// for the proofs of Accounts and computers, for native connections. Never "proof", "unbreakable" or "fully", never a year, and the limits stay in the same chapter. What a server can still read is as visible as what it can't. Plaintext is a mode a Home can offer, and the page says so.
import { GITHUB_REPO_URL, LICENSE_URL } from '../../data/downloads';
import { SECURITY_DIAGRAM_CAPTION, SECURITY_DOCS_URL, SECURITY_HOPS, SECURITY_INVISIBLE, SECURITY_KEYS, SECURITY_NOTIFICATIONS, SECURITY_PAIRING, SECURITY_SELF_HOST, SECURITY_SOURCE, SECURITY_STORAGE, SECURITY_VISIBLE } from '../../data/security';
import { PAGE_PROSE } from '../../data/pageProse';
import { facts } from '../scenes/markup.js';
import * as brother from '../scenes/security/brother.js';
import * as bytes from '../scenes/security/bytes.js';
import * as bone from '../scenes/security/bone.js';
import * as coconut from '../scenes/security/coconut.js';
import * as counter from '../scenes/security/counter.js';
import * as lolly from '../scenes/security/lolly.js';
import * as noses from '../scenes/security/noses.js';
import * as paper from '../scenes/security/paper.js';
import * as seer from '../scenes/security/seer.js';
import * as storks from '../scenes/security/storks.js';
import * as wire from '../scenes/security/wire.js';
import { mount as swissMount, show as swissShow } from '../home/scenes/swiss.js';

const say = PAGE_PROSE.securityPage;
const away = (href, text, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${href}" target="_blank" rel="noreferrer">${text}</a>`;
const more = (links) => `<nav class="ed-more" aria-label="More about this">${links.map(([href, text]) => (href.startsWith('http') ? away(href, text) : `<a href="${href}">${text}</a>`)).join('')}</nav>`;
/** A link inside a text of data/pageProse.ts, which marks it as <1>…</1>. */
const linked = (text, open) => text.replace('<1>', open).replace('</1>', '</a>');
const entry = ({ title, body }) => `<b class="se-dt">${title}</b><span class="se-dd">${body}</span>`;

/** Docs security/index.mdx has the one list for encrypted Accounts. This names the kinds and links to it. */
const READABLE_LIST_URL = 'https://docs.happier.dev/security#what-the-server-can-see';
const NAMES = {
  title: 'What some features need',
  body: `Some features need names, email addresses, folder paths or messages your Home can read, also on an encrypted Account. ${away(READABLE_LIST_URL, 'Read the list →')}`,
};

/** What post-quantum covers and what it doesn't: [what, how, 'yes' | 'part' | 'no', the word for it]. Sources, row by row: whats-new.mdx "Native peer
 *  transport", self-hosting/iroh-relay.mdx "Transport encryption", security/encryption.mdx "Encryption changes in 0.3", docs/encryption.md. */
const COVERED = [
  ['Keys to your own Sessions', 'Symmetric keys derived from your Account’s secret key, in the own-Account format.', 'yes', 'Ready'],
  ['Session keys for somebody you invite', 'X-Wing (X25519 with ML-KEM-768), for an eligible recipient. The check relies on what your Home says about that person’s Account.', 'yes', 'Ready, hybrid'],
  ['Proofs that it is your Account', 'ML-DSA-65. An Account from 0.2 uses it after its first sign-in with 0.3.', 'yes', 'Ready'],
  ['A password you set for an encrypted Account', 'Your device unlocks your secret key with it, using scrypt and AES-256-GCM. Your Home keeps only a locked copy it has no key to, so choose a long password.', 'yes', 'Ready'],
  ['Proofs that it is your computer', 'ML-DSA-65, with a key that never leaves the computer. Temporary computers and permissions for connections between computers use it too.', 'yes', 'Ready'],
  ['Staying signed in to your Home', 'HMAC-SHA-256, because only your Home makes and checks these tokens. A separate Account Service vouches for you with ML-DSA-65.', 'yes', 'Ready'],
  ['Limited API tokens and Embeds', 'ML-DSA-65 for what you allow them, HMAC-SHA-256 for each call.', 'yes', 'Ready'],
  ['Downloads, and updates on computers and servers', 'SLH-DSA, which is built on hashes alone, in minisign’s post-quantum format.', 'yes', 'Ready'],
  ['Connections between native apps, computers and Homes', 'The key exchange is X25519MLKEM768 over Iroh, directly or through a relay.', 'yes', 'Ready, hybrid'],
  ['Connections to a Home’s web address, and browsers', 'The key exchange is hybrid when both sides offer it, over HTTPS and in a browser over Iroh. A private HTTP address isn’t encrypted on the way.', 'part', 'It depends'],
  ['GitHub, a company sign-in, and services you connect', 'They use their own protections.', 'part', 'It depends'],
  ['The relay’s own outer connection', 'Its key exchange is hybrid with a relay on version 1.7.0 or newer, if nothing in front of it ends the connection. The two ends run their own handshake inside it.', 'part', 'It depends'],
  ['Copies of a key sealed with X25519 alone', 'They keep that protection, and so does a Session whose old key somebody kept.', 'no', 'Classical'],
  ['Older sign-ins somebody recorded', 'If a 0.2 device link or terminal sign-in carried your recovery key, breaking that recording gives them the keys made from it. Replacing your recovery key gives new writes fresh keys.', 'no', 'Classical'],
  ['A guest’s name and email for commits', 'Sealed to the computer that runs the Session, with X25519 alone.', 'no', 'Classical'],
  ['The first step of a new Account, and the way from 0.2', 'A new Account signs with Ed25519 for a few seconds, until its ML-DSA-65 key is in place. Sign-ins and computers from 0.2 use their old key once to hand over to the new one, and 0.2 gets its update with the older signature.', 'no', 'Classical, once'],
  ['Signatures that depend on others', 'Updates of the phone app use RSA. Over Iroh, the two ends prove who they are with Ed25519. Web and client certificates, SSH keys and the app stores use what their makers offer.', 'no', 'Classical'],
];
const TABLE = `<table class="se-cov"><thead><tr><th scope="col">What</th><th scope="col">How it is protected</th><th scope="col">Post-quantum</th></tr></thead><tbody>${COVERED.map(([what, how, is, word]) => `<tr data-is="${is}"><th scope="row">${what}</th><td>${how}</td><td><b>${word}</b></td></tr>`).join('')}</tbody></table>`;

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
    title: 'End-to-end encrypted.<br>Post-quantum&nbsp;ready.',
    lede: `In an encrypted Session, the relay can’t open what you write, and new Session keys have post-quantum-ready encryption. ${say.p5}`,
    scene: `${storks.html}${more([['#relay-ledger', 'What the relay sees'], ['#post-quantum', 'Why post-quantum matters'], ['/features/self-hosting', 'Run your own relay: Self-hosting →'], ['/enterprise', 'For organisations &amp; teams: Enterprise →']])}`,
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
      id: 'switzerland',
      title: 'Looks like a chalet.<br>Built like a&nbsp;bunker.',
      lede: 'Happier is developed in Switzerland, where even bunkers look like chalets. Easy to live in is what you see. What holds it is behind the&nbsp;front.',
      html: `<div class="nsw-ed">${swissShow()}</div>${facts([
        ['Developed in Switzerland', 'The people who build Happier work there, and Swiss law applies to its terms. The servers of Happier Cloud run in the European Union.'],
        ['End-to-end encrypted', 'On an encrypted Account your sessions are locked on your device. Happier Cloud and a relay of your own work that way by default.'],
        ['Post-quantum ready', 'New Session keys have post-quantum-ready encryption. <a href="#post-quantum-covered">What it covers, and what it doesn’t</a>.'],
        ['Or a bunker of your own', 'A Personal Home stores your data unencrypted on its own computer, so that search works there. <a href="/features/self-hosting">How to run one</a>.'],
      ])}`,
      mount: swissMount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'post-quantum',
      title: 'Copied today.<br>Read years&nbsp;later?',
      lede: 'Somebody can keep a locked box today and open it when the tools exist. For data it’s called “harvest now, decrypt later”, and the tool would be a large quantum computer.',
      html: `${brother.html}${facts([
        ['Why it matters now', 'What somebody copies today is still in their box when the tool arrives. A better lock put on later doesn’t change the copy.'],
        ['Nobody knows the day', 'Computers that could do it may take long, or never come. The lock has to be there before them, so we don’t wait for a date.'],
        ['What Happier does', 'Happier protects Session keys with post-quantum-ready encryption. A Session key opens one Session, so that is the lock that counts.'],
      ])}`,
      mount: brother.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'post-quantum-layers',
      title: 'Post-quantum protections,<br>byte by&nbsp;byte.',
      lede: 'In the own-Account format, your devices protect the keys to your Sessions with symmetric keys derived from your Account’s secret key. A hybrid wrap for an eligible recipient combines X25519 and ML-KEM-768.',
      html: `${bytes.html}${facts([
        ['Under the hood.', `<span class="se-nb">AES-256-GCM</span> for content encrypted with a separate Session key. ${away(`${GITHUB_REPO_URL}/tree/main/packages/protocol/src/crypto`, 'Read the code →')}`],
        ['Signed on your devices', 'Your Account and your computers prove who they are with ML-DSA-65. Other sign-in methods and the services you connect use their own protections.'],
        ['On the way', `When Happier’s apps, computers and Homes connect over Iroh, they agree on their connection keys with X25519MLKEM768, directly or through a relay. ${away('https://docs.happier.dev/self-hosting/iroh-relay#transport-encryption', 'Transport encryption →')}`],
      ])}`,
      mount: bytes.mount,
    },
    {
      type: 'custom',
      id: 'two-locks',
      title: 'Two locks, not alike.<br>Both would have to&nbsp;go.',
      lede: 'One of them has been studied for decades, the other was made for quantum computers. X-Wing is designed so that the key stays protected as long as one of the two holds.',
      html: `${coconut.html}${facts([
        ['Two protections in a hybrid wrap', 'X-Wing combines a classical key exchange with a post-quantum one for an eligible recipient.'],
        ['Where they come from', 'ML-KEM, ML-DSA and SLH-DSA are published NIST standards, FIPS 203, 204 and 205. X-Wing, which joins ML-KEM with X25519, is an Internet-Draft; Happier uses draft 11.'],
      ])}`,
      mount: coconut.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'post-quantum-covered',
      title: 'What is covered.<br>And what&nbsp;isn’t.',
      lede: 'Post-quantum ready doesn’t mean everything, everywhere. Here is what falls where, for encrypted Accounts.',
      html: `${TABLE}${facts([
        ['Existing Session keys', 'See the <a href="#architecture">storage policy</a> for what ordinary upgrades mean for existing Session keys and earlier key wraps.'],
        ['Who can read the content.', 'The computer that runs your agent can read what you send it for that work. Hosted services you turn on can process the data they receive, including Happier Voice and Always-On inbound payloads.'],
        ['From 0.2 to 0.3', 'An Account that comes from 0.2 is covered once it has finished its encryption upgrade. Then the keys of your other encrypted items are, too.'],
        ['What a Home still sees', 'Who shares with whom, and when. No lock on a key hides that. <a href="#what-we-see">What else we see</a>.'],
        ['How two ends agree on a key', 'The key exchange of a connection is hybrid where the table says so.'],
        ['How they prove who they are', 'With Ed25519 over Iroh, and with certificates on the web. Both are classical.'],
        ['What a connection carries', 'Encrypted content has its own lock, whatever the connection does. On an Account without encryption, only the connection protects it on the way.'],
        ['Plaintext stays plaintext', 'When a Home stores Sessions in plaintext mode, its server can read them. No lock on a key changes that.'],
      ])}`,
    },
    {
      type: 'custom',
      id: 'what-we-see',
      title: 'We know when you wrote.<br>Not what you&nbsp;wrote.',
      lede: 'On an encrypted Account the relay still sees times, sizes and ids. Ask it anything.',
      html: `${seer.html}${facts([
        ['What stays in the open', 'Account, device and session ids, timestamps, sizes, which side wrote, counters for unread and pending, and token counts and costs. <a href="#relay-ledger">See what the relay stores</a>'],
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
        ['What cryptographic primitives does Happier use?', 'Encrypted Accounts derive keys from a device-generated root secret through an HMAC-SHA-512 key tree. Sessions with a separate Session key use AES-256-GCM with a 32-byte random key and a fresh nonce per message. Happier uses symmetric own-Account key wrapping, X-Wing for eligible recipients, and ML-DSA-65 for the proofs of Accounts and computers. Where only the maker checks a token, it is HMAC-SHA-256. Downloads are signed with SLH-DSA.'],
        ['What is “harvest now, decrypt later”?', 'Somebody records encrypted data today, keeps it, and waits for a computer that can break the lock. A large quantum computer could break classical key exchanges such as X25519. Nobody knows when there will be one. That is why Happier protects Session keys with post-quantum-ready encryption before it is needed. <a href="#post-quantum">See how it works</a>.'],
        ['Which older cryptography is still in use?', 'Little, and we name it. On 30 December 2026, the US standards institute NIST <a href="https://csrc.nist.gov/News/2026/accelerating-cryptographic-algorithm-transition" target="_blank" rel="noopener">deprecated smaller elliptic curves</a>, among them P-256 and Ed25519, without waiting for a quantum computer. Happier’s own signatures use ML-DSA-65, and its downloads SLH-DSA. What is left is mostly what others decide, such as Ed25519 between the two ends of an Iroh connection, RSA for updates of the phone app, a short first step for new Accounts and for everything that comes from 0.2, and a few copies sealed with X25519 alone. <a href="#post-quantum-covered">The table names them</a>.'],
        ['Do I have to do anything for post-quantum encryption?', 'With a new encrypted Account, no: your app sets up the keys after you create it. If you come from 0.2, update Happier on your computers and sign in. A computer that doesn’t hold your key yet has to be paired again. New content can keep the older format until every computer you used in the 30 days before the upgrade is ready, and Account Settings → Devices names the ones that aren’t. A computer you hadn’t used for longer has to be paired once when it comes back.'],
        ['What about the Sessions I already have?', 'They stay readable. Messages you add to an existing Session use that Session’s existing key, and copies of a key sealed with X25519 alone keep that protection. Start a new Session to get a new key. Anybody who already kept a copy of an old key can still open what was encrypted with it.'],
        ['Can you promise that nobody will ever break it?', 'No, and nobody honestly can. Post-quantum ready means this: your own new Session keys are locked with symmetric keys, without a key exchange to record, and a copy for an eligible recipient has a post-quantum lock beside the classical one. <a href="#post-quantum-covered">What is covered, and what isn’t</a>.'],
        ['Can Happier recover my sessions if I lose all signed-in devices and my secret key?', 'Happier can’t, but a password you set for your Account still opens them. If that is gone too, encrypted sessions cannot be recovered by us or by anyone else. A relay or Home that could hand them back would be one that could read them. Re-pairing an existing Machine preserves its identity separately from device sign-out, and eligible Homes can add <a href="/plans#addons">Backup Vault</a> with customer-held recovery material.'],
        ['Why can a brand-new browser sign in and still not read older encrypted sessions?', 'Signing in proves your identity to the Home, but the Home does not hold your decryption key. Reading previous encrypted sessions requires restoring the device from a device that already holds the key, from the secret key you saved, or with a password you set.'],
        ['What should I know before I delete my account or switch encryption on?', 'Before an account is deleted, you read which shared apps go with it and who uses them. Before you switch encryption on, you see who keeps access to what you share, and you can bring the files of rented computers home first.'],
        ['Do you have a SOC 2 certification or third-party security audit?', `No. There is no certification or third-party audit to report on this page, and we do not imply one. Instead, the implementation is public and inspectable directly in ${away(GITHUB_REPO_URL, 'happier-dev/happier')}: <code>packages/protocol/src/crypto</code>, <code>apps/cli/src/api/encryption.ts</code>, the server <code>GET /v1/features</code> endpoint, and the database schema.`],
        ['How are connected provider credentials and secrets protected?', 'On an encrypted Account, connected provider credentials are sealed on your device before upload, and the relay stores the sealed copy. If you share one, the people you share it with can use it. If you let your Home use one while your computers are off, your Home can open it. See <a href="/features/secrets">Credentials and secrets</a> for how runtime injection and approvals work.'],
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
