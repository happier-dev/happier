# Claude UI orchestration

Load before a rendered surface change, a UI-lane brief, a visual capture or a design review.

- Any lane touching user-facing surfaces, components or animations follows "Taste digest" below before writing surface code.

- **Briefs carry the UI rule.** Every brief for a lane that changes what people see, including a new state, control, copy, error or repair view, names `.agents/skills/happier-ui-craft`, the design reference and the whole-page live check. The lane that adds a rendered state owns its craft or hands it to the composition owner before it lands.

- **Design fidelity is judged per page, live, by eyes.** Audits that diff code against a lab, or lists
  of region deltas, are inputs. A UI corridor is not done until a taste lane has compared each touched
  page whole (in its real shell, real-looking data, current loaded bundle, light/dark/phone) with its
  reference and recomposed what reads wrong, and the orchestrator has viewed the key side-by-sides
  itself. A stale bundle is not evidence; get a hot-reloaded or freshly exported UI first.

- **Design-lab rounds** follow "The way of working" in [design-labs.md](../../.agents/skills/happier-ui-craft/references/design-labs.md). The orchestrator's brief names the shipped pages to capture, the existing labs to develop further, the owners in the code and the owner's own words. Before the owner sees a lab, the orchestrator opens its pictures, and the leads of the touched parts and an independent reviewer have compared it with the code. An approved lab is built exactly; a deviation is a question to the owner.

- **One composition owner per surface.** One lane owns composition for the whole page, sheet or popover across its states and phone layout. Logic and data lanes supply hooks, props and data and coordinate visible changes with the composition owner. Scope UI briefs by surface so the page is judged as a whole. See [Building a designed page](../../.agents/skills/happier-ui-craft/references/validation.md).

- **UI lanes always get a live render path.** Never brief a UI lane with live rendering forbidden or
  the stack down; if no runnable stack exists, start or fix one first, or mark the UI work blocked.
  Use the available source development stack for live QA and verify its loaded UI. Server and account URLs are runtime parameters. Use the production export for checks that require it.
  Source-only verification of a UI lane is not a completion state. The orchestrator itself looks at the
  rendered whole pages (not only cropped elements) next to the lab at every UI boundary.

- **Looks run one at a time per host.** On Expo READY, wake owed looks in sequence, each in a new tab of
  the host's warm signed-in browser, not a cold profile each. Acceptance reviewers judge the builder's
  frames from disk and re-render live only for stale, wrong-state or doubtful frames.


- Separate visual capture from judgment when they require different skills. Capture same-state whole-page pairs, include motion frames and computed styles when relevant, and have the design reviewer judge the decisive pairs. Preserve the active lane’s evidence when resuming or handing off a design round.

- **Never run a Claude lane on a broken prerequisite.** Launch or resume a UI lane only after the render path and the
  fixes its pages need are confirmed (stack READY + page loads with data).

- **References first.** When the owner names a reference app/look, the lane reads its exact recipe from source first,
  and acceptance is measured in the owner's exact setup before the design reviewer judges it.

- **Images:** capture broadly, view narrowly — lanes save all pairs to disk; reviewers open the 2–4 decisive ones.

- **Taste digest:** before writing surface code, lanes touching user-facing surfaces, components or animations load
  `.agents/skills/happier-ui-craft` (Happier's method, which ranks first), DESIGN.md and a one-page digest of the taste
  skills; open an installed specialist (`make-interfaces-feel-better`, `interface-details`, `design-taste-frontend`,
  `gpt-taste`, `high-end-visual-design`, `minimalist-ui`, `redesign-existing-projects`, `apple-design`,
  `emil-design-eng`, `review-animations`) only for a concrete question. Neither digest nor specialist overrides
  DESIGN.md tokens, materials, primitives or the no-fork rule: translate web/landing-page recipes (fonts, palettes,
  GSAP, bento layouts) into Happier's owners, reuse existing components, themed tokens and text primitives, and treat
  duplicate animation/UI primitives as a review finding.
