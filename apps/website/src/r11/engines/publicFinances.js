/* Whether stats.happier.dev serves an approved finances.json. It has none until the first month is approved, and asking for
   a missing file puts a failed request in every visitor's console, so set this with that first publication. Until then
   /open leaves its money section out entirely (owner 2026-12-16); once set, the page fetches the file and still checks it
   whole. */
export const FINANCES_PUBLISHED = false;
/** What /supporters says it finds on /open. */
export const OPEN_PAGE_PROMISE = FINANCES_PUBLISHED ? 'what we charge for and where the money goes' : 'what we charge for';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isCount = (v) => isNum(v) && v >= 0 && Number.isInteger(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseFx(raw) {
  if (!isObj(raw) || !isText(raw.source) || !isText(raw.sourceUrl)) return null;
  try {
    const sourceUrl = new URL(raw.sourceUrl);
    return sourceUrl.protocol === 'https:' ? { source: raw.source, sourceUrl: sourceUrl.href } : null;
  } catch {
    return null;
  }
}

function parseMonth(raw) {
  if (!isObj(raw) || typeof raw.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month)) return null;
  if (!isNum(raw.chfPerUsd) || raw.chfPerUsd <= 0) return null;
  const { costs, earnedUsd, people } = raw;
  if (!isObj(costs) || !isObj(earnedUsd)) return null;
  if (![costs.ai, costs.servers, costs.marketing, costs.software].every(isNum)) return null;
  if (!isNum(raw.costsTotal) || !isNum(raw.incomeReceived) || !isNum(earnedUsd.hosted) || !isNum(earnedUsd.supporter)) return null;
  let ppl = null;
  if (people !== null) {
    if (!isObj(people) || ![people.plus, people.teamSeats, people.supportersRecurring, people.supportersOneTime].every(isCount)) return null;
    ppl = { plus: people.plus, teamSeats: people.teamSeats, supporters: people.supportersRecurring + people.supportersOneTime };
  }
  return { month: raw.month, costs: { ai: costs.ai, servers: costs.servers }, costsTotal: raw.costsTotal, incomeReceived: raw.incomeReceived, earned: earnedUsd.hosted + earnedUsd.supporter, people: ppl };
}
function parseGoal(raw) {
  if (!isObj(raw) || !['servers', 'ai', 'everything'].includes(raw.id)) return null;
  if (!isNum(raw.costUsd)) return null;
  if (!isNum(raw.coveredPercent) || raw.coveredPercent < 0 || raw.coveredPercent > 100) return null;
  if (raw.plusMembersToCover !== null && !isCount(raw.plusMembersToCover)) return null;
  return { id: raw.id, coveredPercent: raw.coveredPercent, plusMembersToCover: raw.plusMembersToCover };
}
export function parseFinances(raw) {
  if (!isObj(raw) || raw.schemaVersion !== 1) return null;
  if (!isCalendarDate(raw.asOf) || raw.currency !== 'USD' || !isText(raw.scope)) return null;
  if (typeof raw.generatedAt !== 'string' || raw.generatedAt[10] !== 'T' ||
      !isCalendarDate(raw.generatedAt.slice(0, 10)) || !Number.isFinite(Date.parse(raw.generatedAt))) return null;
  const fx = parseFx(raw.fx);
  if (!fx) return null;
  if (!Array.isArray(raw.months) || raw.months.length === 0 || !Array.isArray(raw.goals)) return null;
  const months = raw.months.map(parseMonth); const goals = raw.goals.map(parseGoal);
  if (months.some((m) => m === null) || goals.some((g) => g === null)) return null;
  for (let i = 1; i < months.length; i += 1) if (months[i - 1].month >= months[i].month) return null;
  return { asOf: raw.asOf, currency: raw.currency, scope: raw.scope.trim(), fx, months, goals };
}
