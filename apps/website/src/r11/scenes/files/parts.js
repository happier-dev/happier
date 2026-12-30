// What the Files page draws the app with: the editor as it stands on a computer, and on a phone with its key row and Save. Measured on
// the app's captures (public/r11/assets/lab/files, media/files). Colours in a line of code are written as <i k> (keyword), s (string),
// t (type), f (function), n (number), c (comment).
import { icon } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';

const KIND = { tsx: ['TSX', '#3178c6'], ts: ['TS', '#3178c6'], css: ['CSS', '#7a4fc9'], md: ['MD', '#6d6d72'], json: ['{ }', '#a8842c'], sh: ['SH', '#3c8a55'], jpg: ['JPG', '#c2577a'], pdf: ['PDF', '#c9402f'], mp4: ['MP4', '#c96f35'], svg: ['SVG', '#d08a1f'], mp3: ['MP3', '#2f8f8a'], xlsx: ['XLS', '#2f8a4c'], Caddyfile: ['CF', '#2f8fa8'] };
/** The small coloured square in front of a file's name. */
export const badge = (name) => { const [text, hue] = KIND[name.split('.').pop()] ?? ['TXT', '#6d6d72']; return `<i class="fw-b" style="--c:${hue}">${text}</i>`; };
export const code = (lines, on = -1) => `<ol class="fw-c">${lines.map((l, i) => `<li${i === on ? ' data-on' : ''}>${l || ' '}</li>`).join('')}</ol>`;
/** The open file: its tab, its name with where it is, what may stand over it (`bar`), and the text. */
export const paneHTML = ({ name, path, state = 'Saved', bar = '', body }) => `<div class="fw-tab">${badge(name)}<b>${name}</b><i></i></div><div class="fw-h">${badge(name)}<b>${name}</b><span>${path}</span><em>${state}</em>${icon('search', 17)}${icon('more', 17)}</div>${bar}<div class="fw-body">${body}</div>`;
export const treeHTML = (computer, files, on) => `<p>${icon('monitor', 15)}<b>${computer}</b></p><ul>${files.map((f) => `<li${f === on ? ' data-on' : ''}>${f.endsWith('/') ? icon('folder', 15) : badge(f)}<span>${f}</span></li>`).join('')}</ul>`;
const KEYS = ['Tab', '⇤', '(', ')', '{', '}'];
export const phoneHTML = ({ name, sub, body }) => deviceHTML(screenOf('session-view-phone'), `<div class="fp"><div class="fp-h"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span><b>${name}</b><small>${sub}</small></span><em>Editing</em></div><div class="fp-b">${body}</div><div class="fp-k">${KEYS.map((k) => `<span>${k}</span>`).join('')}<b>Save</b></div></div>`);
export const picture = (svg, w, h) => { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}"`))}`; return im.decode().then(() => im, () => im); };
