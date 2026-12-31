import { useLayoutEffect, useRef } from 'react';
import { alphaOAuthRoutes } from '../../../worker/alphaOAuth';
import { keepDialogFocus } from './keepDialogFocus';
import styles from '../styles/alpha-welcome.css?inline'; // with this module only: every other stylesheet here is part of every page's first load

/*
 * What somebody sees who is on the 0.3 Alpha list: the website goes out of focus, and the first stamp of the edition is theirs.
 * While the confirmation is on its way the stamp lies there without a postmark; the answer brings the postmark down.
 * Everything that isn't a word is decoration, and stands still for people who asked for less motion.
 */

const BITS = Array.from({ length: 44 }, (_, i) => {
  const r = (n: number) => { const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return x - Math.floor(x); };
  const turn = r(1) * Math.PI * 2, far = 24 + r(2) * 34;
  return { '--x': `${(Math.cos(turn) * far * 1.25).toFixed(1)}vmax`, '--y': `${(Math.sin(turn) * far * 0.8).toFixed(1)}vmax`, '--r': `${Math.round(r(3) * 900 - 450)}deg`, '--s': (0.6 + r(4) * 0.9).toFixed(2), '--d': `${Math.round(r(5) * 120)}ms`, '--c': ['#f5a742', '#1f8f74', '#8fdcd6', '#5a7be0', '#f08aa6', '#d8cff7', '#ffd34d'][i % 7] } as React.CSSProperties;
});
const STARS = [[26, 34], [58, 18], [92, 44], [131, 22], [172, 38], [204, 20], [40, 78], [196, 82], [110, 12], [150, 66]];

export function R11AlphaWelcome({ waiting, onClose }: { waiting: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (dialog.current ? keepDialogFocus(dialog.current, '.aw__go') : undefined), []);
  const day = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).toUpperCase();
  return (
    <div className="aw" data-at={waiting ? 'waiting' : 'in'} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <style>{styles}</style>
      <div ref={dialog} className="aw__in" role="dialog" aria-modal="true" aria-labelledby="wl-title" aria-describedby="wl-sub">
        <div className="aw__art" aria-hidden="true">
          {waiting ? null : <div className="aw__bits">{BITS.map((style, i) => <i key={i} style={style} />)}</div>}
          <div className="aw__stamp">
            <div className="aw__paper">
              <svg viewBox="0 0 230 300">
                <defs>
                  <linearGradient id="aw-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2b2f78" /><stop offset=".5" stopColor="#b2578f" /><stop offset=".78" stopColor="#ff9a6b" /></linearGradient>
                  <radialGradient id="aw-sun"><stop offset="0" stopColor="#fff3c4" /><stop offset=".55" stopColor="#ffd34d" /><stop offset="1" stopColor="#ffb93d" /></radialGradient>
                </defs>
                <path d="M0 0h230v300H0z" fill="url(#aw-sky)" />
                <g fill="#fff">{STARS.map(([x, y], i) => <circle key={i} cx={x} cy={y + 60} r={i % 3 ? 1.3 : 2} />)}</g>
                <g transform="translate(0 -28)"><g className="aw__rise">
                  <g className="aw__rays" stroke="#ffe08a" strokeWidth="5" strokeLinecap="round">{Array.from({ length: 12 }, (_, i) => <path key={i} d="M115 98v-15" transform={`rotate(${i * 30} 115 170)`} />)}</g>
                  <circle cx="115" cy="170" r="58" fill="url(#aw-sun)" />
                  <g className="aw__face" fill="none" stroke="#3a1f2c" strokeWidth="6" strokeLinecap="round"><path d="M96 160v7M134 160v7" /><path d="M91 182q24 24 48 0" /></g>
                </g></g>
                <path d="M0 232l38-24 30 16 44-24 40 26 30-16 48 28v62H0z" fill="#6b3a78" />
                <path d="M0 250q60-28 118-6t112-8v64H0z" fill="#38245c" />
              </svg>
              <b>0.3</b>
              <span>Alpha · First edition</span>
            </div>
          </div>
          {waiting ? null : (
            <svg className="aw__mark" viewBox="0 0 190 190">
              <defs><path id="aw-ring" d="M95 95m-69 0a69 69 0 1 1 138 0a69 69 0 1 1-138 0" /></defs>
              <g fill="none" stroke="currentColor"><circle cx="95" cy="95" r="90" strokeWidth="5" /><circle cx="95" cy="95" r="57" strokeWidth="3.500" /></g>
              <text><textPath href="#aw-ring" textLength="426">ON THE LIST · HAPPIER 0.3 ALPHA · </textPath></text>
              <text x="95" y="92" textAnchor="middle" className="aw__day">{day}</text>
              <path d="M76 114l13 13 26-29" fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </div>
        <div className="aw__say" aria-live="polite">
          <h2 id="wl-title" tabIndex={-1}>{waiting ? 'One moment…' : 'You’re on the list.'}</h2>
          <p id="wl-sub">{waiting ? 'We’re confirming your email address.' : 'We’ll write to you as soon as the 0.3 Alpha opens. There is nothing else you need to do.'}</p>
        </div>
        <div className="aw__do">
          <button type="button" className="btn btn--solid aw__go" onClick={onClose}>{waiting ? 'Close' : 'Back to the website'}</button>
          {waiting ? null : <a className="btn btn--ghost" href={alphaOAuthRoutes.discord}>Join with Discord, too</a>}
        </div>
      </div>
    </div>
  );
}
