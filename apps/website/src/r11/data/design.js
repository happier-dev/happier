// Design: the canvas is the material. Everything on the page gets made on it: three ribbons that mix one page out of several, a poster you
// circle things on, a wringer that turns your website into a brand kit, a table full of things that follow one colour, a tape measure for
// every width, a metro station for every size, a sheet of stickers, a tailor for the notes, and a vending machine at the way out.
// Live scenes: ../scenes/design.
// Product truth: apps/docs/content/docs/apps/design*.mdx and packages/plugins/design (frame presets in artifacts/designFramePresets.ts,
// formats in artifacts/designExport.ts, fill and bulk in ui/editor/DesignFill.tsx, Figma import in sources/figmaImport.ts). All designs,
// people and brands on this page are fictional.
import * as back from '../scenes/design/back.js';
import * as blocks from '../scenes/design/blocks.js';
import * as burger from '../scenes/design/burger.js';
import * as flatlay from '../scenes/design/flatlay.js';
import * as metro from '../scenes/design/metro.js';
import * as mix from '../scenes/design/mix.js';
import * as stickers from '../scenes/design/stickers.js';
import * as studio from '../scenes/design/studio.js';
import * as tailor from '../scenes/design/tailor.js';
import * as tape from '../scenes/design/tape.js';
import * as vending from '../scenes/design/vending.js';
import * as wall from '../scenes/design/wall.js';
import * as wringer from '../scenes/design/wringer.js';
import { facts } from '../scenes/markup.js';
import { storeKindHref } from '../storeKinds.ts';

/* What the details show beside them. */
const dim = (s) => `<span class="c-dim">${s}</span>`, key = (s) => `<span class="c-sun">${s}</span>`;
const code = (title, copy, html = copy) => ({ title, copy, html });
const BULK = code('campaign.csv', 'headline,picture,date\nSqueeze the day,lemon.png,3 May\nCherry season,cherry.png,14 June\nMint condition,mint.png,2 August', `${dim('# The header row holds the parameter keys')}\n${key('headline,picture,date')}\nSqueeze the day,lemon.png,3 May\nCherry season,cherry.png,14 June\nMint condition,mint.png,2 August\n\n${dim('# Three rows, three slides, or one design per row')}`);
const KEYS = code('In Studio', 'I  C  Shift  Esc', `${key('I')}      open or close Insert\n${key('C')}      then a layer: leave a comment\n${key('+')}      pick a shape\n${key('Shift')}  press layers under one parent, then Group\n${key('Esc')}    finish typing; the text stays`);
const ASK = code('In a session', 'Show me three different designs for the sign-in screen of a bakery app.', `${key('You')}     Show me three different designs for\n        the sign-in screen of a bakery app.\n\n${dim('# The agent asks once')}\n${key('Ask')}     Draw designs?\n\n${dim('# Each one appears under Widgets as it is done')}`);
const REPO = code('northwind-web', '.happier/designs/', `northwind-web/\n  ${key('.happier/designs/')}   ${dim('changes along with your code')}\n  DESIGN.md\n  tokens.css\n  tailwind.config.ts`);
const STORE = code('Update available', 'Docs starter', `Docs starter\n${dim('A new version is in the Store')}\n\n${key('What changed')}\n  Introduction    ${dim('You edited this too')}\n  Quickstart\n\nKeep mine as a separate copy\nReplace my changes\nCancel`);

const more = (...links) => `<p class="ed-more">${links.map(([href, label]) => `<a href="${href}">${label} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

export default {
  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Design it together.<br>Ship it for real.',
    lede: 'Screens, slides, posters and posts, drawn with your agents on one canvas and in your brand. Then they become real code, a file or a live page.',
    scene: wall.html,
    mount: wall.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'variants',
      title: 'Ask for several.<br>Keep the best of each.',
      lede: 'Your agents draw the same page, each its own way. Slide the ribbons, and mix one design out of all of them.',
      html: `${mix.html}${facts([
        ['Approaches or Styles', 'Approaches tries different ways through the screen. Styles keeps the structure and changes how it looks. Claude, Codex and Gemini can take one direction each. <a href="/use-cases/from-sketch-to-live">From a napkin to a live page in one day</a>.'],
        ['Keep improving', 'Set the number of rounds: one agent redraws, and a separate Judge compares the rendered designs. Read its evidence, and choose the version yourself.'],
        ['Refine in Side Chat', 'Say what should change about the one you like, see it before and after, and accept or decline.'],
        ['Then hand it off to code', '<b>Build this</b> sends the design system, the structure and both viewports to your coding agent. It edits <code>PricingPage.tsx</code> and <code>PlanCard.tsx</code> with your CSS variables. It comes back with a picture of the real page beside your design, and repairs what you would notice. <a href="/features/built-as-designed">Built as designed</a>'],
      ])}${more(['/features/ab-testing', 'Can’t decide? Let your visitors'])}`,
      mount: mix.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'built',
      title: 'Say “build this”.<br>See if it came out right.',
      lede: 'The agent builds the page, opens it and holds it up against your design. What you would have noticed is repaired before you look.',
      html: `${back.html}${facts([
        ['Two pictures, one place', 'The design on the left, the running page on the right. Press them, and both go to the next remark.'],
        ['Three answers', 'What the agent can’t know, it asks: <b>Repair</b>, <b>It’s fine so</b>, or <b>Change the design</b>.'],
        ['Not only websites', 'iPhone, iPad and Android apps in the Simulator or the emulator, programs on your desktop, and your own screenshots.'],
        ['Kept beside the design', 'Built 1, Built 2, Built 3: open each one later, next to the design it was made from.'],
      ])}${more(['/features/built-as-designed', 'See how it looks and repairs'])}`,
      mount: back.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'one-canvas',
      title: 'Circle it.<br>Your agent fixes it.',
      lede: 'Draw on the canvas, press a layer or say it. The agent sees what you mean and changes it there, while you watch.',
      html: `${studio.html}<article id="side-chat-canvas" aria-label="Edit a design in a side chat">${facts([
        ['It knows what you selected', '<b>Edit with an agent</b> opens a Side Chat pinned to the design. It reads your active frame and selection, so you never describe which one. <a href="/features/sessions#side-chat">See how Side Chat works across Happier</a>.'],
        ['One-click Undo', 'Each change is a new revision you can undo. Restore an earlier version from History.'],
        ['Studio, or beside a session', 'Work in the full Studio when you want room, or use the same editor in the Details pane beside a live session, then <b>Expand to Studio</b>.'],
        ['Take a marked area along', 'Send it with its image and note to a Session composer, or draft a redesign request from a URL, an image or a desktop window capture.'],
      ])}</article>`,
      mount: studio.mount,
    },

    {
      type: 'custom',
      id: 'design-system',
      title: 'Put your website in.<br>Get your brand kit out.',
      lede: 'Happier reads the colours, typography, spacing and brand rules you already use, and makes one design system of them. Adjust it, then save it.',
      html: `${wringer.html}${facts([
        ['Bring what you have', 'Your repo, a live site, screenshots, a window of an app on your machine, or a design-system registry entry. You see the blend plan, and can adjust it, before you save.'],
        ['Saved with your Project', 'It is a versioned design-system Artifact. Associated coding sessions start with it when <a href="/features/sessions">Project Context</a> and document access allow it.'],
        ['As files, too', 'Export <code>DESIGN.md</code>, <code>tokens.css</code> or CSS variables, or save a reusable block to a design-system library. On an empty Home, your first block creates a Personal library.'],
        ['Your app can wear it', 'Build custom app themes from the <a href="/features/desktop">Desktop</a> theme editor.'],
      ])}`,
      mount: wringer.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'canvas',
      title: 'Change it once.<br>Everything follows.',
      lede: 'Every colour, size and space in a design comes from your brand kit. Change the value there, and each layer that uses it changes, in every frame and at every width.',
      html: `${flatlay.html}${facts([
        ['Press a layer, see its values', 'The inspector names what it is made of: <code>accent</code>, <code>font.display</code>, <code>type.display</code>, <code>color.heading</code>, <code>radius.card</code>, <code>radius.button</code>, <code>space.4</code>, <code>space.grid</code>, <code>space.page</code>. Pick another value, or change the shared style.'],
        ['Light and dark', 'Ink, paper and surface have a value for each mode. Switch, and every frame goes with it.'],
        ['One accent, all its places', 'Terracotta becomes Forest or Harbor, and buttons, badges and borders follow. It is saved as a revision, one Restore away.'],
        ['Notes stay on the layer', 'Press <b>C</b>, then a layer, to pin a note to it. Everyone on the design sees it on the canvas and in Comments.'],
      ])}`,
      mount: flatlay.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'breakpoints',
      title: 'Pull it to any width.<br>It rearranges itself.',
      lede: 'One frame, shown at every screen width you care about. Change a spacing value or a heading size, and the desktop and phone views update at the same time.',
      html: `${tape.html}${facts([
        ['Your screens, set once', 'Set default screen widths for your account or project, such as Desktop 1440 × 900, Tablet 834 × 1194 and Phone 390 × 844. Every frame opens across them.'],
        ['Linked viewports', 'They stand side by side on the canvas, from the project’s defaults. Set <code>space.section</code> to 32, 56 or 88 and every open width moves with it.'],
        ['Agents check their own work', 'Coding agents can read computed styles and capture screenshots of any viewport.'],
      ])}`,
      mount: tape.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'media-and-assets',
      title: 'Write it once.<br>It fits every size.',
      lede: 'Turn a design into a template and fill it: your headline and your picture, in every format of the campaign at once.',
      html: `${metro.html}${facts([
        ['Formats ready to use', 'Open Graph 1200 × 630, X and LinkedIn 1600 × 900, Instagram portrait 1080 × 1350, Story and Reel 1080 × 1920, a square slide 1080 × 1080 and a video thumbnail 1280 × 720. Add a format to any template.'],
        ['Fill and Bulk', 'Fill shows the same values across formats. Bulk turns CSV or JSON rows into slides in one format. <a href="https://docs.happier.dev/apps/design-templates">Learn to use Fill and Bulk</a>.'],
        ['You say what may change', 'Choose which parameters stay editable when you save a component. Each copy can have its own values, and library updates keep matching local values.'],
        ['Always the current version', 'Layers marks copies with updates, selecting a child focuses its field, and <b>Components → Images</b> places library images.'],
      ])}`,
      mount: metro.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'insert-assets',
      title: 'Peel it off.<br>Stick it on.',
      lede: 'Search the Store for stickers, icons and illustrations right in Insert, and place one with its licence attached, without installing the pack.',
      html: `${stickers.html}${facts([
        ['Or bring your own', 'Your installed packs, such as Roastery icons with its Coffee bean, Leaf and Cup, device photos, repository images and sanitized SVG files, straight onto a frame. Draw shapes, or choose <b>Remove background</b> in the image inspector for a cutout made on your connected machine. Undo restores the original.'],
        ['Choose how an SVG arrives', 'Editable layers shows what will be dropped. Keep original preserves the file as an image. <a href="https://docs.happier.dev/apps/design-assets">Import and reuse Design assets</a>.'],
        ['Unsplash photos keep their credit', 'With Unsplash configured on your Home, choose a photo under Insert, Photos. Offline exports and frozen previews embed the photo with its credit. When you create a link, you can let guests load linked photos from Unsplash. On an existing link, switch off visual network access before updating to embed them.'],
      ])}${more([storeKindHref('asset'), 'Browse asset packs in the Store'])}`,
      mount: stickers.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'reviews',
      title: 'Pin a note.<br>An agent takes it from there.',
      lede: 'Reviews with your team and your clients happen on the design itself. An agent shows its change before and after, and you say yes, say no, or let it go ahead.',
      html: `${tailor.html}${facts([
        ['Clients need no account', 'When link comments are enabled, they pin comments and react on a frozen public link such as <code>happier.dev/p/spring-pricing</code>. Their note lands in your Inbox. Reply on the same link, or ask an agent to draft the fix.'],
        ['Everybody at their own level', 'Share with Teams, groups and friends. Everyone who can open a shared Design can read its comments. A signed-in, read-only view can be duplicated into their own Works.'],
        ['One link, kept up to date', 'Update the published snapshot in place and keep the review thread. Check the frozen revision from <b>What guests see</b> before you send the link.'],
        ['Resolved is not gone', 'Find resolved Work discussions in Studio and reopen them when work resumes. Type a shortcode in a Studio comment to choose an expression from an installed pack.'],
      ])}`,
      mount: tailor.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'export',
      title: 'Press a button.<br>Take it with you.',
      lede: 'Export the selected layer or the whole frame, in the mode and width you see: as code with your design system in it, a picture, a PDF or a live page.',
      html: `${vending.html}${facts([
        ['Code that keeps your brand', 'Copy React, HTML and CSS, Vue, Svelte or SVG, or export the design system values. Your CSS variables stay in the code.'],
        ['Pictures in the right size', 'Preview PNG or JPEG with the actual dimensions and size. Download at 1×, 2× or 3×, or a ZIP with every frame and viewport. Social presets cover a link preview, portrait, square slide, story or thumbnail.'],
        ['Checked before it leaves', 'Contrast, clipping, resolution and missing image alt text: jump to the affected layer. Print one frame or the whole Work to PDF with a connected Machine running managed Chromium. Slides in a PowerPoint file? <a href="/features/office-files#point-and-say">Point at one and say what should change</a>'],
        ['Straight to Social', 'Send selected frames to one Social draft in Work order. Review the saved images, Design warnings and editable alt text in Composer. <a href="/features/growth#social-approval">Review the draft in Social</a>.'],
      ])}`,
      mount: vending.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'in-the-repo',
      title: 'The design and the code.<br>In one pull request.',
      lede: 'Keep a design in your repository, right beside what it became. Whoever reviews the change sees both, and sees when they don’t&nbsp;match.',
      html: `${burger.html}${facts([
        ['Drawn on, right there', 'Open it from the Project, in Studio or with an agent. What you change is saved into the repository’s own files.'],
        ['You see who it was', 'A person or an agent: every change to the design is a commit like any other.'],
        ['Somebody was quicker?', 'If the file changed while you were drawing, nothing is overwritten. Take the newer one, or save yours as a copy.'],
        ['Share the design, not the code', 'A published preview shows the design and nothing of the repository. <a href="#details">More on designs in a repository</a>'],
      ])}`,
      mount: burger.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'community-sharing',
      label: 'Publish and import designs',
      html: `<div class="ed-spot ed-spot--flip"><div class="ed-spot__text" data-quiet><h3 id="community-sharing-h">Publish reusable designs. Start from somebody else’s.</h3><p>Share a design by direct link, publish it to <a href="/features/store">the Store</a>, or feature it on your public profile, so anyone can import an editable copy.</p><ul class="ed-spot__pts"><li><b>Direct links:</b> anyone with a read-only link can inspect it in Studio and choose <b>Duplicate to my Works</b></li><li><b>Store and public profiles:</b> publish a licensed template or design system, pin it on your <code>@handle</code> profile, and visitors import an editable copy in one step</li><li>Run the Store and public links on your own Home, or publish through Happier Cloud</li></ul><a class="ed-quiet" href="${storeKindHref('designTemplate')}">Explore design templates in the Store <span class="arrow" aria-hidden="true">→</span></a></div><figure class="ed-spot__fig">${blocks.shareHTML}</figure></div>`,
      mount: blocks.mountShare,
    },
    {
      type: 'spotlights',
      id: 'figma',
      label: 'Figma import',
      items: [
        {
          id: 'figma-import',
          title: 'Bring your Figma work. Know what came&nbsp;along.',
          text: 'Existing Figma screens come into Happier Design without rebuilding every frame by hand. Supported layers, text and assets become editable canvas nodes, and unsupported elements are listed explicitly, so nothing silently disappears. From there, your team and agents iterate in real HTML and CSS.',
          points: ['Figma JSON exports, as editable layers', 'Frames, text, shapes, images and components become editable layers', 'Anything approximated or left out is listed by name'],
          pic: { html: blocks.importHTML, ar: 1.18, w: 560 },
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Room for everything you draw.',
      items: [
        { icon: 'devices', title: 'Start blank, at any size', text: 'A blank Work has one responsive frame, shown at desktop and phone width. Or start from a format such as Instagram portrait.' },
        { icon: 'folder', title: 'Your own order', text: 'Organize Works and Systems with personal folders in Design Home.' },
        { icon: 'branch', title: 'Designs in your repository', text: 'Keep independent copies in a connected Project checkout, link the checkout’s design system, and review changes in Git.' },
        { icon: 'lock', title: 'Yours, and encrypted', text: 'Account Works have restorable revisions and can use end-to-end encryption.' },
        { icon: 'palette', title: 'Open source, no extra tool', text: 'Design product screens and social graphics in the same workspace, without paying for a separate design tool or locking your assets away.' },
        { icon: 'plug', title: 'A plugin you can switch off', text: 'Design is MIT-licensed and bundled with Happier. Keep it on, or turn the built-in Design plugin off in Settings if you only want coding sessions.' },
      ],
    },
    {
      type: 'ledger',
      id: 'details',
      title: 'For the people who read the docs first.',
      rows: [
        { title: 'Ask for designs', claim: 'From a session, or from the canvas', body: 'Write what you want in a session, and the agent asks <b>Draw designs?</b> once, then draws them with the session’s own model. In Studio, choose <b>Start a Design panel…</b>, describe what to try and pick the agents.',
          specs: [['Widgets', 'Each design appears among the session’s Widgets as soon as it is finished, with a sentence about its idea'], ['Compare', 'Flip through them, open one in Details, or slide between As drawn and Your refinement'], ['Select parts', 'Mix copies those exact parts into one design; Explore again uses them as inspiration for a new round'], ['If one fails', 'Its card says so, and Try again draws only that one'], ['Where it runs', 'On a connected Machine, with its accounts and limits']],
          code: ASK, cap: 'Three directions for one screen, asked for in plain words.' },
        { title: 'On the canvas', claim: 'Layers, groups, locks and history', body: 'Draw with Rectangle and Text, or open Insert for icons, photos, your uploads and library components. Studio saves while you work.',
          specs: [['Layers', 'Shift-press layers under one parent and group them. Lock, unlock or ungroup from the group’s menu'], ['Draw', 'Mark an area, add a note and choose Send to session. The marks stay with their page until you clear them'], ['History', 'Look at an earlier version, or restore it. Undo is for a single change'], ['Agent saves', 'Undo and Redo step through what an agent saved, one save at a time']],
          code: KEYS, cap: 'The keys that save the most time.' },
        { title: 'Templates, fields and Bulk', claim: 'One design per row, from CSV or JSON', body: 'Declare a parameter on a layer, give it a key and a label, and bind it. Fill shows the values in every format; Bulk makes one slide for each row of a list.',
          specs: [['Source', 'Add rows by hand, open a CSV or JSON file, or paste rows. Columns are matched to parameter keys'], ['An agent can fill it', 'Choose Ask agent to fill rows, give it your brief, and paste its JSON'], ['Dependent fields', 'A Switch decides when they show'], ['When a row fails', 'You see which row and which parameter, and retry only the failed ones'], ['Download', 'One PNG per row, in a ZIP']],
          code: BULK, cap: 'A campaign as a list: each row becomes a slide.' },
        { title: 'In your repository', claim: 'A copy that is reviewed like code', body: 'Choose <b>Save a copy to a repository…</b> beside the design’s name. The copy lives in <code>.happier/designs/</code> and changes along with your code; <b>Commit…</b> opens Source control for that checkout.',
          specs: [['Offline computer', 'The computer with the checkout has to be online to open that copy'], ['Comments and Draw', 'Stay with the design on your Home'], ['Sharing', 'Sharing the design never shares the repository. Publish a frozen preview for people who can’t reach it']],
          code: REPO, cap: 'The design, next to the code it became.' },
        { title: 'Updates from the Store', claim: 'Your changes are never overwritten by surprise', body: 'If you follow a template and have edited your copy, <b>Update available</b> puts your version and the new one side by side, and names each part that changed in both.',
          specs: [['Keep', 'Keep mine as a separate copy, and open the new version beside it'], ['Replace', 'Apply the new version to your current design'], ['Components', 'A dot in Layers means a library update. Take it and keep matching local values, or reset overrides']],
          code: STORE, cap: 'You read what changed before you take it.' },
      ],
    },
    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Happier Design',
      items: [
        [
          'Does Happier Design replace Figma for vector illustration?',
          'No. Happier Design is built for responsive interface layouts in real HTML, CSS, and SVG that hand straight off to coding agents. It is not a vector pen illustration tool and does not offer live two-way sync with Figma.',
        ],
        [
          'Can two people edit the same design at the same time?',
          'Teammates can view a canvas together, see live presence, pin comments, and work on different frames cleanly. If two people save edits to the exact same frame at the exact same moment, Happier shows both versions so you can choose without losing work, rather than silently merging characters.',
        ],
        [
          'Can an agent overwrite our team’s shared design?',
          'Only as far as you let it. An agent working for you can save what you may edit yourself, once you allow it. Or have it propose the change with a before and after, and someone with edit access decides. History brings back an earlier version.',
        ],
        [
          'How do public preview links protect unfinished drafts?',
          'Viewers see the snapshot you choose to publish. When the latest draft is ready to share, update the existing preview at the same link. On Homes where Cloud link hosting is enabled, you can publish the encrypted snapshot through a connected Happier Cloud Account. An expired Cloud preview can be renewed at the same address with its existing comments. Drafts, private comments, revision history, and live team presence stay in Studio.',
        ],
        [
          'Does Happier Design cost extra?',
          'No. Happier Design is bundled with Happier under the MIT license and works on your own machines and on Happier Cloud alike.',
        ],
      ],
    },
  ],
  close: {
    title: 'Design the screen, then build it with the same agents.',
    text: 'Join the Happier 0.3 Alpha to design with your brand rules, compare variants and hand the chosen layout to a coding agent.',
  },
};
