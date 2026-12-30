import { router } from 'expo-router';

/** Where "Make my own" leads in the specimens: the Bot's draft, still in need of its account. */
export const openSpecimenBotDraft = () => router.push('/dev/docked-composer?kind=bot&state=needs');
