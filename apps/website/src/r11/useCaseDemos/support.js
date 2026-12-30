// What /use-cases/it-support proves its steps with where no capture exists: the Temporary computer step of New Session (its words are the app's
// own, `temporaryComputer` in apps/ui/sources/text/translations/en.ts) and Happier Runner on the other computer (shared/happierRunner.js).
import { btn, group, row } from '../engines/aui.js';
import { runnerReview, RUNNER_STOP_HTML } from '../shared/happierRunner.js';

const labelled = (label, html) => `<div role="img" aria-label="${label}"><div aria-hidden="true">${html.replace(/ aria-label="[^"]*"/, '')}</div></div>`;

export default {
  'support/package': `<div class="aui aui--sheet" role="img" aria-label="Preparing a package for a temporary Windows computer: they pick the folder, the package expires in 24 hours, then Save or share package."><div class="aui-body" aria-hidden="true">
    <div class="aui-sheet__h"><b>Temporary Windows computer</b><small>Verified Happier Runner package</small></div>
    ${group({ rows: [row({ title: 'Computer platform', sub: 'Windows · x64', chev: true }), row({ title: 'Starting folder', sub: 'They choose the folder', chev: true }), row({ title: 'Package expiry', sub: 'In 24 hours', chev: true })] })}
    <div class="aui-acts">${btn('Save or share package', 'primary')}</div></div></div>`,
  'support/runner': labelled('Happier Runner on his computer: Ines Moreno asks, with Claude Code, to find out why the photo program doesn’t open. Her key is sealed. Allow or Decline.', runnerReview({ who: 'Ines Moreno', home: 'Moreno IT', folder: '~/Pictures', agent: 'Claude Code', secret: 'SUPPORT_API_KEY', prompt: 'The photo program closes as soon as it opens. Find out why and fix it. Don’t touch the photos.' })),
  'support/stop': labelled('Happier Runner while the agent works: Stopping ends the Session on this computer and revokes this Runner’s access. Keep open or Stop Session.', RUNNER_STOP_HTML),
};
