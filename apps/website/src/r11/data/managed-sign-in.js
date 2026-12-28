// Company sign-in (/features/managed-sign-in): connect it once, people get in with the account they have, and are out when they leave. Live
// scenes (../scenes/managed-sign-in) tell it with a beehive, a wall socket, a board game, a laptop's passport, musical chairs, the office
// thermostat and a taxi. Styles: /features/managed-sign-in.css.
//
// Truth: .project/plans/2026-12-17-certificate-sign-in-and-managed-onboarding.md (F1–F7), 2026-12-16-home-client-certificates.md
// (User journeys and recovery), packages/protocol organizationPolicyV1.ts (what a policy may set) and
// apps/docs/content/docs/self-hosting/{auth-enterprise-identity,auth-mtls,organization-policy,home-administration}.mdx. The certificate
// pictures are frames of the lab certificate-final-1220 (certificate-sign-in-1217, `final=1`); the provider ones are the Teams captures.
// Four things stay apart in every sentence: reaching the server, signing in, joining a Team, opening encrypted work.
// Directory groups and what a Team shares belong to Teams, installing a server to Self-hosting. No certification claims.
import * as A from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as board from '../scenes/managed-sign-in/board.js';
import * as chairs from '../scenes/managed-sign-in/chairs.js';
import * as hive from '../scenes/managed-sign-in/hive.js';
import * as passport from '../scenes/managed-sign-in/passport.js';
import * as plugs from '../scenes/managed-sign-in/plugs.js';
import * as taxi from '../scenes/managed-sign-in/taxi.js';
import * as thermostat from '../scenes/managed-sign-in/thermostat.js';

/* ── Captures ────────────────────────────────────────────────────────────────────────────────────────────────────────── */
/** `phone` = [its frame from the lab's phone layout, that frame's height], shown on phones at reading size. */
const onPhone = ([id, h], alt) => ({ narrow: { r11: `managed-sign-in/phone-${id}`, size: [972, h * 3], crop: [0, 0, 972, h * 3], mcrop: [0, 0, 972, h * 3], density: 3, alt } });
const shot = (id, crop, alt, phone) => ({ r11: `managed-sign-in/${id}`, size: [2880, 1800], crop, alt, ...onPhone(phone, alt) });
const phone = (id, h, alt) => ({ r11: `managed-sign-in/${id}`, size: [780, 1688], crop: [0, 176, 780, h], alt });
const provider = (id, crop, alt, phone) => ({ r11: `teams/${id}`, size: [2880, 1880], crop, alt, ...onPhone(phone, alt) });

const GITHUB = A.sheet('GitHub', 'Team sign-in · Northstar Studio', `
  ${A.group({ title: 'Who can sign in', desc: 'Members of any organization on the list.', rows: [
    A.row({ title: 'northstar-studio', right: A.btn('Remove') }),
    A.row({ title: 'northstar-labs', right: A.btn('Remove') }),
    A.row({ title: 'Add organization', right: A.btn('Add') }),
  ] })}
  ${A.group({ title: 'GitHub App', rows: [
    A.row({ g: 'm:github', title: 'Home app', sub: 'Signs people in', meta: 'Ready' }),
    A.row({ g: 'm:github', title: 'Team app', sub: 'Reads who belongs to the organization', meta: 'Ready' }),
  ] })}`);

const ORG = 'Northstar Studio';
const LAPTOP = A.sheet('Settings', 'Happier on a work laptop', `
  ${A.group({ title: 'Home', rows: [
    A.row({ g: 'globe', title: 'Happier Home', right: A.locked('home.northstar.example', ORG) }),
  ] })}
  ${A.group({ title: 'New sessions', rows: [
    A.row({ g: 'shield', title: 'Highest permission mode', right: A.locked('Accept edits', ORG) }),
    A.row({ g: 'sparkle', title: 'Agents', right: A.locked('Claude Code, Codex', ORG) }),
  ] })}
  ${A.group({ title: 'Suggested', desc: 'A starting point. You can change it.', rows: [
    A.row({ g: 'm:claude', title: 'Agent', right: A.field('Claude Code') }),
  ] })}
  <div class="aui-acts">${A.btn('Contact support')}</div>`);

const POLICY = {
  title: 'policy.json',
  copy: '{\n  "schemaVersion": 4,\n  "organization": "Northstar Studio",\n  "supportUrl": "https://it.northstar.example",\n  "home": {\n    "url": "https://home.northstar.example",\n    "locked": true,\n    "signInMethod": "mtls",\n    "clientCertificate": { "reference": "northstar-work", "locked": true }\n  },\n  "limits": { "permissionCeiling": "acceptEdits" }\n}',
  html: `<span class="c-dim">// One file, delivered the way you deliver the rest</span>
{
  <span class="c-sun">"schemaVersion"</span>: 4,
  <span class="c-sun">"organization"</span>: "Northstar Studio",
  <span class="c-sun">"supportUrl"</span>: "https://it.northstar.example",
  <span class="c-sun">"home"</span>: {
    "url": "https://home.northstar.example",
    "locked": true,
    "signInMethod": "mtls",
    "clientCertificate": {
      "reference": "northstar-work",
      "locked": true
    }
  },
  <span class="c-sun">"limits"</span>: {
    "permissionCeiling": "acceptEdits"
  }
}`,
};

export default {
  look: 'scenes',
  styles: ['scenes'],
  docs: 'https://docs.happier.dev/self-hosting/auth-enterprise-identity',

  hero: {
    layout: 'center',
    title: 'Let your whole company in.<br>And nobody else.',
    lede: 'People sign in with the company account they already have, a certificate on the device, or both. With your directory connected, they land in the right Teams and are out when they leave.',
    scene: hive.html,
    mount: hive.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'ways',
      title: 'Use the account<br>people already have.',
      lede: 'Connect your provider in the app. Nobody gets a second password, and nothing changes for anyone until you turn it on.',
      html: plugs.html,
      mount: plugs.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'ways-in-the-app',
      title: 'Four ways to sign in, set up in the app',
      railLabel: 'Ways to sign in',
      items: [
        {
          id: 'oidc',
          label: 'Your identity provider',
          icon: 'lock',
          title: 'Okta, Entra ID or any OpenID Connect provider',
          text: 'Add the connection, then run Test sign-in with your own account. It shows what your provider sent and which of your rules matched, and creates nothing.',
          points: ['Let in only the email domains and groups you name.', 'Change a setting and Happier asks for a new test first.'],
          marks: [{ mark: 'okta', label: 'Okta' }, { mark: 'azure', label: 'Entra ID' }, { mark: 'auth0', label: 'Auth0' }, { mark: 'keycloak', label: 'Keycloak' }],
          pic: provider('auth-oidc', [1290, 700, 1220, 736], 'How members sign in to a Team: only with Okta, a connection from the Home. WorkOS and email with a password are there too, switched off.', ['connections', 306]),
        },
        {
          id: 'workos',
          label: 'SAML with WorkOS',
          icon: 'link',
          title: 'Let your IT team connect it themselves',
          text: 'Send them a one-time link. They connect your provider there, you test the sign-in, and it’s ready for one Team or the whole Home.',
          points: ['Works with SAML through WorkOS.', 'Turn it off for a while without setting it up again.'],
          marks: [{ mark: 'workos', label: 'WorkOS' }],
          pic: provider('auth-workos', [1250, 150, 1360, 900], 'Acme Okta through WorkOS: connected with SAML, tested two hours ago and required for Team work.', ['workos', 326]),
        },
        {
          id: 'github',
          label: 'GitHub',
          icon: 'branch',
          title: 'Your GitHub organization is the guest list',
          text: 'People sign in with GitHub, and only members of the organizations you name get in. Happier checks again on the schedule you set.',
          points: ['Ask for membership of any of them, or all of them.', 'No personal access tokens to look after.'],
          marks: [{ mark: 'github', label: 'GitHub' }],
          pic: { html: GITHUB, ar: 0.98, w: 480, alt: 'GitHub sign-in for Northstar Studio: two organizations allowed, and the Home and Team GitHub Apps ready.' },
        },
        {
          id: 'certificate',
          label: 'A certificate',
          icon: 'shield',
          title: 'The work device is the sign-in',
          text: 'Someone opens Happier on a laptop or phone you set up and is already signed in. There’s nothing to type.',
          points: ['It tries once, then shows every other way in.', 'Someone who signs out stays signed out until they come back.'],
          pic: shot('console', [1060, 90, 1460, 1480], 'Certificate sign-in, on: what the gateway sends, how people are recognised, sign in automatically, and a test that recognised Maya Chen.', ['console', 476]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'days',
      title: 'Five ordinary days.<br>Four gates, every time.',
      lede: 'Reaching the server, signing in, joining a Team and opening encrypted work stay apart. Opening one never opens the next.',
      html: board.html,
      mount: board.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'certificates',
      title: 'Give your laptops a passport.',
      lede: 'A certificate is a digital ID card your company puts on a device. You decide what it’s good for: let the device in, sign the person in, or both.',
      html: `${passport.html}${facts([
        ['It lets a device in', 'Only devices you gave one can reach your server. People still sign in with their own account, which is a good fit for shared computers.'],
        ['It signs a person in', 'It names one person, by email or by their directory ID, and Happier opens already signed in. A renewed one opens the same account.'],
        ['It never does this', 'Add someone to a Team, or make them an admin. Open encrypted work. Go to any address but yours.'],
      ])}`,
      mount: passport.mount,
      bleed: true,
    },

    {
      type: 'walk',
      id: 'set-up',
      title: 'Set up certificates.<br>Try them on yourself first.',
      lede: 'A few short steps in the app. Leave before you save and nothing has changed. Once saved, it stays off until you switch it on.',
      beats: [
        {
          station: 'Gateway',
          icon: 'server',
          title: 'Tell Happier what checks the certificates',
          text: 'Your gateway checks each certificate and Happier trusts only that gateway. Pick what it sends and copy the matching settings for nginx.',
          pic: shot('setup-gateway', [880, 130, 1120, 1356], 'Get your gateway ready: four things to check, then what the gateway sends, with the nginx settings to copy.', ['gateway', 326]),
        },
        {
          station: 'People',
          icon: 'person',
          title: 'Choose how people are recognised',
          text: 'By email, sign-in name or directory ID. Each choice says what could go wrong with it, such as an address that’s later given to someone else.',
          pic: shot('setup-who', [880, 130, 1120, 1356], 'How should Happier recognise people? Email is chosen, with its risk and the allowed domain under it.', ['who', 322]),
        },
        {
          station: 'Test',
          icon: 'flask',
          title: 'Test it with your own certificate',
          text: 'Happier tells you who it would sign in, or what’s missing and how to fix it. The test changes nothing.',
          pic: shot('setup-test', [880, 130, 1120, 984], 'Saved. Now try it: the settings you chose, and Harbor recognises you, you’d be signed in as Maya Chen.', ['test', 328]),
        },
        {
          station: 'Turn on',
          icon: 'check',
          title: 'Turn it on when you’re ready',
          text: 'It joins your other ways to sign in, in one list. Keep one of them on, so a problem at the gateway never keeps you out.',
          pic: shot('turn-on', [1060, 80, 1460, 1290], 'Policies: email and password, Harbor SSO and Certificate, each with a switch, and who can create an account.', ['turn-on', 254]),
          link: { href: 'https://docs.happier.dev/self-hosting/auth-mtls', label: 'Read the setup guide' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'impact',
      title: 'Before you change it,<br>see who’d be left standing.',
      lede: 'Change how people are recognised and Happier first shows what happens to everyone who already signs in that way. By name.',
      html: chairs.html,
      mount: chairs.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'impact-in-the-app',
      label: 'See who a change affects and who has access',
      items: [
        {
          id: 'who-is-affected',
          flip: false,
          title: 'Nothing is saved until the list is&nbsp;empty',
          text: 'You see who a change affects before you save it, with the reason and the one thing that helps.',
          points: [
            '<span><b>Most people move by themselves</b> and keep the same account.</span>',
            '<span><b>Anyone who wouldn’t</b> is on a short list, with the reason and what to do.</span>',
            '<span><b>Nothing is saved</b> until that list is empty.</span>',
          ],
          fact: 'You can’t turn off a sign-in that is somebody’s only way in.',
          pic: shot('impact', [880, 126, 1120, 1232], 'Recognise people by UPN? 41 people move automatically. Jonas Weber and Ola Berg are blocked, each with a reason, and Priya Nair has to sign in again.', ['impact', 470]),
        },
        {
          id: 'who-has-access',
          flip: true,
          title: 'See who has access, and how they get&nbsp;in',
          text: 'The People page lists everyone on your Home. Open a person to see their role, the ways they sign in, their linked providers and their Teams.',
          points: [
            '<span><b>Sign out everywhere</b> ends every sign-in of theirs and keeps the account.</span>',
            '<span><b>Disable an account</b> and its owner is signed out on every device, and their Machines disconnect.</span>',
            '<span><b>Facts, never content.</b> The page shows no keys and nothing anybody wrote.</span>',
          ],
          link: { href: '/features/self-hosting#ops-tabs', label: 'More of Home administration →' },
          pic: { r11: 'self-hosting/hcPeople-PD', size: [390, 844], alt: 'One person on a phone: Member, active, signs in with email and password and a recovery key, linked to Okta, in two Teams.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'devices',
      title: 'Suggest a setting.<br>Or put a lock on it.',
      lede: 'Send your settings to work laptops and phones with the device management you already use. People open Happier and it’s already yours: your server, your sign-in and your limits, without typing an address.',
      html: thermostat.html,
      mount: thermostat.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'managed-devices',
      title: 'Laptops, phones and servers, ready when they open',
      railLabel: 'Managed devices',
      items: [
        {
          id: 'laptops',
          label: 'Laptops',
          icon: 'devices',
          title: 'Suggest a setting, or lock it',
          text: 'Choose which server they use, which agents may run and how far an agent can go without asking. A locked setting says who set it and how to reach you.',
          points: ['Mac, Windows and Linux.', 'Offer your own plugins, require some and block others.'],
          pic: { html: LAPTOP, ar: 0.95, w: 500, alt: 'Settings on a work laptop: the Home, the highest permission mode and the agents are managed by Northstar Studio. The suggested agent can still be changed.' },
        },
        {
          id: 'phones',
          label: 'Phones',
          icon: 'phone',
          title: 'Open the app, and you’re in',
          text: 'The phone finds your server and uses the certificate IT put there. Sessions, approvals and Teams are waiting on the other side.',
          points: ['iPhone, iPad and Android.', 'The certificate stays in the phone’s own secure storage.'],
          pic: phone('phone-signing', 760, 'Happier on a work iPhone: signing you in with your work certificate, with the Home already connected.'),
        },
        {
          id: 'servers',
          label: 'Servers and scripts',
          icon: 'terminal',
          title: 'Machines get an identity of their own',
          text: 'A build server or an always-on computer uses its own certificate, never an employee’s. The same policy file covers the app, the command line and what runs in the background.',
          points: ['<code>happier policy check</code> finds a mistake before you roll it out.', 'No password or key ever goes in the file.'],
          pic: { code: POLICY },
        },
      ],
    },

    {
      type: 'custom',
      id: 'recover',
      title: 'Lost the phone?<br>Lock out the phone, not Maya.',
      lede: 'Sign that one device out and withdraw its certificate. Its owner keeps their account and carries on from another device.',
      html: `<article id="lost-device">${taxi.html}</article>${facts([
        ['In Happier', 'Sign the device out. It’s out the next time it connects.'],
        ['Where you issue certificates', 'Withdraw it so it can’t sign in again.'],
        ['In Machines', 'Remove it if sessions ran there.'],
      ])}`,
      mount: taxi.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'way-back-in',
      label: 'Expired certificates and new devices',
      items: [
        {
          id: 'expired',
          flip: false,
          title: 'When a certificate expires, people know what to&nbsp;do',
          text: 'Happier says what’s wrong in plain words and offers the one step that helps. When IT renews it, the same account opens again.',
          points: [
            '<span><b>Renewed on time?</b> Nobody notices.</span>',
            '<span><b>Your other sign-ins still work</b> if you keep one on.</span>',
          ],
          pic: phone('phone-expired', 820, 'Your work certificate has expired. Your IT team renews it. Contact IT, or check again if it’s already renewed.'),
        },
        {
          id: 'new-device',
          flip: true,
          title: 'Encrypted work opens with your key, not your&nbsp;badge',
          text: 'Signing in shows who someone is. Encrypted work also needs their own key, so they approve the new device once from one they already use.',
          points: [
            '<span><b>No other device?</b> The recovery key they saved works too, and so does a password they set.</span>',
            '<span><b>Admins can’t open it</b>, and neither can a certificate.</span>',
          ],
          link: { href: '/security', label: 'How your content is protected →' },
          pic: phone('phone-unlock', 1000, 'Unlock your account on this iPhone: approve on another device, use your recovery key, or use your password.'),
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'What people find once they’re in',
      items: [
        { icon: 'team', href: '/features/teams#company-directory', title: 'Teams that follow your directory', text: 'Members and groups come from WorkOS or your GitHub organization, so the right people are in the right Teams.' },
        { icon: 'server', href: '/features/self-hosting', title: 'A Home on your own server', text: 'Run it on one computer or on Kubernetes, and manage sign-in, people and policies from the app.' },
        { icon: 'key', href: '/features/secrets', title: 'Secrets without passing them round', text: 'Share the use of a key with a teammate while the key itself stays where it is.' },
        { icon: 'machines', href: '/features/machines', title: 'Machines they may use', text: 'Lend a computer to a person or a whole Team, and take it back in the same place.' },
        { icon: 'lock', href: '/security', title: 'How encrypted work stays closed', text: 'What your server can and cannot read, and how a key reaches a new device.' },
        { icon: 'factory', href: '/enterprise', title: 'Rolling out to an organisation', text: 'Managed desktops, shared sandboxes and approval gates for many teams.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about company sign-in',
      items: [
        ['Does signing in add someone to a Team?', 'No. Signing in proves who someone is. They join by invitation, from your directory or at first sign-in, whichever you choose for that Team. Only a Team owner makes someone an owner or admin. <a href="/features/teams#company-directory">See how Teams follow your directory</a>.'],
        ['Can we keep another way to sign in?', 'Yes, and it’s a good idea. Your company account, GitHub, certificates and email can all be on at once. If a certificate doesn’t work, Happier tries once and then shows the others.'],
        ['Do certificates work on phones?', 'Yes, on iPhone, iPad and Android. On work phones your device management installs the certificate. On a personal phone, someone can add a certificate file themselves.'],
        ['What if a laptop is shared?', 'Give the laptop a certificate that lets it reach your server, and let each person sign in with their own account.'],
        ['What happens when someone signs out?', 'Happier leaves them signed out on that device, even with a working certificate, until they press Sign in.'],
        ['Can someone lose their encrypted work?', 'Only if they lose every device, their recovery key and any password they set. Neither an admin nor a certificate can open it for them, so Happier asks people to save their recovery key on their first day.'],
        ['Does it follow our directory when people leave?', 'Yes, if you connect it. Members and groups come from WorkOS or your GitHub organization, and someone you remove there loses their Team access. If your provider is unreachable, nobody is removed by mistake.'],
        ['Do managed settings apply in a web browser?', 'A browser can’t read the settings on a computer. There, the rules you set on your server and in your Team still apply.'],
        ['What does it cost?', 'Nothing on your own server, for any number of people. <a href="/plans">Compare plans</a>.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/self-hosting/auth-enterprise-identity',
    title: 'Open Happier to your whole company',
    text: 'Join the 0.3 Alpha, connect the sign-in you already use and try it on yourself first.',
  },
};
