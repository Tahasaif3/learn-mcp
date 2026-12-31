// The only file that knows Stripe's wire formats (Step 20). It uses no Stripe SDK: a signature check, a parser for the few events we
// act on, and one call that makes a Checkout session. Stripe stays in TEST MODE: a live key or a live event is refused here.
import { z } from "zod";
import type { PlanName } from "./billing";

const encoder = new TextEncoder();

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * Checks Stripe's `Stripe-Signature` header (`t=<unix seconds>,v1=<hex hmac>,...`) against the raw request body.
 * The signed text is `<t>.<body>`, signed with the endpoint's signing secret (HMAC-SHA256). Returns false for a missing
 * secret, a malformed header, a timestamp further than the tolerance from now, or a signature that does not match.
 * The comparison is done by crypto.subtle.verify, which is constant time.
 */
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string | undefined, nowSeconds: number, tolerance = SIGNATURE_TOLERANCE_SECONDS): Promise<boolean> {
  if (!secret || !header) return false;
  let timestamp: number | null = null;
  const signatures: Uint8Array[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    if (key === "v1") {
      const bytes = hexToBytes(value);
      if (bytes) signatures.push(bytes);
    }
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > tolerance) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = encoder.encode(`${timestamp}.${rawBody}`);
  for (const sig of signatures) if (await crypto.subtle.verify("HMAC", key, sig, signed)) return true;
  return false;
}

/** Signs a body the way Stripe does. Used by the tests (and by nothing in the Worker), so the check above is proven against a real signature. */
export async function signStripeBody(rawBody: string, secret: string, timestamp: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`)));
  return `t=${timestamp},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ---- the events we act on -------------------------------------------------------------------------------------------------------------

const idOf = z.union([z.string(), z.object({ id: z.string() })]).transform((v) => (typeof v === "string" ? v : v.id));

const eventEnvelope = z.object({
  id: z.string().min(1).max(100),
  type: z.string().min(1).max(100),
  created: z.number().int().nonnegative(),
  livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const checkoutSession = z.object({ id: z.string().min(1), customer: idOf.nullish(), subscription: idOf.nullish() });
const subscription = z.object({
  id: z.string().min(1),
  customer: idOf.nullish(),
  status: z.string(),
  items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }) })) }).optional(),
});
const invoice = z.object({ subscription: idOf.nullish() });

export type StripeChange =
  | { kind: "ignored"; eventId: string; type: string }
  | { kind: "refused"; reason: "live_mode" | "malformed" }
  | { kind: "checkout_completed"; eventId: string; created: number; sessionId: string; customerId: string | null; subscriptionId: string | null }
  | { kind: "subscription_updated"; eventId: string; created: number; subscriptionId: string; status: string; priceId: string | null }
  | { kind: "subscription_deleted"; eventId: string; created: number; subscriptionId: string }
  | { kind: "payment_failed"; eventId: string; created: number; subscriptionId: string };

/** Reads one Stripe event into the one thing we would do about it. It never names a company: that comes only from our own records. */
export function interpretEvent(raw: unknown): StripeChange {
  const env = eventEnvelope.safeParse(raw);
  if (!env.success) return { kind: "refused", reason: "malformed" };
  const { id: eventId, type, created, livemode, data } = env.data;
  // Test mode only: a live event is never applied, whatever it says.
  if (livemode) return { kind: "refused", reason: "live_mode" };
  const object = data.object;
  if (type === "checkout.session.completed") {
    const s = checkoutSession.safeParse(object);
    if (!s.success) return { kind: "refused", reason: "malformed" };
    return { kind: "checkout_completed", eventId, created, sessionId: s.data.id, customerId: s.data.customer ?? null, subscriptionId: s.data.subscription ?? null };
  }
  if (type === "customer.subscription.updated") {
    const s = subscription.safeParse(object);
    if (!s.success) return { kind: "refused", reason: "malformed" };
    return { kind: "subscription_updated", eventId, created, subscriptionId: s.data.id, status: s.data.status, priceId: s.data.items?.data[0]?.price.id ?? null };
  }
  if (type === "customer.subscription.deleted") {
    const s = subscription.safeParse(object);
    if (!s.success) return { kind: "refused", reason: "malformed" };
    return { kind: "subscription_deleted", eventId, created, subscriptionId: s.data.id };
  }
  if (type === "invoice.payment_failed") {
    const i = invoice.safeParse(object);
    if (!i.success || !i.data.subscription) return { kind: "ignored", eventId, type };
    return { kind: "payment_failed", eventId, created, subscriptionId: i.data.subscription };
  }
  return { kind: "ignored", eventId, type };
}

/** Which plan a Stripe price is, from the two price ids the Worker is configured with. An unknown price is null (never guessed). */
export function planForPrice(priceId: string | null, prices: { pro?: string; team?: string }): PlanName | null {
  if (!priceId) return null;
  if (prices.pro && priceId === prices.pro) return "pro";
  if (prices.team && priceId === prices.team) return "team";
  return null;
}

// ---- making a Checkout session --------------------------------------------------------------------------------------------------------

export type CheckoutInput = { priceId: string; successUrl: string; cancelUrl: string; clientReferenceId: string };
export type CheckoutResult = { ok: true; id: string; url: string } | { ok: false; error: string };

/**
 * Makes a Stripe Checkout session in subscription mode and returns its id and page address. The page is Stripe's: the card is typed there,
 * never in the chat or in a widget. A key that is not a test key is refused before any request is made.
 */
export async function createCheckoutSession(fetcher: typeof fetch, secretKey: string | undefined, input: CheckoutInput): Promise<CheckoutResult> {
  if (!secretKey) return { ok: false, error: "Payments are not set up on this server yet." };
  if (!secretKey.startsWith("sk_test_")) return { ok: false, error: "This server only takes payments in Stripe test mode." };
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": input.priceId,
    "line_items[0][quantity]": "1",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    // Informational only. The company is found from the session id we record ourselves, never from this field.
    client_reference_id: input.clientReferenceId,
  });
  let response: Response;
  try {
    response = await fetcher("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch {
    return { ok: false, error: "Stripe could not be reached. Try again in a moment." };
  }
  if (!response.ok) return { ok: false, error: "Stripe did not accept the request, so nothing was started." };
  const parsed = z.object({ id: z.string().min(1), url: z.string().url() }).safeParse(await response.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: "Stripe's answer was not what was expected, so nothing was started." };
  return { ok: true, id: parsed.data.id, url: parsed.data.url };
}
