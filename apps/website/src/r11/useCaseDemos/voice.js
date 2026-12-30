// What /use-cases/voice-colleague proves a step with where no capture exists: the updates panel of a session with Include in Voice on. Its words are
// the app's own (apps/ui/sources/text/translations/sessionFollowTranslations.shared.ts).
import { group, row, toggle } from '../engines/aui.js';

export default {
  'voice/include': `<div class="aui aui--sheet" role="img" aria-label="Get updates from this session: Include in Voice is on, and one notification when it next needs you."><div class="aui-body" aria-hidden="true">
    <div class="aui-sheet__h"><b>Get updates from this session</b><small>Relay retry with backoff · devbox</small></div>
    ${group({ rows: [row({ title: 'Include in Voice', sub: 'Voice can keep this session in context.', right: toggle(true) }), row({ title: 'Notify me once', sub: 'When it next needs you', chev: true })] })}</div></div>`,
};
