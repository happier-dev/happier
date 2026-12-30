import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { isServerOnlyEvent } from './serverOnlyEvent';

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);
const { openAddEvent } = await import('./openAddEvent');

afterEach(standardCleanup);

async function open(opens = true) {
    const onPoint = vi.fn(), onLetAgent = vi.fn(async () => opens);
    const screen = await renderScreen(<modal.module.ModalProvider><React.Fragment /></modal.module.ModalProvider>);
    await act(async () => openAddEvent({ onPoint, onLetAgent }));
    return { onPoint, onLetAgent, screen };
}

describe('Add an event', () => {
    it('opens the page to point at a part, with nothing said', async () => {
        const { onPoint, screen } = await open();
        await screen.pressByTestIdAsync('add-event.point');
        expect(onPoint).toHaveBeenCalledWith(undefined);
        expect(screen.findByTestId('add-event.point')).toBeNull();
    });

    it('takes a sentence to the page, and one about money to an agent instead', async () => {
        const said = await open();
        expect(said.screen.findByTestId('add-event.go')?.props.disabled).toBe(true);
        await act(async () => said.screen.changeTextByTestId('add-event.say', '  When somebody asks about a piece '));
        await said.screen.pressByTestIdAsync('add-event.go');
        expect(said.onPoint).toHaveBeenCalledWith('When somebody asks about a piece');
        await standardCleanup();

        const { onPoint, onLetAgent, screen } = await open();
        await act(async () => screen.changeTextByTestId('add-event.say', 'When somebody has paid'));
        await screen.pressByTestIdAsync('add-event.go');
        expect(screen.getTextContent()).toContain(t('visitorVersions.serverAdds'));
        // Back keeps the sentence.
        await screen.pressByTestIdAsync('add-event.back');
        await screen.pressByTestIdAsync('add-event.go');
        await screen.pressByTestIdAsync('add-event.agent');
        expect(onLetAgent).toHaveBeenCalledWith('When somebody has paid');
        expect(onPoint).not.toHaveBeenCalled();
        expect(screen.findByTestId('add-event.agent')).toBeNull();
    });

    it('stays with the sentence when no agent could be asked', async () => {
        const { onLetAgent, screen } = await open(false);
        await act(async () => screen.changeTextByTestId('add-event.say', 'When somebody has paid'));
        await screen.pressByTestIdAsync('add-event.go');
        await screen.pressByTestIdAsync('add-event.agent');
        expect(onLetAgent).toHaveBeenCalledOnce();
        expect(screen.findByTestId('add-event.agent')?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('add-event.back');
        expect(screen.findByTestId('add-event.say')?.props.value).toBe('When somebody has paid');
    });
});

it.each([
    ['When somebody has paid', 'When the payment arrives', 'When somebody presses “Pay”', 'When somebody opens the payment page'],
    ['Quan algú ha pagat', 'Quan arriba el pagament', 'Quan algú prem «Pagar»', 'Quan algú obre la pàgina de pagament'],
    ['Wenn jemand bezahlt hat', 'Wenn die Zahlung eingegangen ist', 'Wenn jemand auf „Bezahlt“ drückt', 'Wenn jemand die Seite zur Zahlung öffnet'],
    ['Cuando alguien ha pagado', 'Cuando llega el pago', 'Cuando alguien pulsa «Pago»', 'Cuando alguien ve la página de pago'],
    ['Quand quelqu’un a payé', 'Quand le paiement est arrivé', 'Quand quelqu’un appuie sur « Payer »', 'Quand quelqu’un ouvre la page de paiement'],
    ['Quando qualcuno ha pagato', 'Quando arriva il pagamento', 'Quando qualcuno preme «Pagato»', 'quando qualcuno apre la pagina dei pagamenti'],
    ['だれかが支払ったとき', '支払いが完了したとき', 'だれかが「支払いが完了」を押したとき', 'だれかが支払いページを開いたとき'],
    ['Gdy ktoś zapłacił', 'Gdy wpłynie płatność', 'Gdy ktoś naciśnie „Zapłać”', 'Gdy ktoś otworzy stronę płatności'],
    ['Quando alguém pagou', 'Quando o pagamento foi confirmado', 'Quando alguém pressiona “Pago”', 'Quando alguém abre a página de pagamento'],
    ['Когда кто-то оплатил', 'Когда платёж прошёл', 'Когда кто-то нажимает «Оплатить»', 'Когда кто-то открывает страницу оплаты'],
    ['当有人付了款', '当支付成功', '当有人按下“已付款”', '当有人打开支付页面'],
    ['當有人已付款', '當款項到帳', '當有人按下「付款完成」', '當有人打開付款完成頁面'],
])('tells what only the server knows from what a page can tell: %s', (paid, arrived, pressed, opened) => {
    expect([paid, arrived, pressed, opened].map(isServerOnlyEvent)).toEqual([true, true, false, false]);
});

it.each(['When somebody arrives on the payment page', 'Cuando alguien llega a la página de pago', 'Quand quelqu’un arrive sur la page de paiement', 'When somebody picks a paid plan'])('leaves a page to the page: %s', (sentence) => {
    expect(isServerOnlyEvent(sentence)).toBe(false);
});
