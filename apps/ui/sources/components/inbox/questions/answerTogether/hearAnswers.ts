type Heard = Readonly<{ words: readonly string[]; joined: string; squeezed: string }>;

function read(text: string): Heard {
    const words = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return { words, joined: ` ${words.join(' ')} `, squeezed: words.join('') };
}

/** Written without spaces between words, so a choice is found inside the run of characters. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Too short to mean one choice on its own ("no", "as"); a number always does. */
const telling = (word: string) => /\p{N}/u.test(word) || word.length > 2;

/** 2: the whole choice was said. Between 0.5 and 1: enough of what sets it apart. 0: not said. */
function readMatch(said: Heard, option: Heard, elsewhere: ReadonlySet<string>): number {
    if (option.words.some(telling) || UNSPACED.test(option.squeezed)) {
        if (UNSPACED.test(option.squeezed) ? said.squeezed.includes(option.squeezed) : said.joined.includes(option.joined)) return 2;
    }
    const own = option.words.filter(word => telling(word) && !elsewhere.has(word));
    const hits = own.filter(word => said.words.includes(word)).length;
    return hits > 0 && hits * 2 >= own.length ? hits / own.length : 0;
}

/**
 * "The vase, not yet and Tuesday": which choice of each question these words name, or none. Only words that belong to one
 * choice of one question count, so what could mean two things fills in nothing.
 */
export function hearAnswers(words: string, questions: readonly (readonly string[])[]): readonly (number | null)[] {
    const said = read(words);
    if (said.words.length === 0) return questions.map(() => null);
    const options = questions.map(labels => labels.map(read));
    const seenIn = new Map<string, Set<string>>();
    options.forEach((choices, question) => choices.forEach((choice, index) => {
        for (const word of choice.words) seenIn.set(word, (seenIn.get(word) ?? new Set()).add(`${question}:${index}`));
    }));
    const wholes = options.flatMap(choices => choices.map(choice => choice.joined));
    const shared = new Set([...seenIn].filter(([, places]) => places.size > 1).map(([word]) => word));
    return options.map(choices => {
        const matches = choices.map(choice => {
            const match = readMatch(said, choice, shared);
            return match === 2 && wholes.filter(whole => whole === choice.joined).length > 1 ? 0 : match;
        });
        const best = Math.max(0, ...matches);
        // "Yes, for €24" also says "Yes": the longer of two whole choices is the one that was meant.
        const winners = matches.flatMap((match, index) => match === best ? [index] : [])
            .filter((index, _, all) => best < 2 || !all.some(other => other !== index && choices[other]!.joined.includes(choices[index]!.joined)));
        return best > 0 && winners.length === 1 ? winners[0]! : null;
    });
}
