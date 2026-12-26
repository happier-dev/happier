import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';

export const teamUsageBudgetMoney = (usd: number) => formatMinorAmount(Math.round(usd * 100), 'USD', getAppFormattingLocale());
