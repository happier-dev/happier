// The community (/community): people who build with agents, and what each of them has that somebody else can use. The things themselves, and how taking,
// updating and publishing work, are on /features/store; this page is about the people. A live scene opens each chapter (../scenes/community): the first
// day in the canteen, join the dots, swapping cards, a paddling pool, a street in your shirt, a phone that is in your hand, and a van that won't move.
// What the page may say: apps/docs extending/registries.mdx, accounts/public-profiles.mdx and accounts/session-sharing.mdx, the App's own words in
// apps/ui/sources/text/translations/storeCommunityTranslations.ts, what can be published in packages/protocol/src/artifacts/artifactSharingV1.ts
// (`storePublishAllowed`: no pets), and CONTRIBUTING.md. No numbers of members; the names are the site's example people, except in the wall of
// quotes, which is what real people wrote in public (shared/said.js).
import { DISCORD_INVITE_URL } from '../../data/community';
import { GITHUB_REPO_URL } from '../../data/downloads';
import { facts } from '../scenes/markup.js';
import { SAID, said } from '../shared/said.js';
import * as balloons from '../scenes/community/balloons.js';
import * as canteen from '../scenes/community/canteen.js';
import * as dots from '../scenes/community/dots.js';
import * as phone from '../scenes/community/phone.js';
import * as pools from '../scenes/community/pools.js';
import * as street from '../scenes/community/street.js';
import * as swap from '../scenes/community/swap.js';
import * as van from '../scenes/community/van.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${text}</a>`;
const ISSUES = `${GITHUB_REPO_URL}/issues`, DISCUSSIONS = `${GITHUB_REPO_URL}/discussions`, CONTRIBUTING = `${GITHUB_REPO_URL}/blob/main/CONTRIBUTING.md`;

export default {
  look: 'scenes',
  styles: ['scenes', 'stage', 'said'],

  hero: {
    layout: 'center',
    title: 'There’s a seat for&nbsp;you.',
    lede: 'Somebody here has written code for twenty years. Somebody built their first thing on Sunday. Somebody draws, somebody plans, somebody does it for fun. Each of them has something the others can&nbsp;use.',
    scene: canteen.html,
    mount: canteen.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'first',
      title: 'Your first thing&nbsp;counts.',
      lede: 'You don’t have to write code, and you don’t start with an empty page. Take something that works, draw your own line through it, and it’s&nbsp;yours.',
      ...scene(dots, [
        ['Begin with a copy', 'Take a workflow, a Bot or a design from the Store. You get one of your own, and you can’t break anybody else’s.'],
        ['Say what you want', 'Tell an agent in plain words what should be different. It changes your copy, and you look at the result.'],
        ['Then pass it on', `What you made of it can go back to the Store from its <b>Share</b> button. ${a('/features/store#give', 'How giving works')}`],
        ['Not sure what to build?', `Start with somebody who was where you are: ${a('/use-cases/shop-without-code', 'a shop without code')} or ${a('/use-cases/solo-builders', 'building alone')}.`],
      ]),
    },

    {
      type: 'custom',
      id: 'what',
      title: 'Got. Got.<br>Need!',
      lede: 'What is nothing special to you is what somebody else has been looking for since Monday. Show what you’ve&nbsp;got.',
      ...scene(swap, [
        ['Unlike in the school yard', 'You don’t lose yours. Everybody who takes it gets one of their own, and yours stays as it is.'],
        ['Small is fine', 'One good prompt or one number on a card helps more people than a big thing nobody finishes.'],
        ['You say what people may do', 'Use it with your name on it, use it for anything, or your own terms. You choose the licence when you publish.'],
        ['See what’s there', `${a('/store', 'Open the Store')} and look, on the web, without an account.`],
      ]),
    },

    {
      type: 'custom',
      id: 'with-whom',
      title: 'Your pool. You say who gets&nbsp;in.',
      lede: 'Only you, one person, your team, or everybody. It’s one choice, and you can make another one&nbsp;tomorrow.',
      ...scene(pools, [
        ['Private until you say so', 'What you make is only yours. Nothing is shared or published by itself.'],
        ['One person or your team', `They use your own one, to view or to change. When you improve it, they have it. ${a('/features/teams', 'Teams and sharing')}`],
        ['Everybody', 'A public copy goes to the Store, and people take copies of that. Yours stays private.'],
        ['The duck stays in', `Keys, the names of your computers and your folders are taken out first, and you read the exact copy before it goes. ${a('/features/store#give', 'What falls out')}`],
      ]),
    },

    {
      type: 'custom',
      id: 'your-page',
      title: 'You made that? Everybody can&nbsp;see.',
      lede: 'Your name stands on what you publish. And one page of yours, at your own address, can show all of&nbsp;it.',
      ...scene(street, [
        ['Your name goes with it', 'Every listing says who made it. You choose the name.'],
        ['People come back for more', 'They like what you made and follow you. What you publish next is in their Store.'],
        ['One page for all of it', `Your ${a('/features/profiles#shared', 'public profile')} can show what you’ve published, beside your busiest days. It’s off until you publish it.`],
        ['No contest', 'There’s no ranking of people, and nobody gives you stars out of five. A listing shows how many use it, like it and follow you.'],
      ]),
    },

    {
      type: 'custom',
      id: 'kind',
      title: 'Ask. We’ve all looked for the phone in our&nbsp;hand.',
      lede: 'There is no question too small here. Whoever knows it says it kindly, because last week it was the other way&nbsp;round.',
      ...scene(phone, [
        ['Ask as you’d say it', 'Say what you wanted and what happened instead. You don’t need the right word for it.'],
        ['Answer as you’d like to hear it', 'Short, friendly, and without “just”. If you don’t know, say who might.'],
        ['Somebody isn’t kind?', 'Tell us at <a href="mailto:abuse@happier.dev">abuse@happier.dev</a>. For something in the Store, choose <b>Report</b> on its page: spam or abuse, something harmful, somebody who pretends to be someone else, or a copy of your work.'],
        ['What happens then', 'The people who run that Store look at it. The maker isn’t told who reported it. If something has to go, they hear why, and can ask for another look.'],
      ]),
    },

    {
      type: 'custom',
      id: 'help',
      title: 'You don’t have to push. Say what you&nbsp;see.',
      lede: 'Everybody can read Happier’s code, and people who use it make it better. The best help is often one good&nbsp;sentence.',
      ...scene(van, [
        ['Tell us what went wrong', `What you did, what you expected, what you got. ${a(ISSUES, 'A clear issue')} is often worth more than code.`],
        ['Does it sound wrong in your language?', 'Happier speaks twelve. If a sentence sounds like a machine wrote it, tell us how you’d say it.'],
        ['Repair something small', `Docs, tests and small faults: send a pull request right away. For anything bigger, ${a(CONTRIBUTING, 'ask first')}, so nobody works for nothing.`],
        ['Built it with an agent?', 'So do we. Say which one, what you wanted, and what you tried yourself.'],
      ]),
    },

    {
      type: 'custom',
      id: 'said',
      title: 'Don’t ask us.<br>Ask&nbsp;them.',
      lede: 'In every basket sits somebody who had something to say about Happier. Catch a balloon and read&nbsp;it.',
      html: `${balloons.html}<div class="said-wall">${Object.keys(SAID).map((who) => said(who, { date: true })).join('')}</div><p class="said-out">They wrote it in public, and every name leads to where it stands. If one of these is yours and you’d rather not be here, write to <a href="mailto:hello@happier.dev">hello@happier.dev</a> and it’s&nbsp;gone.</p>`,
      mount: balloons.mount,
      bleed: true,
    },

    {
      type: 'gets',
      id: 'meet',
      title: 'Where everybody&nbsp;is.',
      lede: 'Come in by the door that suits you.',
      items: [
        { icon: 'chat', href: DISCORD_INVITE_URL, title: 'Discord', text: 'For questions, for showing what you made, and for “has anybody else seen this?”' },
        { icon: 'branch', href: ISSUES, title: 'GitHub issues', text: 'For things that don’t work, with the steps to see it.' },
        { icon: 'megaphone', href: DISCUSSIONS, title: 'GitHub Discussions', text: 'For ideas, and for asking whether something is wanted before you build it.' },
        { icon: 'store', href: '/store', title: 'The Store', text: 'What people made, and the people who made it.' },
        { icon: 'blocks', href: '/features/extensibility#publish', title: 'Plugins', text: 'Teach Happier something it can’t do, and give it to everybody.' },
        { icon: 'heart', href: '/contributors', title: 'Contributors', text: 'The people who have worked on Happier’s own code.' },
      ],
    },

    {
      type: 'extras',
      id: 'who',
      title: 'Where do you&nbsp;begin?',
      items: [
        { icon: 'flag', href: '/use-cases/shop-without-code', title: 'I’ve never built anything', text: 'Bring the question nobody else asks any more. Take a finished design or Bot, and change one thing.' },
        { icon: 'code', href: '/use-cases/open-source-maintainer', title: 'I’ve done this for years', text: 'Bring the workflow that saves your Friday. Take the designs, and an evening off.' },
        { icon: 'palette', href: '/use-cases/design-to-code', title: 'I design', text: 'Bring a design system or a template. Take the workflow that builds it as you drew it.' },
        { icon: 'plan', href: '/use-cases/plan-to-accepted-work', title: 'I plan and decide', text: 'Bring the board that shows a team where it stands. Take a crew that does the first draft.' },
        { icon: 'heart', href: '/use-cases/old-computers', title: 'I do it for fun', text: 'Bring the strange one. Take a theme, a sticker pack and somebody else’s strange one.' },
        { icon: 'team', href: '/features/teams', title: 'We’re a team', text: 'Bring what works in your company, to each other first. Everybody else only when you want to.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Before you sit&nbsp;down',
      items: [
        ['Do I have to be a developer?', 'No. Most of what people share here needs no code to make and none to use: workflows, Bots, crews, designs, themes, prompts, boards. An agent does the writing, and you say what you want.'],
        ['What if what I made isn’t good enough?', 'If it helped you, it can help somebody. You can publish a better version any time, change the words and pictures, or take it out of the Store again.'],
        ['Do I have to share anything at all?', 'No. What you make is private until you decide otherwise, and using what others made costs you nothing and asks nothing of you.'],
        ['What can I share?', `Workflows, crews, Bots, designs and design systems, skills, prompts, Roles, session presets, boards, widgets, themes, approval profiles, project setups, and packs of icons, stickers and emoji. ${a('/features/extensibility#publish', 'Plugins')} have their own way.`],
        ['Can others see my keys, my code or my conversations?', 'Not through what you share. A public copy leaves out keys, computer names, folders and comments, and you see the exact copy first. Your Sessions are never published. Sharing one with somebody is a separate step of its own.'],
        ['Can I share something with my team only?', 'Yes. Give it to a person or a Team, to view or to change, and it never appears in the Store.'],
        ['Somebody copied my work. What can I do?', 'Report the listing and choose Copyright. The people who run that Store look at it, and whoever published it can answer.'],
        ['Who checks what is in the Store?', 'People publish themselves, and a listing is there at once. <b>Verified</b> marks a listing that the people who run that Store have checked. Anybody can report one, and they decide. Read a thing before you use it: the page shows what is inside.'],
        ['Do I need an account to look around?', 'No. The Store and GitHub are open to look at. To like something, follow somebody or publish, sign in in the Happier app. Discord, and writing on GitHub, need an account there.'],
        ['How do I get in touch with the people behind Happier?', `They are on ${a(DISCORD_INVITE_URL, 'Discord')}, and they read ${a('mailto:hello@happier.dev', 'hello@happier.dev')}. For a security problem, please use the private way described in ${a(`${GITHUB_REPO_URL}/security/policy`, 'the security policy')}.`],
      ],
    },
  ],

  close: {
    title: 'So, where do you want to&nbsp;sit?',
    text: 'Join the 0.3 Alpha, take what helps you, and show us what you made of it.',
  },
};
