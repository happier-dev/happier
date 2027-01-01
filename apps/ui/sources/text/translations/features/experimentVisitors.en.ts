import { word } from './experiments.en';

type Name = Readonly<{ name: string }>;
type Day = Readonly<{ date: string }>;
type Place = Readonly<{ place: string }>;
type Count = Readonly<{ count: number }>;
type Next = Readonly<{ name: string; next: number }>;

const nextOnes = (count: number) => count === 1 ? "the next one" : count === 2 ? "the next two" : `the next ${count}`;
const people = (count: number, words: string) => count === 1 ? "1 visitor" : `${words} visitors`;

/** An experiment whose answer comes from visitors (agents-at-work lab, story 8, "The sign-up page"). */
export const experimentVisitors = {
  start: {
    answerTitle: "The answer comes from",
    answer: {
      measurement: { title: "A measurement", line: "Minutes for each try" },
      visitors: { title: "Your visitors", line: "Days or weeks for each round" },
    },
    roundLine: ({ time, date }: Readonly<{ time: string; date: string }>) => `${time} for each round, the first until ${date}. Many ideas drop out before anybody sees them.`,
    winnerTitle: "Who picks the winner",
    winner: {
      person: { title: "I choose", line: "You get the numbers on the last day" },
      results: { title: "By the results", line: "On the last day, never before" },
    },
    resultsLine: "Everybody sees the best one at the end if it’s clearly better and breaks nothing. That needs no release. You get a message, and you can go back.",
    nextTitle: "The next two versions",
    next: {
      ask: { title: "Ask me first", line: "Visitors see nothing new without you" },
      continue: { title: "Show them by themselves", line: "Until it’s good enough, or a limit is reached" },
    },
    askInOne: "In the same question as the winner",
    roundsTitle: "At most",
    roundsUnit: "rounds",
    endTitle: "Everything ends by",
    enoughFor: ({ count }: Count) => count === 1 ? "Enough for 1 round" : `Enough for ${count} rounds`,
    stopsFirst: "Stops it first",
    lengthTitle: "New visitors in each round",
    laterTitle: "Then wait for the last ones",
    laterLine: "For what people do later, such as paying.",
    laterNone: "No, they do it at once",
    summary: ({ rounds, date }: Readonly<{ rounds: string; date: string }>) => `At most ${rounds} ${rounds === "1" ? "round" : "rounds"} · Ends by ${date}`,
    sharesTitle: "Who sees what in each round",
    sharesLine: "Pull a border, or press a number twice and type it.",
    boardBest: "Best",
    boardNew: "New",
    splitBy: ({ place }: Place) => `Shown by ${place}`,
    splitLine: "It decides who sees which version, and counts. Between two rounds no computer is needed.",
    noteHalf: "Half of your visitors see something new. Stop puts everybody back to today’s version",
    note: ({ share }: Readonly<{ share: string }>) => `${share} of 100 visitors see something new. Stop puts everybody back to today’s version`,
    problems: {
      end_too_early: "The first round wouldn’t be over by then. Choose a later day.",
      rounds_missing: "Enter a whole number.",
      not_online: "Nothing of this Project is online yet, so it has no visitors.",
      test_running: "A test is running there already. Stop it, or wait until it’s over.",
      may_not_publish: "You can’t change what visitors see there. Somebody who can has to start this.",
    },
  },
  now: {
    round: ({ count }: Count) => `Round ${count}`,
    stillToday: "Your visitors still see today’s version.",
    still: ({ name }: Name) => `Your visitors still see “${name}”.`,
    making: "Making new versions, each from the best one so far",
    keeps: ({ date }: Day) => `Whoever has a version keeps it until the next round begins, at the latest until ${date}. New visitors get today’s version.`,
    checking: "Checking them: do they load, do they work on a phone",
    comparing: "Another agent compares two at a time, without knowing which is new",
    publishing: "Showing them to your visitors",
    untilTitle: ({ date }: Day) => `Your visitors decide until ${date}`,
    untilLine: ({ date }: Day) => `No agent is working, so nothing costs money. On ${date} it wakes by itself.`,
    closedLine: ({ last, date }: Readonly<{ last: string; date: string }>) => `No new visitors since ${last}. The last ones have until ${date}, and then it wakes by itself.`,
    day: ({ day, count }: Readonly<{ day: string; count: string }>) => `Day ${day} of ${count}`,
    wakes: "It wakes",
    reading: "Counting what your visitors did",
    late: "The result can’t be read yet",
    lateLine: "Nothing is decided without it. New visitors see today’s version until then.",
  },
  question: {
    favours: ({ name }: Name) => `The numbers favour “${name}”. Keep it?`,
    favoursAndNext: ({ name, next }: Next) => `The numbers favour “${name}”. Keep it, and show ${nextOnes(next)}?`,
    noWinner: "The results name no winner. Which one do you keep?",
    ready: ({ count }: Count) => count === 1 ? "The next one is ready. Show it to your visitors?" : `${count === 2 ? "The next two" : `The next ${count}`} are ready. Show them to your visitors?`,
    numbers: ({ value, before, count, visitors }: Readonly<{ value: string; before: string; count: number; visitors: string }>) => `${value} instead of ${before}, with ${people(count, visitors)}.`,
    nothingBetter: "Nothing was better this time.",
    notShown: "One version didn’t show for everybody who got it, so the numbers can’t be compared fairly.",
    wouldSee: ({ share, count, date }: Readonly<{ share: string; count: number; date: string }>) => `${share === "50" ? "Half" : `${share} of 100`} of your visitors would see ${nextOnes(count)}, until ${date}.`,
    keeps: ({ date }: Day) => `Whoever has a version keeps it until you answer, at the latest until ${date}. New visitors get today’s version.`,
    leaveOut: "Leave it out",
    onlyKeep: "Only keep it",
    keep: "Keep it",
    keepAndShow: ({ count }: Count) => `Keep it, show ${nextOnes(count)}`,
    notNow: "Not now",
    show: ({ count }: Count): string => count === 1 ? "Show it" : "Show them",
    late: "The time to choose is over",
    lateLine: "Everybody sees today’s version again. What was counted stays here.",
  },
  back: {
    stopping: "Stopping. Visitors go back to today’s version",
    again: "Bringing your visitors back once more",
    waits: ({ place }: Place) => `Waiting for ${place} to confirm it.`,
    unknown: "It isn’t known yet what your visitors see",
    unknownLine: ({ place }: Place) => `${place} didn’t confirm that everybody sees today’s version again.`,
    tryAgain: "Try again",
    look: "Look again",
    done: "Everybody sees today’s version again",
    doneBest: ({ best }: Readonly<{ best: string }>) => `Everybody sees today’s version again. ${best} is the best so far.`,
    nobody: "Nobody saw another version yet",
    released: "Another version was released since",
    releasedLine: "So nothing was changed. Your visitors see that one.",
    today: "Today’s version",
    going: "Going back to it",
    notKnown: "Not known",
  },
  kept: {
    you: ({ name }: Name) => `You chose “${name}”`,
    results: ({ name }: Name) => `“${name}” was clearly better`,
    resultsLine: "By the results, at the end and only then.",
    everybody: "Everybody sees it",
    everybodyLine: "From now on, without a release. You can go back.",
    showing: "Being shown to everybody",
    refused: "It isn’t shown to everybody yet",
    inCode: "The other versions are still in the code",
    inCodeLine: "Taking them out is a change like any other.",
    outOfCode: "The other versions are out of the code",
    bringBack: "Bring the old version back",
    old: "The old version",
    goingBack: "Visitors go back to the old version",
    goneBack: "Everybody sees the old version again",
    goneBackLine: "What was tried is kept here.",
  },
  outcome: {
    did_better: "Did better",
    too_close: "Too close to call",
    too_few: "Too few visitors to be sure",
    better_not_best: "Better too, but not the best",
  },
  short: {
    better: "A bit better, can be chance",
    worse: "Can be chance",
    too_few: "Too few visitors",
    better_not_best: "Better, not the best",
  },
  said: {
    clear: "That’s more than chance.",
    you_decide: "You decide whether it stays.",
    little_better: "A little better, but that can be chance.",
    little_worse: "A little worse, but that can be chance.",
    also_better: "Better than today’s version too. Another one did best.",
    few: ({ value, before, count, visitors }: Readonly<{ value: string; before: string; count: number; visitors: string }>) => `${value} instead of ${before}, but only ${people(count, visitors)} came. That can be chance.`,
  },
  tally: ({ count, helped }: Readonly<{ count: number; helped: number }>) => count === 0 ? "The first round."
    : count === 1 ? (helped === 1 ? "One round, and it helped." : "One round, and it didn’t help.")
    : helped === 0 ? `${word(count)} rounds, none of them helped.`
    : helped === count ? `${word(count)} rounds, and all of them helped.`
    : `${word(count)} rounds, ${word(helped).toLowerCase()} of them helped.`,
  /** Rounds nobody could count or has decided yet. */
  runAgain: "Run again",
  /** A new experiment began on a branch without what an earlier one shows. */
  missingEarlier: "This branch is missing versions your visitors already get. Merge the earlier experiment’s pull request first, then start again.",
  tallyOpen: ({ count }: Count): string => count === 1 ? "One round." : `${word(count)} rounds.`,
  tallyLeftOut: "One round, and you left it out.",
  round: {
    say: "Say something for the next round…",
    running: ({ count }: Count) => `Round ${count}, running now`,
    asks: "Waits for your yes",
    best: "The best so far",
    half: "Half of your visitors",
    quarter: "A quarter of them",
    share: ({ share }: Readonly<{ share: string }>) => `${share} of 100 visitors`,
    visitors: ({ count, visitors }: Readonly<{ count: number; visitors: string }>) => people(count, visitors),
    many: "Many ideas are made, and most of them never reach a visitor.",
    thisRound: "This round",
    howTitle: "How they got here",
    funnel: ({ made, work, shown }: Readonly<{ made: string; work: string; shown: string }>) => `${made} ideas → ${work} that work → ${shown} for your visitors`,
    dropped: ({ reasons }: Readonly<{ reasons: string }>) => `Dropped before anybody saw it: ${reasons}.`,
    compared: "Another agent compared the rest two at a time.",
  },
};

export type ExperimentVisitorsCopy = typeof experimentVisitors;
