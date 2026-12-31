/**
 * The transcript rewind sheet: what a rewind puts back (the conversation, the files, or both, as the Agent's runtime
 * offers), the files-only confirmation, and the outcomes that stay in the sheet.
 */
const en = {
  chooseTitle: 'What should go back?',
  subtitleBeforeMessage: 'To how things were before this message.',
  subtitleLatestTurn: 'To how things were before the latest turn.',
  filesOnlyTitle: 'Put the files back?',
  filesOnlySubtitleBeforeMessage:
    'Files changed after this message go back. The conversation stays as it is.',
  filesOnlySubtitleLatestTurn:
    'Files changed during this turn go back. The conversation stays as it is.',
  primary: 'Rewind',
  filesOnlyPrimary: 'Put files back',
  refusedAttachmentRecovery: "Use Rewind → Conversation only on the message with the attachment if available, or start a new Session, then send your message again without the attachment.",
  unsupportedImageRecovery: "The picture stays in this conversation, so this model will keep refusing. Choose a model that can read pictures, or use Rewind → Conversation only on the message with the picture, if available.",
  backupKept: 'Your files from before this rewind were kept as a backup.',
  otherChangesTitle: 'Undo the other changes too?',
  otherChangesSubtitle:
    'Some changes in this turn may come from a command or from you. Happier makes a backup first.',
  otherChangesSubtitleConversationBack:
    'The conversation went back, the files not yet. Some file changes in this turn may come from a command or from you. Happier makes a backup first.',
  otherChangesPrimary: 'Undo them too',
  refusedTitle: 'Couldn’t rewind',
  partialTitle: 'The conversation went back, but the files didn’t',
  checkpointConflict: 'The files changed after this turn, so Happier couldn’t undo it cleanly.',
  checkpointAborted: 'Happier couldn’t set your current changes aside first, so it left the files as they were.',
  checkpointUnavailable: 'This turn’s checkpoint can’t be used to put the files back.',
  notRecordedTitle: 'Happier couldn’t record this rewind',
  notRecorded:
    'The conversation went back, so there’s no need to rewind again. The transcript may still show the messages it removed.',
  notRecordedFilesRestored:
    'The conversation and the files went back, so there’s no need to rewind again. The transcript may still show the messages it removed.',
  choices: {
    conversation_and_workspace: {
      title: 'Conversation and files',
      description:
        'Removes this message and what followed. Changed files go back too.',
    },
    conversation_only: {
      title: 'Conversation only',
      description:
        'Removes this message and what followed. Files stay as they are.',
    },
    workspace_only: {
      title: 'Files only',
      description: 'Puts changed files back. The conversation stays as it is.',
    },
  },
};

type Copy = typeof en;

export const sessionRewindTranslations = {
  en,
  ca: {
    chooseTitle: 'Què ha de tornar enrere?',
    subtitleBeforeMessage: 'Fins a com estava tot abans d’aquest missatge.',
    subtitleLatestTurn: 'Fins a com estava tot abans de l’últim torn.',
    filesOnlyTitle: 'Vols restaurar els fitxers?',
    filesOnlySubtitleBeforeMessage:
      'Els fitxers canviats després d’aquest missatge tornen enrere. La conversa es manté igual.',
    filesOnlySubtitleLatestTurn:
      'Els fitxers canviats durant aquest torn tornen enrere. La conversa es manté igual.',
    primary: 'Rebobina',
    filesOnlyPrimary: 'Restaura els fitxers',
    refusedAttachmentRecovery: "Si està disponible, tria Rebobina → Només la conversa al missatge amb l’adjunt, o inicia una sessió nova, i torna a enviar el missatge sense l’adjunt.",
    unsupportedImageRecovery: "La imatge continua en aquesta conversa, així que aquest model la seguirà rebutjant. Tria un model que pugui llegir imatges o, si està disponible, Rebobina → Només la conversa al missatge amb la imatge.",
    backupKept: 'Els fitxers d’abans de rebobinar s’han desat com a còpia de seguretat.',
    otherChangesTitle: 'Vols desfer també els altres canvis?',
    otherChangesSubtitle:
      'Alguns canvis d’aquest torn poden venir d’una ordre o de tu. Happier fa primer una còpia de seguretat.',
    otherChangesSubtitleConversationBack:
      'La conversa ha tornat enrere, els fitxers encara no. Alguns canvis als fitxers d’aquest torn poden venir d’una ordre o de tu. Happier fa primer una còpia de seguretat.',
    otherChangesPrimary: 'Desfés-los també',
    refusedTitle: 'No s’ha pogut rebobinar',
    partialTitle: 'La conversa ha tornat enrere, però els fitxers no',
    checkpointConflict: 'Els fitxers han canviat després d’aquest torn, així que Happier no l’ha pogut desfer netament.',
    checkpointAborted: 'Happier no ha pogut apartar primer els teus canvis actuals, així que ha deixat els fitxers com estaven.',
    checkpointUnavailable: 'El punt de control d’aquest torn no es pot fer servir per restaurar els fitxers.',
    notRecordedTitle: 'Happier no ha pogut registrar aquest rebobinat',
    notRecorded:
      'La conversa ha tornat enrere i no cal rebobinar-la una altra vegada. És possible que la transcripció encara mostri els missatges eliminats.',
    notRecordedFilesRestored:
      'La conversa i els fitxers han tornat enrere i no cal rebobinar una altra vegada. És possible que la transcripció encara mostri els missatges eliminats.',
    choices: {
      conversation_and_workspace: {
        title: 'Conversa i fitxers',
        description:
          'Elimina aquest missatge i tot el que ve després, i restaura els fitxers canviats.',
      },
      conversation_only: {
        title: 'Només la conversa',
        description:
          'Elimina aquest missatge i tot el que ve després. Els fitxers es queden com estan.',
      },
      workspace_only: {
        title: 'Només els fitxers',
        description:
          'Restaura els fitxers canviats. La conversa es manté igual.',
      },
    },
  },
  de: {
    chooseTitle: 'Was soll zurückgesetzt werden?',
    subtitleBeforeMessage: 'Auf den Stand vor dieser Nachricht.',
    subtitleLatestTurn: 'Auf den Stand vor dem letzten Durchgang.',
    filesOnlyTitle: 'Dateien zurücksetzen?',
    filesOnlySubtitleBeforeMessage:
      'Dateien, die nach dieser Nachricht geändert wurden, werden zurückgesetzt. Die Unterhaltung bleibt, wie sie ist.',
    filesOnlySubtitleLatestTurn:
      'Dateien, die in diesem Durchgang geändert wurden, werden zurückgesetzt. Die Unterhaltung bleibt, wie sie ist.',
    primary: 'Zurückspulen',
    filesOnlyPrimary: 'Dateien zurücksetzen',
    refusedAttachmentRecovery: "Wähle bei der Nachricht mit dem Anhang, falls verfügbar, Zurückspulen → Nur Unterhaltung oder starte eine neue Sitzung und sende die Nachricht erneut ohne Anhang.",
    unsupportedImageRecovery: "Das Bild bleibt in dieser Unterhaltung, deshalb lehnt dieses Modell weiter ab. Wähle ein Modell, das Bilder lesen kann, oder bei der Nachricht mit dem Bild, falls verfügbar, Zurückspulen → Nur Unterhaltung.",
    backupKept: 'Deine Dateien von vor dem Zurückspulen wurden als Sicherung aufbewahrt.',
    otherChangesTitle: 'Die anderen Änderungen auch rückgängig machen?',
    otherChangesSubtitle:
      'Manche Änderungen in diesem Schritt können von einem Befehl oder von dir stammen. Happier legt vorher eine Sicherung an.',
    otherChangesSubtitleConversationBack:
      'Die Unterhaltung ist zurückgesetzt, die Dateien noch nicht. Manche Dateiänderungen in diesem Schritt können von einem Befehl oder von dir stammen. Happier legt vorher eine Sicherung an.',
    otherChangesPrimary: 'Auch rückgängig machen',
    refusedTitle: 'Zurückspulen nicht möglich',
    partialTitle: 'Die Unterhaltung wurde zurückgesetzt, die Dateien nicht',
    checkpointConflict: 'Die Dateien wurden nach diesem Schritt geändert, daher konnte Happier ihn nicht sauber rückgängig machen.',
    checkpointAborted: 'Happier konnte deine aktuellen Änderungen nicht zuerst beiseitelegen und hat die Dateien unverändert gelassen.',
    checkpointUnavailable: 'Der Checkpoint dieses Schritts kann die Dateien nicht zurücksetzen.',
    notRecordedTitle: 'Happier konnte das Zurückspulen nicht erfassen',
    notRecorded:
      'Die Unterhaltung wurde zurückgesetzt, du musst also nicht noch einmal zurückspulen. Im Transkript sind die entfernten Nachrichten möglicherweise noch zu sehen.',
    notRecordedFilesRestored:
      'Die Unterhaltung und die Dateien wurden zurückgesetzt, du musst also nicht noch einmal zurückspulen. Im Transkript sind die entfernten Nachrichten möglicherweise noch zu sehen.',
    choices: {
      conversation_and_workspace: {
        title: 'Unterhaltung und Dateien',
        description:
          'Entfernt diese Nachricht und alles danach und setzt geänderte Dateien zurück.',
      },
      conversation_only: {
        title: 'Nur Unterhaltung',
        description:
          'Entfernt diese Nachricht und alles danach. Dateien bleiben, wie sie sind.',
      },
      workspace_only: {
        title: 'Nur Dateien',
        description:
          'Setzt geänderte Dateien zurück. Die Unterhaltung bleibt, wie sie ist.',
      },
    },
  },
  es: {
    chooseTitle: '¿Qué debe volver atrás?',
    subtitleBeforeMessage: 'A como estaba todo antes de este mensaje.',
    subtitleLatestTurn: 'A como estaba todo antes del último turno.',
    filesOnlyTitle: '¿Restaurar los archivos?',
    filesOnlySubtitleBeforeMessage:
      'Los archivos modificados después de este mensaje vuelven atrás. La conversación se queda como está.',
    filesOnlySubtitleLatestTurn:
      'Los archivos modificados durante este turno vuelven atrás. La conversación se queda como está.',
    primary: 'Rebobinar',
    filesOnlyPrimary: 'Restaurar archivos',
    refusedAttachmentRecovery: "Si está disponible, usa Rebobinar → Solo la conversación en el mensaje con el adjunto, o inicia una sesión nueva y envía el mensaje de nuevo sin el adjunto.",
    unsupportedImageRecovery: "La imagen sigue en esta conversación, así que este modelo la seguirá rechazando. Elige un modelo que pueda leer imágenes o, si está disponible, usa Rebobinar → Solo la conversación en el mensaje con la imagen.",
    backupKept: 'Tus archivos de antes de rebobinar se guardaron como copia de seguridad.',
    otherChangesTitle: '¿Deshacer también los demás cambios?',
    otherChangesSubtitle:
      'Algunos cambios de este turno pueden venir de un comando o de ti. Happier hace antes una copia de seguridad.',
    otherChangesSubtitleConversationBack:
      'La conversación volvió atrás, los archivos todavía no. Algunos cambios de archivos de este turno pueden venir de un comando o de ti. Happier hace antes una copia de seguridad.',
    otherChangesPrimary: 'Deshacerlos también',
    refusedTitle: 'No se pudo rebobinar',
    partialTitle: 'La conversación volvió atrás, pero los archivos no',
    checkpointConflict: 'Los archivos cambiaron después de este turno, así que Happier no pudo deshacerlo limpiamente.',
    checkpointAborted: 'Happier no pudo apartar primero tus cambios actuales, así que dejó los archivos como estaban.',
    checkpointUnavailable: 'El punto de control de este turno no se puede usar para restaurar los archivos.',
    notRecordedTitle: 'Happier no pudo registrar este rebobinado',
    notRecorded:
      'La conversación volvió atrás, así que no hace falta rebobinar otra vez. Es posible que la transcripción aún muestre los mensajes eliminados.',
    notRecordedFilesRestored:
      'La conversación y los archivos volvieron atrás, así que no hace falta rebobinar otra vez. Es posible que la transcripción aún muestre los mensajes eliminados.',
    choices: {
      conversation_and_workspace: {
        title: 'Conversación y archivos',
        description:
          'Elimina este mensaje y todo lo posterior, y restaura los archivos cambiados.',
      },
      conversation_only: {
        title: 'Solo la conversación',
        description:
          'Elimina este mensaje y todo lo posterior. Los archivos se quedan como están.',
      },
      workspace_only: {
        title: 'Solo los archivos',
        description:
          'Restaura los archivos cambiados. La conversación se queda como está.',
      },
    },
  },
  fr: {
    chooseTitle: 'Que faut-il remettre en arrière ?',
    subtitleBeforeMessage: 'Tel que tout était avant ce message.',
    subtitleLatestTurn: 'Tel que tout était avant le dernier tour.',
    filesOnlyTitle: 'Restaurer les fichiers ?',
    filesOnlySubtitleBeforeMessage:
      'Les fichiers modifiés après ce message reviennent en arrière. La conversation reste telle quelle.',
    filesOnlySubtitleLatestTurn:
      'Les fichiers modifiés pendant ce tour reviennent en arrière. La conversation reste telle quelle.',
    primary: 'Rembobiner',
    filesOnlyPrimary: 'Restaurer les fichiers',
    refusedAttachmentRecovery: "Si l’option est disponible, choisis Rembobiner → Conversation seulement sur le message avec la pièce jointe, ou démarre une nouvelle session, puis renvoie ton message sans la pièce jointe.",
    unsupportedImageRecovery: "L’image reste dans cette conversation, donc ce modèle continuera de refuser. Choisis un modèle qui sait lire les images ou, si l’option est disponible, Rembobiner → Conversation seulement sur le message avec l’image.",
    backupKept: 'Vos fichiers d’avant le rembobinage ont été conservés en sauvegarde.',
    otherChangesTitle: 'Annuler aussi les autres modifications ?',
    otherChangesSubtitle:
      'Certaines modifications de ce tour peuvent venir d’une commande ou de vous. Happier fait d’abord une sauvegarde.',
    otherChangesSubtitleConversationBack:
      'La conversation est revenue en arrière, pas encore les fichiers. Certaines modifications de fichiers de ce tour peuvent venir d’une commande ou de vous. Happier fait d’abord une sauvegarde.',
    otherChangesPrimary: 'Les annuler aussi',
    refusedTitle: 'Impossible de rembobiner',
    partialTitle:
      'La conversation est revenue en arrière, mais pas les fichiers',
    checkpointConflict: 'Les fichiers ont changé après ce tour, Happier n’a donc pas pu l’annuler proprement.',
    checkpointAborted: 'Happier n’a pas pu mettre d’abord vos modifications actuelles de côté, il a donc laissé les fichiers tels quels.',
    checkpointUnavailable: 'Le point de contrôle de ce tour ne peut pas servir à restaurer les fichiers.',
    notRecordedTitle: 'Happier n’a pas pu enregistrer ce retour en arrière',
    notRecorded:
      'La conversation est revenue en arrière, inutile de recommencer. La transcription peut encore afficher les messages supprimés.',
    notRecordedFilesRestored:
      'La conversation et les fichiers sont revenus en arrière, inutile de recommencer. La transcription peut encore afficher les messages supprimés.',
    choices: {
      conversation_and_workspace: {
        title: 'Conversation et fichiers',
        description:
          'Supprime ce message et tout ce qui suit, et restaure les fichiers modifiés.',
      },
      conversation_only: {
        title: 'Conversation seulement',
        description:
          'Supprime ce message et tout ce qui suit. Les fichiers restent tels quels.',
      },
      workspace_only: {
        title: 'Fichiers seulement',
        description:
          'Restaure les fichiers modifiés. La conversation reste telle quelle.',
      },
    },
  },
  it: {
    chooseTitle: 'Cosa deve tornare indietro?',
    subtitleBeforeMessage: 'A com’era tutto prima di questo messaggio.',
    subtitleLatestTurn: 'A com’era tutto prima dell’ultimo turno.',
    filesOnlyTitle: 'Ripristinare i file?',
    filesOnlySubtitleBeforeMessage:
      'I file modificati dopo questo messaggio tornano indietro. La conversazione resta com’è.',
    filesOnlySubtitleLatestTurn:
      'I file modificati durante questo turno tornano indietro. La conversazione resta com’è.',
    primary: 'Riavvolgi',
    filesOnlyPrimary: 'Ripristina i file',
    refusedAttachmentRecovery: "Se disponibile, scegli Riavvolgi → Solo conversazione sul messaggio con l’allegato, oppure avvia una nuova sessione, poi invia di nuovo il messaggio senza allegato.",
    unsupportedImageRecovery: "L’immagine resta in questa conversazione, quindi questo modello continuerà a rifiutare. Scegli un modello che sappia leggere le immagini oppure, se disponibile, Riavvolgi → Solo conversazione sul messaggio con l’immagine.",
    backupKept: 'I file com’erano prima del riavvolgimento sono stati conservati come backup.',
    otherChangesTitle: 'Annullare anche le altre modifiche?',
    otherChangesSubtitle:
      'Alcune modifiche di questo turno possono venire da un comando o da te. Happier fa prima un backup.',
    otherChangesSubtitleConversationBack:
      'La conversazione è tornata indietro, i file non ancora. Alcune modifiche ai file di questo turno possono venire da un comando o da te. Happier fa prima un backup.',
    otherChangesPrimary: 'Annulla anche queste',
    refusedTitle: 'Impossibile riavvolgere',
    partialTitle: 'La conversazione è tornata indietro, ma i file no',
    checkpointConflict: 'I file sono cambiati dopo questo turno, quindi Happier non è riuscito ad annullarlo in modo pulito.',
    checkpointAborted: 'Happier non è riuscito a mettere da parte prima le tue modifiche attuali, quindi ha lasciato i file com’erano.',
    checkpointUnavailable: 'Il checkpoint di questo turno non può essere usato per ripristinare i file.',
    notRecordedTitle:
      'Happier non è riuscito a registrare questo riavvolgimento',
    notRecorded:
      'La conversazione è tornata indietro, quindi non serve riavvolgere di nuovo. La trascrizione potrebbe mostrare ancora i messaggi rimossi.',
    notRecordedFilesRestored:
      'La conversazione e i file sono tornati indietro, quindi non serve riavvolgere di nuovo. La trascrizione potrebbe mostrare ancora i messaggi rimossi.',
    choices: {
      conversation_and_workspace: {
        title: 'Conversazione e file',
        description:
          'Rimuove questo messaggio e tutto ciò che segue, e ripristina i file modificati.',
      },
      conversation_only: {
        title: 'Solo conversazione',
        description:
          'Rimuove questo messaggio e tutto ciò che segue. I file restano come sono.',
      },
      workspace_only: {
        title: 'Solo file',
        description:
          'Ripristina i file modificati. La conversazione resta com’è.',
      },
    },
  },
  ja: {
    chooseTitle: '何を元に戻しますか？',
    subtitleBeforeMessage: 'このメッセージの前の状態に戻します。',
    subtitleLatestTurn: '直前のターンの前の状態に戻します。',
    filesOnlyTitle: 'ファイルを元に戻しますか？',
    filesOnlySubtitleBeforeMessage:
      'このメッセージ以降に変更されたファイルを元に戻します。会話はそのままです。',
    filesOnlySubtitleLatestTurn:
      'このターンで変更されたファイルを元に戻します。会話はそのままです。',
    primary: '巻き戻す',
    filesOnlyPrimary: 'ファイルを戻す',
    refusedAttachmentRecovery: "添付ファイル付きのメッセージで「巻き戻す → 会話のみ」を選べる場合はそれを使い、選べない場合は新しいセッションを開始して、添付ファイルを外してメッセージを送り直してください。",
    unsupportedImageRecovery: "画像がこの会話に残っているため、このモデルは今後も応答を拒否します。画像を読み取れるモデルを選ぶか、画像付きのメッセージで「巻き戻す → 会話のみ」を選べる場合はそれを使ってください。",
    backupKept: '巻き戻す前のファイルはバックアップとして保存されています。',
    otherChangesTitle: 'ほかの変更も元に戻しますか？',
    otherChangesSubtitle:
      'このターンの変更には、コマンドやあなたによるものが含まれている可能性があります。Happier は先にバックアップを作成します。',
    otherChangesSubtitleConversationBack:
      '会話は戻りましたが、ファイルはまだです。このターンのファイル変更には、コマンドやあなたによるものが含まれている可能性があります。Happier は先にバックアップを作成します。',
    otherChangesPrimary: 'これらも元に戻す',
    refusedTitle: '巻き戻せませんでした',
    partialTitle: '会話は戻りましたが、ファイルは戻りませんでした',
    checkpointConflict: 'このターンの後にファイルが変更されたため、Happier はきれいに元に戻せませんでした。',
    checkpointAborted: 'Happier は先に現在の変更を退避できなかったため、ファイルをそのままにしました。',
    checkpointUnavailable: 'このターンのチェックポイントではファイルを元に戻せません。',
    notRecordedTitle: 'Happier はこの巻き戻しを記録できませんでした',
    notRecorded: '会話は戻っているため、もう一度巻き戻す必要はありません。削除されたメッセージが会話ログにまだ表示されることがあります。',
    notRecordedFilesRestored:
      '会話とファイルは戻っているため、もう一度巻き戻す必要はありません。削除されたメッセージが会話ログにまだ表示されることがあります。',
    choices: {
      conversation_and_workspace: {
        title: '会話とファイル',
        description:
          'このメッセージ以降を削除し、変更されたファイルを元に戻します。',
      },
      conversation_only: {
        title: '会話のみ',
        description: 'このメッセージ以降を削除します。ファイルはそのままです。',
      },
      workspace_only: {
        title: 'ファイルのみ',
        description: '変更されたファイルを元に戻します。会話はそのままです。',
      },
    },
  },
  pl: {
    chooseTitle: 'Co ma wrócić?',
    subtitleBeforeMessage: 'Do stanu sprzed tej wiadomości.',
    subtitleLatestTurn: 'Do stanu sprzed ostatniej tury.',
    filesOnlyTitle: 'Przywrócić pliki?',
    filesOnlySubtitleBeforeMessage:
      'Pliki zmienione po tej wiadomości wrócą do poprzedniego stanu. Rozmowa pozostanie bez zmian.',
    filesOnlySubtitleLatestTurn:
      'Pliki zmienione w tej turze wrócą do poprzedniego stanu. Rozmowa pozostanie bez zmian.',
    primary: 'Cofnij',
    filesOnlyPrimary: 'Przywróć pliki',
    refusedAttachmentRecovery: "Jeśli ta opcja jest dostępna, przy wiadomości z załącznikiem wybierz Cofnij → Tylko rozmowa lub rozpocznij nową sesję, a potem wyślij wiadomość ponownie bez załącznika.",
    unsupportedImageRecovery: "Obraz pozostaje w tej rozmowie, więc ten model nadal będzie odmawiać. Wybierz model, który potrafi odczytywać obrazy, lub – jeśli ta opcja jest dostępna – przy wiadomości z obrazem wybierz Cofnij → Tylko rozmowa.",
    backupKept: 'Pliki sprzed cofnięcia zachowano jako kopię zapasową.',
    otherChangesTitle: 'Cofnąć też pozostałe zmiany?',
    otherChangesSubtitle:
      'Niektóre zmiany w tej turze mogą pochodzić z polecenia albo od Ciebie. Happier najpierw robi kopię zapasową.',
    otherChangesSubtitleConversationBack:
      'Rozmowa została cofnięta, pliki jeszcze nie. Niektóre zmiany plików w tej turze mogą pochodzić z polecenia albo od Ciebie. Happier najpierw robi kopię zapasową.',
    otherChangesPrimary: 'Cofnij je też',
    refusedTitle: 'Nie udało się cofnąć',
    partialTitle: 'Rozmowa została cofnięta, ale pliki nie',
    checkpointConflict: 'Pliki zmieniły się po tej turze, więc Happier nie mógł jej czysto cofnąć.',
    checkpointAborted: 'Happier nie mógł najpierw odłożyć Twoich bieżących zmian, więc zostawił pliki bez zmian.',
    checkpointUnavailable: 'Punktu kontrolnego tej tury nie można użyć do przywrócenia plików.',
    notRecordedTitle: 'Happier nie mógł zapisać tego cofnięcia',
    notRecorded:
      'Rozmowa została cofnięta, więc nie trzeba cofać jej ponownie. Transkrypcja może nadal pokazywać usunięte wiadomości.',
    notRecordedFilesRestored:
      'Rozmowa i pliki zostały cofnięte, więc nie trzeba cofać ich ponownie. Transkrypcja może nadal pokazywać usunięte wiadomości.',
    choices: {
      conversation_and_workspace: {
        title: 'Rozmowa i pliki',
        description:
          'Usuwa tę wiadomość i wszystko po niej oraz przywraca zmienione pliki.',
      },
      conversation_only: {
        title: 'Tylko rozmowa',
        description:
          'Usuwa tę wiadomość i wszystko po niej. Pliki pozostają bez zmian.',
      },
      workspace_only: {
        title: 'Tylko pliki',
        description: 'Przywraca zmienione pliki. Rozmowa pozostaje bez zmian.',
      },
    },
  },
  pt: {
    chooseTitle: 'O que deve voltar atrás?',
    subtitleBeforeMessage: 'Para como tudo estava antes desta mensagem.',
    subtitleLatestTurn: 'Para como tudo estava antes do último turno.',
    filesOnlyTitle: 'Restaurar os arquivos?',
    filesOnlySubtitleBeforeMessage:
      'Os arquivos alterados depois desta mensagem voltam atrás. A conversa fica como está.',
    filesOnlySubtitleLatestTurn:
      'Os arquivos alterados durante este turno voltam atrás. A conversa fica como está.',
    primary: 'Retroceder',
    filesOnlyPrimary: 'Restaurar arquivos',
    refusedAttachmentRecovery: "Se disponível, use Retroceder → Só a conversa na mensagem com o anexo ou inicie uma nova sessão e reenvie a mensagem sem o anexo.",
    unsupportedImageRecovery: "A imagem continua nesta conversa, então este modelo continuará recusando. Escolha um modelo que consiga ler imagens ou, se disponível, use Retroceder → Só a conversa na mensagem com a imagem.",
    backupKept: 'Seus arquivos de antes de retroceder foram guardados como cópia de segurança.',
    otherChangesTitle: 'Desfazer também as outras alterações?',
    otherChangesSubtitle:
      'Algumas alterações deste turno podem vir de um comando ou de você. O Happier faz antes uma cópia de segurança.',
    otherChangesSubtitleConversationBack:
      'A conversa voltou atrás, os arquivos ainda não. Algumas alterações de arquivos deste turno podem vir de um comando ou de você. O Happier faz antes uma cópia de segurança.',
    otherChangesPrimary: 'Desfazer também',
    refusedTitle: 'Não foi possível retroceder',
    partialTitle: 'A conversa voltou atrás, mas os arquivos não',
    checkpointConflict: 'Os arquivos mudaram depois deste turno, então o Happier não conseguiu desfazê-lo de forma limpa.',
    checkpointAborted: 'O Happier não conseguiu guardar primeiro suas alterações atuais, então deixou os arquivos como estavam.',
    checkpointUnavailable: 'O ponto de controle deste turno não pode ser usado para restaurar os arquivos.',
    notRecordedTitle: 'O Happier não conseguiu registrar este retrocesso',
    notRecorded:
      'A conversa voltou atrás, então não é preciso retroceder de novo. A transcrição ainda pode mostrar as mensagens removidas.',
    notRecordedFilesRestored:
      'A conversa e os arquivos voltaram atrás, então não é preciso retroceder de novo. A transcrição ainda pode mostrar as mensagens removidas.',
    choices: {
      conversation_and_workspace: {
        title: 'Conversa e arquivos',
        description:
          'Remove esta mensagem e tudo o que veio depois, e restaura os arquivos alterados.',
      },
      conversation_only: {
        title: 'Só a conversa',
        description:
          'Remove esta mensagem e tudo o que veio depois. Os arquivos ficam como estão.',
      },
      workspace_only: {
        title: 'Só os arquivos',
        description:
          'Restaura os arquivos alterados. A conversa fica como está.',
      },
    },
  },
  ru: {
    chooseTitle: 'Что вернуть назад?',
    subtitleBeforeMessage: 'К состоянию до этого сообщения.',
    subtitleLatestTurn: 'К состоянию до последнего хода.',
    filesOnlyTitle: 'Вернуть файлы?',
    filesOnlySubtitleBeforeMessage:
      'Файлы, изменённые после этого сообщения, вернутся назад. Разговор останется как есть.',
    filesOnlySubtitleLatestTurn:
      'Файлы, изменённые в этом ходе, вернутся назад. Разговор останется как есть.',
    primary: 'Отмотать',
    filesOnlyPrimary: 'Вернуть файлы',
    refusedAttachmentRecovery: "Если для сообщения с вложением доступно «Отмотать → Только разговор», выберите этот вариант или начните новый сеанс, а затем отправьте сообщение повторно без вложения.",
    unsupportedImageRecovery: "Изображение остаётся в этом разговоре, поэтому эта модель и дальше будет отказывать. Выберите модель, которая умеет читать изображения, или, если для сообщения с изображением это доступно, «Отмотать → Только разговор».",
    backupKept: 'Файлы, какими они были до отмотки, сохранены как резервная копия.',
    otherChangesTitle: 'Отменить и остальные изменения?',
    otherChangesSubtitle:
      'Часть изменений за этот шаг могла появиться из-за команды или сделана вами. Сначала Happier сделает резервную копию.',
    otherChangesSubtitleConversationBack:
      'Разговор вернулся назад, файлы пока нет. Часть изменений в файлах за этот шаг могла появиться из-за команды или сделана вами. Сначала Happier сделает резервную копию.',
    otherChangesPrimary: 'Отменить и их',
    refusedTitle: 'Не удалось отмотать',
    partialTitle: 'Разговор вернулся назад, а файлы — нет',
    checkpointConflict: 'Файлы изменились после этого шага, поэтому Happier не смог чисто его отменить.',
    checkpointAborted: 'Happier не смог сначала отложить ваши текущие изменения, поэтому оставил файлы как есть.',
    checkpointUnavailable: 'Контрольную точку этого шага нельзя использовать, чтобы вернуть файлы.',
    notRecordedTitle: 'Happier не удалось записать эту отмотку',
    notRecorded:
      'Разговор вернулся назад, отматывать ещё раз не нужно. В истории разговора могут по-прежнему отображаться удалённые сообщения.',
    notRecordedFilesRestored:
      'Разговор и файлы вернулись назад, отматывать ещё раз не нужно. В истории разговора могут по-прежнему отображаться удалённые сообщения.',
    choices: {
      conversation_and_workspace: {
        title: 'Разговор и файлы',
        description:
          'Удаляет это сообщение и всё после него и возвращает изменённые файлы.',
      },
      conversation_only: {
        title: 'Только разговор',
        description:
          'Удаляет это сообщение и всё после него. Файлы остаются как есть.',
      },
      workspace_only: {
        title: 'Только файлы',
        description: 'Возвращает изменённые файлы. Разговор остаётся как есть.',
      },
    },
  },
  'zh-Hans': {
    chooseTitle: '要恢复什么？',
    subtitleBeforeMessage: '恢复到这条消息之前的状态。',
    subtitleLatestTurn: '恢复到最近一轮之前的状态。',
    filesOnlyTitle: '恢复文件？',
    filesOnlySubtitleBeforeMessage:
      '这条消息之后更改的文件会被恢复。对话保持不变。',
    filesOnlySubtitleLatestTurn:
      '本轮更改的文件会被恢复。对话保持不变。',
    primary: '回退',
    filesOnlyPrimary: '恢复文件',
    refusedAttachmentRecovery: "如果带附件的消息提供“回退 → 仅对话”，请使用该选项，否则请开始新会话，然后重新发送不带附件的消息。",
    unsupportedImageRecovery: "图片仍在此对话中，因此该模型会继续拒绝。请选择能读取图片的模型；如果带图片的消息提供“回退 → 仅对话”，也可以使用该选项。",
    backupKept: '回退前的文件已保留为备份。',
    otherChangesTitle: '也撤销其他更改？',
    otherChangesSubtitle:
      '这一轮中的部分更改可能来自命令或你自己。Happier 会先创建备份。',
    otherChangesSubtitleConversationBack:
      '对话已回退，文件尚未恢复。这一轮中的部分文件更改可能来自命令或你自己。Happier 会先创建备份。',
    otherChangesPrimary: '一并撤销',
    refusedTitle: '无法回退',
    partialTitle: '对话已回退，但文件没有恢复',
    checkpointConflict: '这一轮之后文件已被修改，因此 Happier 无法干净地撤销它。',
    checkpointAborted: 'Happier 无法先暂存你当前的更改，因此保持文件原样。',
    checkpointUnavailable: '这一轮的检查点无法用于恢复文件。',
    notRecordedTitle: 'Happier 无法记录这次回退',
    notRecorded: '对话已回退，无需再次回退。对话记录中可能仍会显示已删除的消息。',
    notRecordedFilesRestored: '对话和文件都已回退，无需再次回退。对话记录中可能仍会显示已删除的消息。',
    choices: {
      conversation_and_workspace: {
        title: '对话和文件',
        description: '删除这条消息及之后的所有内容，并恢复更改过的文件。',
      },
      conversation_only: {
        title: '仅对话',
        description: '删除这条消息及之后的所有内容。文件保持不变。',
      },
      workspace_only: {
        title: '仅文件',
        description: '恢复更改过的文件。对话保持不变。',
      },
    },
  },
  'zh-Hant': {
    chooseTitle: '要回退哪些內容？',
    subtitleBeforeMessage: '回到這則訊息之前的狀態。',
    subtitleLatestTurn: '回到最近一輪之前的狀態。',
    filesOnlyTitle: '還原檔案？',
    filesOnlySubtitleBeforeMessage:
      '這則訊息之後變更的檔案會被還原。對話保持不變。',
    filesOnlySubtitleLatestTurn:
      '這一輪中變更的檔案會被還原。對話保持不變。',
    primary: '回退',
    filesOnlyPrimary: '還原檔案',
    refusedAttachmentRecovery: "如果含附件的訊息提供「回退 → 僅對話」，請使用該選項，否則請開啟新工作階段，再重新傳送不含附件的訊息。",
    unsupportedImageRecovery: "圖片仍在此對話中，因此該模型會繼續拒絕。請選擇能讀取圖片的模型；如果含圖片的訊息提供「回退 → 僅對話」，也可以使用該選項。",
    backupKept: '回退前的檔案已保留為備份。',
    otherChangesTitle: '也復原其他變更？',
    otherChangesSubtitle:
      '這一輪中的部分變更可能來自指令或你自己。Happier 會先建立備份。',
    otherChangesSubtitleConversationBack:
      '對話已回退，檔案尚未還原。這一輪中的部分檔案變更可能來自指令或你自己。Happier 會先建立備份。',
    otherChangesPrimary: '一併復原',
    refusedTitle: '無法回退',
    partialTitle: '對話已回退，但檔案沒有還原',
    checkpointConflict: '這一輪之後檔案已被修改，因此 Happier 無法乾淨地復原。',
    checkpointAborted: 'Happier 無法先暫存你目前的變更，因此保持檔案原樣。',
    checkpointUnavailable: '這一輪的檢查點無法用於還原檔案。',
    notRecordedTitle: 'Happier 無法記錄這次回退',
    notRecorded:
      '對話已回退，不需要再次回退。對話記錄中可能仍會顯示已刪除的訊息。',
    notRecordedFilesRestored:
      '對話和檔案都已回退，不需要再次回退。對話記錄中可能仍會顯示已刪除的訊息。',
    choices: {
      conversation_and_workspace: {
        title: '對話和檔案',
        description: '刪除這則訊息及之後的所有內容，並還原變更過的檔案。',
      },
      conversation_only: {
        title: '僅對話',
        description: '刪除這則訊息及之後的所有內容。檔案保持不變。',
      },
      workspace_only: {
        title: '僅檔案',
        description: '還原變更過的檔案。對話保持不變。',
      },
    },
  },
} satisfies Record<string, Copy>;
