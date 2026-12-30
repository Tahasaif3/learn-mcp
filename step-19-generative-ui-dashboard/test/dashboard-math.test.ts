import { describe, expect, it } from "vitest";
import { addMonths, changePct, forecastRevenue, resolvePeriod, resolveRange } from "../src/dashboard";

// The date and forecast arithmetic of the two dashboard tools. It uses no database and no clock: today is passed in.
const day = (s: string) => new Date(`${s}T12:00:00Z`);

describe("resolvePeriod", () => {
  it("last quarter on 30 December 2026 is July to September, compared with April to June", () => {
    const r = resolvePeriod("last_quarter", day("2026-12-30"));
    expect(r.period).toMatchObject({ from: "2026-07-01", to: "2026-09-30" });
    expect(r.previous).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
  });
  it("last month in January is December of the year before", () => {
    const r = resolvePeriod("last_month", day("2026-01-10"));
    expect(r.period).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(r.previous).toMatchObject({ from: "2025-11-01", to: "2025-11-30" });
  });
  it("last year is the whole of the year before", () => {
    const r = resolvePeriod("last_year", day("2026-12-30"));
    expect(r.period).toMatchObject({ from: "2025-01-01", to: "2025-12-31" });
    expect(r.previous).toMatchObject({ from: "2024-01-01", to: "2024-12-31" });
  });
  it("a month still running is compared with the same number of days of the month before, not all of it", () => {
    const r = resolvePeriod("this_month", day("2026-12-15"));
    expect(r.period).toMatchObject({ from: "2026-12-01", to: "2026-12-15" });
    expect(r.previous).toMatchObject({ from: "2026-11-01", to: "2026-11-15" });
  });
  it("this quarter and this year start on the calendar boundary", () => {
    expect(resolvePeriod("this_quarter", day("2026-05-20")).period.from).toBe("2026-04-01");
    expect(resolvePeriod("this_year", day("2026-05-20")).period.from).toBe("2026-01-01");
  });
});

describe("resolveRange, changePct, addMonths", () => {
  it("compares your own dates with the same number of days right before", () => {
    const r = resolveRange("2026-03-01", "2026-03-31");
    expect(r.previous).toMatchObject({ from: "2026-01-29", to: "2026-02-28" });
  });
  it("gives a change in percent, and null when there is nothing earlier to compare with", () => {
    expect(changePct(110, 100)).toBe(10);
    expect(changePct(90, 100)).toBe(-10);
    expect(changePct(5, 0)).toBeNull();
  });
  it("adds months across a year end in both directions", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });
});

describe("forecastRevenue", () => {
  const rising = Array.from({ length: 8 }, (_, i) => ({ key: addMonths("2026-01", i), revenue: (i + 1) * 100 }));
  it("continues a straight rising line and labels itself an estimate", () => {
    const f = forecastRevenue(rising, 2, "2026-09");
    if ("abstain" in f) throw new Error("should not abstain");
    expect(f.forecast).toEqual([{ key: "2026-09", revenue: 900 }, { key: "2026-10", revenue: 1000 }]);
    expect(f.method).toMatch(/estimate/i);
  });
  it("leaves out the month that is not finished", () => {
    const f = forecastRevenue([...rising, { key: "2026-09", revenue: 1 }], 1, "2026-09");
    if ("abstain" in f) throw new Error("should not abstain");
    expect(f.rows.at(-1)!.key).toBe("2026-08");
  });
  it("abstains with fewer than six full months instead of guessing", () => {
    expect(forecastRevenue(rising.slice(0, 5), 3, "2026-09")).toHaveProperty("abstain");
  });
  it("never forecasts a negative revenue", () => {
    const falling = Array.from({ length: 8 }, (_, i) => ({ key: addMonths("2026-01", i), revenue: 700 - i * 100 }));
    const f = forecastRevenue(falling, 3, "2026-09");
    if ("abstain" in f) throw new Error("should not abstain");
    expect(f.forecast.every((r) => r.revenue >= 0)).toBe(true);
  });
  it("counts a month without sales as zero", () => {
    const gap = [...rising.slice(0, 3), ...rising.slice(4)]; // 2026-04 missing
    const f = forecastRevenue(gap, 1, "2026-09");
    if ("abstain" in f) throw new Error("should not abstain");
    expect(f.rows.find((r) => r.key === "2026-04")!.revenue).toBe(0);
  });
});
