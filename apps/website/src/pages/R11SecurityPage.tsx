import type { CSSProperties, ReactNode } from 'react';
import { NodeJourney } from '../components/NodeJourney';
import { GITHUB_REPO_URL, LICENSE_URL } from '../data/downloads';
import { SECURITY_DOCS_URL, type SecurityHop } from '../data/security';
import { useLocalePath } from '../i18n';
import { rich } from '../i18n/rich';
import { useSiteData } from '../i18n/siteData';
import { Island } from '../islands';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11Layout } from '../r11/components/R11Layout';

const CIPHER_SAMPLE = 'hQx2Vb9k4Tn1Rm7c…';
const PLAIN_SAMPLE = 'push the hotfix branch';

const HOP_DOT_ICON: Record<SecurityHop['id'], string> = {
    device: 'phone',
    relay: 'lock',
    computer: 'terminal',
};

function HopIcon({ id }: { id: SecurityHop['id'] }) {
    const props = {
        width: 36,
        height: 36,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round' as const,
        strokeLinejoin: 'round' as const,
        'aria-hidden': true,
    };

    if (id === 'device') {
        return (
            <svg {...props}>
                <rect x="7" y="2.5" width="10" height="19" rx="2.6" />
                <path d="M10.9 5.5h2.2" />
            </svg>
        );
    }

    if (id === 'relay') {
        return (
            <svg {...props}>
                <rect x="2.5" y="4" width="19" height="6" rx="2" />
                <path d="M6 7h.01" />
                <rect x="8.5" y="14" width="7" height="5.5" rx="1.4" />
                <path d="M10.2 14v-1.6a1.8 1.8 0 0 1 3.6 0V14" />
            </svg>
        );
    }

    return (
        <svg {...props}>
            <rect x="2.5" y="4" width="19" height="13" rx="2.4" />
            <path d="m6.8 8.7 2.5 1.8-2.5 1.8M12 12.9h4.6" />
            <path d="M9 20.5h6" />
        </svg>
    );
}

const FAQ_PLUS_SVG = (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
    </svg>
);

export function R11SecurityPage() {
    const {
        pageProse: { PAGE_PROSE },
        security: {
            SECURITY_DIAGRAM_CAPTION,
            SECURITY_HOPS,
            SECURITY_INVISIBLE,
            SECURITY_KEYS,
            SECURITY_NOTIFICATIONS,
            SECURITY_PAIRING,
            SECURITY_SELF_HOST,
            SECURITY_SOURCE,
            SECURITY_STORAGE,
            SECURITY_VISIBLE,
        },
    } = useSiteData();
    const localeHref = useLocalePath();

    return (
        <R11Layout activeSlug="security" mood="calm">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <style>{`
              .sec-stage {
                padding: clamp(28px, 3.6vw, 48px) clamp(20px, 3.2vw, 40px);
                border-radius: var(--r-4);
                background: var(--sheet);
                border: 1px solid var(--sheet-edge);
              }
              .sec-ledger-dt {
                display: block;
                font-family: var(--display);
                font-size: clamp(18px, 1.45vw, 21px);
                font-weight: 400;
                line-height: 1.25;
                letter-spacing: -0.02em;
                color: var(--fg);
              }
              .sec-ledger-dd {
                display: block;
                margin-top: 6px;
                font-size: 15px;
                line-height: 1.58;
                color: var(--fg-2);
              }
              .sec-arch-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: clamp(32px, 4vw, 56px) var(--gap);
                border-top: 1px solid var(--line);
                padding-top: clamp(28px, 3vw, 40px);
              }
              .sec-arch-block {
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 14px;
                padding-bottom: clamp(24px, 2.8vw, 36px);
                border-bottom: 1px solid var(--line);
              }
              .sec-arch-block__head {
                display: flex;
                align-items: center;
                gap: 10px;
              }
              .sec-arch-block__head canvas {
                width: 22px;
                height: 22px;
                flex: none;
              }
              .sec-arch-block h3 {
                font-size: clamp(21px, 1.8vw, 25px);
                line-height: 1.18;
                letter-spacing: -0.026em;
              }
              .sec-arch-block p {
                font-size: 15.5px;
                line-height: 1.62;
                color: var(--fg-2);
                text-wrap: pretty;
              }
              .sec-arch-block a {
                color: var(--fg);
                text-decoration: underline;
                text-decoration-color: var(--line-2);
                text-underline-offset: 3px;
                transition: color .2s, text-decoration-color .2s;
              }
              .sec-arch-block a:hover {
                color: var(--sun-ink);
                text-decoration-color: var(--sun-ink);
              }
              .sec-link-strip {
                display: flex;
                flex-wrap: wrap;
                gap: 12px 24px;
                align-items: center;
                justify-content: center;
                padding-top: 28px;
                border-top: 1px solid var(--line);
              }
              .sec-pq {
                display: grid;
                justify-items: center;
                gap: 18px;
                margin: 0 0 clamp(36px, 4vw, 56px);
              }
              .sec-pq__ring {
                position: relative;
                border-radius: var(--r-4);
                border: 1px solid var(--line-2);
              }
              .sec-pq__ring--outer {
                width: min(100%, 600px);
                padding: 34px clamp(16px, 3vw, 32px) clamp(18px, 2.4vw, 28px);
              }
              .sec-pq__ring--inner {
                padding: 34px clamp(14px, 2.6vw, 28px) clamp(16px, 2vw, 24px);
                border-color: color-mix(in srgb, var(--sun) 55%, var(--line-2));
                background: color-mix(in srgb, var(--sun) 5%, transparent);
              }
              .sec-pq__tag {
                position: absolute;
                top: 11px;
                left: clamp(14px, 2.6vw, 28px);
                display: flex;
                flex-wrap: wrap;
                align-items: baseline;
                gap: 0 8px;
                font-size: 13px;
                line-height: 1.3;
                color: var(--fg-2);
              }
              .sec-pq__tag b {
                font-weight: 500;
                color: var(--fg);
              }
              .sec-pq__tag code {
                font-family: var(--mono);
                font-size: 12px;
                color: var(--fg-3);
              }
              .sec-pq__key {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 12px;
                padding: 14px 16px;
                border-radius: var(--r-3);
                background: var(--sheet);
                border: 1px solid var(--sheet-edge);
              }
              .sec-pq__key canvas {
                width: 30px;
                height: 30px;
                flex: none;
              }
              .sec-pq__key b {
                display: block;
                font-weight: 500;
                font-size: 15px;
                color: var(--fg);
              }
              .sec-pq__key small {
                display: block;
                font-size: 13px;
                color: var(--fg-3);
              }
              .sec-pq figcaption {
                max-width: 46ch;
                text-align: center;
                font-size: 14.5px;
                line-height: 1.5;
                color: var(--fg-2);
                text-wrap: pretty;
              }
              .sec-pq-notes {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 14px var(--gap);
                margin-top: clamp(28px, 3vw, 40px);
                padding-top: 18px;
                border-top: 1px solid var(--line);
              }
              .sec-pq-notes p {
                max-width: 60ch;
                font-size: 14.5px;
                line-height: 1.58;
                color: var(--fg-2);
                text-wrap: pretty;
              }
              .sec-pq-nb {
                white-space: nowrap;
              }
              .sec-pq-notes p b {
                font-weight: 500;
                color: var(--fg);
              }
              @media (max-width: 820px) {
                .sec-pq-notes {
                  grid-template-columns: minmax(0, 1fr);
                }
              }
              @media (max-width: 820px) {
                .sec-arch-grid {
                  grid-template-columns: minmax(0, 1fr);
                }
              }
            `}</style>

            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <canvas data-dot-icon="lock" data-size={22} aria-hidden="true" />
                                <b>{PAGE_PROSE.securityPage.p3}</b>
                            </p>
                            <h1>{PAGE_PROSE.securityPage.p4}</h1>
                            <p className="ed-hero__lede">{PAGE_PROSE.securityPage.p5}</p>
                            <div className="ed-acts">
                                <a className="btn btn--solid" href="#relay-ledger">
                                    What the relay sees
                                </a>
                                <a className="ed-quiet" href="/features/self-hosting">
                                    <span>Run your own relay</span> Self-hosting →
                                </a>
                                <a className="ed-quiet" href={localeHref('/enterprise')}>
                                    <span>For organisations &amp; teams</span> Enterprise →
                                </a>
                            </div>
                        </div>
                    </div>
                </header>

                <section className="ed-sec ed-sec--benefits" data-section="security-path" aria-labelledby="sec-path-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">END-TO-END WIRE PATH</p>
                            <h2 id="sec-path-h">{rich(PAGE_PROSE.securityPage.p12)}</h2>
                            <p className="ed-lede">{SECURITY_DIAGRAM_CAPTION}</p>
                        </div>

                        <div className="sec-stage" style={{ marginBottom: 'clamp(36px, 4vw, 56px)' }}>
                            <NodeJourney
                                className="mx-auto max-w-[720px]"
                                nodes={SECURITY_HOPS.map((hop) => ({
                                    id: hop.id,
                                    label: hop.label,
                                    detail: hop.verb,
                                }))}
                                renderIcon={(id) => <HopIcon id={id as SecurityHop['id']} />}
                                packet={{ plain: PLAIN_SAMPLE, cipher: CIPHER_SAMPLE }}
                            />
                        </div>

                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as CSSProperties} data-quiet="">
                            {SECURITY_HOPS.map((hop) => (
                                <li key={hop.id} className="ed-bn__item">
                                    <div className="ed-bn__head">
                                        <canvas data-dot-icon={HOP_DOT_ICON[hop.id]} data-size={22} aria-hidden="true" />
                                        <h3>
                                            {hop.label} · {hop.verb}
                                        </h3>
                                    </div>
                                    <p>{hop.body}</p>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="relay-ledger" data-section="security-ledger" aria-labelledby="sec-ledger-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">RELAY VISIBILITY LEDGER</p>
                            <h2 id="sec-ledger-h">{rich(PAGE_PROSE.securityPage.p13)}</h2>
                            <p className="ed-lede">{rich(PAGE_PROSE.securityPage.p2)}</p>
                        </div>

                        <div className="ed-cmp" data-quiet="">
                            <div className="ed-cmp__col">
                                <p className="ed-cmp__label">{PAGE_PROSE.securityPage.p14}</p>
                                <ul>
                                    {SECURITY_VISIBLE.map((item) => (
                                        <li key={item.id}>
                                            <span className="sec-ledger-dt">{item.title}</span>
                                            <span className="sec-ledger-dd">{item.body}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>

                            <div className="ed-cmp__col ed-cmp__col--right is-accent">
                                <p className="ed-cmp__label">{PAGE_PROSE.securityPage.p15}</p>
                                <ul>
                                    {SECURITY_INVISIBLE.map((item) => (
                                        <li key={item.id}>
                                            <span className="sec-ledger-dt">{item.title}</span>
                                            <span className="sec-ledger-dd">{item.body}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="post-quantum" data-section="security-post-quantum" aria-labelledby="sec-pq-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">POST-QUANTUM</p>
                            <h2 id="sec-pq-h">Post-quantum, in plain terms</h2>
                            <p className="ed-lede">
                                Traffic recorded today could be opened later by a large enough quantum computer. So every session key is
                                sealed twice, with a classical lock and a post-quantum lock at once, and a recording stays closed unless
                                both are broken.
                            </p>
                        </div>

                        <figure className="sec-stage sec-pq" data-quiet="">
                            <div className="sec-pq__ring sec-pq__ring--outer">
                                <span className="sec-pq__tag">
                                    <b>Classical lock</b>
                                    <code>X25519</code>
                                </span>
                                <div className="sec-pq__ring sec-pq__ring--inner">
                                    <span className="sec-pq__tag">
                                        <b>Post-quantum lock</b>
                                        <code>ML-KEM-768</code>
                                    </span>
                                    <div className="sec-pq__key">
                                        <canvas data-dot-icon="key" data-size={30} aria-hidden="true" />
                                        <span>
                                            <b>Session key</b>
                                            <small>opens one session, nothing else</small>
                                        </span>
                                    </div>
                                </div>
                            </div>
                            <figcaption>Each of your devices, and each teammate you share with, gets its own sealed copy.</figcaption>
                        </figure>

                        <ul className="ed-bn" style={{ '--bn-cols': 3 } as CSSProperties} data-quiet="">
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="lock" data-size={22} aria-hidden="true" />
                                    <h3>Two locks on every key</h3>
                                </div>
                                <p>
                                    The classical and post-quantum key exchanges run together. A weakness found in either one alone does not
                                    open the key.
                                </p>
                            </li>
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="devices" data-size={22} aria-hidden="true" />
                                    <h3>Signed on your devices</h3>
                                </div>
                                <p>
                                    Signing in, and every computer you add to your account, is proved with post-quantum signatures made from
                                    keys only your devices hold.
                                </p>
                            </li>
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="cloud" data-size={22} aria-hidden="true" />
                                    <h3>Nothing to turn on</h3>
                                </div>
                                <p>
                                    It is how every new session is sealed, on Happier Cloud and on a Home you run yourself, with no setting
                                    to change.
                                </p>
                            </li>
                        </ul>

                        <div className="sec-pq-notes" data-quiet="">
                            <p>
                                <b>Under the hood.</b> <span className="sec-pq-nb">AES-256-GCM</span> for session content,{' '}
                                <span className="sec-pq-nb">X-Wing</span> (X25519 with <span className="sec-pq-nb">ML-KEM-768</span>) for
                                key exchange, <span className="sec-pq-nb">ML-DSA-65</span> for signatures.{' '}
                                <a className="ed-quiet" href={`${GITHUB_REPO_URL}/tree/main/packages/protocol/src/crypto`} target="_blank" rel="noreferrer">
                                    Read the code →
                                </a>
                            </p>
                            <p>
                                <b>Where it stops.</b> The computer that runs your agent works on your session in the clear. Happier Voice
                                and Always-On inbound payloads are processed in transit. Data from before 0.3 keeps the protection it was
                                created with.
                            </p>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="architecture" aria-labelledby="sec-arch-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">CRYPTOGRAPHY &amp; ARCHITECTURE</p>
                            <h2 id="sec-arch-h">Keys, pairing, storage policy, and verifiable source.</h2>
                            <p className="ed-lede">
                                Every mechanism below traces directly to shipped source code in the MIT-licensed repository.
                            </p>
                        </div>

                        <div className="sec-arch-grid">
                            <article className="sec-arch-block" data-section="security-keys">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="key" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p6}</h3>
                                </div>
                                {SECURITY_KEYS.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                            </article>

                            <article className="sec-arch-block" data-section="security-pairing">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="devices" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p7}</h3>
                                </div>
                                {SECURITY_PAIRING.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                                <p>
                                    <a className="ed-quiet" href="/features/self-hosting#linked-homes">
                                        <span>On a new device</span> Find your linked Homes →
                                    </a>
                                </p>
                            </article>

                            <article className="sec-arch-block" data-section="security-storage">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="database" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p8}</h3>
                                </div>
                                {SECURITY_STORAGE.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                                <p>
                                    {rich(PAGE_PROSE.securityPage.p0, {
                                        1: (c: ReactNode) => <a href={localeHref('/enterprise')}>{c}</a>,
                                    })}
                                </p>
                            </article>

                            <article className="sec-arch-block" data-section="security-notifications">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="bell" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p9}</h3>
                                </div>
                                {SECURITY_NOTIFICATIONS.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                            </article>

                            <article className="sec-arch-block" data-section="security-selfhost">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="cloud" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p10}</h3>
                                </div>
                                {SECURITY_SELF_HOST.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                                <p>
                                    Explore the <a href="/features/self-hosting">self-hosting and Personal Home architecture</a>, or inspect{' '}
                                    <a href="/features/secrets">credentials and secrets handling</a> for connected accounts.
                                </p>
                            </article>

                            <article className="sec-arch-block" data-section="security-source">
                                <div className="sec-arch-block__head">
                                    <canvas data-dot-icon="file" data-size={22} aria-hidden="true" />
                                    <h3>{PAGE_PROSE.securityPage.p11}</h3>
                                </div>
                                {SECURITY_SOURCE.map((paragraph) => (
                                    <p key={paragraph.slice(0, 32)}>{paragraph}</p>
                                ))}
                                <p>
                                    {rich(PAGE_PROSE.securityPage.p1, {
                                        1: (c: ReactNode) => (
                                            <a href={SECURITY_DOCS_URL} target="_blank" rel="noreferrer">
                                                {c}
                                            </a>
                                        ),
                                    })}
                                </p>
                                <div className="ed-acts" style={{ marginTop: 8 }}>
                                    <a className="btn btn--ghost" href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
                                        Inspect source on GitHub →
                                    </a>
                                    <a className="ed-quiet" href={LICENSE_URL} target="_blank" rel="noreferrer">
                                        MIT License →
                                    </a>
                                </div>
                            </article>
                        </div>
                    </div>
                </section>

                <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="sec-faq-h">
                    <div className="wrap ed-faq">
                        <div className="ed-faq__head" data-quiet="">
                            <p className="ed-eyebrow">FAQ</p>
                            <h2 id="sec-faq-h">Security questions, answered plainly</h2>
                        </div>
                        <div className="ed-faq__list">
                            <details className="ed-qa">
                                <summary>
                                    <span>What cryptographic primitives does Happier use?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Account keys derive from a device-generated root secret through an HMAC-SHA-512 key tree with labelled
                                        child steps (separate content and account-signing branches, and separate keys per stored blob kind).
                                        Session content is encrypted with AES-256-GCM using a 32-byte random per-session data key and a fresh
                                        12-byte nonce per message. Session data keys are sealed with a hybrid post-quantum key exchange (X-Wing:
                                        X25519 with ML-KEM-768), account proofs are signed with ML-DSA-65, and account-scoped blobs use
                                        XSalsa20-Poly1305. Older sessions sealed with X25519 alone stay readable.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Can Happier recover my sessions if I lose all signed-in devices and my secret key?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        No. If every signed-in device is gone and the secret key is gone with them, encrypted sessions cannot be
                                        recovered by us or by anyone else. A relay or Home that could hand them back would be one that could read
                                        them. Re-pairing an existing Machine preserves its identity separately from device sign-out, and eligible
                                        Homes can add{' '}
                                        <a href="/plans#addons" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Backup Vault
                                        </a>{' '}
                                        with customer-held recovery material.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Why can a brand-new browser sign in and still not read older encrypted sessions?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Signing in proves your identity to the Home, but the Home does not hold your decryption key. Reading
                                        previous encrypted sessions requires restoring the device from a device that already holds the key, or
                                        from the secret key you saved.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Do you have a SOC 2 certification or third-party security audit?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        No. There is no certification or third-party audit to report on this page, and we do not imply one.
                                        Instead, the implementation is MIT-licensed and inspectable directly in{' '}
                                        <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            happier-dev/happier
                                        </a>
                                        : <code>packages/protocol/src/crypto</code>, <code>apps/cli/src/api/encryption.ts</code>, the server{' '}
                                        <code>GET /v1/features</code> endpoint, and the database schema.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>How are connected provider credentials and secrets protected?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Connected provider credentials are sealed on your device under a key derived specifically for that purpose
                                        from your account secret before upload. The relay stores only the sealed envelope and returns it to your
                                        own devices. See{' '}
                                        <a href="/features/secrets" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Credentials and secrets
                                        </a>{' '}
                                        for how runtime injection and approvals work.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Can we self-host the relay or configure storage policy for an organisation?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Yes. You can deploy the MIT-licensed relay on your own hardware so even session identifiers, timestamps,
                                        and traffic metadata stay inside your infrastructure. See{' '}
                                        <a href="/features/self-hosting" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Self-hosting
                                        </a>{' '}
                                        for deployment and{' '}
                                        <a href={localeHref('/enterprise')} style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Enterprise
                                        </a>{' '}
                                        for SSO, mTLS, retention, and storage policy controls.
                                    </p>
                                </div>
                            </details>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" style={{ paddingBottom: 88 }} aria-label="Next steps">
                    <div className="wrap">
                        <div className="sec-link-strip">
                            <a className="btn btn--solid" href="/download">
                                Download Happier
                            </a>
                            <a className="ed-quiet" href="/features/self-hosting">
                                Self-hosting →
                            </a>
                            <a className="ed-quiet" href="/features/secrets">
                                Credentials &amp; secrets →
                            </a>
                            <a className="ed-quiet" href={localeHref('/enterprise')}>
                                Enterprise controls →
                            </a>
                            <a className="ed-quiet" href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
                                GitHub source →
                            </a>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
