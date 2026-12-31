// The rules of the stockroom, kept apart from the database and the tools so they can be tested on their own.
// Nothing here reads a database, a clock or the network.

export const MOVEMENT_REASONS = ["receipt", "sale", "adjustment", "count"] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];

/** The largest single movement a tool accepts. A typo of an extra zero is caught here, not in the ledger. */
export const MAX_MOVEMENT = 100_000;

/**
 * Is this movement sensible on its face? A receipt adds stock and a sale takes it away, so a receipt of -5 or a sale of +5 is a mix-up
 * between the two, not something to guess at. An adjustment or a count correction may go either way. Returns null when it is fine,
 * or a sentence the person can act on.
 */
export function checkMovement(reason: MovementReason, quantity: number): string | null {
  if (!Number.isInteger(quantity) || quantity === 0) return "The quantity must be a whole number that is not zero.";
  if (Math.abs(quantity) > MAX_MOVEMENT) return `The quantity must be between -${MAX_MOVEMENT} and ${MAX_MOVEMENT}. Check for an extra zero.`;
  if (reason === "receipt" && quantity < 0) return "A receipt adds stock, so its quantity must be positive. To take stock away, record a sale or an adjustment.";
  if (reason === "sale" && quantity > 0) return "A sale takes stock away, so its quantity must be negative. To add stock, record a receipt or an adjustment.";
  return null;
}

/** A product is low when what is on hand is at or below its reorder point. */
export const isLow = (onHand: number, reorderPoint: number): boolean => onHand <= reorderPoint;

/**
 * How many to suggest ordering for a low product. The reorder quantity is the supplier's usual lot, so it is the suggestion; but units
 * already on an open order count first, so the same product is not ordered twice. If what is on hand plus what is on order is already
 * above the reorder point, nothing more is suggested.
 */
export function suggestedQuantity(onHand: number, onOrder: number, reorderPoint: number, reorderQty: number): number {
  return onHand + onOrder > reorderPoint ? 0 : reorderQty;
}

/** An order needs a manager when its total is ABOVE the company's threshold. A total equal to the threshold does not. */
export const needsApproval = (total: number, threshold: number): boolean => total > threshold;

/** Money as a string with two decimals. Never a float in a sentence. */
export const money = (value: number | string, currency = "USD"): string => `${Number(value).toFixed(2)} ${currency}`;

/** The message when a movement would take stock below zero. */
export const negativeStockMessage = (name: string, onHand: number, asked: number): string =>
  `This would take "${name}" below zero: ${onHand} on hand, and the movement is ${asked}. Nothing was changed. Count the stock and record a correction if the system is wrong.`;
