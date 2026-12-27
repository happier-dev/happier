// Company sign-in (/features/managed-sign-in): the right people, on the right devices, with a way back in.
// Truth: .project/plans/2026-12-17-certificate-sign-in-and-managed-onboarding.md (F1–F7), 2026-12-16-home-client-certificates.md
// (User journeys and recovery), packages/protocol organizationPolicyV1.ts (what a policy may set) and
// apps/docs/content/docs/self-hosting/{auth-enterprise-identity,auth-mtls,organization-policy}.mdx. The certificate pictures are
// frames of the lab certificate-final-1220 (certificate-sign-in-1217, `final=1`); the provider ones are the Teams captures.
// Four things stay apart in every sentence: reaching the server, signing in, joining a Team, opening encrypted work.
// Directory groups and what a Team shares belong to Teams, installing a server to Self-hosting. No certification claims.
// One page-owned figure, the hero's four doors, on the shared .aui sheet; its rules live in /features/managed-sign-in.css (.ms-).
import * as A from '../engines/aui.js';
import { reduced } from '../engines/runtime.ts';
import { reserveHTML } from '../engines/reserve.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/* ── Hero: four doors between a person and their work, and what each one does on five ordinary days ──────────────────── */
const DOORS = [
  { icon: 'globe', title: 'Reach the server', by: 'The device’s certificate' },
  { icon: 'person', title: 'Sign in', by: 'The company account' },
  { icon: 'team', title: 'Join the Team', by: 'An invitation or the directory' },
  { icon: 'key', title: 'Open encrypted work', by: 'A key only Maya holds' },
];
/** Each day: its button, where Maya is, one [tone, words] per door (open, yours: one press, shut), and what it adds up to. */
const DAYS = [
  { label: 'First day', at: 'New work laptop', doors: [['open', 'Let in, set up by IT'], ['open', 'Signed in as Maya'], ['yours', 'She presses Join'], ['yours', 'She saves her recovery key']], end: 'Two presses and Maya is working. IT never saw her key.' },
  { label: 'New laptop', at: 'Replacement laptop', doors: [['open', 'Let in'], ['open', 'The same account'], ['open', 'Still a member'], ['yours', 'She approves it on her phone']], end: 'Everything she had is there after one tap on her phone.' },
  { label: 'Renewed', at: 'Certificate renewed overnight', doors: [['open', 'Let in'], ['open', 'The same account'], ['open', 'Still a member'], ['open', 'Already open']], end: 'Nothing to do. Maya doesn’t even notice.' },
  { label: 'Lost<i> phone</i>', at: 'Phone left in a taxi', doors: [['shut', 'Certificate withdrawn'], ['shut', 'That phone is signed out'], ['open', 'Maya is still a member'], ['open', 'Her laptop still opens it']], end: 'The phone is out. Maya carries on from her laptop.' },
  { label: 'Leaving', at: 'Last day at the company', doors: [['shut', 'Certificate withdrawn'], ['shut', 'Account turned off'], ['shut', 'Out of the Team'], ['shut', 'Admins can’t open it either']], end: 'The Team keeps its setup. Maya’s private work stays private.' },
];
const TONE = { open: 'check', yours: 'user', shut: 'lock' };
const node = (tone) => A.icon(TONE[tone], 14);
const said = (f) => reserveHTML(DAYS.map(f).map(esc));
const doorHTML = (d, i) => {
  const [tone, words] = DAYS[0].doors[i];
  return `<li class="ms-door" data-tone="${tone}">
      <span class="ms-node" aria-hidden="true">${node(tone)}</span>
      <canvas data-dot-icon="${d.icon}" data-size="40" aria-hidden="true"></canvas>
      <b>${d.title}</b><small>${d.by}</small>
      <p class="ed-reserve"><span data-ms-say>${esc(words)}</span>${said((x) => x.doors[i][1])}</p>
    </li>`;
};
const heroHTML = () => `<div class="aui ms">
    <div class="ms-days" role="group" aria-label="Pick a day">${DAYS.map((d, i) => `<button type="button" aria-pressed="${!i}" data-ms-day="${i}">${d.label}</button>`).join('')}</div>
    <p class="ms-who"><span class="ms-av" aria-hidden="true">MC</span><b>Maya Chen</b><span class="ed-reserve"><span data-ms-at>${esc(DAYS[0].at)}</span>${said((x) => x.at)}</span></p>
    <ol class="ms-doors">${DOORS.map(doorHTML).join('')}</ol>
    <p class="ms-end ed-reserve"><span data-ms-end aria-live="polite">${esc(DAYS[0].end)}</span>${said((x) => x.end)}</p>
  </div>`;

/** Picking a day re-tells the four doors one after the other. Until someone touches it, the figure goes once through all five. */
function mountHero(stage) {
  const root = stage.querySelector('.ms');
  if (!root) return;
  const days = [...root.querySelectorAll('[data-ms-day]')];
  const doors = [...root.querySelectorAll('.ms-door')];
  let run = 0;
  let tour = 0;
  const show = (n) => {
    const day = DAYS[n];
    const me = (run += 1);
    days.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n)));
    root.querySelector('[data-ms-at]').textContent = day.at;
    root.querySelector('[data-ms-end]').textContent = day.end;
    doors.forEach((el, k) => {
      const tell = () => {
        if (me !== run) return;
        const [tone, words] = day.doors[k];
        el.dataset.tone = tone;
        el.querySelector('.ms-node').innerHTML = node(tone);
        const say = el.querySelector('[data-ms-say]');
        say.textContent = words;
        if (!reduced()) say.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      };
      if (reduced() || !k) tell();
      else setTimeout(tell, k * 130);
    });
  };
  const endTour = () => {
    clearInterval(tour);
    tour = -1;
  };
  root.querySelector('.ms-days').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ms-day]');
    if (!b) return;
    endTour();
    show(+b.dataset.msDay);
  });
  ['pointerenter', 'focusin'].forEach((t) => root.addEventListener(t, endTour, { once: true }));
  if (reduced()) return;
  const io = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      if (tour) return;
      let i = 0;
      tour = setInterval(() => {
        i += 1;
        show(i % DAYS.length);
        if (i === DAYS.length) endTour();
      }, 3000);
    },
    { threshold: 0.4 },
  );
  io.observe(root);
}

/* ── Captures ────────────────────────────────────────────────────────────────────────────────────────────────────────── */
/** `phone` = [its frame from the lab's phone layout, that frame's height], shown on phones at reading size. */
const onPhone = ([id, h], alt) => ({ narrow: { r11: `managed-sign-in/phone-${id}`, size: [972, h * 3], crop: [0, 0, 972, h * 3], mcrop: [0, 0, 972, h * 3], density: 3, alt } });
const shot = (id, crop, alt, phone) => ({ r11: `managed-sign-in/${id}`, size: [2880, 1800], crop, alt, ...onPhone(phone, alt) });
const phone = (id, h, alt) => ({ r11: `managed-sign-in/${id}`, size: [780, 1688], crop: [0, 176, 780, h], alt });
const provider = (id, crop, alt, phone) => ({ r11: `teams/${id}`, size: [2880, 1880], crop, alt, ...onPhone(phone, alt) });
const sheet = (title, sub, body) => A.sheet(title, sub, body);

const GITHUB = sheet('GitHub', 'Team sign-in · Northstar Studio', `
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
const LAPTOP = sheet('Settings', 'Happier on a work laptop', `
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
  docs: 'https://docs.happier.dev/self-hosting/auth-enterprise-identity',

  hero: {
    layout: 'center',
    title: 'The right people, on the right devices, with a way back&nbsp;in.',
    lede: 'Sign in with a company account, a certificate on the device, or both. Test it first, and see who every change affects.',
    stage: heroHTML(),
    mount: mountHero,
    cap: 'Four doors. Opening one never opens the next.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'tabs',
      id: 'ways',
      eyebrow: 'Ways to sign in',
      title: 'Use the account people already&nbsp;have',
      lede: 'Connect your provider in the app. Nobody gets a second password, and nothing changes for anyone until you turn it on.',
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
          pic: provider('auth-oidc', [1250, 720, 1360, 960], 'A Team’s sign-in connections: Okta from the Home, which refreshes group membership at each sign-in, and WorkOS.', ['connections', 306]),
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
      type: 'contrast',
      id: 'certificates',
      eyebrow: 'What a certificate does',
      title: 'Let the device in, sign the person in, or&nbsp;both',
      lede: 'A certificate is a digital ID card your company puts on a device. You decide what it’s good for.',
      columns: [
        { label: 'It lets a device in', items: ['Only devices you gave one can reach your server', 'People still sign in with their own account', 'A good fit for shared computers'] },
        { label: 'It signs a person in', items: ['It names one person, by email or by their directory ID', 'Happier opens already signed in', 'A renewed one opens the same account'] },
        { label: 'It never does this', items: ['Add someone to a Team, or make them an admin', 'Open encrypted work', 'Go to any address but yours'] },
      ],
    },

    {
      type: 'walk',
      id: 'set-up',
      eyebrow: 'Set up certificates',
      title: 'Try it on yourself before anyone else',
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
      type: 'spotlights',
      id: 'impact',
      label: 'See who a change affects',
      items: [
        {
          id: 'who-is-affected',
          flip: false,
          eyebrow: 'Before you save a change',
          title: 'See who it affects, by&nbsp;name',
          text: 'Change how people are recognised and Happier first shows what happens to everyone who already signs in that way.',
          points: [
            '<span><b>Most people move by themselves</b> and keep the same account.</span>',
            '<span><b>Anyone who wouldn’t</b> is on a short list, with the reason and what to do.</span>',
            '<span><b>Nothing is saved</b> until that list is empty.</span>',
          ],
          fact: 'You can’t turn off a sign-in that is somebody’s only way in.',
          pic: shot('impact', [880, 126, 1120, 1232], 'Recognise people by UPN? 41 people move automatically. Jonas Weber and Ola Berg are blocked, each with a reason, and Priya Nair has to sign in again.', ['impact', 470]),
        },
      ],
    },

    {
      type: 'tabs',
      id: 'devices',
      eyebrow: 'Work laptops and phones',
      title: 'They open Happier and it’s already&nbsp;yours',
      lede: 'Send your settings with the device management you already use. People get your server, your sign-in and your limits without typing an address.',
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
      type: 'spotlights',
      id: 'recover',
      label: 'Expired, lost and new devices',
      items: [
        {
          id: 'expired',
          flip: true,
          eyebrow: 'A way back in',
          title: 'When a certificate expires, people know what to&nbsp;do',
          text: 'Happier says what’s wrong in plain words and offers the one step that helps. When IT renews it, the same account opens again.',
          points: [
            '<span><b>Renewed on time?</b> Nobody notices.</span>',
            '<span><b>Your other sign-ins still work</b> if you keep one on.</span>',
          ],
          pic: phone('phone-expired', 820, 'Your work certificate has expired. Your IT team renews it. Contact IT, or check again if it’s already renewed.'),
        },
        {
          id: 'lost-device',
          flip: false,
          eyebrow: 'A lost laptop or phone',
          title: 'Stop the device, not the&nbsp;person',
          text: 'Sign that one device out and withdraw its certificate. Its owner keeps their account and carries on from another device.',
          points: [
            '<span><b>In Happier</b>, sign the device out. It’s out the next time it connects.</span>',
            '<span><b>Where you issue certificates</b>, withdraw it so it can’t sign in again.</span>',
            '<span><b>In Machines</b>, remove it if sessions ran there.</span>',
          ],
          pic: shot('lost', [880, 126, 1120, 700], 'If you lose a device: sign it out, ask IT to revoke its certificate, and remove it from Machines.', ['lost', 318]),
        },
        {
          id: 'new-device',
          flip: true,
          eyebrow: 'A new device',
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
        ['What does it cost?', 'Nothing on your own server, for any number of people. <a href="/plans">Compare plans</a> for Happier Cloud.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/self-hosting/auth-enterprise-identity',
    title: 'Open Happier to your whole company',
    text: 'Join the 0.3 Alpha, connect the sign-in you already use and try it on yourself first.',
  },
};
