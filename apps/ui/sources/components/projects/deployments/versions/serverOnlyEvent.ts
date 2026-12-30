/** Verbs that say somebody paid, got the money back or got the order, in the App's languages. The nouns stand on every shop's pages. */
const DONE = [
    'paid|pays|refunded|delivered', 'pagat|lliurat|reemborsat', '(?:be|ge)?zahlt|erstattet|geliefert|zugestellt', 'pagado|pagó|entregado|reembolsado',
    'payée?s?|paie|paient|remboursée?s?|livrée?s?', 'pagat[oa]|rimborsat[oa]|consegnat[oa]', '(?:za)?płac(?:i|ą|ił|iła|ono)|zwrócono|dostarczono',
    'pagou|(?:foi|for|sido|é) pago|entregue|reembolsad[oa]', '(?:за|о)?плат(?:ил|ила|или|ит|ят)|оплачен[аоы]?|оплачивает|возвращен[аоы]?|доставлен[аоы]?',
].join('|');
/** What only its arrival makes a fact: the noun, then how it arrives or succeeds. */
const ARRIVED = [
    ['payments?|money|refunds?', 'arrive[sd]?|succeed(?:s|ed)|successful|went through|goes through|received|confirmed|completed'],
    ['pagament|diners|reemborsament', 'arrib(?:a|at)|rebut|confirmat|completat'],
    ['zahlung|geld|erstattung', 'eingeht|eingegangen|ankommt|angekommen|erfolgreich|bestätigt|abgeschlossen|da ist'],
    ['pago|dinero|reembolso', 'lleg(?:a|ue|ó|ado)|recibido|confirmado|completado'],
    ['paiement|argent|remboursement', 'arrive|arrivé|réussi|passé|reçu|confirmé|abouti'],
    ['pagamento|soldi|denaro|rimborso', 'arriva(?:no|to|ti)?|riuscito|ricevuto|confermato|completato'],
    ['płatność|pieniądze|zwrot', 'dotrze|dotrą|dotarł[ay]?|wpłynie|wpłynęł[ay]|przyszł[ay]|potwierdzon[ay]|zakończon[ay]'],
    ['pagamento|dinheiro|reembolso', 'cheg(?:a|ar|ou)|recebido|confirmado|concluído'],
    ['оплата|плат[её]ж|деньги|возврат', 'приш(?:[её]л|ла|ли)|поступ(?:ил|ила|или|ает|ают)|прош(?:[её]л|ла)|получен[аы]?|подтвержд[её]н[аы]?'],
].map(([what, how]) => `(?:${what})(?!\\p{L}) (?:\\p{L}+ ){0,3}?(?:${how})|(?:${how}) (?:\\p{L}+ )?(?:${what})`).join('|');
const SPACED = new RegExp(`(?<!\\p{L})(?:${DONE}|${ARRIVED})(?!\\p{L}| (?:pages?|plans?)(?!\\p{L}))`, 'iu');
const UNSPACED = /(?:支払(?:った|われ|い(?:が|を)(?:完了|済|終|届|成功|あった))|決済(?:した|され|が(?:完了|成功|済|通))|[入返]金(?:した|され|が(?:完了|届|済|あ))|配達され|付了款|付完款|已付款|付款(?:成功|完成|了|后|後)|支付(?:成功|完成|了)|款[项項]到|到账|到帳|入账|入帳|已退款|退了款|退款(?:成功|完成|了|到)|送达|送達)(?!的?(?:页|頁|ページ|画面|畫面))/;
/** What somebody puts in quotation marks is written on the page, as on a button. */
const QUOTED = /[„“"][^“”"]*[“”"]|«[^»]*»|»[^«]*«|「[^」]*」|『[^』]*』/g;

/** Whether somebody named something only the server hears of, so that a press on "Pay" is never taken for money that arrived. */
export function isServerOnlyEvent(sentence: string): boolean {
    const said = sentence.normalize('NFC').replace(QUOTED, ' ');
    return SPACED.test(said) || UNSPACED.test(said);
}
