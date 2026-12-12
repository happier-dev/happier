type RecognitionPeriod = Readonly<{
    recognitionStartsAt: Date | null;
    recognitionEndsAt: Date | null;
}>;

function serviceMonthBoundary(start: Date, months: number): Date {
    const boundary = new Date(start);
    boundary.setUTCDate(1);
    boundary.setUTCMonth(start.getUTCMonth() + months);
    const lastDay = new Date(boundary);
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    boundary.setUTCDate(Math.min(start.getUTCDate(), lastDay.getUTCDate()));
    return boundary;
}

function elapsedServiceMonths(start: Date, at: Date): number {
    if (at <= start) return 0;
    let months = (at.getUTCFullYear() - start.getUTCFullYear()) * 12 + at.getUTCMonth() - start.getUTCMonth();
    let boundary = serviceMonthBoundary(start, months);
    if (at < boundary) boundary = serviceMonthBoundary(start, --months);
    const next = serviceMonthBoundary(start, months + 1);
    return months + (at.getTime() - boundary.getTime()) / (next.getTime() - boundary.getTime());
}

export function recognizedRevenuePeriod(
    period: RecognitionPeriod, start: Date, end: Date,
): (amount: number) => number {
    const { recognitionStartsAt: paidFrom, recognitionEndsAt: paidUntil } = period;
    if (!paidFrom || !paidUntil) return amount => amount;
    const serviceMonths = elapsedServiceMonths(paidFrom, paidUntil);
    const progress = (at: Date) => Math.min(1, elapsedServiceMonths(paidFrom, at) / serviceMonths);
    const from = progress(start);
    const to = progress(end);
    // Difference the rounded cumulative amounts so adjacent report periods add up to the receipt.
    const accumulated = (amount: number, fraction: number) => Math.sign(amount) * Math.round(Math.abs(amount) * fraction);
    return amount => accumulated(amount, to) - accumulated(amount, from);
}
