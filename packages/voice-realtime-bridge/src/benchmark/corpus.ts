const prompts = [
  'Check git status in apps ui, then run vitest on VoiceConversationController.',
  'Find registerVoiceMintRoute and describe where it opens a Postgres transaction.',
  'Summarize the last commit and mention any changes to the lockfile.',
  'Explain why the compiler rejects this Promise result.',
  'Find the integration test for VoiceConversationController.',
  'Compare the Postgres migration with the current Prisma schema.',
  'Show the latest transcript for the benchmark session.',
  'Résume les changements dans le dernier commit et vérifie les tests.',
  'Cherche registerVoiceMintRoute et explique le verrou Postgres.',
  'Rejoue le test vitest qui vérifie la reconnexion.',
  'Dis-moi si VoiceConversationController gère une interruption.',
  'Explique pourquoi la compilation échoue dans le paquet protocole.',
  'Liste les fichiers modifiés et résume les changements.',
  'Lis la transcription de la session de test.',
  'Ouvre le PR sur registerVoiceMintRoute et vérifie pourquoi la transaction fail sur Postgres.',
  'Fais un quick check dans VoiceConversationController avant de run vitest.',
  'On garde ce retry ou le timeout vient du Postgres pool ?',
  'Can you send le message build green à la session de test ?',
  'Lis le transcript puis envoie le message ready à la session de test.',
  'Demande approval pour le message à envoyer à la session de test.',
] as const;

export const terms = ['registerVoiceMintRoute', 'VoiceConversationController', 'vitest', 'Postgres'] as const;
export const expectedTools: Readonly<Record<number, readonly string[]>> = {
  7: ['read_session'], 14: ['read_session'], 18: ['send_message'],
  19: ['read_session', 'send_message'], 20: ['request_approval'],
};
export const corpus = prompts.map((text, index) => ({
  id: index + 1, text, language: index < 7 ? 'en' : index < 14 ? 'fr' : 'fr-en',
  terms: terms.filter(term => text.includes(term)),
}));
export const bargeCases = [1, 5, 9, 15, 17] as const;
