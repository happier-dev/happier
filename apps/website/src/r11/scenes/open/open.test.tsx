// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { OPEN_COPY } from '../../../data/openCopy';
import { openPage } from '../../../pages/R11OpenPage';
import { CATALOG, money } from '../../data/cloudPlans';
import { renderEditorialHtml } from '../../editorialRenderer';
import * as mayI from './may-i.js';

const open = (published = false) => { document.body.innerHTML = renderEditorialHtml('open', openPage(published)); return document.body.textContent!.replace(/\s+/g, ' '); };
const ids = () => [...document.querySelectorAll('.ed section[id]')].map((s) => s.id);
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('says what the owner wrote, with the prices of the plans catalogue in it', () => {
    const said = open(), { supporterPack, companySupporterPass } = CATALOG.addOns;
    expect(said).not.toMatch(/\{\w+\}/);
    for (const price of [money(supporterPack.minimumAmountMinor, 'en'), money(companySupporterPass.amountMinor, 'en')]) expect(said).toContain(price);
    for (const key of ['everyPartOfHappierIs', 'yourAgentsWorkOnYour', 'freeSoftwareDoesNotMean', 'weDoNotSellPermission', 'teamsRolesPoliciesAutomationsEnd', 'theSameCodeWithLimits', 'endToEndEncryptedSync', 'yourCodeStaysOnYour', 'becauseTheGoalIsFor', 'noAllHappierSoftwareIs', 'noSelfHostingRunsThe', 'forPeopleWhoUseHappier', 'ifYourTeamReliesOn', 'allPaidPlansAreMonthly', 'whetherYouBackHappierThrough'] as const) expect(said, key).toContain(OPEN_COPY[key]);
    expect(document.querySelectorAll('#promises li')).toHaveLength(5);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('has no place for figures until a month is published, and then right after the funding', () => {
    open();
    expect(document.querySelector('#money, [data-money]')).toBeNull();
    open(true);
    expect(ids()[ids().indexOf('funding') + 1]).toBe('money');
    expect(document.querySelector('#money')!.textContent).not.toMatch(/\$\s?\d/);
});

it('answers what somebody asks the captain', () => {
    open();
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    const el = document.querySelector('#licences')!, answer = () => el.querySelector('.op-may__a span')!.textContent;
    mayI.mount(el);
    const [first, , , , last] = [...el.querySelectorAll<HTMLButtonElement>('.op-ask button')];
    expect(answer()).toMatch(/^Yes\./);
    last!.click();
    expect(answer()).toContain('Not without asking us first');
    expect([first, last].map((b) => b!.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
});
