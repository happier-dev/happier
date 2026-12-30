# Design labs: how to get premium results

This is the method behind the lab rounds the user rated best: the Home index, Homes journeys and Channels
(2026-09-28). The standalone contact sheet they replaced (`homes-journeys.html`) was rejected, even though
its product thinking was sound. The difference was the method, not the designer. The story labs of December
2026 (`.happier/design-lab/agents-at-work-1227/`, 18 stories, approved 2026-12-29) added the way of working below.

**An approved lab is what gets built (owner, 2026-12-30).** Labs "are not suggestions of how things should be
implemented. This is how things should look and how they should be implemented exactly", and they are "compared
deeply and completely against the implemented screens". Two consequences for whoever draws one:

- What the lab changes is exact, so draw nothing you wouldn't want built as drawn: no placeholder window, no
  control without a function, no number nobody measured.
- Everything around the change is the App as it ships. Where a lab and the App differ outside the marked changes,
  the App is right and the lab is corrected. A lab that quietly simplifies a page teaches the builder to remove
  features.

## The way of working

Do these in order. Steps 1 to 4 come before the first screen.

1. **Look at today's screens.** Open each page the lab touches in the running App, on a computer and a phone,
   light and dark, with real content, and save the pictures in the lab's `captures/`. A `/dev` page that mounts
   the real component is good for states the Account can't reach. Open the pictures; a source file doesn't show
   what a person sees. Include the menus, the "…" menu, the options and the panes: that is where features get
   lost. If a page can't be opened, say so in the notes and draw it from its component, not from memory.
2. **Read today's logic.** For each thing the lab shows, find its owner in the code: what is stored, which states
   exist, what each button does, which Action it runs, who may do it, what happens after a failure or a
   reopening. Read the approved plan and the owner's rulings on the subject. A state, a count or a button that no
   owner can supply is either marked new, with what it needs, or not drawn. In one round, drafts promised "14
   times" where nothing counts, and a selection in a list that has none; the leads found it only in review.
3. **Collect the labs that exist.** Search `.happier/design-lab/` for the subject. Note which scene is approved,
   which is chosen, which was replaced, and what is already built. **Never start again next to an existing lab.**
   Take its scene into the new folder and develop it there: copy the scene's own files, load shared kits by path
   and leave the old folder as it is, except for one line in its notes naming where the scene continues. Keep
   every decision the owner took on it.
4. **Write the table before drawing.** One row per thing the person sees or does, in the notes:

   | What | Today in the App (component) | Existing lab | Here: stays, extended, taken out into a shared part, or new | Why |
   | --- | --- | --- | --- | --- |

   - Everything the shipped page can do is in the table and stays. Removing or hiding a feature is a question for
     the owner, never a design decision.
   - "New" says why no existing part can do it. Something similar but different to an existing part is wrong.
     Look at the neighbours too: the composer, the pickers, side chats, reviews, checks, automations and widgets
     already answer many needs.
   - Where the new part belongs (which page, pane, menu or settings level) is decided here, with every other
     place that should show the same thing.
   - When other products do the same job, study how, and what a person can set there. Take what helps the person,
     in Happier's own form. Their names never appear in the lab.
5. **Tell it as one person's story.** A lab that explains a flow is a story from the first press to the result
   and the next visit, not a set of loose windows. One ordinary person, the same people, project and numbers on
   every screen, one data model behind it, so a figure is the same wherever it stands.
   - Every state has its own address and the lab bar walks through them with Next.
   - **What ifs** beside the main way: something fails, nobody answers, nothing is there yet, a member without
     rights, hundreds instead of three, no picture, only GitHub, another tool or agent, a plain list instead of a
     pretty page. The question to answer is whether it works in most real cases or only in the one drawn.
   - Every press does what it will do, or says "Not part of this story". Menus open at their button. What looks
     adjustable is adjustable, including typing a number.
   - Options (`maybe X, or Y?`) are separate frames with a recommendation. Unchosen ones stay, labelled "not
     chosen", and aren't built or compared.
6. **Settle the important moment first.** Name the one or two screens that decide whether the feature feels right.
   Make several really different compositions of them (different heroes, not different spacing), look at them side
   by side, choose, and only then draw the rest. Before each screen, answer: what does the person want here, what
   do they see first, what can be shown instead of told? A window that is a succession of labels and values is not
   finished. Use the shipped window anatomy (the dotted head, icons for choices, the real composer with its
   pickers, the details pane) before inventing one.
7. **Mark what's new.** A **What's new** switch (key N) puts a mark on each part the lab adds or changes. Everything
   unmarked is shipped and stays. The notes list the same marks with, for each: the shipped component it extends,
   what changes, what it needs from the logic.
8. **Write the notes per story** in `notes/<n>.md`: why it looks this way; the table of step 4; the new parts; the
   decisions taken without asking; the questions; what the lab doesn't pretend (what is only drawn).
9. **Check it with a script, then with your eyes.** A script presses through every step, what if and menu at 1440
   and 390, light and dark, and reports script errors, cut or overlapping text, buttons without a name, sideways
   scrolling, forbidden words and figures that disagree. It must report nothing. Then open the pictures yourself:
   every step once, the important moment in all four variants. The script finds breakage, not a dull or messy
   page. Judge alignment, empty space, whether a new person understands the page, and whether it is still
   recognisably the shipped page. Say which pictures you didn't open.
10. **Compare it with the App again.** Lay each finished screen beside its capture and write the differences as
    *wrong* (repair the lab), *new* (marked and in the notes) or *data* (only an example). Nothing else may remain.
11. **Have it read against the code.** Send the lab and its notes to the leads who own the touched parts and to an
    independent reviewer: does what is drawn exist, is something reused that should be, is a feature missing, does
    it promise what the logic can't keep? Correct the lab and the plan in the same step, because the two are one
    contract.
12. **Hand it to the owner** with the link to each story, the order to look at them, what is new in one sentence
    each, what to pay attention to, and the open questions with a recommendation. Building starts after the owner's
    yes. Answer their comments one by one; apply a correction everywhere the same part appears, not only on the
    screen they named, and to the plan.

**Several designers in one lab:** one owns the shared kit, the others only their own story files and notes. A
change to a shared part goes to its owner. One browser at a time per person, all pictures in one run.

**What to build on.** `.happier/design-lab/agents-at-work-1227/` has the story engine (`kit/lab.js`,
`story.html`, `stories/list.js`; "Add a story" in its `NOTES.md`), today's shipped pages as lab parts
(`kit/real.js`, `kit/real.css`, compared with the App in `notes/REAL.md`), the window family (`kit/window.js`),
and tools (`tools/shot.mjs`, `tools/check.mjs`, one `check-<n>.mjs` per story, `tools/capture-*.mts`). Load them by
path and compare a part with today's App before relying on it; the App moves on. Labs stay local and are never
committed.

**Who draws.** Labs are taste work: an Opus lane or the orchestrator. Another model can gather captures, code facts,
other products and existing labs, and check the notes against the code.

## The rules

1. **Build inside the standard lab format, in the feature's own lab folder.** Every lab uses the same
   shared kit: chrome, variant picker, light/dark toggle, notes, shell helpers and shot scripts. The kit
   lives in `.happier/design-lab/settings/` and `.happier/design-lab/app-surfaces/`.
   - A new feature, program or plan gets its own folder, `.happier/design-lab/<feature>/`. Its small
     `index.html` loads the shared kit and the shared lab host, plus only that feature's `screens-*.js`
     and CSS. Its shots go in its own `shots/` folder.
   - Don't append new features to `app-surfaces/index.html`. It already loads every past concept and has
     become too crowded to review. Extend an existing concept page only when refining that same concept.
   - Draw frames inside the shell as it ships (rail, columns, panes), reusing the shared shell helpers
     instead of redrawing them.
   - **Two forms.** Frames with variants (this kit) decide what one page or component looks like. A story lab
     (the way of working above) shows a flow, or a feature that spans several pages. A larger feature usually
     needs the story, with variants for its important moments.
   - Never make a one-off page or contact sheet. The user compares concepts side by side, and a different
     format reads as a lesser design.
2. **Product truth before pixels.** Before drawing, read the real owner: the manifest, data model, routes,
   states and actions, and for a plugin its `src/**` and docs.
   - Design only what the system can back.
   - Tag anything that needs new data or capability as `new` and list it.
   - Report every doc/code mismatch you find.
   - An invented activity feed, unread counts or a mute that doesn't exist makes a beautiful frame that
     can't ship.
3. **Quote the user, bind the decisions.** The brief carries the user's own words and every ratified
   decision.
   - Address every point the user raised, one by one.
   - Where the user asked a question ("maybe X, or Y?"), render the options as variants and recommend
     one, with the reason.
4. **Fewest frames that decide the design.**
   - One frame per decision.
   - Every desktop variant gets a 390 phone twin, and every frame renders in light and dark at 1440 and
     390.
   - No filler frames. In a story lab every step a person passes and every reachable what if is a frame that
     decides something; leaving out the failure or the second visit isn't lean.
5. **Populated, realistic data.** Use real-looking names, numbers, times, statuses and mixed states:
   working, needs you, failed, stale. A lab with three "Lorem" rows hides every density and hierarchy
   problem.
6. **Every state, not just the happy path.** Show fresh, loading, stale (showing cached data, refreshing),
   empty (explains what the surface is for and offers the next action), error with its recovery, and
   offline. Show these for each new surface or widget.
7. **The lab consumes the design system.** Reuse the approved primitives: row metrics, 32px segmented and
   search controls, popovers, the flat settings-sidebar column, pane headers, the empty-state composition.
   A lab that invents new chrome fails even when it looks good, because it can't be built through the
   owners.
8. **Load the taste layers.** Load this skill and `references/premium-feel.md` first, and run its
   self-check on every frame. Then load `make-interfaces-feel-better` and
   `interface-details` (Claude Code skills; a lane that cannot load them is not a lab or composition
   lane). Describe motion (morphs, drag, expansion) in the notes if the lab can't prototype
   it.
9. **A fixed output contract.**
   - The rationale for each frame.
   - The capability gaps (`new`).
   - At most 3 open questions, each with a recommended default.
   - A final message of 10 lines or fewer: the lab path, the concept ids, one recommendation per question.
10. **Design lanes design; build lanes build.** A lab lane never edits product source. Implementation
    lanes build the approved frames exactly and are validated side by side against them
    (`references/validation.md`). A better idea during building goes to the owner as a question with both pictures;
    until they answer, the lab is built.
11. **The orchestrator looks before the user does.** Open the rendered shots and check them against rules
    1–7 and steps 9 and 10. Reject any format drift, happy-path-only story or simplified shipped page before
    presenting.

12. **Each chosen scene gets a short spec**, a few lines in its notes:
    - the content column width and gutters;
    - how it behaves at 1440, 1920, 2560 and 390;
    - long and heavy content;
    - its states;
    - the motion intent.

    Draw on the product's roles, so the lab is built at the scale it was drawn. From the repo root,
    run `node apps/ui/scripts/exportDesignLabTokens.mjs` to refresh
    `.happier/design-lab/_shared/product-tokens.css` from the current light/dark web themes and the
    scale owners: the type roles (`HAPPIER_TYPE_SCALE`: `display`, `title`, `heading`, `label`,
    `reading`, `body`, `meta`, `micro`), the spacing steps (`theme.space`, `s2` to `s48`) and the
    layout roles (`HAPPIER_PAGE_METRICS`). The shared kit (`settings/lab.css`, `settings/craft.css`,
    `app-surfaces/app.css`) imports it and holds no type or spacing number of its own:
    - Text takes a role: `font-size: var(--product-type-body-size)` with
      `line-height: var(--product-type-body-line)` (and `-weight`, `-tracking`), or the `.t-body`
      class. Another weight is an emphasis (`var(--product-font-weights-semi-bold)`), never a number.
      `var(--product-type-face-default)` and `var(--product-type-face-mono)` pick the shipped static
      face by weight, as the app does.
    - Gaps and padding take a step (`var(--product-space-s12)`); frames take layout roles
      (`--product-page-column-reading`, `--product-page-sheet-inset-px`,
      `--product-page-section-gap-px`, `--product-page-row-min-height-px`,
      `--product-page-control-height-px`, …). Hairlines (0, 1, 3 px), negative optical offsets and
      glyphs sized to their box stay literal.
    - No half sizes and no in-between weights. When a scene needs a value no role has, propose a role
      change for every consumer, app included, in the round's report; never add a lab-only number.

    Feature lab CSS moves onto the roles when it is next touched. Serve labs from the repo root so the
    exported font-face URLs reach the app's font assets.

## Brief skeleton

```
Design-lab lane for <surface>. DESIGN LAB ONLY: no product source edits.
Read AGENTS.md, DESIGN.md, happier-ui-craft (+ references/premium-feel.md, references/design-labs.md); load make-interfaces-feel-better
and interface-details.
Study how the existing labs are built and follow exactly the same format: <lab path>.
Work through "The way of working" in design-labs.md in its order.
Today's screens: open and capture <pages>, computer and phone, light and dark, before drawing. They are the base; everything they can do stays.
Existing labs on this subject: <paths, and which scene is approved>. Develop them in <own folder>; don't start next to them.
Product truth: read <owners/plugin src/docs>; design only what exists; tag gaps `new`.
Table first: today (component), existing lab, here (stays, extended, shared part, new), why.
Story: <person, situation>. Important moments to settle first: <1 or 2>. What ifs: <list>.
Mark everything new with What's new; notes per story.
Binding decisions: <ratified list>.
The user's words: "<quote>". Address every point; where they asked a question, render variants and recommend one.
Scope: <frames/states>. Keep it lean: the fewest frames that decide, including failure, empty, many and the next visit.
Render light/dark at 1440/390 with the lab's shot tooling, run the lab's check to zero findings, and open the pictures yourself.
Write rationale, `new` gaps and ≤3 open questions (each with a default) to <lanes/…-lab.md>. Final ≤ 10 lines.
Concurrent labs: use your own concept page/CSS; add your index link last as one small edit.
```
