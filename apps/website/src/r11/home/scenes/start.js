// Getting started, calm: the desktop app first, three lines, every other app. Shown once the alpha is out (home/html.js).
import { ANDROID_PLAY_URL, APP_STORE_URL, DESKTOP_PLATFORMS, WEB_APP_URL } from '../../../data/downloads';
import { detectPlatform } from '../../engines/downloads.js';
import { head } from '../../scenes/markup.js';

// Mac and Linux come in several builds, so they open the page that tells them apart.
const SYSTEMS = [['mac', 'Mac', '/download'], ['windows', 'Windows', DESKTOP_PLATFORMS.find((p) => p.id === 'win-x86_64').href], ['linux', 'Linux', '/download']];
const APPS = [['iPhone and iPad', APP_STORE_URL], ['Android', ANDROID_PLAY_URL], ['the browser', WEB_APP_URL]];
const external = (href) => (href.startsWith('http') ? ' target="_blank" rel="noopener"' : '');

export const html = ({ id }) => `${head({ id, h2: 'Up and running in a minute.', p: 'Get the desktop app on the computer with your code.' })}
  <div class="st"><p class="st__t">${SYSTEMS.map(([os, name, href], i) => `<a href="${href}" data-os="${os}"${i ? '' : ' data-on'}>Download for ${name}</a>`).join('')}</p>
    <ol><li><b>Open the app</b>It signs you in and connects this computer.</li><li><b>Scan the code</b>Your phone joins in one step.</li><li><b>Start an agent</b>The session is on every device.</li></ol>
    <p class="st__a" id="apps">Also for ${APPS.map(([name, href]) => `<a href="${href}"${external(href)}>${name}</a>`).join(' ')} <a href="/download">Servers and the command line</a></p></div>`;

export function mount(el) {
  const links = [...el.querySelectorAll('[data-os]')], mine = links.find((a) => a.dataset.os === detectPlatform()) ?? links[0]; // a phone or an unknown system sees the Mac, the most common computer here
  links.forEach((a) => a.toggleAttribute('data-on', a === mine));
}
