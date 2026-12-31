import type { SupportedLanguage } from '@/text/_all';
import { getPreferredLanguage } from '@/text/preferredLanguage';

const suggestionCopy = {
    en: 'Suggestions only. Your current Agent and model stay the same.',
    fr: 'Ce sont des suggestions. Votre Agent et votre modèle actuels ne changent pas.',
    de: 'Nur Vorschläge. Dein aktueller Agent und dein Modell bleiben unverändert.',
    es: 'Solo son sugerencias. Tu Agent y modelo actuales no cambian.',
    it: 'Sono solo suggerimenti. Il tuo Agent e il tuo modello attuali non cambiano.',
    pt: 'São apenas sugestões. O Agent e o modelo atuais não mudam.',
    ca: 'Només són suggeriments. L’Agent i el model actuals no canvien.',
    ja: '提案のみです。現在のAgentとモデルは変わりません。',
    ru: 'Это только рекомендации. Текущие Agent и модель не изменятся.',
    pl: 'To tylko sugestie. Obecny Agent i model pozostaną bez zmian.',
    'zh-Hans': '仅供参考。当前Agent和模型不会改变。',
    'zh-Hant': '僅供參考。目前的Agent和模型不會改變。',
} satisfies Record<SupportedLanguage, string>;

/**
 * The one promise said above every choice, the recipient's own label beside the lines they edited, and what the chosen
 * side does to that line, said beside the choice (lab r2 update-whatsnew).
 */
const reviewCopy = {
    en: { promise: 'Your memory and your own edits are never overwritten. Only what you choose here changes.', you: 'You',
        keepMine: 'Keep mine leaves your line exactly as it is.', takeTheirs: 'Take theirs replaces your line with the new one.', both: 'Both keeps your line and adds the new one after it.' },
    fr: { promise: 'Votre mémoire et vos propres modifications ne sont jamais écrasées. Seul ce que vous choisissez ici change.', you: 'Vous',
        keepMine: 'Garder la mienne laisse votre ligne telle quelle.', takeTheirs: 'Prendre la leur remplace votre ligne par la nouvelle.', both: 'Les deux garde votre ligne et ajoute la nouvelle après.' },
    de: { promise: 'Dein Gedächtnis und deine eigenen Änderungen werden nie überschrieben. Nur was du hier auswählst, ändert sich.', you: 'Du',
        keepMine: 'Meine behalten lässt deine Zeile genau so, wie sie ist.', takeTheirs: 'Ihre übernehmen ersetzt deine Zeile durch die neue.', both: 'Beide behält deine Zeile und fügt die neue danach ein.' },
    es: { promise: 'Tu memoria y tus propios cambios nunca se sobrescriben. Solo cambia lo que elijas aquí.', you: 'Tú',
        keepMine: 'Conservar la mía deja tu línea tal como está.', takeTheirs: 'Tomar la suya sustituye tu línea por la nueva.', both: 'Ambos conserva tu línea y añade la nueva después.' },
    it: { promise: 'La tua memoria e le tue modifiche non vengono mai sovrascritte. Cambia solo ciò che scegli qui.', you: 'Tu',
        keepMine: 'Mantieni la mia lascia la tua riga così com’è.', takeTheirs: 'Prendi la loro sostituisce la tua riga con quella nuova.', both: 'Entrambi mantiene la tua riga e aggiunge la nuova dopo.' },
    pt: { promise: 'A tua memória e as tuas alterações nunca são substituídas. Só muda o que escolheres aqui.', you: 'Tu',
        keepMine: 'Manter a minha deixa a tua linha tal como está.', takeTheirs: 'Usar a deles substitui a tua linha pela nova.', both: 'Ambos mantém a tua linha e acrescenta a nova a seguir.' },
    ca: { promise: 'La teva memòria i els teus canvis mai no se sobreescriuen. Només canvia el que triïs aquí.', you: 'Tu',
        keepMine: 'Conserva la meva deixa la teva línia tal com és.', takeTheirs: 'Pren la seva substitueix la teva línia per la nova.', both: 'Tots dos conserva la teva línia i afegeix la nova després.' },
    ja: { promise: '記憶とあなた自身の編集が上書きされることはありません。ここで選んだものだけが変わります。', you: 'あなた',
        keepMine: '自分のものを保持すると、あなたの行はそのまま残ります。', takeTheirs: '相手のものを採用すると、あなたの行が新しい行に置き換わります。', both: '両方を選ぶと、あなたの行を残し、その後に新しい行を追加します。' },
    ru: { promise: 'Ваша память и ваши правки никогда не перезаписываются. Меняется только то, что вы выберете здесь.', you: 'Вы',
        keepMine: '«Оставить моё» сохраняет вашу строку как есть.', takeTheirs: '«Взять их» заменяет вашу строку новой.', both: '«Оба» сохраняет вашу строку и добавляет новую после неё.' },
    pl: { promise: 'Twoja pamięć i Twoje zmiany nigdy nie są nadpisywane. Zmienia się tylko to, co tu wybierzesz.', you: 'Ty',
        keepMine: 'Zachowaj moje zostawia Twój wiersz bez zmian.', takeTheirs: 'Weź ich zastępuje Twój wiersz nowym.', both: 'Oba zachowuje Twój wiersz i dodaje nowy po nim.' },
    'zh-Hans': { promise: '你的记忆和你自己的编辑永远不会被覆盖。只有你在这里选择的内容会改变。', you: '你',
        keepMine: '保留我的：你的这一行保持原样。', takeTheirs: '采用他们的：用新的一行替换你的这一行。', both: '两者：保留你的这一行，并在其后加上新的一行。' },
    'zh-Hant': { promise: '你的記憶和你自己的編輯永遠不會被覆寫。只有你在這裡選擇的內容會改變。', you: '你',
        keepMine: '保留我的：你的這一行保持原樣。', takeTheirs: '採用他們的：用新的一行取代你的這一行。', both: '兩者：保留你的這一行，並在其後加上新的一行。' },
} satisfies Record<SupportedLanguage, Readonly<{ promise: string; you: string; keepMine: string; takeTheirs: string; both: string }>>;

function copy(words: readonly string[], updateSetupSuggestions: string, language: SupportedLanguage) {
    return { update: words[0]!, both: words[1]!, resultPreview: words[2]!,
        updatePromise: reviewCopy[language].promise, you: reviewCopy[language].you,
        keepMineConsequence: reviewCopy[language].keepMine, takeTheirsConsequence: reviewCopy[language].takeTheirs,
        bothConsequence: reviewCopy[language].both, skipVersion: words[4]!,
        updated: words[5]!, updateFailed: words[6]!, reviewAgain: words[7]!, currentVersion: words[8]!,
        skippedVersion: words[9]!, stoppedFollowing: words[10]!, updateIdentity: words[11]!, detachedInstructions: words[12]!,
        appliedChanges: words[13]!, keptChanges: words[14]!, remainingChanges: words[15]!,
        suggestionsDoNotSwitchAgent: suggestionCopy[language], updateSetupSuggestions };
}

const botTemplateUpdateTranslations = {
    en: copy(['Update Bot', 'Both', 'Result preview', 'Your learned memory stays unchanged. Keep your edits or choose what to take.', 'Skip this version', 'Bot updated', 'Update needs review', 'Review again', 'Your copy is up to date.', 'This version is skipped. Later versions can still be offered.', 'Your copy is independent. Its content and source are kept.', 'Name and face', 'Your instruction document was removed or detached. It will stay unchanged.', 'Applied', 'Kept', 'Remaining'], 'Updates the template reference. Existing conversation links and Automation settings stay as you left them.', 'en'),
    fr: copy(['Mettre à jour le Bot', 'Les deux', 'Aperçu du résultat', 'La mémoire acquise reste inchangée. Gardez vos modifications ou choisissez quoi reprendre.', 'Ignorer cette version', 'Bot mis à jour', 'Mise à jour à vérifier', 'Vérifier à nouveau', 'Votre copie est à jour.', 'Cette version est ignorée. Les suivantes pourront être proposées.', 'Votre copie est indépendante. Son contenu et sa source sont conservés.', 'Nom et visage', 'Votre document de consignes a été supprimé ou détaché. Il reste inchangé.', 'Appliqué', 'Conservé', 'Restant'], "Met à jour la référence du modèle. Les conversations reliées et les réglages d’automatisation restent tels que tu les as laissés.", 'fr'),
    de: copy(['Bot aktualisieren', 'Beide', 'Ergebnisvorschau', 'Das erlernte Gedächtnis bleibt unverändert. Behalte deine Änderungen oder wähle, was du übernimmst.', 'Diese Version überspringen', 'Bot aktualisiert', 'Update prüfen', 'Erneut prüfen', 'Deine Kopie ist aktuell.', 'Diese Version wird übersprungen. Spätere Versionen werden weiterhin angeboten.', 'Deine Kopie ist unabhängig. Inhalt und Quelle bleiben erhalten.', 'Name und Gesicht', 'Dein Anweisungsdokument wurde entfernt oder getrennt. Es bleibt unverändert.', 'Übernommen', 'Beibehalten', 'Ausstehend'], "Aktualisiert den Verweis auf die Vorlage. Bestehende Verknüpfungen und Automatisierungseinstellungen bleiben, wie du sie hinterlassen hast.", 'de'),
    es: copy(['Actualizar Bot', 'Ambos', 'Vista previa del resultado', 'La memoria aprendida no cambia. Conserva tus cambios o elige qué adoptar.', 'Omitir esta versión', 'Bot actualizado', 'Revisar la actualización', 'Revisar de nuevo', 'Tu copia está actualizada.', 'Esta versión se omite. Las siguientes podrán ofrecerse.', 'Tu copia es independiente. Se conservan el contenido y el origen.', 'Nombre y rostro', 'Tu documento de instrucciones fue eliminado o desvinculado. No cambiará.', 'Aplicado', 'Conservado', 'Pendiente'], "Actualiza la referencia de la plantilla. Los vínculos con conversaciones y los ajustes de automatizaciones se quedan como los dejaste.", 'es'),
    it: copy(['Aggiorna Bot', 'Entrambi', 'Anteprima risultato', 'La memoria appresa resta invariata. Mantieni le modifiche o scegli cosa adottare.', 'Salta questa versione', 'Bot aggiornato', "Esamina l’aggiornamento", 'Esamina di nuovo', 'La tua copia è aggiornata.', 'Questa versione viene saltata. Le successive potranno essere proposte.', 'La tua copia è indipendente. Contenuto e origine sono conservati.', 'Nome e volto', 'Il documento di istruzioni è stato eliminato o scollegato. Resta invariato.', 'Applicato', 'Mantenuto', 'Rimanente'], "Aggiorna il riferimento del modello. I collegamenti alle conversazioni e le impostazioni delle automazioni restano come li hai lasciati.", 'it'),
    pt: copy(['Atualizar Bot', 'Ambos', 'Pré-visualização do resultado', 'A memória aprendida mantém-se. Conserva as tuas alterações ou escolhe o que adotar.', 'Ignorar esta versão', 'Bot atualizado', 'A atualização precisa de revisão', 'Rever novamente', 'A tua cópia está atualizada.', 'Esta versão foi ignorada. As seguintes poderão ser propostas.', 'A tua cópia é independente. O conteúdo e a origem são mantidos.', 'Nome e rosto', 'O documento de instruções foi removido ou desligado. Mantém-se inalterado.', 'Aplicado', 'Mantido', 'Restante'], "Atualiza a referência do modelo. Os vínculos com conversas e as configurações de automações ficam como você deixou.", 'pt'),
    ca: copy(['Actualitza el Bot', 'Tots dos', 'Previsualització del resultat', 'La memòria apresa no canvia. Conserva els canvis o tria què vols adoptar.', 'Omet aquesta versió', 'Bot actualitzat', 'Cal revisar l’actualització', 'Torna a revisar', 'La teva còpia està actualitzada.', 'Aquesta versió s’omet. Les següents es podran oferir.', 'La còpia és independent. Es conserven el contingut i l’origen.', 'Nom i cara', 'El document d’instruccions s’ha eliminat o desvinculat. No canviarà.', 'Aplicat', 'Conservat', 'Pendent'], "Actualitza la referència de la plantilla. Les converses vinculades i la configuració de les automatitzacions es queden com les has deixat.", 'ca'),
    ja: copy(['Botを更新', '両方', '結果のプレビュー', '学習した記憶は変わりません。自分の編集を保持するか、取り込む内容を選べます。', 'このバージョンをスキップ', 'Botを更新しました', '更新内容の確認が必要です', '再確認', 'コピーは最新です。', 'このバージョンはスキップされました。今後のバージョンは引き続き確認できます。', 'コピーは独立しています。内容とソースは保持されます。', '名前と顔', '指示ドキュメントは削除または切断されています。変更されません。', '適用済み', '保持', '残り'], "テンプレートの参照先を更新します。リンク済みの会話と自動化の設定はそのまま残ります。", 'ja'),
    ru: copy(['Обновить бота', 'Оба', 'Предпросмотр результата', 'Изученная память не изменится. Сохраните свои правки или выберите изменения автора.', 'Пропустить версию', 'Бот обновлён', 'Нужно проверить обновление', 'Проверить снова', 'Ваша копия актуальна.', 'Эта версия пропущена. Следующие версии будут предлагаться.', 'Копия независима. Содержимое и источник сохранены.', 'Имя и лицо', 'Документ инструкций удалён или отключён. Он не изменится.', 'Применено', 'Сохранено', 'Осталось'], "Обновляет ссылку на шаблон. Привязанные разговоры и настройки автоматизаций останутся как есть.", 'ru'),
    pl: copy(['Zaktualizuj bota', 'Oba', 'Podgląd wyniku', 'Wyuczona pamięć nie zmieni się. Zachowaj swoje zmiany lub wybierz zmiany autora.', 'Pomiń tę wersję', 'Bot zaktualizowany', 'Aktualizacja wymaga sprawdzenia', 'Sprawdź ponownie', 'Twoja kopia jest aktualna.', 'Ta wersja jest pominięta. Kolejne nadal będą proponowane.', 'Kopia jest niezależna. Treść i źródło pozostają zachowane.', 'Nazwa i twarz', 'Dokument instrukcji został usunięty lub odłączony. Pozostanie bez zmian.', 'Zastosowane', 'Zachowane', 'Pozostałe'], "Aktualizuje odwołanie do szablonu. Połączone rozmowy i ustawienia automatyzacji zostają bez zmian.", 'pl'),
    'zh-Hans': copy(['更新Bot', '两者', '结果预览', '已学到的记忆保持不变。保留自己的编辑，或选择采用的更改。', '跳过此版本', 'Bot已更新', '更新需要检查', '重新检查', '你的副本已是最新版本。', '已跳过此版本。后续版本仍会提供。', '副本已独立。内容和来源会保留。', '名称和面孔', '指令文档已删除或取消关联，将保持不变。', '已应用', '已保留', '待处理'], "更新模板引用。已关联的对话和自动化设置保持原样。", 'zh-Hans'),
    'zh-Hant': copy(['更新Bot', '兩者', '結果預覽', '學到的記憶保持不變。保留自己的編輯，或選擇採用的變更。', '略過此版本', 'Bot已更新', '更新需要檢查', '重新檢查', '你的副本已是最新版本。', '已略過此版本。後續版本仍會提供。', '副本已獨立。內容和來源會保留。', '名稱和面孔', '指令文件已刪除或取消連結，將保持不變。', '已套用', '已保留', '待處理'], "更新範本參照。已連結的對話和自動化設定維持原樣。", 'zh-Hant'),
} satisfies Record<SupportedLanguage, ReturnType<typeof copy>>;

type UpdateTranslation = keyof typeof botTemplateUpdateTranslations.en;
const RECIPIENT_PREFIX = 'botTemplateRecipient.';

export function tBotTemplateUpdate(key: `${typeof RECIPIENT_PREFIX}${UpdateTranslation}`): string {
    const translation = key.slice(RECIPIENT_PREFIX.length) as UpdateTranslation;
    return botTemplateUpdateTranslations[getPreferredLanguage()][translation];
}
