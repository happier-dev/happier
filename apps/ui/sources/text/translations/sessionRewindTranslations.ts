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
    'Files the agent changed after this message go back. The conversation stays as it is.',
  filesOnlySubtitleLatestTurn:
    'Files the agent changed in the latest turn go back. The conversation stays as it is.',
  primary: 'Rewind',
  filesOnlyPrimary: 'Put files back',
  refusedTitle: 'Couldn’t rewind',
  partialTitle: 'The conversation went back, but the files didn’t',
  partialFallback: 'Happier couldn’t put the files back.',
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
      'Els fitxers que l’agent ha canviat després d’aquest missatge tornen enrere. La conversa es manté igual.',
    filesOnlySubtitleLatestTurn:
      'Els fitxers que l’agent ha canviat a l’últim torn tornen enrere. La conversa es manté igual.',
    primary: 'Rebobina',
    filesOnlyPrimary: 'Restaura els fitxers',
    refusedTitle: 'No s’ha pogut rebobinar',
    partialTitle: 'La conversa ha tornat enrere, però els fitxers no',
    partialFallback: 'Happier no ha pogut restaurar els fitxers.',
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
      'Dateien, die der Agent nach dieser Nachricht geändert hat, werden zurückgesetzt. Die Unterhaltung bleibt, wie sie ist.',
    filesOnlySubtitleLatestTurn:
      'Dateien, die der Agent im letzten Durchgang geändert hat, werden zurückgesetzt. Die Unterhaltung bleibt, wie sie ist.',
    primary: 'Zurückspulen',
    filesOnlyPrimary: 'Dateien zurücksetzen',
    refusedTitle: 'Zurückspulen nicht möglich',
    partialTitle: 'Die Unterhaltung wurde zurückgesetzt, die Dateien nicht',
    partialFallback: 'Happier konnte die Dateien nicht zurücksetzen.',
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
      'Los archivos que el agente cambió después de este mensaje vuelven atrás. La conversación se queda como está.',
    filesOnlySubtitleLatestTurn:
      'Los archivos que el agente cambió en el último turno vuelven atrás. La conversación se queda como está.',
    primary: 'Rebobinar',
    filesOnlyPrimary: 'Restaurar archivos',
    refusedTitle: 'No se pudo rebobinar',
    partialTitle: 'La conversación volvió atrás, pero los archivos no',
    partialFallback: 'Happier no pudo restaurar los archivos.',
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
      'Les fichiers modifiés par l’agent après ce message reviennent en arrière. La conversation reste telle quelle.',
    filesOnlySubtitleLatestTurn:
      'Les fichiers modifiés par l’agent au dernier tour reviennent en arrière. La conversation reste telle quelle.',
    primary: 'Rembobiner',
    filesOnlyPrimary: 'Restaurer les fichiers',
    refusedTitle: 'Impossible de rembobiner',
    partialTitle:
      'La conversation est revenue en arrière, mais pas les fichiers',
    partialFallback: 'Happier n’a pas pu restaurer les fichiers.',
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
      'I file modificati dall’agente dopo questo messaggio tornano indietro. La conversazione resta com’è.',
    filesOnlySubtitleLatestTurn:
      'I file modificati dall’agente nell’ultimo turno tornano indietro. La conversazione resta com’è.',
    primary: 'Riavvolgi',
    filesOnlyPrimary: 'Ripristina i file',
    refusedTitle: 'Impossibile riavvolgere',
    partialTitle: 'La conversazione è tornata indietro, ma i file no',
    partialFallback: 'Happier non è riuscito a ripristinare i file.',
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
      'このメッセージ以降にエージェントが変更したファイルを元に戻します。会話はそのままです。',
    filesOnlySubtitleLatestTurn:
      '直前のターンでエージェントが変更したファイルを元に戻します。会話はそのままです。',
    primary: '巻き戻す',
    filesOnlyPrimary: 'ファイルを戻す',
    refusedTitle: '巻き戻せませんでした',
    partialTitle: '会話は戻りましたが、ファイルは戻りませんでした',
    partialFallback: 'Happier はファイルを元に戻せませんでした。',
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
      'Pliki zmienione przez agenta po tej wiadomości wrócą do poprzedniego stanu. Rozmowa pozostanie bez zmian.',
    filesOnlySubtitleLatestTurn:
      'Pliki zmienione przez agenta w ostatniej turze wrócą do poprzedniego stanu. Rozmowa pozostanie bez zmian.',
    primary: 'Cofnij',
    filesOnlyPrimary: 'Przywróć pliki',
    refusedTitle: 'Nie udało się cofnąć',
    partialTitle: 'Rozmowa została cofnięta, ale pliki nie',
    partialFallback: 'Happier nie mógł przywrócić plików.',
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
      'Os arquivos que o agente alterou depois desta mensagem voltam atrás. A conversa fica como está.',
    filesOnlySubtitleLatestTurn:
      'Os arquivos que o agente alterou no último turno voltam atrás. A conversa fica como está.',
    primary: 'Retroceder',
    filesOnlyPrimary: 'Restaurar arquivos',
    refusedTitle: 'Não foi possível retroceder',
    partialTitle: 'A conversa voltou atrás, mas os arquivos não',
    partialFallback: 'O Happier não conseguiu restaurar os arquivos.',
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
      'Файлы, которые агент изменил после этого сообщения, вернутся назад. Разговор останется как есть.',
    filesOnlySubtitleLatestTurn:
      'Файлы, которые агент изменил в последнем ходе, вернутся назад. Разговор останется как есть.',
    primary: 'Отмотать',
    filesOnlyPrimary: 'Вернуть файлы',
    refusedTitle: 'Не удалось отмотать',
    partialTitle: 'Разговор вернулся назад, а файлы — нет',
    partialFallback: 'Happier не удалось вернуть файлы.',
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
      '智能体在这条消息之后更改的文件会被恢复。对话保持不变。',
    filesOnlySubtitleLatestTurn:
      '智能体在最近一轮中更改的文件会被恢复。对话保持不变。',
    primary: '回退',
    filesOnlyPrimary: '恢复文件',
    refusedTitle: '无法回退',
    partialTitle: '对话已回退，但文件没有恢复',
    partialFallback: 'Happier 无法恢复文件。',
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
} satisfies Record<string, Copy>;
