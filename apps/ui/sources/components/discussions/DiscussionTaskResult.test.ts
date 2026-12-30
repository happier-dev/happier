import { expect, it } from 'vitest';
import { splitTaskResultLead } from './DiscussionTaskResult';
import { countQuotedMessages } from './useDiscussionWork';

it('counts the messages a task still quotes', () => {
    expect(countQuotedMessages('> **Sarah**\n>\n> We raised it.\n>\n> Twice.\n\n> **Pasqual**\n>\n> Sales fell.\n\n> my own quote\n\nPlease check **March**.')).toBe(2);
    expect(countQuotedMessages(undefined)).toBe(0);
});

it.each([
    ['The delivery price is the reason. Orders over 10 kg fell by 31% in two weeks.', 'The delivery price is the reason.', 'Orders over 10 kg fell by 31% in two weeks.'],
    ['Both. At €7.90 fewer people went on to pay. The photos matter less.', 'Both. At €7.90 fewer people went on to pay.', 'The photos matter less.'],
    ['## Delivery is the reason\n\nSee the table.', 'Delivery is the reason', 'See the table.'],
    ['- one finding that is long enough.\n- two', null, '- one finding that is long enough.\n- two'],
    ['The **delivery price is the reason. Orders** fell.', null, 'The **delivery price is the reason. Orders** fell.'],
    ['Too short.', null, 'Too short.'],
])('leads a result with its first whole sentence: %s', (words, lead, rest) => {
    expect(splitTaskResultLead(words)).toEqual({ lead, rest });
});
