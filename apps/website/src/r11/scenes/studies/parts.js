// What the chapters of /studies are made of. An experiment always names who ran it and how many took part, and leads to its entry in the library.
import { LIBRARY } from './library.js';
import { replay } from './replay.js';
import { STORIES } from './stories.js';
import { PICTURES } from './tips-pictures.js';
import { TIPS } from './tips.js';

export { pc, per, plain, times, usd } from './units.js';

const BY = Object.fromEntries(LIBRARY.map((s) => [s[0], s]));
/** Under an experiment: who ran it in a few words, and how large it was. The full names and numbers stand in the library. */
const SHORT = {
  'google-scaling': ['Google and MIT', 'Up to 9 agents, mostly 3 and a lead', '260 setups'], 'subagents-parallel-pitfalls': ['Nanjing University and others', 'Up to 7 helpers at once', '354 tasks'], 'additional-agents-buy': ['University of Cambridge and Google', '3 helpers and a lead', '300 issues'], 'anthropic-research': ['Anthropic, about its own product', '3 to 5 helpers and a lead'],
  agensh: ['Microsoft Research, testing its own system', '1 to 1,024 agents', '5 programs'], cooperbench: ['Stanford University and SAP', '2 to 4 agents', '652 tasks'], 'teams-coding': ['Cohere', '2 to 16 helpers and a lead', '200 programs'], 'cursor-self-driving': ['Cursor, about its own research', 'Several hundred agents', 'One project'],
  'teams-distributed': ['Princeton, MIT, Cambridge and NYU', '1 to 5 agents', '5 repeats of each trial'], 'anthropic-compiler': ['Anthropic, about its own model', '16 agents', 'One project'], mast: ['UC Berkeley and others', 'Seven team systems', '1,642 runs'], 'msr-communication': ['Microsoft Research and UC Berkeley', '3 to 5 agents', '25 games'], letta: ['Letta', 'A lead with workers', 'Two long tasks'], delm: ['Stanford University, testing its own system', '2 or 4 agents', '10 long tasks'], scalemas: ['Meta and Harvard, testing their own system', '1 to 128 agents'],
  'parallel-subagents-repo': ['University of Illinois', '7 to 10 helpers over a run', '60 programs'], 'cursor-economics': ['Cursor, about its own product', 'Number of agents not given', 'One task'], 'salesforce-swarms': ['Salesforce', '4 agents', '3 runs each'], 'equal-budget': ['Stanford University', 'A few helpers'],
  'cross-model-claude-codex': ['UC Davis and others', 'A writer and a reviewer', '116 puzzles, one run each'], 'self-attribution': ['MATS and Anthropic', 'Ten models'], 'when-second-model-helps': ['One author, Korea', '2 reviewers', '900 reviews'], 'human-ai-review': ['Queen’s University, Canada', '278,790 conversations'],
  'diversity-collapse': ['Singapore and Shenzhen', '3 to 7 agents', '1,000 proposals for each setup'], 'not-all-flips': ['Beijing, Osaka and Shenzhen', '5 agents', '4,900 questions'], 'debate-du': ['MIT and Google', '3 agents'], 'cannot-self-correct': ['Google DeepMind and University of Illinois', '3 agents', '1,319 problems'], 'cost-of-consensus': ['Jožef Stefan Institute, Ljubljana', '10 agents', '1,017 questions'],
  'swe-verifier': ['University of Michigan and UT Austin', '3 separate tries', '500 bugs'], 'dei-diversity': ['Salesforce and Carnegie Mellon', '4 separate tries', '300 bugs'], 'agent-tests-value': ['Singapore, Shanghai and Edinburgh', '1 agent', '500 bugs'], 'done-still-working': ['Huawei', '1 agent', '371 bugs'],
  'metr-rct': ['METR', '16 people', '246 tasks'], 'metr-update': ['METR', '57 people', 'Over 800 tasks'], 'ms-cli': ['Microsoft, about tools it uses and sells', 'No random trial'], 'cursor-did': ['Carnegie Mellon University', 'Compared with 1,380 similar projects'], 'ambig-swe': ['Carnegie Mellon University', '1 agent', '500 bugs, 100 when guessing'], 'ask-early': ['PricewaterhouseCoopers', '1 agent', '84 tasks'], 'hil-bench': ['Scale AI', '1 agent', '300 tasks'], 'swe-chat': ['Stanford University', 'Nearly 18,000 sessions'], 'plan-mode': ['Microsoft', '24 people', '1 agent'],
  'auto-default': ['Anthropic, testing its own product', '1,053 people'], 'stress-auto': ['Hong Kong, Zhejiang and ETH Zurich', '128 requests'], 'approvals-2612': ['Stevens Institute and UMass Boston', '489 people', '10,322 sessions'], unagi: ['Microsoft and Indiana University', '24 people with 1 to 10 agents'], parallelpilot: ['Microsoft and Columbia, testing their own tool', '16 people with 2 to 8 agents'], jellyfish: ['Jellyfish, about its customers', '30 days'], 'codex-shift': ['OpenAI, about its own product', 'One week'], 'mark-2008': ['UC Irvine and Humboldt University', '48 people'],
  'handoff-debt': ['University of Tennessee and others', '2,172 takeovers'], dejavubench: ['NVIDIA and EPFL', '3 rounds each'], 'what-was-i-doing': ['Hokkaido University, testing its own method', 'One session, 105 runs'], vibemembench: ['Chinese Academy of Sciences and Alibaba', '111 tasks'], 'reminder-gates': ['Zhejiang, Oxford and Xidian', '1 agent', '200 accounts in each round'], 'instr-decay': ['Damon McMillan, HxAI Australia', '1,650 sessions'], agentless: ['University of Illinois', '300 issues'], 'turn-control': ['ByteDance', '1 agent', '100 bugs'],
  skillsbench: ['BenchFlow and many universities', '87 tasks'], 'skill-shadowing': ['Databricks', '2,545 runs'], 'advanced-tool-use': ['Anthropic, testing its own product', 'Number of tasks not given'], mcpverse: ['SenseTime', '250 tasks'], 'agentsmd-eval': ['ETH Zurich and LogicStar', '138 issues'], 'agentsmd-efficiency': ['Singapore, Heidelberg, Bamberg and King’s College', '124 small changes'], 'agentsmd-khatri': ['Prakhar Khatri', '17 tasks, 288 runs'], 'lost-middle': ['Stanford, Berkeley and Samaya AI', '2,655 questions'],
  'lost-multiturn': ['Microsoft and Salesforce', 'Over 200,000 simulated chats'], 'complexity-trap': ['JetBrains and TU Munich', '500 tasks'], 'same-model-harness': ['Sydney Lewis', '169 tasks'], harnesstax: ['UC Berkeley and Arena', '7,092 runs'], agentdojo: ['ETH Zurich and Invariant Labs', '629 attacks'], 'attacker-second': ['Google DeepMind, Anthropic, ETH Zurich and others', '12 protections', '500 people attacked'], 'injection-competition': ['Gray Swan, with makers of the models', '464 people attacked'], 'contain-claude': ['Anthropic, about its own product', '25 tries'], sabotage: ['Northeastern University', '107 people'],
  agentcoder: ['University of Hong Kong'], 'llm-as-verifier': ['Stanford, Berkeley and NVIDIA'], 'shen-skill-formation': ['Anthropic'], 'go-home-copilot': ['Saskatchewan, Singapore and Monash'], 'adversarial-review': ['Cornell and Stanford'], 'correlated-errors': ['Cornell University'], 'limited-attention': ['University of Sydney and Amazon'], 'rem-memory': ['Yale and Amazon'], 'execute-code-ablation': ['Rochester Institute of Technology'],
  'metr-q4': ['METR', '258 tasks'], 'anthropic-autonomy': ['Anthropic, about its own product', '500,000 sessions'], 'long-running-harness': ['Anthropic, about its own product', '1 agent', 'No numbers given'], 'magentic-ui': ['Microsoft, testing its own tool', 'A team of agents', '162 questions'],
};
export const ref = (id) => { const [who, ...size] = SHORT[id]; return `<p class="sy-ref"><a href="#s-${id}">${who}</a><span>${[...size, BY[id][3].replace(/ \(v\d+\)$/, '')].join(' · ')}</span></p>`; };
const part = (cls, name, text) => `<div class="sy-p ${cls}"><b>${name}</b><p>${text}</p></div>`;
const BULB = '<svg viewBox="0 0 30 30" aria-hidden="true"><path d="M11 24h8M12.500 27.500h5" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"/><path d="M11 20.500q0-3-2.600-5.200-2.400-2.600-1.200-6.300Q9 3.500 15 3.500T22.800 9q1.200 3.700-1.200 6.300-2.600 2.200-2.600 5.200z" fill="#ffd34d" stroke="currentColor" stroke-width="1.800"/></svg>';
/** An experiment as a story (stories.js): the question, the job in a picture, what came out, why, and what to take from it. */
const story = (key, result, source) => { const [q, art, job, why, take] = STORIES[key]; return `<h4>${q}</h4><div class="sy-j">${art}</div>${part('sy-p1', 'The job', job)}<div class="sy-o">${result}</div>${part('sy-p2', 'Why is that?', why)}<div class="sy-e"><p class="sy-take">${BULB}<span><b>Take this with you</b>${take}</span></p>${source}</div>`; };
/** An experiment played again, or one told in two or three sentences. `k`: the second or third one from the same study. */
export const shown = (id, experiment, k = 1) =>
  `<div class="sy-x">${story(k > 1 ? `${id}:${k}` : id, replay(experiment), ref(id))}</div>`;
export const told = (id, title, text) =>
  `<div class="sy-x sy-x--t">${story(id, `<h5>${title}</h5><p>${text}</p>`, ref(id))}</div>`;
/** The story of an experiment that you play yourself (`html`: puzzles.js, yes.js). */
export const played = (id, html) =>
  `<div class="sy-row"><div class="sy-x sy-x--p">${story(id, html, ref(id))}</div></div>`;
export const others = (list) =>
  `<h3 class="sy-but">What others found</h3><div class="sy-row sy-row--o" data-k="${list.length}">${list.join('')}</div>`;
export const choice = (us, you) =>
  `<dl class="sy-us"><div><dt>In Happier</dt><dd>${us}</dd></div><div><dt>Your choice</dt><dd>${you}</dd></div></dl>`;
/** What anybody can do with it (tips.js), each with the study it comes from. */
export const tips = (id) => `<h3 class="sy-but">Try this</h3><ul class="sy-tip">${TIPS[id].map(([what, why, study], i) => `<li>${PICTURES[id][i]}<b>${what}</b><span>${why}</span><a href="#s-${study}">${SHORT[study][0].replace(/, (about|testing) .*/, '')}</a></li>`).join('')}</ul>`;
export const chapter = (lead, rest, us, you) =>
  `<div class="sy"><div class="sy-row" data-k="${lead.length}">${lead.join('')}</div>${others(rest)}${choice(us, you)}</div>`;
