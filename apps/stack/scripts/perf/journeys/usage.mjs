import { isAbsolute } from 'node:path';

const browser = (...args) => ({ op: 'browser', args });
const selector = testId => `[data-testid="${testId}"]`;
const testIdPattern = /^[a-z\d][a-z\d._:-]*$/iu;
const open = path => ({ op: 'open', path });
const click = testId => browser('click', selector(testId));
const waitForElement = testId => browser('wait', selector(testId));
const scroll = testId => browser('scrollintoview', selector(testId));
const normalize = value => value?.trim().replace(/\s+/gu, ' ');

function usagePath(layoutId) {
  const scope = JSON.stringify({ period: { relative: '30days' }, costBasis: 'auto' });
  return '/settings/usage?' + new URLSearchParams({ layoutId, scope, happier_hmr: '0' });
}

function populated(witness, prefix) {
  if (!testIdPattern.test(witness?.testId ?? '') || !witness.testId.startsWith(prefix)
    || typeof witness.text !== 'string' || !witness.text.trim()) {
    throw new Error(`Usage fixture requires an exact seeded value under ${prefix}`);
  }
  return witness;
}

function valuesVisible(witnesses, layoutId) {
  const expected = witnesses.map(({ testId, text, within }) => [selector(testId), normalize(text), Boolean(within)]);
  const layout = layoutId ? JSON.stringify(layoutId) : 'null';
  return browser('wait', '--fn', `(() => {
    const layout = ${layout};
    if (layout && new URLSearchParams(location.search).get('layoutId') !== layout) return false;
    if (document.querySelector('[data-testid="usage-page.header.reading"], [data-testid="usage-page.header.failed"], [data-testid="usage-page.header.scopeRefused"]')) return false;
    const normalize = ${normalize};
    const matches = (element, value) => element.getClientRects().length > 0 &&
      (normalize(element.textContent) === value || normalize(element.getAttribute('aria-label')) === value);
    return ${JSON.stringify(expected)}.every(([selector, value, within]) =>
      [...document.querySelectorAll(selector)].some(element => within
        ? [...element.querySelectorAll('*')].some(child => matches(child, value))
        : matches(element, value)));
  })()`);
}

function viewReady(layout, witness) {
  return valuesVisible([populated(witness, 'usage-area.widget.')], layout);
}

function view(layout, key = layout) {
  return (fixture) => ({ steps: [open(usagePath(layout)), viewReady(layout, fixture[key])] });
}

function drilldown(fixture, key, actions) {
  const before = populated(fixture.overview, 'usage-area.widget.');
  const after = populated(fixture[key], 'usage-area.widget.');
  if (before.testId !== after.testId || normalize(before.text) === normalize(after.text)) {
    throw new Error('Usage drilldown requires a different exact value for the same seeded metric');
  }
  return {
    prepare: [open(usagePath('overview')), valuesVisible([before], 'overview')],
    steps: [...actions, valuesVisible([after], 'overview')],
  };
}

const definitions = {
  'open-usage': ['open Overview', 'observe the seeded period total', view('overview')],
  usageCosts: ['open Costs', 'observe the seeded cost', view('costs')],
  usageAgents: ['open Agents', 'observe the seeded agent total', view('agents')],
  usageCoach: ['open Coach', 'observe the seeded finding', view('coach')],
  usageWork: ['open Work', 'observe the seeded project evidence', view('work')],
  usageRecap: ['open Recap', 'observe the seeded Recap value', view('recap')],
  usageRhythm: ['open Overview and scroll Rhythm into view', 'observe the seeded Rhythm value', fixture => {
    const rhythm = populated(fixture.rhythm, 'usage-area.widget.');
    const rhythmTitle = rhythm.testId.replace(/\.body\..+$/u, '.frame.title');
    return { steps: [open(usagePath('overview')), browser('wait', selector(rhythmTitle)), scroll(rhythmTitle), viewReady('overview', rhythm)] };
  }],
  usageHowYouWork: ['open How you work', 'observe the seeded activity', view('how-you-work', 'howYouWork')],
  usagePlans: ['open Plans', 'observe the seeded allowance', view('plans')],
  usagePeriodDrilldown: ['change Overview from 30 days to 7 days', 'observe the seeded 7-day value', fixture =>
    drilldown(fixture, 'period', [click('usage-filters.period:7days')])],
  usageAgentDrilldown: ['select the seeded Agent in Overview', 'observe that Agent’s seeded value', fixture => {
    if (!testIdPattern.test(fixture.agentOption ?? '') || !fixture.agentOption.startsWith('usage-filters.')) {
      throw new Error('Usage fixture requires the seeded Agent option');
    }
    const trigger = fixture.agentPicker === 'scope' ? 'usage-filters.scope' : 'usage-filters.agents';
    const mobileChoice = 'usage-filters.scope:open:agents';
    const openAgentChooser = fixture.agentPicker === 'scope' ? [click(trigger), waitForElement(mobileChoice), click(mobileChoice)] : [click(trigger)];
    return drilldown(fixture, 'agent', [...openAgentChooser, waitForElement(fixture.agentOption), click(fixture.agentOption)]);
  }],
  usageExport: ['choose the Recap JSON export', 'complete the browser download', fixture => {
    if (typeof fixture.downloadDirectory !== 'string' || !isAbsolute(fixture.downloadDirectory)
      || !testIdPattern.test(fixture.recapMenu ?? '') || !testIdPattern.test(fixture.recapJson ?? '')) {
      throw new Error('Usage fixture requires the Recap export controls and a disposable browser download directory');
    }
    return {
      prepare: [open(usagePath('recap')), viewReady('recap', fixture.recap)],
      steps: [click(fixture.recapMenu), waitForElement(fixture.recapJson),
        { op: 'download', selector: selector(fixture.recapJson), filename: 'usage.json', directory: fixture.downloadDirectory }],
    };
  }],
  settingsLimits: ['expand Limits on Settings Overview', 'observe the seeded allowance', fixture => ({
    prepare: [open('/settings?happier_hmr=0'), browser('wait', selector('settings-overview-usage-widget.disclosure.header'))],
    steps: [click('settings-overview-usage-widget.disclosure.header'),
      valuesVisible([populated(fixture.settingsLimits, 'settings-overview-usage-widget')])],
  })],
  homeLimits: ['scroll the installed Home Limits widget into view', 'observe the seeded allowance', fixture => {
    if (!testIdPattern.test(fixture.homeLimitsWidget ?? '')) throw new Error('Usage fixture requires the installed Home Limits widget');
    const widget = selector(fixture.homeLimitsWidget);
    const belowViewport = `(() => {
      const e = document.querySelector(${JSON.stringify(widget)});
      return e?.getClientRects().length > 0 && e.getBoundingClientRect().top >= innerHeight;
    })()`;
    return {
      prepare: [open('/home?happier_hmr=0'), browser('wait', '--fn', belowViewport)],
      steps: [scroll(fixture.homeLimitsWidget), valuesVisible([populated(fixture.homeLimits, fixture.homeLimitsWidget + '.')])],
    };
  }],
  borrowedPoolQuota: ['open Plans as the borrowing Account', 'observe two seeded member quotas and their pool aggregate', fixture => {
    const members = [populated(fixture.pool?.memberA, 'usage-area.widget.'), populated(fixture.pool?.memberB, 'usage-area.widget.')];
    if (members[0].testId === members[1].testId) throw new Error('Borrowed pool requires two distinct seeded members');
    const aggregate = populated(fixture.pool?.aggregate, 'usage-area.widget.');
    const memberRoots = members.map(({ testId }) => /^(.*)\.cell\.[^.]+\.datum$/u.exec(testId)?.[1]);
    const memberCount = aggregate.testId === memberRoots[0] + '.capacity';
    if (!memberRoots[0] || memberRoots[0] !== memberRoots[1]
      || (!memberCount && !aggregate.testId.startsWith(memberRoots[0] + '.pooledHeadline.'))) {
      throw new Error('Borrowed pool requires member values and the headline aggregate from the same Limits widget');
    }
    return { steps: [open(usagePath('plans')), valuesVisible([...members, { ...aggregate, within: memberCount }], 'plans')] };
  }],
};

export const usageJourneys = Object.fromEntries(Object.entries(definitions).map(([id, [start, end]]) => [id, {
  browser: { definition: true, fixtureOverride: true, measureAde: true },
  steps: [start, end],
  ade: { metric: id, start: 'usageActionStartMs', end: 'usageDataReadyMs' },
}]));

export function buildUsageJourney(id, fixture) {
  if (!fixture || typeof fixture !== 'object') throw new Error('Bind a populated Usage fixture');
  const [, , build] = definitions[id];
  return { id, ...build(fixture) };
}
