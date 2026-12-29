// One job for the whole page: a shop gets a new checkout. A hundred tasks in five phases, each with who does it and what it waits for.
// Every number a scene says (how many are done, can start, or wait for one task) is worked out here, so a picture and its words agree.
export const PHASES = ['Understand', 'Build', 'Move', 'Try', 'Switch'];
/** id | what to do | who (c Claude, x Codex, o OpenCode, a Antigravity, y you, m Maya, s SHOP-44 in Linear) | what it waits for */
const RAW = [`a1|List every step of the old checkout|c
a2|Count what people pay with|x
a3|Read last year’s complaints|c
a4|Find out where people give up|x|a2
a5|List the emails it sends|c
a6|Write down all delivery prices|m
a7|Write down all tax rates|x
a8|Copy ten real orders to try with|x
a9|Compare three payment companies|c|a2
a10|Ask the accountant about invoices|m|a7
a11|Draw the new steps|c|a1 a3
a12|Agree on the words|m|a11
a13|Decide what stays as it is|y|a11
a14|Write the plan for the switch|c|a13`, `b1|Show the basket|x|a11
b2|Change how many|x|b1
b3|Take something out|x|b1
b4|Keep the basket for a week|x|b1
b5|Say when something is sold out|a|b1
b6|Use a gift card|c|b2
b7|Basket on a phone|a|b2 b3
c1|Write an address|c|a11
c2|Check the postcode|c|c1
c3|Another address for the bill|c|c1
c4|Remember the address|c|c1
c5|Buy without an account|o|c1
c6|Countries we send to|o|a6
d1|Work out the delivery price|x|a6 a11
d2|Choose a day|x|d1
d3|Pick it up in the shop|x|d1
d4|Say when it arrives|x|d2
e0|Choose the payment company|y|a9
e1|Connect the payment company|c|e0
e2|Pay by card|c|e1
e3|Pay from the bank|c|e1
e4|Pay later|x|e1
e5|When the bank says no|c|e2
e6|Never take money twice|x|e2
e7|Give the money back|c|e2
e8|Payment on a phone|a|e2 e3
f1|Write the order down|c|b1 c1 d1
f2|Give it a number|c|f1
f3|Take it from the stock|x|f1
f4|Work out the tax|x|a7 a11
f5|Make the invoice|x|f4 a10 f2
f6|Thank-you page|c|f1 e1
g1|Order email|c|f2 a5 a12
g2|“It’s on its way” email|c|g1
g3|Emails in two languages|c|g2
h1|Buttons and fields|a|a11
h2|Works with the keyboard|a|h1 c1
h3|Can be read aloud|a|h1`, `y1|Say yes to Move|y|f1 c4 e2
i1|Copy the customers|x|y1
i2|Merge people who are there twice|x|i1
i3|Old addresses that don’t fit|x|i1 c2
i4|Passwords stay the same|c|i1
i5|Look at 50 customers by hand|m|i2 i3
j1|Copy three years of orders|x|f1 i1
j2|Old order numbers stay|s|j1
j3|Old invoices still open|c|j1 f5
j4|Orders that are on their way|c|j1
j5|Add up both and compare|x|j2
j6|Look at 50 orders by hand|y|j5
k1|Copy the stock|o|f3 y1
k2|Copy the prices|o|a13 y1
k3|Gift cards and what is left|c|b6 y1
k4|Compare with the shelf|m|k1
l1|Old links still work|o|a13`, `m1|Buy one thing|x|f6 e2
m2|Buy ten things|x|m1
m3|Pay in every way|x|e2 e3 e4
m4|Send something back|c|e7
m5|Every country|o|c6 e2
m6|Old phones, old browsers|a|b7 e8
m7|Only with the keyboard|a|h2 e2
m8|Open an order from the old shop|c|j2
n1|Invite twenty customers|y|m1 m3
n2|Watch three of them buy|m|n1
n3|Collect what they say|c|n1
n4|Repair what they trip over|c|n2 n3
n5|Ask them again|c|n4
o1|A thousand people at once|x|m1
o2|The payment company is down|x|e5
o3|Two people, one last mug|x|f3 m1
o4|Stop in the middle of paying|x|e6
p1|Write the help article|c|f6`, `q1|Choose a quiet hour|y|a14
q2|Say yes to the switch|y|n5 o1 j6 p1 q1
q3|Put a note on the old one|x|q2
q4|Copy the last orders|x|q3
q5|Open the new one|c|q4 k4
q6|Buy something ourselves|m|q5
q7|Tell customers it’s there|y|q6
r1|Watch the first hundred orders|c|q5
r2|Compare the money with the bank|m|r1
r3|Repair what comes up|c|r1
r4|Ask ten customers|c|r1
s1|Switch off the old payments|x|r2
s2|Delete the cards it kept|x|s1`];
export const WHO = { c: ['claude', 'Claude'], x: ['codex', 'Codex'], o: ['opencode', 'OpenCode'], a: ['antigravity', 'Antigravity'], y: ['', 'You'], m: ['', 'Maya'], s: ['linear', 'Jonas, in Linear'] };
export const JOB = RAW.flatMap((lines, phase) => lines.split('\n').map((l) => { const [id, name, who, needs = ''] = l.split('|'); return { id, name, who, phase, needs: needs.split(' ').filter(Boolean) }; }));
const at = new Map(JOB.map((t, i) => [t.id, i]));
JOB.forEach((t, i) => { t.i = i; t.needs = t.needs.map((id) => at.get(id)); t.frees = []; });
JOB.forEach((t) => t.needs.forEach((n) => JOB[n].frees.push(t.i)));
const reach = (i, key, seen = new Set()) => { for (const n of JOB[i][key]) if (!seen.has(n)) { seen.add(n); reach(n, key, seen); } return seen; };
/** Everything a task still has behind it, and everything that comes after it. */
JOB.forEach((t) => { t.before = reach(t.i, 'needs'); t.after = reach(t.i, 'frees'); });
const depth = (t) => (t.deep ??= t.needs.length ? 1 + Math.max(...t.needs.map((n) => depth(JOB[n]))) : 0);
JOB.forEach(depth);

/** The job played once through: when each task starts and ends, with seven at work at most. The answer you owe (which payment company) takes its time. */
const ASK = at.get('e0'), PLACES = 7;
(() => {
  let t = 0; const busy = new Set();
  while (JOB.some((x) => x.end === undefined)) {
    for (const i of busy) if (JOB[i].start + JOB[i].long <= t) { JOB[i].end = t; busy.delete(i); }
    const free = JOB.filter((x) => x.start === undefined && x.needs.every((n) => JOB[n].end !== undefined)).sort((a, b) => b.after.size - a.after.size || a.i - b.i);
    for (const x of free) if (busy.size < PLACES || x.i === ASK) { x.start = t; x.long = x.i === ASK ? 5 : 1 + ((x.i * 7) % 3); busy.add(x.i); }
    t += 1;
  }
})();
export const END = Math.max(...JOB.map((t) => t.end));
export const QUESTION = JOB[ASK];
/** A task at a moment: done, work, you (it waits for your answer), can (it could start) or wait. */
export const stateAt = (t, now) => (t.end <= now ? 'done' : t.start <= now ? (t.who === 'y' ? 'you' : 'work') : t.needs.every((n) => JOB[n].end <= now) ? (t.who === 'y' ? 'you' : 'can') : 'wait');
export const SAYS = { done: 'Done', work: 'Under way', you: 'Waits for you', can: 'Can start', wait: 'Waits' };
export const tally = (now) => { const n = { done: 0, work: 0, you: 0, can: 0, wait: 0 }; JOB.forEach((t) => { n[stateAt(t, now)] += 1; }); return n; };
