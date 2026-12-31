import { describe, expect, it } from "vitest";
import { MAX_MOVEMENT, checkMovement, isLow, money, needsApproval, negativeStockMessage, suggestedQuantity } from "../src/inventory";

describe("a stock movement on its face", () => {
  it("accepts a receipt that adds and a sale that takes away", () => {
    expect(checkMovement("receipt", 10)).toBeNull();
    expect(checkMovement("sale", -3)).toBeNull();
  });
  it("refuses a receipt that is negative and a sale that is positive, as a mix-up", () => {
    expect(checkMovement("receipt", -1)).toContain("must be positive");
    expect(checkMovement("sale", 1)).toContain("must be negative");
  });
  it("lets an adjustment and a count correction go either way", () => {
    for (const reason of ["adjustment", "count"] as const) {
      expect(checkMovement(reason, 4)).toBeNull();
      expect(checkMovement(reason, -4)).toBeNull();
    }
  });
  it("refuses zero, fractions, NaN and a quantity past the limit", () => {
    for (const q of [0, 1.5, Number.NaN, MAX_MOVEMENT + 1, -MAX_MOVEMENT - 1]) expect(checkMovement("adjustment", q)).not.toBeNull();
    expect(checkMovement("adjustment", MAX_MOVEMENT)).toBeNull();
  });
});

describe("low stock and what to order", () => {
  it("is low at the reorder point, not only below it", () => {
    expect(isLow(10, 10)).toBe(true);
    expect(isLow(11, 10)).toBe(false);
    expect(isLow(0, 0)).toBe(true);
  });
  it("suggests the usual lot when stock plus open orders is still at or below the reorder point", () => {
    expect(suggestedQuantity(140, 0, 200, 600)).toBe(600);
    expect(suggestedQuantity(100, 100, 200, 600)).toBe(600); // exactly at the point: still low
  });
  it("suggests nothing when what is on order already lifts it above the point, so the same product is not ordered twice", () => {
    expect(suggestedQuantity(110, 500, 150, 500)).toBe(0);
    expect(suggestedQuantity(100, 101, 200, 600)).toBe(0);
  });
});

describe("when a manager has to approve", () => {
  it("needs a manager only ABOVE the threshold: equal is allowed", () => {
    expect(needsApproval(500.01, 500)).toBe(true);
    expect(needsApproval(500, 500)).toBe(false);
    expect(needsApproval(0, 0)).toBe(false);
    expect(needsApproval(0.01, 0)).toBe(true); // a threshold of 0 means every order
  });
});

describe("words", () => {
  it("prints money with two decimals and a currency", () => {
    expect(money(5.8)).toBe("5.80 USD");
    expect(money("12", "PKR")).toBe("12.00 PKR");
  });
  it("says why a movement was refused and that nothing changed", () => {
    expect(negativeStockMessage("Rebar", 5, -9)).toContain("5 on hand");
    expect(negativeStockMessage("Rebar", 5, -9)).toContain("Nothing was changed");
  });
});
