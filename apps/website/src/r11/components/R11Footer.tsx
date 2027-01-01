import { AnalyticsNotice } from '../../components/AnalyticsNotice';
import { LocaleSwitcher } from '../../components/LocaleSwitcher';
import { useI18n, useLocalePath } from '../../i18n';
import { R11_FOOTER_COLUMNS, R11_FOOTER_LEGAL_LINKS, resolveSiteLink } from '../navigation';

/** Both come from the page's build (R11Layout), so what is served and what React puts there are the same, also after New Year. */
export type R11FooterProps = { year: number; analyticsDetails: string };

export function R11Footer({ year, analyticsDetails }: R11FooterProps) {
    const { locale } = useI18n();
    const localeHref = useLocalePath();

    return (
        <footer className="site-foot" data-section="footer">
            <div className="wrap">
                <div className="site-foot__grid">
                    <div className="site-foot__brand">
                        <a {...resolveSiteLink('/', locale, localeHref)} aria-label="Happier home">
                            <img className="logo-light" src="/r11/assets/logotype-light.png" alt="Happier" width={84} height={21} loading="lazy" />
                            <img className="logo-dark" src="/r11/assets/logotype-dark.png" alt="Happier" width={84} height={21} loading="lazy" />
                        </a>
                        <p>
                            The open-source workspace for coding agents. End-to-end encrypted, self-hostable, built on the
                            subscriptions and machines you already own.
                        </p>
                    </div>

                    {R11_FOOTER_COLUMNS.map((col) => (
                        <div key={col.id}>
                            <h4>{col.title}</h4>
                            <ul>
                                {col.links.map((link) => (
                                    <li key={link.label}>
                                        {'external' in link && link.external ? (
                                            <a href={link.href} target="_blank" rel="noreferrer">
                                                {link.label}
                                            </a>
                                        ) : (
                                            <a {...resolveSiteLink(link.href, locale, localeHref)}>{link.label}</a>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>

                <div className="site-foot__base">
                    <div className="legal">
                        <span>© {year} Happier</span>
                        <AnalyticsNotice details={analyticsDetails} />
                        {R11_FOOTER_LEGAL_LINKS.map((link) => (
                            <a key={link.label} href={link.href}>
                                {link.label}
                            </a>
                        ))}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
                        <LocaleSwitcher />
                        <span className="mono" style={{ fontSize: 12 }}>
                            happier.dev
                        </span>
                    </div>
                </div>
            </div>
        </footer>
    );
}
