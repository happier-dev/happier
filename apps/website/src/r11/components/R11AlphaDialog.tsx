import { keepDialogFocus } from './keepDialogFocus';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { alphaOAuthRoutes, type AlphaOAuthError } from '../../../worker/alphaOAuth';
import { CONFIRM_PATH, UNSUBSCRIBE_PATH, type EmailLinkResult } from '../../../worker/email/links';
import { DISCORD_INVITE_URL } from '../../data/community';
import { GitHubMark } from './GitHubMark';

/*
 * The one "Join 0.3 Alpha" dialog. Every entry point opens it through R11Nav (the header CTA, the phone sheet and any
 * [data-open-waitlist] button). Three independent ways in:
 *   - email: POST /api/alpha/email on this origin; the Worker records the sign-up and sends a confirmation email.
 *   - GitHub: /api/alpha/github starts GitHub's consent; the callback adds the verified email to the list.
 *   - Discord: /api/alpha/discord starts Discord's consent; the Worker's callback adds the alpha role and sends the
 *     person back to the dialog. R11Nav reads each provider's /?alpha=<provider>-<result>#alpha once on load.
 * Email links return here with their result. The Worker changes nothing on a GET, so a mail scanner that only fetches the
 * link confirms nobody and opts nobody out. A confirmation is posted by this page as soon as it is open, so the click in
 * the email is the only one; leaving the list keeps its button, which posts the one-click form.
 * Whoever is on the list then sees R11AlphaWelcome instead of this dialog.
 * The Worker uses a short-lived sign-in cookie for each provider and clears it on return.
 */

const R11AlphaWelcome = lazy(() => import('./R11AlphaWelcome').then((m) => ({ default: m.R11AlphaWelcome })));

const EMAIL_ROUTE = '/api/alpha/email';

// The Worker's typed email refusals (worker/alpha.ts), plus `offline` when the request never reached it.
type EmailError = 'invalid_email' | 'rate_limited' | 'unavailable' | 'offline';
const EMAIL_ERROR_COPY: Record<EmailError, string> = {
  invalid_email: 'Enter a valid email address.',
  rate_limited: 'Too many tries from your network. Try again in a minute.',
  unavailable:
    'Email sign-up isn’t working right now. Try again later, or join with Discord.',
  offline: 'Couldn’t reach happier.dev. Check your connection and try again.',
};

// The Worker's Discord callback results (worker/alpha.ts). Anything else it might send reads as `unavailable`.
type DiscordReturn = 'joined' | AlphaOAuthError;
type GitHubReturn = DiscordReturn | 'no_verified_email';
const DISCORD_ERROR_COPY: Record<AlphaOAuthError, string> = {
  access_denied: 'Discord sign-in was cancelled, so nothing changed.',
  invalid_state: 'That Discord sign-in expired. Start it again from here.',
  unavailable:
    'Joining through Discord isn’t working right now. Try again later, or join by email.',
};

const GITHUB_ERROR_COPY: Record<Exclude<GitHubReturn, 'joined'>, string> = {
  access_denied: 'GitHub sign-in was cancelled, so nothing changed.',
  invalid_state: 'That GitHub sign-in expired. Start it again from here.',
  no_verified_email: 'Your GitHub account has no verified email address we can write to. Verify one on GitHub, or join by email.',
  unavailable: 'Joining through GitHub isn’t working right now. Try again later, or join by email.',
};

type EmailLinkStep = 'confirm' | 'unsubscribe';

const EMAIL_LINK_COPY = {
  confirm: { heading: 'Happier 0.3 Alpha', sub: 'Confirm that you want to receive Happier Alpha emails.' },
  unsubscribe: { heading: 'Leave the Alpha list?', sub: 'We’ll stop sending Happier 0.3 Alpha emails to this address. You can join again any time.' },
  confirmed: { heading: 'Email confirmed.', sub: 'You’re on the Happier Alpha email list.' },
  unsubscribed: { heading: 'Unsubscribed.', sub: 'You’ll no longer receive Happier Alpha emails.' },
  expired: { heading: 'Confirmation link expired.', sub: 'Enter your email below to get a new link.' },
  invalid: { heading: 'This email link is invalid.', sub: 'If you’re signing up, enter your email below to get a new link.' },
  unavailable: { heading: 'Email links are unavailable.', sub: 'Try opening the link from your inbox again later.' },
} satisfies Record<EmailLinkResult | EmailLinkStep, { heading: string; sub: string }>;

export type AlphaReturn =
  | { source: 'discord'; state: DiscordReturn }
  | { source: 'github'; state: GitHubReturn }
  | { source: 'email'; state: EmailLinkResult }
  | { source: 'email'; state: EmailLinkStep; token: string };

type EmailState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent'; email: string }
  | { kind: 'error'; error: EmailError };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function postAlphaEmail(
  email: string,
  website: string,
): Promise<EmailState> {
  let response: Response;
  try {
    response = await fetch(EMAIL_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, website }),
    });
  } catch {
    return { kind: 'error', error: 'offline' };
  }
  const body = (await response.json().catch(() => null)) as {
    state?: unknown;
    error?: unknown;
  } | null;
  if (response.ok && body?.state === 'confirm_sent')
    return { kind: 'sent', email };
  const error = body?.error;
  if (error === 'invalid_email' || error === 'rate_limited')
    return { kind: 'error', error };
  return { kind: 'error', error: 'unavailable' };
}

async function postEmailLink(step: EmailLinkStep, token: string): Promise<EmailLinkResult | 'offline'> {
  const confirm = step === 'confirm';
  const path = confirm ? CONFIRM_PATH : UNSUBSCRIBE_PATH;
  try {
    const response = await fetch(`${path}?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      // Unsubscribe uses the same RFC 8058 form as mail providers.
      body: confirm ? undefined : new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
    });
    if (response.ok) return confirm ? 'confirmed' : 'unsubscribed';
    if (response.status === 410) return 'expired';
    return response.status === 400 ? 'invalid' : 'unavailable';
  } catch {
    return 'offline';
  }
}

// Consume the callback result and its token once, preserving unrelated query parameters.
export function takeAlphaReturn(): AlphaReturn | null {
  const url = new URL(window.location.href);
  const raw = url.searchParams.get('alpha');
  const match = raw?.match(/^(discord|email|github)-(.*)$/);
  if (!match) return null;
  const [, source, result] = match;
  url.searchParams.delete('alpha');
  const token = source === 'email' && (result === 'confirm' || result === 'unsubscribe') ? url.searchParams.get('t') : null;
  if (token !== null) url.searchParams.delete('t');
  if (url.hash === '#alpha') url.hash = '';
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  if (source === 'email') {
    if (result === 'confirm' || result === 'unsubscribe') return token ? { source, state: result, token } : { source, state: 'invalid' };
    const state = Object.hasOwn(EMAIL_LINK_COPY, result) ? result as EmailLinkResult : 'invalid';
    return { source, state };
  }
  const state = result === 'joined' || result === 'access_denied' || result === 'invalid_state'
    ? result
    : 'unavailable';
  if (source === 'github') return { source, state: result === 'no_verified_email' ? result : state };
  return { source: 'discord', state };
}

// Discord's mark (simple-icons, CC0), in the text colour.
const DISCORD_SVG = (
  <svg
    className="wl-provider-mark"
    viewBox="0 0 24 24"
    width="18"
    height="18"
    aria-hidden="true"
  >
    <path
      fill="currentColor"
      d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"
    />
  </svg>
);

const CLOSE_SVG = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

export type R11AlphaDialogProps = {
  result: AlphaReturn | null;
  downloadLink: { href: string; hrefLang?: string };
  onClose: () => void;
};

export function R11AlphaDialog({
  result,
  downloadLink,
  onClose,
}: R11AlphaDialogProps) {
  const [email, setEmail] = useState('');
  const [emailState, setEmailState] = useState<EmailState>({ kind: 'idle' });
  // An email link starts at a confirmation step or shows the Worker's answer.
  const [emailLink, setEmailLink] = useState(result?.source === 'email' ? result.state : null);
  const [linkSubmit, setLinkSubmit] = useState<'idle' | 'sending' | 'offline'>('idle');
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const honeypotRef = useRef<HTMLInputElement>(null);

  const sent = emailState.kind === 'sent' ? emailState.email : null;
  const discord = result?.source === 'discord' ? result.state : null;
  const github = result?.source === 'github' ? result.state : null;
  const emailLinkStep = emailLink === 'confirm' || emailLink === 'unsubscribe' ? emailLink : null;
  const emailLinkToken = result?.source === 'email' && 'token' in result ? result.token : null;
  const emailDone = emailLink === 'confirmed' || emailLink === 'unsubscribed';
  const emailLinkCopy = emailLink && !sent ? EMAIL_LINK_COPY[emailLink] : null;
  const discordJoined = discord === 'joined';
  const githubJoined = github === 'joined';
  const githubError = github && github !== 'joined' ? github : null;
  const discordError = discord && discord !== 'joined' ? discord : null;
  const emailError = emailState.kind === 'error' ? emailState.error : null;
  const sending = emailState.kind === 'sending';

  const waiting = emailLink === 'confirm' && linkSubmit !== 'offline';
  const welcome = waiting || emailLink === 'confirmed' || githubJoined;

  // Focus moves into the dialog on open, stays inside while it is open, and returns to the trigger on close.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const focusTarget = githubJoined
      ? '#wl-title'
      : discordJoined || emailLinkStep
        ? '.wl-primary'
        : githubError
          ? '.wl-github'
          : discordError
            ? '.wl-discord'
            : emailDone ? '.wl-close' : 'input[type="email"]';
    if (dialog) return keepDialogFocus(dialog, focusTarget);
    // Runs once per opening, or when the welcome gives way to this dialog; the target depends only on how it was opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [welcome]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const trimmed = email.trim();
    if (!EMAIL_SHAPE.test(trimmed)) {
      setEmailState({ kind: 'error', error: 'invalid_email' });
      return;
    }
    setEmailState({ kind: 'sending' });
    const next = await postAlphaEmail(
      trimmed,
      honeypotRef.current?.value ?? '',
    );
    setEmailState(next);
    if (next.kind === 'sent') headingRef.current?.focus();
  };

  const submitEmailLink = async () => {
    if (!emailLinkStep || !emailLinkToken || linkSubmit === 'sending') return;
    setLinkSubmit('sending');
    const next = await postEmailLink(emailLinkStep, emailLinkToken);
    if (next === 'offline') {
      setLinkSubmit('offline');
      return;
    }
    setLinkSubmit('idle');
    setEmailLink(next);
    if (next === 'confirmed' || next === 'unsubscribed') closeRef.current?.focus();
    else headingRef.current?.focus();
  };

  const confirmed = useRef(false);
  useEffect(() => {
    if (emailLink !== 'confirm' || confirmed.current) return;
    confirmed.current = true;
    void submitEmailLink();
    // Once per opening: the click in the email was the decision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const heading = githubJoined
    ? 'You’re on the list.'
    : discordJoined
      ? 'You’re in.'
      : sent
        ? 'Check your inbox.'
        : 'Be first to try 0.3.';
  const confirmLine = sent ? (
    <>
      If you still need to confirm, open the link sent to <b>{sent}</b>.
    </>
  ) : null;
  const sub = githubJoined ? (
    'We’ll write to your GitHub email address when the alpha opens.'
  ) : discordJoined ? (
    <>
      You have the 0.3 Alpha role on the Happier Discord.
      {confirmLine ? <> {confirmLine}</> : null}
    </>
  ) : sent ? (
    confirmLine
  ) : (
    'Get an email when the alpha opens, or join our Discord with the 0.3 Alpha role.'
  );

  const emailForm = sent || githubJoined ? null : (
    <form className="wl-form" onSubmit={submit} noValidate aria-busy={sending}>
      <label className="sr" htmlFor="wl-email">
        Email address
      </label>
      <input
        id="wl-email"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@company.dev"
        value={email}
        readOnly={sending}
        aria-invalid={emailError === 'invalid_email' || undefined}
        aria-describedby={emailError ? 'wl-email-err' : undefined}
        onChange={(e) => {
          setEmail(e.target.value);
          if (emailError) setEmailState({ kind: 'idle' });
        }}
        required
      />
      {/* Honeypot: people never see or reach it; form-filling bots do, and the Worker then does nothing. */}
      <div className="wl-hp" aria-hidden="true">
        <label htmlFor="wl-website">Website</label>
        <input
          id="wl-website"
          ref={honeypotRef}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          defaultValue=""
        />
      </div>
      <button type="submit" className="btn btn--solid" disabled={sending}>
        {/* Both labels share one cell so the button keeps its width while sending. */}
                <span className="wl-swap">
                    <span aria-hidden={sending}>Join by email</span>
                    <span aria-hidden={!sending}>Sending…</span>
                </span>
      </button>
      {emailError ? (
        <p className="wl-err" id="wl-email-err" role="alert">
          {EMAIL_ERROR_COPY[emailError]}
        </p>
      ) : null}
    </form>
  );

  // The build sets VITE_ALPHA_GITHUB=1 once the Worker has the GitHub app's ALPHA_GITHUB_CLIENT_ID and secret.
  const showGitHub = import.meta.env.VITE_ALPHA_GITHUB === '1' && !sent && !githubJoined;
  const providerJoin = (
    <div className="wl-path">
      {showGitHub && githubError ? (
        <p className="wl-err" role="alert">
          {GITHUB_ERROR_COPY[githubError]}
        </p>
      ) : null}
      {discordError ? (
        <p className="wl-err" role="alert">
          {DISCORD_ERROR_COPY[discordError]}
        </p>
      ) : null}
      <div className={showGitHub ? 'wl-provider-buttons' : undefined}>
        {showGitHub ? (
          <a className="btn btn--ghost wl-github" href={alphaOAuthRoutes.github}>
            <GitHubMark className="wl-provider-mark" size={18} />
            Join with GitHub
          </a>
        ) : null}
        <a className="btn btn--ghost wl-discord" href={alphaOAuthRoutes.discord}>
          {DISCORD_SVG}
          {discordError ? 'Try Discord again' : 'Join with Discord'}
        </a>
      </div>
    </div>
  );

  if (welcome) return <Suspense fallback={<div className="wl-backdrop is-open" />}><R11AlphaWelcome waiting={waiting} onClose={onClose} /></Suspense>;

  return (
    <div
      className="wl-backdrop is-open"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="wl-dialog glass glass--strong"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wl-title"
        aria-describedby="wl-sub"
      >
        <div className="wl-top">
          <span className="alpha-pill">
            <i aria-hidden="true" />
            Happier 0.3 Alpha
          </span>
          <button
            type="button"
            className="wl-close"
            ref={closeRef}
            aria-label="Close"
            onClick={onClose}
          >
            {CLOSE_SVG}
          </button>
        </div>

        <div aria-live="polite">
          <h2 id="wl-title" ref={headingRef} tabIndex={-1}>
            {emailLinkCopy?.heading ?? heading}
          </h2>
          <p className="wl-sub" id="wl-sub">
            {emailLinkCopy?.sub ?? sub}
          </p>
        </div>

        {emailLinkStep ? (
          <div className="wl-acts">
            <div className="wl-path" aria-busy={linkSubmit === 'sending'}>
              {linkSubmit === 'offline' ? (
                <p className="wl-err" role="alert">
                  {EMAIL_ERROR_COPY.offline}
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn--solid wl-primary"
                disabled={linkSubmit === 'sending'}
                onClick={submitEmailLink}
              >
                {emailLinkStep === 'confirm' ? 'Confirm email' : (
                  <span className="wl-swap">
                    <span aria-hidden={linkSubmit === 'sending'}>Unsubscribe</span>
                    <span aria-hidden={linkSubmit !== 'sending'}>Unsubscribing…</span>
                  </span>
                )}
              </button>
            </div>
          </div>
        ) : emailDone ? null : discordJoined ? (
          <>
            <div className="wl-acts">
              <a
                className="btn btn--solid wl-primary"
                href={DISCORD_INVITE_URL}
                target="_blank"
                rel="noreferrer"
              >
                {DISCORD_SVG}
                Open Discord
              </a>
            </div>
            {emailForm ? (
              <>
                <p className="wl-or">
                  <span>Also by email</span>
                </p>
                {emailForm}
              </>
            ) : null}
          </>
        ) : sent || githubJoined ? (
          <div className="wl-acts">{providerJoin}</div>
        ) : (
          <>
            {emailForm}
            <p className="wl-or">
              <span>or</span>
            </p>
            {providerJoin}
          </>
        )}

        {!emailDone && (
          <p className="wl-foot">
            {sent ? (
              <button
                type="button"
                className="wl-reset"
                onClick={() => {
                  setEmailState({ kind: 'idle' });
                  window.requestAnimationFrame(() =>
                    dialogRef.current
                      ?.querySelector<HTMLInputElement>('#wl-email')
                      ?.focus(),
                  );
                }}
              >
                Use a different email
              </button>
            ) : null}
            <span>
              Want Happier now? <a {...downloadLink}>Use 0.2 today</a>
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
