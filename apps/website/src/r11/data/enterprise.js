// /enterprise demos: one project, Northstar Checkout, as each role sees it (#workspace, aui.js recreations of the real
// surfaces), and the Teams page's shared-session demo (#together). Rendered by pages/R11EnterprisePage.tsx and armed by
// R11AgentsIsland (tabs through editorialHydrate armTabs, the session demo through mountTogether).
import * as A from '../engines/aui.js';
import { togetherHTML, mountTogether } from '../scenes/teams/session-demo.js';

// Code: Team Sessions across the project, so people see who is fixing what before they start; #together then shows one of
// those sessions being steered.
const ROLE_CODE = A.sheet('Team sessions', 'Northstar Checkout · shared work you can open', `
  ${A.group({ title: 'Active now', rows: [
    A.row({ g: 'm:claude', title: 'Apple Pay sheet on iPhone', sub: 'Responsible: Priya Nair', meta: 'Running' }),
    A.row({ g: 'm:codex', title: 'Tax rounding in the cart', sub: 'Responsible: Ben Ortiz', meta: 'Running' }),
    A.row({ g: 'm:claude', title: 'Faster order lookup', sub: 'Responsible: Jules Chen', meta: 'Idle' }),
    A.row({ g: 'branch', title: 'Review: saved cards at checkout', sub: 'Responsible: Ana Ruiz · Codex and CodeRabbit, 2 findings', meta: 'Needs you' }),
  ] })}`);
const ROLE_DESIGN = A.sheet('Checkout redesign', 'Design · Northstar Checkout', `
  ${A.group({ title: 'Client preview', desc: 'A frozen copy at a stable link. Comments need no sign-up.', rows: [
    A.row({ g: 'globe', title: 'Preview v3', sub: 'Frozen · opened 14 times', right: A.btn('Copy link') }),
    A.row({ g: 'chat', title: '4 client comments', sub: '“Keep the total visible on phones.”', meta: 'Unread' }),
  ] })}
  ${A.group({ title: 'Hand off', rows: [A.row({ g: 'terminal', title: 'Send 2 frames to a session', sub: 'Fix checkout layout · Jules Chen', chev: true })] })}`);
const ROLE_GROWTH = A.sheet('Checkout is faster now', 'Social draft · from Checkout hero v3', `
  ${A.group({ title: 'Publishing', rows: [
    A.row({ g: 'clock', title: 'LinkedIn and X', sub: 'Thursday 10:00', meta: 'Scheduled' }),
    A.row({ g: 'shield', title: 'Waiting for approval', sub: 'Maya Park' }),
  ] })}
  ${A.group({ title: 'After the deploy', rows: [
    A.row({ g: 'search', title: 'SEO crawl', sub: '2 findings on /checkout', chev: true }),
    A.row({ g: 'chart', title: 'Search Console', sub: 'Checkout clicks this week', meta: '+12%' }),
  ] })}`);
const ROLE_DEPLOY = A.sheet('Release 2.4', 'Northstar Checkout · deployed to shop-prod', `
  ${A.group({ title: 'Before and after this deploy', rows: [
    A.row({ g: 'activity', title: 'Checkout p95', meta: '1.2 s → 1.9 s' }),
    A.row({ g: 'chart', title: 'Conversion', meta: '3.1% → 3.0%' }),
    A.row({ g: 'circleCheck', title: 'Uptime checks', meta: '3 of 3 passing' }),
  ] })}
  ${A.group({ rows: [A.row({ g: 'm:claude', title: 'Diagnosis session started', sub: 'Claude Code compares traces from before and after', chev: true })] })}`);

const workspaceRoles = {
    id: 'workspace',
    railLabel: 'Northstar Checkout, by role',
    items: [
        {
            id: 'code',
            icon: 'terminal',
            label: 'Code',
            title: 'See who is fixing what before you start',
            text: 'Share live coding sessions, see who is responsible for each fix and review incoming pull requests, so two people never fix the same bug. Steer a teammate’s agent without taking over their laptop.',
            pic: { html: ROLE_CODE, ar: 1.3, w: 540, alt: 'Team sessions for Northstar Checkout: three fixes, each with the person responsible, and a pull request review that needs you.' },
            cap: 'Every shared fix shows who is responsible, and the review that needs you is in the same list.',
            palette: 'daybreak',
        },
        {
            id: 'design',
            icon: 'palette',
            label: 'Design',
            title: 'Explore with agents, show the client, hand frames to code',
            text: 'Explore layouts with agents on a shared canvas, publish frozen client previews at a stable link, collect comments without sign-up and hand chosen frames straight to a coding session.',
            pic: { html: ROLE_DESIGN, ar: 1.3, w: 540, alt: 'Checkout redesign: a frozen client preview with four comments, and two frames ready to send to a coding session.' },
            cap: 'The client comments on a frozen preview; the chosen frames go to a coding session.',
            palette: 'aurora',
        },
        {
            id: 'growth',
            icon: 'chart',
            label: 'Marketing & data',
            title: 'Launch it, then read what search and analytics say',
            text: 'Draft social posts from reusable frames, run post-deploy SEO crawls, connect Google Search Console and read product analytics in the same workspace.',
            pic: { html: ROLE_GROWTH, ar: 1.3, w: 540, alt: 'A social draft made from a design frame, scheduled and waiting for approval, beside an SEO crawl and Search Console clicks.' },
            cap: 'A post made from a design frame waits for approval before it goes out.',
            palette: 'glacier',
        },
        {
            id: 'deploy',
            icon: 'rocket',
            label: 'Deployments & servers',
            title: 'Ship, compare, and hand a failure to an agent',
            text: 'Deploy to your own servers or connected cloud targets, watch uptime checks, compare metrics before and after a release and hand failures directly to an agent.',
            pic: { html: ROLE_DEPLOY, ar: 1.3, w: 540, alt: 'Release 2.4: checkout p95 rose from 1.2 to 1.9 seconds after the deploy, and a diagnosis session started.' },
            cap: 'Happier compares before and after the deploy and starts a diagnosis.',
            palette: 'indigo',
        },
    ],
};

// Home Activity (#home-activity): admitted Team, administration and confirmed Machine events, each with its actor, resource,
// action and outcome, filterable by source. Shared .aui sheet (segmented filter, ItemGroup rows, tabular meta).
const HOME_ACTIVITY = A.sheet('Activity', 'Northstar Home · today', `
  ${A.seg(['All', 'Teams', 'Home', 'Machines'], 0)}
  ${A.group({ rows: [
    A.row({ g: 'user', title: 'Maya Park invited Ben Ortiz', sub: 'Team Release Engineering · invitation', meta: 'Done' }),
    A.row({ g: 'sliders', title: 'Dana Lee turned off public links', sub: 'Home settings', meta: 'Done' }),
    A.row({ g: 'server', title: 'Jules Chen enrolled build-03', sub: 'Machine · confirmed by the machine', meta: 'Done' }),
    A.row({ g: 'shield', title: 'Ben Ortiz changed an Action policy', sub: 'Deploy to production · Team owner only', meta: 'Refused' }),
  ] })}`);

export default { workspaceRoles, togetherHTML, mountTogether, HOME_ACTIVITY };
