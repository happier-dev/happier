/*
 * The one Happier email layout. The confirmation email (confirmTemplate.ts) and every broadcast
 * (scripts/alpha-broadcast.mjs) render through renderEmail, so the header, typography, button, dark
 * mode and footer exist once.
 *
 * Colours are the website's tokens (src/r11/styles/lab.css), flattened to solid hex because mail clients
 * drop rgba and forced dark modes recolour it unpredictably. Light is the default: Gmail and Outlook
 * then invert it into a coherent dark email, and clients that support prefers-color-scheme (Apple Mail,
 * Outlook for Mac, iOS Mail) get the website's own dark palette instead.
 *
 * The header is the website's logotype (public/r11/assets/logotype-*.png), as two 2x PNGs in public/email/
 * whose URLs must never change, because sent emails keep pointing at them. Clients with a dark mode we can
 * detect (prefers-color-scheme, Outlook's [data-ogsc]) swap to the light-ink logotype. Everywhere else the
 * default shows: dark ink with a faint white outline that is invisible on the white card and keeps the
 * logotype legible where Gmail's apps and Outlook for Windows invert the email but not its images. With
 * images off, the alt text "Happier" stands in, styled like the wordmark.
 *
 * Authored content is plain HTML. renderEmail inlines the default typography into it (mail clients keep
 * inline styles, not stylesheets), plus three small conventions:
 *   <span class="dim">  the quieter second line of a heading, as on the website's hero
 *   <p class="note">    small print such as a link's lifetime
 *   <a class="button">  the primary action, rendered as a bulletproof button
 * Give every <img> a width attribute (502 fills the column): Outlook for Windows ignores max-width.
 */

import { DISCORD_INVITE_URL } from '../../src/data/community.ts';
import { GITHUB_REPO_URL } from '../../src/data/downloads.ts';

const light = {
  canvas: '#f7f7f8', // --bg-1
  card: '#ffffff', // --bg
  edge: '#e7e7e9', // --sheet-edge over --bg
  fg: '#111111',
  fg2: '#3f3f46',
  fg3: '#71717a',
  line: '#ebebec', // --line over --bg
  line2: '#dcdcde', // --line-2 over --bg
  fill: '#f4f4f5', // --bg-2
  sun: '#c56a00',
  btn: '#111111',
  onBtn: '#ffffff',
} as const;

const dark = {
  canvas: '#0c0b0a', // --bg
  card: '#131210', // --bg-1, the sheet
  edge: '#252422', // --sheet-edge over --bg-1
  fg: '#f2efe9',
  fg2: '#afaca8', // --fg-2 over --bg-1
  fg3: '#908e8a', // --fg-3 over --bg-1
  line: '#252421',
  line2: '#32312e',
  fill: '#1f1e1b', // --fill-2 over --bg-1
  sun: '#ffb14a',
  btn: '#f2efe9',
  onBtn: '#0c0b0a',
} as const;

// Outlook for Windows' Word engine otherwise treats line-height as a minimum.
const exact = (style: string) => style.replace(/(^|;)line-height:/g, '$1mso-line-height-rule:exactly;line-height:');

const SANS = `Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
const MONO = `'JetBrains Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace`;

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) => `&#${character.charCodeAt(0)};`,
  );
}

// Default typography for authored content, as inline styles.
const prose: Record<string, string> = Object.fromEntries(Object.entries({
  h1: `margin:0 0 16px;font-family:${SANS};font-size:30px;line-height:36px;font-weight:400;letter-spacing:-0.03em;color:${light.fg}`,
  h2: `margin:36px 0 10px;font-family:${SANS};font-size:20px;line-height:28px;font-weight:500;letter-spacing:-0.02em;color:${light.fg}`,
  h3: `margin:28px 0 8px;font-family:${SANS};font-size:16px;line-height:24px;font-weight:600;letter-spacing:-0.01em;color:${light.fg}`,
  p: `margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:26px;color:${light.fg2}`,
  ul: `margin:0 0 16px;padding:0 0 0 22px;font-family:${SANS};font-size:16px;line-height:26px;color:${light.fg2}`,
  ol: `margin:0 0 16px;padding:0 0 0 22px;font-family:${SANS};font-size:16px;line-height:26px;color:${light.fg2}`,
  li: 'margin:0 0 6px;padding:0 0 0 2px',
  blockquote: `margin:0 0 16px;padding:0 0 0 16px;border-left:2px solid ${light.line2};font-family:${SANS};font-size:16px;line-height:26px;color:${light.fg2}`,
  a: `color:${light.fg};text-decoration:underline;text-decoration-color:${light.line2};text-underline-offset:3px`,
  strong: `font-weight:600;color:${light.fg}`,
  b: `font-weight:600;color:${light.fg}`,
  code: `font-family:${MONO};font-size:13.5px;padding:1px 5px;border-radius:5px;background-color:${light.fill};color:${light.fg}`,
  img: `display:block;box-sizing:border-box;max-width:100%;height:auto;margin:8px 0 24px;border:1px solid ${light.line};border-radius:12px`,
  hr: `margin:32px 0;border:0;border-top:1px solid ${light.line};height:0`,
}).map(([tag, style]) => [tag, exact(style)]));
const note = exact(`margin:0 0 16px;font-family:${SANS};font-size:13.5px;line-height:21px;color:${light.fg3}`);
const noteLink = `color:${light.fg3};text-decoration:underline;text-decoration-color:${light.line2};text-underline-offset:3px`;
const pre = exact(
  `margin:0 0 20px;padding:14px 16px;border:1px solid ${light.line};border-radius:10px;background-color:${light.canvas};` +
  `font-family:${MONO};font-size:13px;line-height:21px;color:${light.fg};white-space:pre-wrap;word-break:break-word`);

function withStyle(
  attributes: string,
  style: string,
  className?: string,
): string {
  let result = attributes;
  if (className) {
    result = /\sclass="/.test(result)
      ? result.replace(/\sclass="/, ` class="${className} `)
      : `${result} class="${className}"`;
  }
  // Authored inline styles come after the defaults, so they win.
  return /\sstyle="/.test(result)
    ? result.replace(/\sstyle="/, ` style="${style};`)
    : `${result} style="${style}"`;
}

function buttonHtml(href: string, label: string): string {
  // Mark Robbins' bulletproof button: real padding everywhere, and Outlook's Word engine gets its height
  // from mso-text-raise and its width from the em-space spacers.
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td>` +
    `<a href="${href}" class="hb-btn" style="display:inline-block;padding:12px 18px;border-radius:10px;background-color:${light.btn};` +
    `font-family:${SANS};font-size:15px;mso-line-height-rule:exactly;line-height:20px;font-weight:500;letter-spacing:-0.012em;color:${light.onBtn};text-decoration:none;text-underline-color:${light.btn};mso-padding-alt:0">` +
    `<!--[if mso]><i style="mso-font-width:120%;mso-text-raise:18pt" hidden>&emsp;</i><span style="mso-text-raise:9pt"><![endif]-->` +
    `${label}` +
    `<!--[if mso]></span><i style="mso-font-width:120%" hidden>&emsp;&#8203;</i><![endif]--></a></td></tr></table>`
  );
}

/** Inlines the default typography into authored HTML. */
export function styleContent(html: string): string {
  return (
    html
      // Code blocks first: their inner <code> must not pick up the inline-code chip.
      .replace(
        /<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi,
        (_, attributes: string, body: string) =>
          `<pre${withStyle(attributes, pre)}>${body.replace(/<\/?code\b[^>]*>/gi, '')}</pre>`,
      )
      .replace(
        /<span class="dim">/gi,
        `<span class="hb-dim" style="color:${light.fg3}">`,
      )
      .replace(
        /<p class="note"([^>]*)>([\s\S]*?)<\/p>/gi,
        (_, attributes: string, body: string) =>
          `<p${withStyle(attributes, note, 'hb-note')}>${body.replace(
            /<a\b([^>]*)>/gi,
            (_link, link: string) => `<a${withStyle(link, noteLink, 'hb-link3')}>`,
          )}</p>`,
      )
      .replace(
        /<(h1|h2|h3|p|ul|ol|li|blockquote|a|strong|b|code|img|hr)\b(?![^>]*class="hb-)([^>]*?)(\/?)>/gi,
        (_, tag: string, attributes: string, close: string) => {
          const name = tag.toLowerCase();
          // Outlook for Windows sizes an image by its width attribute; everywhere else it is fluid up to that width.
          const width = name === 'img' ? /\swidth="(\d+)"/.exec(attributes)?.[1] : undefined;
          const style = width ? `${prose.img};width:100%;max-width:${width}px` : prose[name];
          return `<${tag}${withStyle(attributes, style, name === 'h1' ? 'hb-h1' : undefined)}${close}>`;
        },
      )
      .replace(
        /<a\b([^>]*\bclass="[^"]*\bbutton\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi,
        (_, attributes: string, label: string) =>
          buttonHtml(
            /\shref="([^"]*)"/.exec(attributes)?.[1] ?? '#',
            label.replace(/<[^>]+>/g, ''),
          ),
      )
  );
}

// Dark palette, logotype swap and phone layout. Inline styles win over a stylesheet, so every rule is
// !important. [data-ogsc]/[data-ogsb] are the hooks Outlook.com, new Outlook and the Outlook apps add when
// they apply their dark mode. The phone layout sits in its own block, so a client that discards a whole
// block over a rule it rejects (Gmail does this on parse errors) still gets it. Outlook for Windows never
// sees the web font (it would fall back to Times New Roman) and gets a system font instead.
function styles(origin: string): string {
  const scheme = (prefix: string) => `
${prefix}.hb-canvas{background-color:${dark.canvas}!important}
${prefix}.hb-card{background-color:${dark.card}!important;border-color:${dark.edge}!important;background-image:radial-gradient(80% 60% at 0 0,rgba(255,177,74,0.07),rgba(255,177,74,0) 70%)!important}
${prefix}.hb-prose h1,${prefix}.hb-prose h2,${prefix}.hb-prose h3,${prefix}.hb-prose strong,${prefix}.hb-prose b,${prefix}.hb-prose a,${prefix}.hb-prose code,${prefix}.hb-prose pre{color:${dark.fg}!important}
${prefix}.hb-prose p,${prefix}.hb-prose ul,${prefix}.hb-prose ol,${prefix}.hb-prose blockquote,${prefix}.hb-fg2{color:${dark.fg2}!important}
${prefix}.hb-prose .hb-dim,${prefix}.hb-prose .hb-note,${prefix}.hb-fg3{color:${dark.fg3}!important}
${prefix}.hb-prose a{text-decoration-color:${dark.line2}!important}
${prefix}.hb-prose a.hb-link3{color:${dark.fg3}!important}
${prefix}.hb-prose code{background-color:${dark.fill}!important}
${prefix}.hb-prose pre{background-color:${dark.canvas}!important;border-color:${dark.line}!important}
${prefix}.hb-prose img,${prefix}.hb-prose hr{border-color:${dark.line}!important}
${prefix}.hb-prose blockquote,${prefix}.hb-pill{border-color:${dark.line2}!important}
${prefix}.hb-dot{color:${dark.sun}!important}
${prefix}.hb-prose a.hb-btn{background-color:${dark.btn}!important;color:${dark.onBtn}!important;text-decoration:none!important}
${prefix}.hb-logo-light{display:none!important}
${prefix}.hb-logo-dark{display:block!important;max-height:none!important}`;
  return `<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;font-feature-settings:'cv11','ss01','ss03'}
table,td{mso-table-lspace:0pt;mso-table-rspace:0pt}
img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font:inherit!important}
.hb-prose a.hb-btn{text-decoration:none!important}
@media (max-width:520px){
.hb-outer{padding:12px 10px 32px!important}
.hb-card{padding:28px 24px 24px!important;border-radius:20px!important}
.hb-foot{padding:20px 25px 0!important}
.hb-prose .hb-h1{font-size:26px!important;line-height:32px!important}
}
</style>
<style>
@media (prefers-color-scheme:dark){${scheme('')}
}
${scheme('[data-ogsc] ')}${scheme('[data-ogsb] ')}
</style>
<!--[if !mso]><!--><style>@font-face{font-family:'Inter';font-style:normal;font-weight:400 700;src:url('${origin}/fonts/inter-latin-var.woff2') format('woff2')}</style><!--<![endif]-->
<!--[if mso]><style>table,td,p,a,span,h1,h2,h3,ul,ol,li,blockquote,strong,b{font-family:'Segoe UI',Arial,sans-serif!important}pre,code{font-family:Consolas,'Courier New',monospace!important}</style><![endif]-->`;
}

function footer(origin: string, unsubscribeUrl?: string): string {
  const host = escapeHtml(new URL(origin).host);
  const link = (href: string, label: string) =>
    `<a href="${href}" class="hb-fg2" style="color:${light.fg2};text-decoration:underline;text-decoration-color:${light.line2};text-underline-offset:3px">${label}</a>`;
  const small = exact(`margin:0 0 6px;font-family:${SANS};font-size:12.5px;line-height:19px;color:${light.fg3}`);
  const reason = unsubscribeUrl
    ? `<p class="hb-fg3" style="${small}">You’re receiving this because you joined the Happier 0.3 Alpha list. ${link(escapeHtml(unsubscribeUrl), 'Unsubscribe')}</p>`
    : '';
  return `${reason}<p class="hb-fg3" style="${small}">Happier · ${link(escapeHtml(origin), host)} · ${link(GITHUB_REPO_URL, 'GitHub')} · ${link(DISCORD_INVITE_URL, 'Discord')}</p>`;
}

export type EmailInput = {
  /** The site the email links back to and loads its logotype and font from. */
  origin: string;
  subject: string;
  /** The inbox preview line. */
  preheader: string;
  /** Authored content, styled by styleContent. */
  html: string;
  /** The plain-text part. The layout appends the same footer the HTML carries. */
  text?: string;
  /** Broadcasts carry a visible unsubscribe link; the confirmation email does not. */
  unsubscribeUrl?: string;
};

export function renderEmail(input: EmailInput & { text: string }): { html: string; text: string };
export function renderEmail(input: EmailInput): { html: string; text?: string };
export function renderEmail({
  origin,
  subject,
  preheader,
  html,
  text,
  unsubscribeUrl,
}: EmailInput) {
  const home = escapeHtml(origin);
  const logo = (file: string, cls: string, style: string) =>
    `<img src="${escapeHtml(`${origin}/email/${file}`)}" class="${cls}" width="114" height="28" alt="Happier" style="${style};width:114px;height:28px;border:0;` +
    exact(`font-family:${SANS};font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.035em`) + '">';
  // Pads the preview so clients do not pull the wordmark or body text in after the preheader.
  const previewPad = '&#847;&zwnj;&nbsp;'.repeat(48);
  const page = `<!doctype html>
<html lang="en" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
${styles(origin)}
</head>
<body class="hb-canvas" style="margin:0;padding:0;background-color:${light.canvas}">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all" aria-hidden="true">${escapeHtml(preheader)}${previewPad}</div>
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(subject)}" lang="en" dir="ltr">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="hb-canvas" bgcolor="${light.canvas}" style="background-color:${light.canvas}">
<tr><td align="center" class="hb-outer" style="padding:40px 16px 48px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">
<tr><td class="hb-card hb-prose" bgcolor="${light.card}" style="padding:36px 48px 32px;background-color:${light.card};border:1px solid ${light.edge};border-radius:24px;text-align:left">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 40px"><tr>
<td style="padding:0;vertical-align:middle"><a href="${home}" style="display:block;text-decoration:none">${logo('logotype-on-light.png', 'hb-logo-light', `display:block;color:${light.fg}`)}<!--[if !mso]><!-->${logo('logotype-on-dark.png', 'hb-logo-dark', `display:none;max-height:0;overflow:hidden;color:${dark.fg}`)}<!--<![endif]--></a></td>
<td style="padding:0 0 0 12px;vertical-align:middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="hb-pill hb-fg2" style="padding:4px 10px 5px 9px;border:1px solid ${light.line2};border-radius:999px;font-family:${SANS};font-size:12px;mso-line-height-rule:exactly;line-height:14px;font-weight:500;color:${light.fg2};white-space:nowrap"><span class="hb-dot" style="color:${light.sun};font-size:9px;line-height:14px;vertical-align:1px">&#9679;</span>&nbsp; 0.3 Alpha</td></tr></table></td>
</tr></table>
${styleContent(html)}
</td></tr>
<tr><td class="hb-foot" style="padding:24px 49px 0;text-align:left">${footer(origin, unsubscribeUrl)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body>
</html>`;

  const textFooter = [
    unsubscribeUrl
      ? `You’re receiving this because you joined the Happier 0.3 Alpha list.\nUnsubscribe: ${unsubscribeUrl}\n`
      : '',
    `Happier · ${origin}`,
  ].join('');
  return {
    html: page,
    text:
      text === undefined ? undefined : `${text.trim()}\n\n-- \n${textFooter}\n`,
  };
}
