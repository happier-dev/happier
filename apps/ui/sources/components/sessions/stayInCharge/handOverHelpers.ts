import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { HandOverGood } from './HandOverBoard';
import { t } from '@/text';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describeManagerRefusal, isManagerRefusal } from '@/components/sessions/work/putUnderPresentation';

/** Where one helper stands in the hand over. `maybe`: the answer was lost, so it can't be called refused. */
export type HelperHandOver = Readonly<{ state: 'moving' | 'over' | 'asked' | 'maybe' } | { state: 'failed'; reason: string }>;

export function readHelperHandOver(result: ActionExecuteResult): HelperHandOver {
    if (result.ok) return { state: ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success ? 'asked' : 'over' };
    return isManagerRefusal(result.errorCode) || !isActionOutcomeUnknownErrorCodeV1(result.errorCode)
        ? { state: 'failed', reason: describeManagerRefusal(result.errorCode) } : { state: 'maybe' };
}

/** How many go along; a card of only those that stay counts them. */
export const countGoing = (chosen: readonly Readonly<{ stays: boolean }>[]): number => chosen.filter(({ stays }) => !stays).length || chosen.length;

/** The helpers as things on a side: one pile before the press, then a pile for each thing that happened to them. */
export function describeHelperPiles(input: Readonly<{
    helpers: readonly Readonly<{ key: string; title: string }>[];
    stays: ReadonlySet<string>;
    moves: ReadonlyMap<string, HelperHandOver>;
    onTryAgain: (keys: readonly string[]) => void;
}>): readonly HandOverGood[] {
    const { helpers, moves, stays } = input;
    const pile = (key: string, chosen: typeof helpers, good: Pick<HandOverGood, 'state' | 'line' | 'onTryAgain'>, title?: string): HandOverGood[] => chosen.length === 0 ? [] : [{
        key, icon: 'users', title: title ?? t('stayInCharge.helpersGood', { count: countGoing(chosen.map(({ key: id }) => ({ stays: stays.has(id) }))) }),
        helpers: chosen.map(helper => ({ key: helper.key, title: helper.title, stays: stays.has(helper.key) })), ...good,
    }];
    if (moves.size === 0) return pile('helpers', helpers, { state: 'here' });
    const at = (state: HelperHandOver['state']) => helpers.filter(({ key }) => moves.get(key)?.state === state);
    const failed = at('failed'), first = failed[0] && moves.get(failed[0].key);
    return [
        ...pile('left-out', helpers.filter(({ key }) => !moves.has(key)), { state: 'here' }),
        ...pile('moving', at('moving'), { state: 'moving' }),
        ...pile('failed', failed, { state: 'failed', line: first?.state === 'failed' ? first.reason : undefined,
            onTryAgain: () => input.onTryAgain(failed.map(({ key }) => key)) }, t('stayInCharge.handNotOver')),
        ...pile('maybe', at('maybe'), { state: 'waiting', line: t('stayInCharge.handMaybe') }),
        ...pile('asked', at('asked'), { state: 'waiting', line: t('toolView.outcome.waiting') }),
        ...pile('over', at('over'), { state: 'over' }),
    ];
}
