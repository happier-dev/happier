import { listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';
import { describe, expect, it } from 'vitest';

import { createOwnWordsMatcher } from './ownWordsBot';
import { ownWordsEntries } from './ownWordsEntries';

const templates = listBundledBotTemplates();
const template = (id: string) => templates.find(({ source }) => source.contributionId === id)!;
const matchOwnWords = createOwnWordsMatcher(templates, 'en');

describe('matching a Bot from your own words', () => {
  it('covers exactly the bundled template IDs', () => {
    expect(Object.keys(ownWordsEntries).sort()).toEqual(templates.map(({ source }) => source.contributionId).sort());
  });

  it.each([
    ['I need help with refunds.', 'customer-help'],
    ['Les PRIX, il faut les VÉRIFIER.', 'shop-watch'],
    ['На письма от клиентов теперь нужно отвечать.', 'customer-help'],
    ['Неверные уже несколько дней цены.', 'shop-watch'],
    ['昨日から何があったか要約して。', 'morning-summary'],
    ['幫我回覆郵件，客戶要求退款。', 'customer-help'],
    ['请每天早上总结昨晚发生了什么。', 'morning-summary'],
  ])('matches %s across languages', (sentence, id) => {
    const expected = template(id);
    expect(matchOwnWords(sentence)).toEqual({ template: expected, name: expected.identity.name });
  });

  it('keeps the short form when entries occur only inside other words', () => {
    expect(matchOwnWords('Precious xreadme, hear me out.')).toBeNull();
  });

  it.each([
    'Find a cinema in the city.',
    'Find something special.',
    'Find something specific.',
    'Polish my resume.',
    'Message all residents.',
    'Do this manually.',
  ])('keeps the short form for %s', (sentence) => {
    expect(matchOwnWords(sentence)).toBeNull();
  });

  it.each([
    ['de', 'Beantworte die Fragen meiner Kunden.', 'customer-help'],
    ['de', 'Fasse jeden Morgen zusammen, was passiert ist.', 'morning-summary'],
    ['de', 'Bitte prüfe meinen Shop auf kaputte Links.', 'shop-watch'],
    ['de', 'Hilf mir, meine Notizen zu sortieren.', 'notes'],
    ['fr', 'Prépare une réponse pour ce client qui demande un remboursement.', 'customer-help'],
    ['fr', 'Donne-moi un résumé de la veille chaque matin.', 'morning-summary'],
    ['fr', 'Surveille les liens cassés dans ma boutique en ligne.', 'shop-watch'],
    ['fr', 'Peux-tu ranger mes notes et créer une liste de tâches ?', 'notes'],
    ['ja', 'お客様からの問い合わせに返信を書いて。', 'customer-help'],
    ['ja', '夜の間に何があったか毎朝まとめて。', 'morning-summary'],
    ['ja', 'ショップの在庫とリンク切れを確認して。', 'shop-watch'],
    ['ja', 'メモを整理して、残っていることを教えて。', 'notes'],
    ['en', 'Bitte prüfe meinen Shop auf kaputte Links.', 'shop-watch'],
  ] as const)('uses %s to match %s', (language, sentence, id) => {
    expect(createOwnWordsMatcher(templates, language)(sentence)?.template).toBe(template(id));
  });

  describe.each([
    ['customer-help', [
      'Please draft replies to customer emails.',
      'Help me answer people asking for refunds.',
      'Can you reply to emails about shipping?',
      'Answer questions from buyers about delivery.',
      'Write a response to each shopper who asks about sizing.',
      'Draft an answer for this client asking how to exchange a gift.',
      'Please help me answer the latest inquiries.',
      'Handle requests for returns and tell me what needs approval.',
      'Draft replies to messages about missing orders.',
      "Write back to anyone who says their parcel hasn't arrived.",
    ]],
    ['morning-summary', [
      'Give me a short recap of yesterday.',
      'Tell me what changed since yesterday.',
      'Catch me up on what happened overnight.',
      'Every morning, tell me what needs my attention.',
      'Give me a daily summary with the important numbers first.',
      'What did I miss while I was away?',
      'Brief me on what needs an answer today.',
      'Send me a digest of what changed in our numbers.',
      'Sum up the past day in a few lines.',
      'Give me the highlights from the last 24 hours.',
    ]],
    ['shop-watch', [
      'Check my shop for anything that looks wrong.',
      'See if any items in my store are out of stock.',
      'Check prices against the spreadsheet.',
      'Tell me if the online shop shows a wrong price.',
      'Flag anything that’s sold out.',
      'Check the website for dead links.',
      'Let me know what’s in stock without changing anything.',
      'Tell me if the checkout link is broken.',
      'Find any broken links in the catalog.',
      'Make sure the product pages show the right prices.',
    ]],
    ['notes', [
      'Please tidy up my notes from this week.',
      'Organize the notes I took during meetings.',
      'Pull all my scribbles into one place.',
      "What's still on my to-do list?",
      'Give me one list of what I still have to do.',
      'Can you sort these notes by topic?',
      'Group the ideas in my notebook by subject.',
      "Clean up my notes and show me what's left.",
      'Turn these meeting notes into a task list.',
      'Pull the action items out of these notes.',
    ]],
  ] as const)('everyday English prompts for %s', (id, sentences) => {
    it.each(sentences)('matches %s', (sentence) => {
      expect(matchOwnWords(sentence)?.template).toBe(template(id));
    });
  });

  it('uses the app language before a stronger match in other languages', () => {
    expect(matchOwnWords('Overnight, prüfe meinen Shop auf kaputte Links.')?.template).toBe(template('morning-summary'));
  });

  it('only matches a long stem inside a word in the app language', () => {
    const sentence = 'Bitte bearbeite diese Anfragen.';
    expect(matchOwnWords(sentence)).toBeNull();
    expect(createOwnWordsMatcher(templates, 'de')(sentence)?.template).toBe(template('customer-help'));
  });

  it('recognizes short entries as whole words', () => {
    expect(matchOwnWords('Find out why CI is red.')?.template).toBe(template('ci-fixer'));
    expect(matchOwnWords('Write a spec for this.')?.template).toBe(template('spec-drafter'));
  });

  it('uses the chooser order for equal scores, and the higher score when they differ', () => {
    const customer = template('customer-help');
    const morning = template('morning-summary');
    expect(matchOwnWords('Could you refund this and recap?')?.template).toBe(customer);
    expect(createOwnWordsMatcher([morning, customer], 'fr')('Could you refund this and recap?')?.template).toBe(morning);
    expect(matchOwnWords('Could you refund this and recap it in a digest?')?.template).toBe(morning);
  });

  it('only considers templates offered in the chooser', () => {
    expect(createOwnWordsMatcher([template('notes')], 'en')('Please refund this.')).toBeNull();
  });
});
