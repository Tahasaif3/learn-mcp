import { DurableObject } from "cloudflare:workers";

// One UserState object per signed-in user, named org:<orgId>:user:<userId> (src/user-state-client.ts).
// Every request for that name reaches this one object, so what it reads is never stale and two calls
// at the same moment are handled one after the other. It holds only small, short-lived state:
//   1. the purchase-order draft the user is building over several messages
//   2. the times of the user's recent write calls, for the rate limit
// Purchase orders themselves live in Neon. The object never sees a company's data, only ids and quantities.

export const RATE_LIMIT = 20; // write-tool calls allowed ...
export const RATE_WINDOW_MS = 60_000; // ... in any rolling minute
export const READ_LIMIT = 120; // read-tool calls allowed in a minute (Step 16): reading is cheaper than writing, so the limit is higher
export const AI_LIMIT = 30; // kept for tools that run Workers AI; this product has none, so the bucket is never used
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // a draft left untouched this long is cleared by the alarm
export const SUBMIT_LOCK_MS = 60_000; // a submit that never finished stops blocking after this long
export const MAX_DRAFT_LINES = 50; // lines on one purchase order

export type DraftLine = { product_id: number; quantity: number };
export type Draft = {
  /** Names this draft. It is saved on the order (draft_id), so submitting the same draft twice saves one order. */
  id: string;
  supplier_id: number;
  note: string | null;
  lines: DraftLine[];
  updatedAt: number;
  submitting?: { token: string; at: number };
};
/** What a tool gets back: the draft without the object's own bookkeeping. */
export type DraftView = { supplier_id: number; note: string | null; lines: DraftLine[]; updatedAt: string };

export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number; retryAt: string };
export type ChangeResult = { ok: true; draft: DraftView } | { ok: false; reason: "no_draft" | "submitting" | "too_many_lines" | "no_such_line" };
export type StartResult = { ok: true; draft: DraftView } | { ok: false; reason: "exists"; draft: DraftView } | { ok: false; reason: "submitting" };
export type BeginSubmit =
  | { ok: true; token: string; draftId: string; draft: DraftView }
  | { ok: false; reason: "no_draft" | "empty" | "submitting" };

const view = (d: Draft): DraftView => ({ supplier_id: d.supplier_id, note: d.note, lines: d.lines, updatedAt: new Date(d.updatedAt).toISOString() });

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

  async getDraft(): Promise<DraftView | null> {
    const d = await this.ctx.storage.get<Draft>("draft");
    return d ? view(d) : null;
  }

  /**
   * Starts a draft for one supplier. If the user already has a draft with lines, it is NOT thrown away unless they said so
   * (replace), so a second "start an order" cannot silently lose half an hour of work.
   */
  async startDraft(supplier_id: number, note: string | null, replace: boolean, now: number = Date.now()): Promise<StartResult> {
    const existing = await this.ctx.storage.get<Draft>("draft");
    if (existing?.submitting && now - existing.submitting.at < SUBMIT_LOCK_MS) return { ok: false, reason: "submitting" };
    if (existing && existing.lines.length > 0 && !replace) return { ok: false, reason: "exists", draft: view(existing) };
    const d: Draft = { id: crypto.randomUUID(), supplier_id, note, lines: [], updatedAt: now };
    await this.ctx.storage.put("draft", d);
    await this.scheduleAlarm(now);
    return { ok: true, draft: view(d) };
  }

  /**
   * Adds to a line (mode add: the same product twice becomes one line with the sum) or sets it (mode set; a quantity of 0 removes the
   * line). Two messages at once cannot overwrite each other: the object handles one call at a time.
   */
  async changeLine(product_id: number, quantity: number, mode: "add" | "set", now: number = Date.now()): Promise<ChangeResult> {
    const d = await this.ctx.storage.get<Draft>("draft");
    if (!d) return { ok: false, reason: "no_draft" };
    if (d.submitting && now - d.submitting.at < SUBMIT_LOCK_MS) return { ok: false, reason: "submitting" };
    const line = d.lines.find((l) => l.product_id === product_id);
    if (mode === "add") {
      if (line) line.quantity += quantity;
      else d.lines.push({ product_id, quantity });
    } else if (quantity === 0) {
      if (!line) return { ok: false, reason: "no_such_line" };
      d.lines = d.lines.filter((l) => l.product_id !== product_id);
    } else if (line) line.quantity = quantity;
    else d.lines.push({ product_id, quantity });
    if (d.lines.length > MAX_DRAFT_LINES) return { ok: false, reason: "too_many_lines" };
    d.updatedAt = now;
    delete d.submitting;
    await this.ctx.storage.put("draft", d);
    await this.scheduleAlarm(now);
    return { ok: true, draft: view(d) };
  }

  /**
   * Step 1 of submitting: hands out the draft and locks it, so a second submit at the same moment is refused instead of creating the
   * order twice. The draft is only cleared by finishSubmit, after the order is saved.
   */
  async beginSubmit(now: number = Date.now()): Promise<BeginSubmit> {
    const d = await this.ctx.storage.get<Draft>("draft");
    if (!d) return { ok: false, reason: "no_draft" };
    if (d.lines.length === 0) return { ok: false, reason: "empty" };
    if (d.submitting && now - d.submitting.at < SUBMIT_LOCK_MS) return { ok: false, reason: "submitting" };
    const token = crypto.randomUUID();
    d.submitting = { token, at: now };
    await this.ctx.storage.put("draft", d);
    return { ok: true, token, draftId: d.id, draft: view(d) };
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

  async clearDraft(): Promise<{ cleared: boolean }> {
    const existed = (await this.ctx.storage.get("draft")) !== undefined;
    await this.ctx.storage.delete("draft");
    return { cleared: existed };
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
