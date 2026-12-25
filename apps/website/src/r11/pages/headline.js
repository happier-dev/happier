// The hero headline's first line, before first paint. The one place the phrase pool lives: every bundled Agent as
// "<verb> <name>." (one phrase per Agent, its verb drawn from VERBS each visit; names and marks from agentRoster.ts, the list the Agents menu and /agents read; the logo dome draws the
// ones with a mark in the page's sprite) and one phrase per feature page (keyed by the
// slugs in features-index.js; home.js warns about any slug without one). A classic script in the head chooses this visit's
// order; a one-line inline call right after the h1 (HappierHeadline.apply()) writes the first phrase before the line can
// paint: no text swap, no shift. home.js drives the rotation from window.HappierHeadline. Each phrase is [lead, varying words]: verb first, short,
// true of the 0.3 product. On a phone a pair too wide for one line stacks (home.js), so the size never refits after paint.
import { AGENT_ROSTER } from '../agentRoster';

(function () {
  var AGENTS = AGENT_ROSTER.filter(function (a) { return a.headline; }).map(function (a) { return [a.headline, a.mark]; });
  var FEATURES = {
    agents: ['Let', 'agents team up.'], 'agent-swarms': ['Lead', 'a swarm.'], bots: ['Put', 'Bots to work.'], workflows: ['Run', 'your workflows.'], reviews: ['Review', 'every diff.'], issues: ['Pick up', 'every issue.'],
    discussions: ['Bring', 'everyone in.'], channels: ['Answer', 'from Slack.'], teams: ['Share', 'a session.'], 'managed-sign-in': ['Bring', 'your own SSO.'], voice: ['Talk', 'it through.'], 'voice-control': ['Control', 'apps by voice.'],
    'computer-use': ['Drive', 'a real desktop.'], browser: ['Preview', 'your app.'], terminal: ['Open', 'a terminal.'], files: ['Edit', 'any file.'],
    machines: ['Start', 'a sandbox.'], 'remote-workspaces': ['Open', 'any folder.'], providers: ['Pool', 'your accounts.'], usage: ['Track', 'your usage.'], secrets: ['Hand over', 'a secret.'],
    deployments: ['Ship to', 'production.'], servers: ['Run', 'your servers.'], databases: ['Query', 'your data.'], monitoring: ['Know', 'what broke.'],
    'software-factory': ['Ship', 'from an issue.'],
    design: ['Design', 'beside your code.'], insights: ['Watch', 'every funnel.'], 'data-views': ['Trust', 'one number.'], growth: ['Check SEO', 'after deploys.'], 'always-on': ['Answer', 'while you sleep.'],
  };
  var ERA = ['A new era of', 'software development.'];
  // What you do with any Agent in Happier (true of every bundled Agent: Sessions are steered, orchestrated, monitored and
  // resumed from any device, and work can be handed to another Agent). Each visit pairs every Agent with one at random.
  var VERBS = ['Steer', 'Orchestrate', 'Monitor', 'Resume', 'Hand off to'];
  var shuffle = function (a) { for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
  // This visit's order: each list shuffled, then spread evenly through each other, so Agents and features alternate
  // roughly (never more than two Agents in a row) and the cycle can wrap without repeating a phrase.
  function visitOrder() {
    var ag = shuffle(AGENTS.map(function (a) { return { lead: null, vary: a[0] + '.', mark: a[1] }; }));
    var fe = shuffle(Object.keys(FEATURES).map(function (k) { return { lead: FEATURES[k][0], vary: FEATURES[k][1], mark: null, slug: k }; }));
    var out = [], n = ag.length + fe.length, a = 0, f = 0, phase = Math.random();
    for (var i = 0; i < n; i++) { var want = Math.floor((i + 1) * ag.length / n + phase) - Math.floor(i * ag.length / n + phase); out.push(want && a < ag.length || f >= fe.length ? ag[a++] : fe[f++]); }
    return out;
  }
  // Give each Agent phrase a verb, never the lead of the phrase just before it (the opener's "Orchestrate" included), nor,
  // for the last phrase, the lead the cycle wraps back to.
  function withVerbs(list) {
    var prev = null, wrap = list[0].lead;
    return list.map(function (p, i) {
      if (p.lead) { prev = p.lead; return p; }
      var pool = VERBS.filter(function (v) { return v !== prev && (i < list.length - 1 || v !== wrap); }), lead = pool[Math.floor(Math.random() * pool.length)];
      prev = lead; return { lead: lead, vary: p.vary, mark: p.mark };
    });
  }
  var q = new URLSearchParams(location.search).get('head');
  var mode = q === 'agents' || q === 'era' ? q : 'range';
  // Every visit opens on the product's one-line claim; the shuffled pool rotates after it and the cycle returns to it.
  var OPENER = { lead: 'Orchestrate', vary: 'teams of agents.', mark: null };
  var order = withVerbs([OPENER].concat(visitOrder()));
  // ?head=agents (the lab's Agents mode): every Agent in the roster's order, each with its own verb.
  var agentOrder = withVerbs(AGENTS.map(function (a) { return { lead: null, vary: a[0] + '.', mark: a[1] }; }));
  var api = { AGENTS: AGENTS, FEATURES: FEATURES, ERA: ERA, VERBS: VERBS, mode: mode, order: order, agentOrder: agentOrder,
    eraHTML: '<span class="hl__era"><span>' + ERA[0] + '</span> <span class="hl-grad">' + ERA[1] + '</span></span>',
    sr: function (m) { return m === 'era' ? ERA.join(' ') + ' Everywhere you go.' : (m === 'agents' ? agentOrder : order).map(function (p) { return p.lead + ' ' + p.vary; }).join(' ') + ' Everywhere you go.'; } };
  // The first phrase. Until home.js places the parts by transform, they sit in ordinary centred flow (CSS), with a real
  // space between them, so the hand-over moves nothing.
  api.apply = function () {
    var lead = document.getElementById('lead'), vary = document.getElementById('agent'), hl = document.getElementById('hl'), h1 = document.getElementById('hero-h');
    if (!lead || !vary || !hl) return;
    h1.querySelector('.sr').textContent = api.sr(mode);
    if (mode === 'era') { hl.dataset.mode = 'era'; h1.dataset.head = 'era'; hl.insertAdjacentHTML('afterbegin', api.eraHTML); return; }
    var first = mode === 'agents' ? agentOrder[0] : order[0];
    lead.textContent = first.lead; vary.textContent = first.vary;
  };
  window.HappierHeadline = api;
})();
