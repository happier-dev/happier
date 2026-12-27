// Getting started, calm: one command, three lines, every app.
import { ANDROID_PLAY_URL, APP_STORE_URL, DESKTOP_PLATFORMS, INSTALL_COMMAND_UNIX, INSTALL_COMMAND_WINDOWS, WEB_APP_URL } from '../../../data/downloads';
import { detectPlatform } from '../../engines/downloads.js';
import { head } from '../../scenes/markup.js';
import { press, set } from '../../scenes/scene.js';

const SYSTEMS = [['mac', 'macOS', INSTALL_COMMAND_UNIX], ['linux', 'Linux', INSTALL_COMMAND_UNIX], ['windows', 'Windows', INSTALL_COMMAND_WINDOWS]];
// Mac and Linux come in several builds, so they open the page that tells them apart.
const APPS = [['Mac', '/download'], ['Windows', DESKTOP_PLATFORMS.find((p) => p.id === 'win-x86_64').href], ['Linux', '/download'], ['iPhone and iPad', APP_STORE_URL], ['Android', ANDROID_PLAY_URL]];
const external = (href) => (href.startsWith('http') ? ' target="_blank" rel="noopener"' : '');

export const html = ({ id }) => `${head({ id, h2: 'Up and running in a minute.', p: `One command on the computer with your code. Or <a href="${WEB_APP_URL}"${external(WEB_APP_URL)}>open the web app</a> and install nothing.` })}
  <div class="st"><div class="st__t" role="group" aria-label="Your system">${SYSTEMS.map(([, name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div>
    <p class="st__c"><code>${SYSTEMS[0][2]}</code><button type="button" data-copy="${SYSTEMS[0][2]}" aria-label="Copy the install command"><span class="label">Copy</span></button></p>
    <ol><li><b>Install</b>Setup opens by itself and signs you in.</li><li><b>Scan the code</b>Your phone joins in one step.</li><li><b>Type <code>happier claude</code></b>The session is on every device.</li></ol>
    <p class="st__a" id="apps">Get the app for ${APPS.map(([name, href]) => `<a href="${href}"${external(href)}>${name}</a>`).join(' ')}</p></div>`;

export function mount(el) {
  const systems = [...el.querySelectorAll('.st__t button')], command = el.querySelector('.st__c code'), copy = el.querySelector('[data-copy]'); // home.js arms every [data-copy]
  const pick = (i) => { press(systems, i); set(command, SYSTEMS[i][2]); copy.dataset.copy = SYSTEMS[i][2]; }; systems.forEach((b, i) => { b.onclick = () => pick(i); });
  pick(Math.max(0, SYSTEMS.findIndex(([os]) => os === detectPlatform()))); // a phone or an unknown system sees macOS, the most common computer here
}
