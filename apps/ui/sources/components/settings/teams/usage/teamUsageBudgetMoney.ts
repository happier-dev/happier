import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { getPreferredLanguage } from '@/text';

export const teamUsageBudgetMoney = (usd: number) => formatMinorAmount(Math.round(usd * 100), 'USD', getPreferredLanguage());
