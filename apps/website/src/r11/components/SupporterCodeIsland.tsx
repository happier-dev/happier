import { useEffect, useState } from 'react';
import { readSupporterCodesForCheckout, SUPPORTER_CODE_PATTERN } from '../engines/supporterCheckout';

/**
 * Polar's success URL carries a checkout ID. Hand off only codes stored by checkouts started in this tab.
 * The app verifies the code against the settled purchase when the buyer explicitly applies it.
 */
export { SUPPORTER_CODE_PATTERN };
const POLAR_CHECKOUT_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function supporterAppLink(code: string): string {
  return `happier://settings/plan?supporterCode=${encodeURIComponent(code)}`;
}

function readCodes(): string[] {
  const checkoutIds = new URLSearchParams(window.location.search).getAll('checkout_id');
  if (checkoutIds.length !== 1 || !POLAR_CHECKOUT_ID_PATTERN.test(checkoutIds[0] ?? '')) return [];
  try {
    return readSupporterCodesForCheckout(checkoutIds[0]!);
  } catch {
    // Private windows and blocked storage throw; the page still thanks them.
    return [];
  }
}

function SupporterCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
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
    <div className="tcode__item">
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
          Keep this code private. Anyone who has it can apply your purchase.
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

export function SupporterCodeIsland() {
  // undefined on the server and the first client render, so hydration matches.
  const [codes, setCodes] = useState<string[] | undefined>(undefined);
  useEffect(() => setCodes(readCodes()), []);

  if (codes === undefined)
    return <div className="tcode tcode--wait" aria-hidden />;
  if (codes.length === 0) {
    return (
      <p className="lede tcode__none">
        If you bought in the Happier app, your purchase is on its way to your
        account. If you bought on this website, your code is saved only in the
        browser tab where you started checkout. Can’t find it? Write to{' '}
        <a className="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>{' '}
        from the email address on your receipt.
      </p>
    );
  }

  return (
    <div className="tcode">
      {codes.length > 1 && (
        <p className="lede">
          You started more than one checkout in this tab, so this page can’t
          tell which one you paid for. Open Happier with the first code. If the
          app can’t find it, try the next one.
        </p>
      )}
      {codes.map((code) => (
        <SupporterCode key={code} code={code} />
      ))}
      <p className="tcode__hint">
        Apply it in the Happier web or desktop app on your self-hosted Home:
        open Settings → Plans and paste the code. Open Happier does this for
        you in the desktop app. The iPhone and Android apps can’t apply codes,
        and neither can Happier Cloud. If that’s where you meant to add it,
        write to{' '}
        <a className="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>.
      </p>
    </div>
  );
}
