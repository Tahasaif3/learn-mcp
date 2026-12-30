// The arithmetic behind the two dashboard tools (Step 19), kept apart from the tools so it can be tested without a database:
// which dates a period such as "last quarter" means, the change against the period before, and a straight-line forecast.
// Nothing here touches company data or the clock: the caller passes `today`, and the tools pass the rows they read.

export const PERIODS = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"] as const;
export type PeriodName = (typeof PERIODS)[number];

export type Window = { label: string; from: string; to: string };

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));
const DAY = 86_400_000;

/** The calendar window a named period means on `today`, and the window it is compared with. */
export function resolvePeriod(name: PeriodName, today: Date): { period: Window; previous: Window } {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const size = name.endsWith("month") ? 1 : name.endsWith("quarter") ? 3 : 12;
  const unit = size === 1 ? "month" : size === 3 ? "quarter" : "year";
  const startOfCurrent = size === 12 ? utc(y, 0, 1) : utc(y, m - (m % size), 1);
  const isThis = name.startsWith("this");
  const start = isThis ? startOfCurrent : utc(startOfCurrent.getUTCFullYear(), startOfCurrent.getUTCMonth() - size, 1);
  const fullEnd = utc(start.getUTCFullYear(), start.getUTCMonth() + size, 0); // last day of the period
  const end = isThis && today < fullEnd ? utc(y, m, today.getUTCDate()) : fullEnd;
  const prevStart = utc(start.getUTCFullYear(), start.getUTCMonth() - size, 1);
  const prevFullEnd = utc(start.getUTCFullYear(), start.getUTCMonth(), 0);
  // A period still running is compared with the same number of days of the one before, not with all of it.
  const elapsed = Math.round((end.getTime() - start.getTime()) / DAY);
  const prevEnd = isThis && end < fullEnd ? new Date(Math.min(prevFullEnd.getTime(), prevStart.getTime() + elapsed * DAY)) : prevFullEnd;
  return {
    period: { label: `${isThis ? "This" : "Last"} ${unit}`, from: iso(start), to: iso(end) },
    previous: { label: `The ${unit} before`, from: iso(prevStart), to: iso(prevEnd) },
  };
}

/** The window of explicit dates and the window of the same length right before it. */
export function resolveRange(from: string, to: string): { period: Window; previous: Window } {
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  const days = Math.round((b.getTime() - a.getTime()) / DAY) + 1;
  const prevTo = new Date(a.getTime() - DAY);
  const prevFrom = new Date(prevTo.getTime() - (days - 1) * DAY);
  return {
    period: { label: `${from} to ${to}`, from, to },
    previous: { label: `The ${days} days before`, from: iso(prevFrom), to: iso(prevTo) },
  };
}

/** Percent change against the earlier figure, one decimal. null when there is nothing to compare with (earlier is zero). */
export function changePct(now: number, before: number): number | null {
  if (!before) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

export const MIN_MONTHS_FOR_FORECAST = 6;
const HISTORY_MONTHS = 12;

/** "2026-03" plus n months. */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

export type Forecast = { rows: { key: string; revenue: number }[]; forecast: { key: string; revenue: number }[]; method: string } | { abstain: string };

/**
 * A straight-line trend through the last 12 full months of revenue, carried forward `months` months. Months without any
 * sale count as 0. It is an estimate of the pattern, not a promise: it knows nothing about seasons, prices or plans, and
 * the method text says so. It abstains (says it cannot) with fewer than 6 months of history, instead of guessing.
 */
export function forecastRevenue(monthly: { key: string; revenue: number }[], months: number, currentMonth: string): Forecast {
  const done = monthly.filter((r) => r.key < currentMonth); // this month is not finished, so it would pull the line down
  if (done.length < MIN_MONTHS_FOR_FORECAST) {
    return { abstain: `Only ${done.length} full month${done.length === 1 ? "" : "s"} of sales: at least ${MIN_MONTHS_FOR_FORECAST} are needed for a forecast.` };
  }
  const last = done[done.length - 1]!.key;
  const first = addMonths(last, -(HISTORY_MONTHS - 1));
  const byKey = new Map(done.map((r) => [r.key, r.revenue]));
  const series: { key: string; revenue: number }[] = [];
  for (let k = done[0]!.key > first ? done[0]!.key : first; k <= last; k = addMonths(k, 1)) series.push({ key: k, revenue: byKey.get(k) ?? 0 });
  const n = series.length;
  const xs = series.map((_, i) => i);
  const meanX = xs.reduce((s, x) => s + x, 0) / n;
  const meanY = series.reduce((s, r) => s + r.revenue, 0) / n;
  const sxx = xs.reduce((s, x) => s + (x - meanX) ** 2, 0);
  const slope = sxx === 0 ? 0 : xs.reduce((s, x, i) => s + (x - meanX) * (series[i]!.revenue - meanY), 0) / sxx;
  const forecast = Array.from({ length: months }, (_, i) => ({
    key: addMonths(last, i + 1),
    revenue: Math.max(0, Math.round((meanY + slope * (n + i - meanX)) * 100) / 100),
  }));
  return {
    rows: series,
    forecast,
    method: `Straight-line trend through the last ${n} full months (${series[0]!.key} to ${last}); an estimate of the pattern, not a promise.`,
  };
}
