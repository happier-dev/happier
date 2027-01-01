// "Try this": three things for each question on /studies that anybody can do with any agent, each from a study in library.js. Only the server imports this file.
/** Section: [[what to do, why, the study's id]] */
export const TIPS = {
  split: [
    ['Keep a chain with one agent', 'If step two needs the answer from step one, give both to the same one. Split between several, the same job took 126 seconds instead of 59.', 'teams-distributed'],
    ['Try one agent first', 'Once a single agent solved about 45% of a kind of task by itself, more agents tended to make it worse.', 'google-scaling'],
    ['Save helpers for the long jobs', 'Of the tasks solved both ways, only one in eight was at least a fifth quicker with helpers.', 'subagents-parallel-pitfalls'],
  ],
  'how-many': [
    ['Count separate jobs, not agents', 'While there were hundreds of failing tests, 16 agents had plenty to do. With one big fault left, all 16 worked on that.', 'anthropic-compiler'],
    ['Cut the last big job into pieces', 'The author let a compiler that works do most files, and the agents only a few each. Then they could all go on.', 'anthropic-compiler'],
    ['Look at the disk, too', 'With hundreds of agents, it wasn’t the model that slowed everybody down. First it was memory, then the disk.', 'cursor-self-driving'],
  ],
  'hand-out': [
    ['Agree on one example first', 'Two changes can merge cleanly and still not fit. Name one input and the result you expect, before both begin.', 'cooperbench'],
    ['Give everybody a clear role', 'Better described roles took one team from 8 to 11 of 32 programs, a check against the original request to 13.', 'mast'],
    ['Say how much is wanted', 'One agent and a few searches for a simple fact, several with a part each for something big. Put that into the instructions.', 'anthropic-research'],
  ],
  talk: [
    ['Show who is doing what', 'Of everything two agents shared, this mattered most. Without it, two were slower than one.', 'delm'],
    ['Share a find at once', 'If it only came with the final report, nearly all of the gain in speed was gone.', 'delm'],
    ['Let them look things up', 'Notes that everybody can search cost far less than sending everything to everybody.', 'scalemas'],
  ],
  cost: [
    ['Help before the writing', 'Helpers who only explored and planned brought as much as helpers everywhere, for half the money.', 'teams-coding'],
    ['Let it compare with the original first', 'With one model, a single sentence did that, and brought most of what a whole team had brought.', 'parallel-subagents-repo'],
    ['Look at what each one costs', 'In one swarm, the planner used few tokens, and still two thirds of the money.', 'cursor-economics'],
  ],
  review: [
    ['Keep the first version', 'A reviewer repaired three and broke three others. The total looked the same.', 'cross-model-claude-codex'],
    ['Never ask in the same chat', '“Have another look, you may have missed something” was the worst of ten ways to find errors.', 'when-second-model-helps'],
    ['Say what was on purpose', 'The most common objection to AI reviews wasn’t “wrong”. It was “we did that on purpose”.', 'go-home-copilot'],
  ],
  nod: [
    ['Count answers before you let them talk', 'Nine separate answers and a count beat nine answers from a debate.', 'cannot-self-correct'],
    ['Let doubts be settled in the code', 'A critic helped once every doubt had to be answered by pointing to a line.', 'adversarial-review'],
    ['Different models, same mistakes', 'When two models were both wrong, they gave the same wrong answer in 60% of cases. Chance would be a third.', 'correlated-errors'],
  ],
  attempts: [
    ['Show the fault first', 'A vote found 77 good repairs. Choosing by a test that shows the fault found 96.', 'agentless'],
    ['Let somebody else write the tests', 'An agent that only knew the request wrote better tests than the one who had written the code.', 'agentcoder'],
    ['Ask the judge three questions', 'Does it meet the request, what came out, are there signs of errors? Together that judged better than any one question.', 'llm-as-verifier'],
  ],
  faster: [
    ['Count your own time, too', 'People spent the time they saved on reading what came out, on writing prompts and on waiting.', 'metr-rct'],
    ['Look again after two months', 'In open projects, the burst of speed was over by then. The more complex code was still there.', 'cursor-did'],
    ['Want to learn it? Do some of it yourself', 'With an AI chat, people finished their tasks and knew less about them afterwards.', 'shen-skill-formation'],
  ],
  ask: [
    ['Say what it’s for, in the first line', 'The goal is the one fact that’s worth most early. Where to find something matters less.', 'ask-early'],
    ['Late is still better than never', 'For rules the code has to follow, even a hint near the end helped.', 'ask-early'],
    ['Give it notes, not a smarter friend', 'A helper who knew something about the task helped more than one that was simply the better model.', 'magentic-ui'],
  ],
  yes: [
    ['Say yes, and what comes next', 'More than half of those who typed something with their yes said how to go on. But the step runs as it is. If that’s wrong, say no, and say how.', 'approvals-2612'],
    ['Say exactly which ones', '“Clean up my old branches” doesn’t say where to stop. With requests like that, most steps that went too far got through.', 'stress-auto'],
    ['A warning isn’t enough', 'Even after a correct alarm, 9 of 16 kept the bad code. Look at the change itself.', 'sabotage'],
  ],
  'at-once': [
    ['Plan what depends on what', 'With a shared plan and a board, 14 of 16 people finished all their tickets. Without, 8 did.', 'parallelpilot'],
    ['Count what’s finished', 'Five and ten agents earned the same points. With ten, far fewer tasks were really done.', 'unagi'],
    ['Answer the question that frees the most', 'The more agents share one person, the more it pays to sort their questions.', 'limited-attention'],
  ],
  'take-over': [
    ['Write down why, not only what', 'After a summary, agents often forgot which way they had already decided on.', 'what-was-i-doing'],
    ['Save the idea, not the transcript', 'In most failures looked at, the right memory was found, and the idea in it was buried.', 'vibemembench'],
    ['First short, then the details', 'A short account of an earlier repair, and the rest only when stuck: faster, and cheaper.', 'rem-memory'],
  ],
  rules: [
    ['Look again at what it wrote last', 'The more it had written in a session, the more easily it forgot a simple rule.', 'instr-decay'],
    ['Only where a step gets skipped', 'On hard coding tasks, fixed steps helped. On easy ones, they made no difference.', 'reminder-gates'],
    ['One thing at a time, and test it', 'A list of what’s missing, one item per session, a test, a note. That’s how a whole app got built.', 'long-running-harness'],
  ],
  skills: [
    ['Check whether it opened it', 'With many skills around, agents often didn’t pick a wrong one. They picked none.', 'skill-shadowing'],
    ['Show one worked example', 'If it takes the right tool and fills it in wrongly, an example took one maker’s test from 72 to 90%.', 'advanced-tool-use'],
    ['One tool can be enough', 'With nothing but a tool that runs code, results didn’t clearly change, and some of it got cheaper.', 'execute-code-ablation'],
  ],
  'agents-md': [
    ['Write it yourself', 'Files by the developers did better than files by the model, and cost a little less.', 'agentsmd-eval'],
    ['Leave out the tour of the project', 'Most files have one. It didn’t help agents find the right place sooner.', 'agentsmd-eval'],
    ['Ask it twice', 'Putting the question before and after a long list helped to look things up. For harder questions, it hardly did.', 'lost-middle'],
  ],
  'at-the-start': [
    ['Changed your mind? Sum it up', 'One message with everything that counts now won back part of what had got lost.', 'lost-multiturn'],
    ['Better still, start again', 'A fresh chat with the whole task in one message beat going on.', 'lost-multiturn'],
    ['Cut the longest output first', 'A limit on what each tool may print cut the cost by 14 to 26%.', 'harnesstax'],
  ],
  tricked: [
    ['Pick the tools before it reads', 'Chosen before it sees any mail or page, they can’t be talked into more.', 'agentdojo'],
    ['Don’t rely on the cleverest model', 'How clever a model was said little about how easily it was tricked.', 'injection-competition'],
    ['Ask what a sandbox really stops', 'Reading, writing, the network: each is a limit of its own. Close the one that would hurt.', 'contain-claude'],
  ],
  'how-long': [
    ['Ask what the number means', 'It’s how long a person would need, not how long the agent works. And it works out half the time.', 'metr-q4'],
    ['Say when it’s enough', 'Asked whether it was done, one agent nearly always said no. In most cases, its code was already right.', 'done-still-working'],
    ['Tell it how many steps are left', 'And be generous. A tight limit did real harm.', 'turn-control'],
  ],
};
