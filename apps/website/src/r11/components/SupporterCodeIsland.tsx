import { useEffect, useState } from 'react';
import { SUPPORTER_CODE_STORAGE_KEY } from '../engines/supporterCheckout';

/**
 * /thanks: the supporter code a website checkout carries to Polar as `reference_id`. The Supporter CTA mints it and
 * keeps it in local storage; /thanks, Polar's success URL, reads it back and hands it to the app. Ported from the 0.2
 * site's components/SupporterCode.tsx with its words (THANKS_PAGE), in the R11 page's own controls.
 *
 * The key and the app link are the contract with the app's Plans & Supporter sheet:
 * `happier://settings/plan?supporterCode=<code>` opens it with the code prefilled. The local code is only sent to Polar
 * as its checkout reference. The return URL carries Polar's checkout ID. Keep the Happier link on this private page.
 */
// SupporterCodeV1Schema (packages/protocol/src/plans/supporterV1.ts). The test checks the two agree.
export const SUPPORTER_CODE_PATTERN = /^[0-9a-f]{32}$/;

export function supporterAppLink(code: string): string {
  return `happier://settings/plan?supporterCode=${encodeURIComponent(code)}`;
}

function readCode(): string | null {
  try {
    const raw = window.localStorage.getItem(SUPPORTER_CODE_STORAGE_KEY);
    return raw && SUPPORTER_CODE_PATTERN.test(raw) ? raw : null;
  } catch {
    // Private windows and blocked storage throw; the page still thanks them.
    return null;
  }
}

export function SupporterCodeIsland() {
  // undefined on the server and the first client render, so hydration matches.
  const [code, setCode] = useState<string | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => setCode(readCode()), []);

  if (code === undefined)
    return <div className="tcode tcode--wait" aria-hidden />;
  if (code === null) {
    return (
      <p className="lede tcode__none">
        If you bought from inside the app, it’s already on its way to your
        account. Otherwise open Plans &amp; Supporter in the app and choose
        Check again.
      </p>
    );
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="tcode">
      <div className="sheet tcode__sheet">
        <span className="tcode__label">Your supporter code</span>
        <div className="tcode__row">
          <code className="mono">{code}</code>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={copy}
            aria-live="polite"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="tcode__hint">
          Keep this code private. It lets Happier find and apply your purchase.
        </p>
      </div>
      <div className="actions">
        <a className="btn btn--solid" href={supporterAppLink(code)}>
          Open Happier
        </a>
      </div>
    </div>
  );
}
