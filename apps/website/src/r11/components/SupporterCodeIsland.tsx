import { useEffect, useState } from 'react';
import { SUPPORTER_CODE_STORAGE_KEY } from '../engines/supporterCheckout';

/**
 * Polar's success URL carries a checkout ID. Hand off only the code stored by the checkout in this tab.
 * The app verifies the code against the settled purchase when the buyer explicitly applies it.
 */
// SupporterCodeV1Schema (packages/protocol/src/plans/supporterV1.ts). The test checks the two agree.
export const SUPPORTER_CODE_PATTERN = /^[0-9a-f]{32}$/;
const POLAR_CHECKOUT_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function supporterAppLink(code: string): string {
  return `happier://settings/plan?supporterCode=${encodeURIComponent(code)}`;
}

function readCode(): string | null {
  const checkoutIds = new URLSearchParams(window.location.search).getAll('checkout_id');
  if (checkoutIds.length !== 1 || !POLAR_CHECKOUT_ID_PATTERN.test(checkoutIds[0] ?? '')) return null;
  try {
    const raw = window.sessionStorage.getItem(SUPPORTER_CODE_STORAGE_KEY);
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
