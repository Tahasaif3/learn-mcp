import { DurableObject } from "cloudflare:workers";

// One UserState object per signed-in user, named org:<orgId>:user:<userId> (src/user-state-client.ts).
// Every request for that name reaches this one object, so what it reads is never stale and two calls
// at the same moment are handled one after the other. It holds only small, short-lived state:
//   1. the draft order the user is building over several tool calls
//   2. the times of the user's recent write calls, for the rate limit
// Orders themselves live in Neon. The object never sees a company's data, only ids and quantities.

export const RATE_LIMIT = 20; // write-tool calls allowed ...
export const RATE_WINDOW_MS = 60_000; // ... in any rolling minute
export const READ_LIMIT = 120; // read-tool calls allowed in a minute (Step 16): reading is cheaper than writing, so the limit is higher
export const AI_LIMIT = 30; // calls to tools that run Workers AI (search by meaning) in a minute: each one costs money
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // a draft left untouched this long is cleared by the alarm
export const SUBMIT_LOCK_MS = 60_000; // a submit that never finished stops blocking after this long
export const MAX_DRAFT_LINES = 50; // the same limit as create_order

export type DraftLine = { product_id: number; quantity: number };
export type Draft = {
  /** Names this draft. It becomes the order's source_ref, so submitting the same draft twice saves one order. */
  id?: string;
  customer_id: number | null;
  ordered_on: string | null;
  items: DraftLine[];
  updatedAt: number;
  submitting?: { token: string; at: number };
};
/** What a tool gets back: the draft without the object's own bookkeeping. */
export type DraftView = { customer_id: number | null; ordered_on: string | null; items: DraftLine[]; updatedAt: string };

export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number; retryAt: string };
export type AddResult = { ok: true; draft: DraftView } | { ok: false; reason: "submitting" | "too_many_lines" };
export type BeginSubmit =
  | { ok: true; token: string; draftId: string; draft: DraftView }
  | { ok: false; reason: "empty" | "submitting" | "incomplete"; missing?: string[] };

const view = (d: Draft): DraftView => ({
  customer_id: d.customer_id,
  ordered_on: d.ordered_on,
  items: d.items,
  updatedAt: new Date(d.updatedAt).toISOString(),
});

export class UserState extends DurableObject<Env> {
  /** Counts one write call, or says when the user may try again. One call at a time, so the count is exact. */
  async takeRateLimit(now: number = Date.now()): Promise<RateResult> {
    const stored = (await this.ctx.storage.get<number[]>("calls")) ?? [];
    const calls = stored.filter((t) => t > now - RATE_WINDOW_MS);
    if (calls.length >= RATE_LIMIT) {
      const retryAfterMs = calls[0]! + RATE_WINDOW_MS - now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)), retryAt: new Date(now + retryAfterMs).toISOString() };
    }
    calls.push(now);
    await this.ctx.storage.put("calls", calls);
    // Housekeeping for the log: make sure an alarm will come, so a quiet object does not keep old call times forever.
    await this.scheduleAlarm(now);
    return { allowed: true, remaining: RATE_LIMIT - calls.length };
  }

  /**
   * Counts one read call (bucket "reads") or one AI call (bucket "ai") in a fixed one-minute window. A fixed window is a little
   * less exact than the rolling log used for writes, but it is two small numbers, so it needs no alarm to clean up.
   */
  async takeBucket(bucket: "reads" | "ai", limit: number, now: number = Date.now()): Promise<RateResult> {
    const key = `bucket:${bucket}`;
    const stored = await this.ctx.storage.get<{ start: number; n: number }>(key);
    const window = stored && now - stored.start < RATE_WINDOW_MS ? stored : { start: now, n: 0 };
    if (window.n >= limit) {
      const retryAfterMs = window.start + RATE_WINDOW_MS - now;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)), retryAt: new Date(now + retryAfterMs).toISOString() };
    }
    await this.ctx.storage.put(key, { start: window.start, n: window.n + 1 });
    return { allowed: true, remaining: limit - window.n - 1 };
  }

  /**
   * The newest event number this user has been shown by list_recent_events (only_new). It belongs to the USER, not the
   * company: the events are company-wide, but two members each want to hear "what is new since I last looked".
   * One number, so it never needs an alarm.
   */
  async getEventMark(): Promise<number | null> {
    return (await this.ctx.storage.get<number>("event_seen")) ?? null;
  }

  /** Only ever moves forward, so a late or repeated call cannot make a user see an event again. */
  async markEventsSeen(seq: number): Promise<void> {
    const current = (await this.ctx.storage.get<number>("event_seen")) ?? 0;
    if (Number.isFinite(seq) && seq > current) await this.ctx.storage.put("event_seen", seq);
  }

  async getDraft(): Promise<DraftView | null> {
    const d = await this.ctx.storage.get<Draft>("draft");
    return d ? view(d) : null;
  }

  /** Sets the customer and date if given and adds lines. The same product on two lines becomes one line. */
  async addToDraft(change: { customer_id?: number; ordered_on?: string; items?: DraftLine[] }, now: number = Date.now()): Promise<AddResult> {
    const d = (await this.ctx.storage.get<Draft>("draft")) ?? { id: crypto.randomUUID(), customer_id: null, ordered_on: null, items: [], updatedAt: now };
    if (d.submitting && now - d.submitting.at < SUBMIT_LOCK_MS) return { ok: false, reason: "submitting" };
    if (change.customer_id !== undefined) d.customer_id = change.customer_id;
    if (change.ordered_on !== undefined) d.ordered_on = change.ordered_on;
    for (const line of change.items ?? []) {
      const same = d.items.find((i) => i.product_id === line.product_id);
      if (same) same.quantity += line.quantity;
      else d.items.push({ product_id: line.product_id, quantity: line.quantity });
    }
    if (d.items.length > MAX_DRAFT_LINES) return { ok: false, reason: "too_many_lines" };
    d.updatedAt = now;
    delete d.submitting;
    await this.ctx.storage.put("draft", d);
    await this.scheduleAlarm(now);
    return { ok: true, draft: view(d) };
  }

  async clearDraft(): Promise<{ cleared: boolean }> {
    const existed = (await this.ctx.storage.get("draft")) !== undefined;
    await this.ctx.storage.delete("draft");
    return { cleared: existed };
  }

  /**
   * Step 1 of submitting: hands out the draft and locks it, so a second submit at the same moment is refused
   * instead of creating the order twice. The draft is only cleared by finishSubmit, after the order is saved.
   */
  async beginSubmit(today: string, now: number = Date.now()): Promise<BeginSubmit> {
    const d = await this.ctx.storage.get<Draft>("draft");
    if (!d || d.items.length === 0) return { ok: false, reason: "empty" };
    if (d.submitting && now - d.submitting.at < SUBMIT_LOCK_MS) return { ok: false, reason: "submitting" };
    if (d.customer_id === null) return { ok: false, reason: "incomplete", missing: ["customer_id"] };
    const token = crypto.randomUUID();
    // A draft saved before drafts had ids gets one now. The id stays the same however often the submit is retried.
    d.id ??= crypto.randomUUID();
    d.submitting = { token, at: now };
    await this.ctx.storage.put("draft", d);
    return { ok: true, token, draftId: d.id, draft: { ...view(d), ordered_on: d.ordered_on ?? today } };
  }

  /** The order was saved: now the draft can go. Does nothing if the lock is not this caller's. */
  async finishSubmit(token: string): Promise<void> {
    const d = await this.ctx.storage.get<Draft>("draft");
    if (d?.submitting?.token === token) await this.ctx.storage.delete("draft");
  }

  /** The order could not be saved: keep the draft and release the lock, so the user can fix it and try again. */
  async abortSubmit(token: string): Promise<void> {
    const d = await this.ctx.storage.get<Draft>("draft");
    if (d?.submitting?.token === token) {
      delete d.submitting;
      await this.ctx.storage.put("draft", d);
    }
  }

  /** One alarm at a time: at the moment the draft or the oldest recorded call goes stale, whichever is first. */
  private async scheduleAlarm(now: number): Promise<void> {
    const draft = await this.ctx.storage.get<Draft>("draft");
    const calls = (await this.ctx.storage.get<number[]>("calls")) ?? [];
    const due = [draft ? draft.updatedAt + DRAFT_TTL_MS : Infinity, calls.length ? calls[0]! + RATE_WINDOW_MS : Infinity];
    const next = Math.min(...due);
    if (next !== Infinity) await this.ctx.storage.setAlarm(Math.max(next, now + 1));
  }

  /** Clears a draft untouched for 24 hours and old call times. With nothing left, no alarm is set and the object sleeps. */
  async alarm(): Promise<void> {
    const now = Date.now();
    const draft = await this.ctx.storage.get<Draft>("draft");
    if (draft && now - draft.updatedAt >= DRAFT_TTL_MS) await this.ctx.storage.delete("draft");
    const calls = ((await this.ctx.storage.get<number[]>("calls")) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (calls.length) await this.ctx.storage.put("calls", calls);
    else await this.ctx.storage.delete("calls");
    await this.scheduleAlarm(now);
  }
}
