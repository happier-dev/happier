import { useSyncExternalStore } from 'react';

import {
    getAnalyticsStatus,
    type AnalyticsStatus,
    optIn,
    optOut,
    subscribeAnalyticsStatus,
} from '../analytics/analytics';
import { rich } from '../i18n/rich';

const NOTICE_BY_STATUS = {
    active: { message: 'Anonymous, cookieless analytics.', action: 'Turn off' },
    'opted-out': { message: 'Anonymous analytics off.', action: 'Turn on' },
    'browser-refused': { message: 'Analytics off — Global Privacy Control is enabled.', action: null },
    unavailable: { message: 'Anonymous analytics unavailable.', action: null },
} satisfies Record<Exclude<AnalyticsStatus, 'loading'>, { message: string; action: string | null }>;

const NOTICE_SLOT = 'col-start-1 row-start-1 inline-flex flex-wrap items-center gap-x-2 gap-y-1';

/**
 * The disclosure and the opt-out, in one footer line.
 *
 * This replaces a cookie banner and is deliberately not one. A banner would be
 * the first thing a visitor sees on a page selling end-to-end encryption and
 * self-hosting, and it would be asking permission for something we do not do —
 * we set no cookie, write no localStorage, and read nothing off the device (see
 * `cookieless_mode` in src/analytics/analytics.ts). What we owe the visitor is
 * not a modal but a truthful sentence and a working switch, permanently
 * available, below the fold, in the place people look for legal text.
 *
 * Opting out takes effect immediately for the rest of this page load (the
 * `before_send` kill switch) and for every future visit (one localStorage key,
 * which is the only thing this site ever writes to a device).
 *
 * `details` (PAGE_PROSE.analyticsNotice.p0, in the reader's language) comes from whoever renders it: reading it here would
 * bring the site's whole copy into every page's download for these three words.
 */
export function AnalyticsNotice({ details: label }: { details: string }) {
    const status = useSyncExternalStore<AnalyticsStatus>(
        subscribeAnalyticsStatus,
        getAnalyticsStatus,
        () => 'loading',
    );

    function toggle() {
        if (status === 'opted-out') {
            optIn();
        } else {
            optOut();
        }
    }

    const notice = status === 'loading' ? null : NOTICE_BY_STATUS[status];
    const details = rich(label);

    return (
        <span className="inline-grid min-w-0">
            {Object.entries(NOTICE_BY_STATUS).map(([key, state]) => (
                <span key={key} aria-hidden="true" className={`${NOTICE_SLOT} invisible`}>
                    <span>{state.message}</span>
                    <span>{details}</span>
                    {state.action ? <span>{state.action}</span> : null}
                </span>
            ))}
            {notice ? (
                <span className={NOTICE_SLOT}>
                    <span>{notice.message}</span>
                    <a
                        href="https://docs.happier.dev/legal/privacy#website-analytics"
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2 transition-opacity hover:opacity-100"
                        style={{ opacity: 0.75 }}
                    >{details}</a>
                    {notice.action ? (
                        <button
                            onClick={toggle}
                            className="underline underline-offset-2 transition-opacity hover:opacity-100"
                            style={{ opacity: 0.75 }}
                        >
                            {notice.action}
                        </button>
                    ) : null}
                </span>
            ) : null}
        </span>
    );
}
