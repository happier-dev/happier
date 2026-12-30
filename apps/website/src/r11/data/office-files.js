// Office files (/features/office-files): point at one place in a Word, Excel or PowerPoint file, say what should be there, see old and new where it
// stands, keep it or undo it. A live scene opens each chapter (../scenes/office-files): a hallway full of jam, a conga line, walruses, the app itself,
// a picture gallery, a sunbed, a police line-up and a letter in invisible ink.
// What the page may say: .project/plans/2026-12-27-agents-at-work/13-office-documents.md. Its table of operations sets the limits in #by-format; opening a
// file is Files' story, documents with comments are Artifacts', drawing slides is Design's.
import { btn, group, row, seg, sheet } from '../engines/aui.js';
import { facts } from '../scenes/markup.js';
import * as candle from '../scenes/office-files/candle.js';
import * as conga from '../scenes/office-files/conga.js';
import * as gallery from '../scenes/office-files/gallery.js';
import * as hall from '../scenes/office-files/hall.js';
import * as lineup from '../scenes/office-files/lineup.js';
import { KIND, file, lines, words } from '../scenes/office-files/parts.js';
import * as pool from '../scenes/office-files/pool.js';
import * as prices from '../scenes/office-files/prices.js';
import * as walruses from '../scenes/office-files/walruses.js';

/** A scene and what else is true about it. */
const scene = (s, list) => ({ html: `${s.html}${facts(list)}`, mount: s.mount, bleed: true });
const a = (href, text) => `<a href="${href}">${text}</a>`;

/** What each kind of file lets you change, what stays, and what to know before. */
const FORMATS = [
  { k: 'x', extra: ['side'], change: 'A price, a range, a whole column. Or the same change in many places at once.', stays: 'Formulas, the other sheets, pivot data and pictures. What is counted from your change is counted again.', know: 'A workbook with macros opens for reading. It isn’t changed, and its macros never run.' },
  { k: 'w', extra: ['tuft'], change: 'A word, a sentence, a paragraph. Make it shorter, friendlier or right.', stays: 'Headers, footnotes, comments, bookmarks, form fields, citations, and tracked changes from before.', know: 'Page numbers and the table of contents catch up when Word opens the file. Notes on who changed a section’s layout go; you are told first.' },
  { k: 'p', extra: ['bow'], change: 'A title, a line, any text on a slide. Or a picture, exchanged for another one.', stays: 'The other slides, also where the same words or the same picture stand. Position, size, rotation, link and animation of the picture.', know: 'A picture from the slide’s layout stands on many slides, so it can be looked at here and not exchanged.' },
];
const BODY = { x: `<path d="M34 128h164M34 158h164M34 188h164M34 218h164M34 248h164M112 128v120" stroke="#cfe0d4" stroke-width="3"/><rect x="114" y="190" width="82" height="26" fill="#1f8a4d" opacity=".25"/>`, w: `${words(38, 146, 'Dear Priya,', { size: 19, font: 'Georgia, serif' })}${lines(168, [150, 156, 132])}${lines(218, [150, 120, 70])}`, p: '<rect x="36" y="126" width="160" height="112" rx="5" fill="#fbe0cd"/><circle cx="76" cy="182" r="26" fill="#d2562c" opacity=".75"/><path d="M116 164h62M116 180h50M116 196h56" stroke="#a8512f" stroke-width="7" stroke-linecap="round"/>' };
const formats = `<div class="of-t">${FORMATS.map((f) => `<article><i data-m="ok">${file(f.k, BODY[f.k], f.extra)}</i><h3>${KIND[f.k].name}</h3><dl><div><dt>You change</dt><dd>${f.change}</dd></div><div><dt>This stays</dt><dd>${f.stays}</dd></div><div><dt>Good to know</dt><dd>${f.know}</dd></div></dl></article>`).join('')}</div>`;

/** A sheet of the app beside a technical detail. */
const panel = (title, sub, rows, acts = '') => ({ html: sheet(title, sub, `${group({ rows })}${acts ? `<div class="aui-acts">${acts}</div>` : ''}`), ar: 1.3, w: 560 });

export default {
  docs: 'https://docs.happier.dev/code/files-and-editor',

  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Point at a price.<br>It changes.',
    lede: 'Open a Word, Excel or PowerPoint file on any device, point at the place and say what should be there. Everything else in the file stays as it&nbsp;was.',
    scene: hall.html,
    mount: hall.mount,
  },

  sections: [
    {
      type: 'custom',
      id: 'point-and-say',
      title: 'One wrong number.<br>One free hand.',
      lede: 'The quote goes out at noon, and you’re at a wedding. Touch the place on your phone, say what should be there, look at it, keep&nbsp;it.',
      ...scene(conga, [
        ['It knows where you mean', 'The place goes into your message in words you can read, such as <b>Quote, B5</b>. No row counting, no “the third one from the bottom”.'],
        ['Look, then keep', 'Old and new stand side by side, right in the file. <b>Keep</b> settles it, <b>Undo</b> puts the file back.'],
        ['The agent you already use', `Claude Code, Codex or ${a('/features/agents', 'any other agent')} in your session. It changes the real file, where it lies.`],
        ['Another picture', 'Press a picture on a slide and take one from your phone or from your project.'],
      ]),
    },

    {
      type: 'custom',
      id: 'total-follows',
      title: 'Change one price.<br>The total turns with&nbsp;it.',
      lede: 'What is counted from it is counted again at once, on the other sheets too. And you read what followed, apart from what you&nbsp;changed.',
      ...scene(walruses, [
        ['Said, not hidden', '“The total is now €187. It was €259.” What followed from your change never looks like something you typed.'],
        ['The others sleep on', 'A number that has nothing to do with it stays exactly as it was.'],
        ['Locked is locked', 'A protected cell isn’t changed, by an agent either. You read why, and the file stays as it is.'],
      ]),
    },

    {
      type: 'custom',
      id: 'many-changes',
      title: 'Forty prices.<br>One&nbsp;sentence.',
      lede: 'Select a column and say “up by 4%”. Go from one change to the next, or keep them all in one press. One Undo takes back all&nbsp;forty.',
      ...scene(prices, [
        ['Across sheets and files', 'Previous and Next walk through every change, into the next sheet, another slide or another file.'],
        ['One of them is wrong?', 'Point at it and say so, or type the right one.'],
        ['The open file keeps up', 'When an agent is done, the file you’re looking at shows it by itself, and you stay at the same place.'],
        ['File by file', 'Each file is put back by itself. One that somebody changed in the meantime stays as it is, and is named.'],
      ]),
    },

    {
      type: 'custom',
      id: 'rest-stays',
      title: 'You asked for one thing.<br>One thing&nbsp;happens.',
      lede: 'Last time somebody fixed one line, the whole document looked different? Here only the place you pointed at is&nbsp;changed.',
      ...scene(gallery, [
        ['Exactly that place', 'The same words may stand ten times in the file. Only the ones you pointed at change.'],
        ['Told before, not after', 'If saving would touch something else, Happier says what, before the file is replaced, and offers to save a copy.'],
        ['Never half done', 'The change is made on a copy. If it fails, your file hasn’t been touched.'],
        ['The old picture is really gone', 'Swap a picture in a presentation, and the old one leaves the file when nothing in it uses it any more. If it could still be inside, you read that before you download or share.'],
      ]),
    },

    {
      type: 'custom',
      id: 'by-format',
      title: 'What changes, and what&nbsp;doesn’t.',
      lede: 'Three kinds of file, and an honest list for each.',
      html: formats,
    },

    {
      type: 'custom',
      id: 'somebody-was-faster',
      title: 'Somebody was faster?<br>Yours is&nbsp;kept.',
      lede: 'Type a small correction yourself: a cell, a paragraph, a line on a slide. If a colleague or an agent saved in the meantime, you see both and&nbsp;choose.',
      ...scene(pool, [
        ['One Save, one change', 'Nothing is written while you type. Escape drops it.'],
        ['Never over somebody else', 'If the file changed since you opened it, your Save waits. Look at the latest, put yours in again, or save a copy.'],
        ['Only for looking', 'Some parts of a file can’t be edited here. They say so, with the reason, before you start.'],
      ]),
    },

    {
      type: 'custom',
      id: 'versions',
      title: 'Seven “final” files.<br>Or one, with seven&nbsp;versions.',
      lede: 'When you correct a file an agent gave you, it gets another version instead of another name. The earlier ones still open, exactly as they went&nbsp;out.',
      ...scene(lineup, [
        ['The computer can be off', 'You still read, download and share the file on any device, although the computer that made it is switched off. <a href="/use-cases/fix-a-spreadsheet">Fix a price on the way to the customer</a>.'],
        ['Start from an earlier one', 'Happier asks first: should the change go into the latest file, or into a copy?'],
        ['You share what you see', 'If the file was replaced while you looked at it, nothing goes out until you’ve seen the other one.'],
        ['In a project folder', `There a file is an ordinary file: Undo waits until you press Keep. ${a('/features/artifacts', 'Save it as an Artifact')} to give it versions.`],
      ]),
    },

    {
      type: 'custom',
      id: 'tracked-changes',
      title: 'For the uncle who only&nbsp;believes&nbsp;Word.',
      lede: 'Your file stays clean. If somebody wants to see every change, make a copy with tracked changes, in Word’s own red&nbsp;marks.',
      ...scene(candle, [
        ['Real marks', 'They open in Word like anybody’s, to accept or refuse one by one.'],
        ['The old marks stay', 'Were there tracked changes before? They stand beside yours. You’re reminded that <b>Accept All</b> in Word accepts those, too.'],
        ['As long as both are there', 'The copy compares two versions. If the earlier one is no longer kept, Happier says so instead of guessing.'],
      ]),
    },

    {
      type: 'gets',
      id: 'capabilities',
      title: 'Everything for Office files.',
      lede: 'On your phone, in the browser and in the desktop app.',
      items: [
        { icon: 'pointer', href: '#point-and-say', title: 'Point instead of describing', text: 'Select a cell, a range, a paragraph, a slide, a shape or a picture, with a finger or the keyboard, and add it to your message.' },
        { icon: 'review', href: '#point-and-say', title: 'Old and new in place', text: 'The change stands where it happened, with what was there before, then Keep or Undo.' },
        { icon: 'chart', href: '#total-follows', title: 'Formulas that follow', text: 'Results that depend on your change are counted again, on every sheet, and named.' },
        { icon: 'layers', href: '#many-changes', title: 'Many changes, one decision', text: 'Walk through forty places with Previous and Next, and keep or undo all of them at once.' },
        { icon: 'keyboard', href: '#somebody-was-faster', title: 'Type it yourself', text: 'Edit a cell value, a paragraph or the text on a slide without an agent.' },
        { icon: 'shield', href: '#somebody-was-faster', title: 'No lost corrections', text: 'If somebody saved first, what you typed stays beside the latest file until you decide.' },
        { icon: 'clock', href: '#versions', title: 'Earlier versions', text: 'Results keep a history: open, download or share the exact version you mean.' },
        { icon: 'file', href: '#tracked-changes', title: 'Copy with tracked changes', text: 'A second Word file shows the changes as Word’s own marks. Yours stays clean.' },
        { icon: 'image', href: '#by-format', title: 'Another picture on a slide', text: 'It fills the same frame, cropped in the middle and never stretched.' },
        { icon: 'plug', href: '#under-the-hood', title: 'Your own editor, if you run one', text: 'Hand a file to your ONLYOFFICE or Collabora server and get it back as the next version.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Small things that<br>save an&nbsp;evening.',
      items: [
        { icon: 'folder', href: '/features/files', title: 'Beside all your other files', text: 'Office files open in Files, next to code, PDFs, images and Markdown.' },
        { icon: 'voice', href: '/features/voice', title: 'Say it instead of typing', text: 'Point at the paragraph and dictate what should be different.' },
        { icon: 'review', href: '/features/reviews', title: 'Let somebody read it first', text: 'A review of a report or a workbook puts each finding at its place, and you decide them one by one.' },
        { icon: 'bookmark', href: '/features/artifacts', title: 'Share it with people', text: 'Give a finished file to a person, a Team or a link, in the version you opened.' },
        { icon: 'palette', href: '/features/design', title: 'Draw something from scratch', text: 'Posters, screens and slides start on the canvas in Design.' },
        { icon: 'image', title: 'The picture’s description', text: 'When you exchange a picture, its description for screen readers is shown beside it, so you can correct that, too.' },
        { icon: 'markdown', title: 'A font you don’t have', text: 'If another one stands in for it on your screen, a quiet line says which. The file keeps its own.' },
        { icon: 'lock', title: 'Macros never run', text: 'Opening a document runs nothing that is inside it.' },
        { icon: 'devices', title: 'No Office on the phone', text: 'You read, correct, download and share in Happier. Word and Excel don’t have to be there.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      title: 'How your file<br>stays&nbsp;whole.',
      lede: 'For everybody who has lost a formula before.',
      rows: [
        {
          title: 'Prepared on a copy, replaced once',
          claim: 'Your file is never written halfway',
          body: 'The agent’s tool works on a private copy, compares it with the original and shows you what is different. The file is replaced in one step, and only if it is still the one you opened.',
          specs: [
            ['Bound to', 'The version you pointed at'],
            ['Writes', 'One for a change, one more if you undo it, none while you type or press Keep'],
            ['Somebody saved first', 'Nothing is overwritten; your change waits beside the latest file'],
            ['Connection lost', 'On return you see whether the prepared version, the original or another one is there'],
          ],
          pic: panel('Party quote.xlsx', 'What the review stands on', [row({ g: 'table', title: 'The version you opened', meta: '14:02' }), row({ g: 'copy', title: 'The prepared copy', sub: 'B5: €91 to €19', meta: '1 change' }), row({ g: 'circleCheck', title: 'The file in the folder', sub: 'Still the one you opened', meta: 'Ready' })], `${btn('Undo')}${btn('Keep', 'primary')}`),
          cap: 'Replaced only if it is still the file you opened.',
        },
        {
          title: 'A real Office engine, only when you need it',
          claim: 'The same tested version on Linux, macOS and Windows',
          body: 'Changes go through an editing engine made for these formats, not through a guess at the file’s insides. Happier fetches one pinned version the first time you need it. Before we move to the next one, it has to pass the same set of sample files again.',
          specs: [
            ['Formats', '.docx, .xlsx, .pptx'],
            ['On your computer', 'No Microsoft Office and no Node needed'],
            ['Other sessions', 'Carry no extra instructions and start as fast as before'],
            ['Fonts', 'Come with Happier; the viewer asks no outside service for them'],
          ],
          pic: panel('Office tools', 'Managed by Happier', [row({ g: 'wrench', title: 'Editing engine', sub: 'Pinned, repaired when needed', meta: 'Ready' }), row({ g: 'eye', title: 'Viewer', sub: 'Word, Excel, PowerPoint', meta: 'On this device' }), row({ g: 'server', title: 'Runs on', sub: 'The computer that holds the file', meta: 'Bakery laptop' })]),
          cap: 'Fetched on first use, the same on every system.',
        },
        {
          title: 'What an agent gets to see',
          claim: 'The place you pointed at, and an outline',
          body: 'An agent has two ways to touch an Office file: look at it, and change one named place. It starts with what you selected and a short outline of the file, and reads more when the work needs it. Looking is read-only; changing follows your approval settings, whoever asks.',
          specs: [
            ['Look', 'Reads a place in the version you opened'],
            ['Change', 'Takes the same place, the version and what should be there'],
            ['Asked by', 'You in the app, an agent in a session, or the command line: the same rules'],
            ['Text in the file', 'Is content, never an instruction to run something'],
          ],
          pic: panel('Letter to Priya.docx', 'What goes with your message', [row({ g: 'list', title: 'Outline', sub: '2 pages, 7 paragraphs, 1 table' }), row({ g: 'pencil', title: 'Third paragraph', sub: '“Orders must be received by Friday.”', meta: 'You selected this' }), row({ g: 'shield', title: 'Changing a file', right: seg(['Ask me', 'Allow'], 0) })]),
          cap: 'A place, an outline, and your approval settings.',
        },
        {
          title: 'Your own ONLYOFFICE or Collabora server',
          claim: 'Optional, and it never becomes a must',
          body: 'Does your company already run a shared editor? Connect it with a plugin. Happier names where the file will go before it leaves, and what you save there comes back as the next version of the same file. If the connection fails, the ordinary viewer and Download are still there.',
          specs: [
            ['Works with', 'ONLYOFFICE and Collabora servers you or your Team run'],
            ['Good for', 'Heavy formatting, and several people typing at the same time'],
            ['Before it leaves', 'You see the destination and say yes'],
            ['Without it', 'Everything else on this page works the same'],
          ],
          pic: panel('Open it in your document editor?', 'The file goes to this server', [row({ g: 'table', title: 'Spring prices.xlsx', meta: 'Version 4' }), row({ g: 'globe', title: 'office.rye.example.com', sub: 'Run by your Team' })], `${btn('Not now')}${btn('Send it and open', 'primary')}`),
          cap: 'You see where the file goes before it goes.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Office files',
      items: [
        ['Do I need Microsoft Office for this?', 'No. Happier opens Word, Excel and PowerPoint files and changes them without Office, on your phone and on your computer. The files stay ordinary .docx, .xlsx and .pptx files, so anybody can open them in Office afterwards.'],
        ['Can I correct an Excel file on my phone?', 'Yes. Open it in Files, select the cells with a finger and say what should be there, or press Edit and type the value. You see the old and the new number in the cell, and the total that changed because of it, before you keep it.'],
        ['Does my computer have to be on?', `For a file in a project folder, yes: the change is made where the file lies. A file an agent handed over as a result is kept in your Home. You can read, download and share it with every computer off, and type a correction. If you ask an agent to change it, choose any computer you can use. ${a('/features/always-on', 'Always-On')} keeps one awake for you.`],
        ['Will my formulas survive?', 'Yes. Changing a cell leaves the formulas where they are, and those that depend on it get their results again at once. If a workbook can’t be changed safely, Happier says so and leaves it alone.'],
        ['What happens to workbooks with macros?', 'You can open and read them. They aren’t changed here, because a workbook must not lose its macros on the way, and macros are never run.'],
        ['What about files with a password?', 'They aren’t opened. You get the reason, the file stays as it is, and you can still download it.'],
        ['Does it look exactly as in Word or PowerPoint?', 'Close, but not to the last hair. If a font is missing, a line says which one stands in for it. For the last look before printing, the program the file came from has the final word.'],
        ['Can I take a change back later?', 'In a project folder, Undo is there until you press Keep, and as long as nobody else has changed the file. A result keeps earlier versions, so you can go back to one after you kept a change. How many are kept is set on your Home.'],
        ['Can several people type in the same file at once?', 'Not letter by letter. Everybody can open and correct a file, and nobody’s Save overwrites somebody else’s. For live typing together, connect your own ONLYOFFICE or Collabora server.'],
        ['Do Google Docs and Microsoft 365 links work?', 'They stay links and open where they live. Download a copy as .docx, .xlsx or .pptx, and it is an ordinary file you can change here.'],
        ['Can I edit PDFs, too?', `No. PDFs open in ${a('/features/files', 'Files')}, where you read and search them. If you have the document a PDF was made from, change that one.`],
        ['How big can a file be?', 'Files up to 10 MB open here. Larger ones say so and can be downloaded.'],
        ['Who gets to read my document?', 'The people who may already open it, and the agent you ask. An agent sends what it reads to its model provider, as with any other file, and it starts with the place you pointed at. On an end-to-end encrypted Account the Home only stores what it can’t read. No edit sends a copy to anybody.'],
      ],
    },
  ],

  close: {
    title: 'It’s one number. Fix it from where you are.',
    text: 'Join the 0.3 Alpha and leave the rest of the file alone.',
  },
};
