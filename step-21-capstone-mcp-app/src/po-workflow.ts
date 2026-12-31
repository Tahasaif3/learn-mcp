import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { z } from "zod";
import { dataFor, routeFor, type RouterEnv, type TenantData } from "./router";
import { findRole, isAdmin, parseEnvelope, type TenantEnvelope } from "./tenant";

// The life of one purchase order after it is submitted. One Workflow instance per order:
//
//   1. (only when the total is above the company's threshold) WAIT for a manager's decision, for up to 7 days. The instance sleeps and costs
//      nothing while it waits, and it survives a deploy.
//   2. Re-check WHO may do this, right now: the manager who approved and the person who made the order must still be members, and the
//      approver must still be an admin. The approval may be days old; the right to act is checked again, not remembered.
//   3. Mark the order sent. (This app records that the order was sent: it does not email the supplier.)
//   4. Wait for the goods. If none arrive within the supplier's lead time plus two days, record a reminder (up to three, two days apart),
//      so the status shows the order is late.
//
// Each step.do is saved when it finishes, so a crash or a redeploy resumes at the first unfinished step, and a failed step is retried. So every
// step must give the same result, and leave the same rows, if it runs twice: each update below names the status it expects to find.

export const APPROVAL_EVENT = "po-approval";
export const DELIVERY_EVENT = "po-delivery";
export const APPROVAL_TIMEOUT = "7 days";
export const MAX_REMINDERS = 3;
const RETRIES = { limit: 3, delay: "5 seconds", backoff: "exponential" } as const;

export type PoParams = { envelope: TenantEnvelope; poId: number; needsApproval: boolean; leadTimeDays: number };
const approvalPayload = z.object({ approverId: z.string().min(1).max(100), decision: z.enum(["approve", "reject"]) });

export class PurchaseOrderWorkflow extends WorkflowEntrypoint<Env, PoParams> {
  /** Every step reaches the company's database through the tenant router, with row-level security. */
  private async data(orgId: string): Promise<TenantData> {
    const env = this.env as unknown as RouterEnv;
    return dataFor(env, orgId, await routeFor(env, orgId));
  }

  private async setStatus(orgId: string, poId: number, from: string[], to: string, note: string | null): Promise<void> {
    const data = await this.data(orgId);
    await data.run((db) =>
      db.query(
        "update inventory.purchase_orders set status = $4, decided_note = coalesce($5, decided_note), updated_at = now() where org_id = $1 and po_id = $2 and status = any($3)",
        [orgId, poId, from, to, note],
      ),
    );
  }

  async run(event: WorkflowEvent<PoParams>, step: WorkflowStep) {
    const { envelope, poId, needsApproval, leadTimeDays } = event.payload;
    const { orgId, userId } = parseEnvelope(envelope);

    // 1. A manager's decision, when one is needed.
    let approverId: string | null = null;
    if (needsApproval) {
      let answer: { payload: unknown };
      try {
        answer = (await step.waitForEvent("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT })) as { payload: unknown };
      } catch {
        await step.do("expire", { retries: RETRIES }, async () => {
          await this.setStatus(orgId, poId, ["pending_approval"], "cancelled", "No decision within 7 days, so the order was cancelled.");
        });
        return { poId, outcome: "expired" as const };
      }
      const parsed = approvalPayload.safeParse(answer.payload);
      if (!parsed.success) {
        await step.do("bad-approval", { retries: RETRIES }, async () => {
          await this.setStatus(orgId, poId, ["pending_approval", "approved"], "rejected", "The approval did not say who approved it.");
        });
        return { poId, outcome: "refused" as const };
      }
      if (parsed.data.decision === "reject") return { poId, outcome: "rejected" as const };
      approverId = parsed.data.approverId;
    }

    // 2 and 3. Check who may act NOW, and send. One step, so the check and the action cannot be separated by a retry.
    const sent = await step.do("check-and-send", { retries: RETRIES, timeout: "1 minute" }, async () => {
      const refuse = async (reason: string) => {
        await this.setStatus(orgId, poId, ["pending_approval", "approved"], "rejected", reason);
        return "refused" as const;
      };
      if (approverId) {
        const role = await findRole(this.env.DB, approverId, orgId);
        if (!role) return refuse("The person who approved is no longer a member of the company, so the order was not sent.");
        if (!isAdmin({ role })) return refuse(`The person who approved is no longer a manager (their role is now ${role}), so the order was not sent.`);
      }
      if (!(await findRole(this.env.DB, userId, orgId))) return refuse("The person who made the order is no longer a member of the company, so it was not sent.");
      await this.setStatus(orgId, poId, ["approved"], "sent", null);
      return "sent" as const;
    });
    if (sent === "refused") return { poId, outcome: "refused" as const };

    // 4. Wait for the goods, and record a reminder each time the wait runs out.
    for (let i = 0; i < MAX_REMINDERS; i++) {
      const received = await step.do(`already-received-${i}`, { retries: RETRIES, timeout: "1 minute" }, async () => {
        const data = await this.data(orgId);
        const r = await data.run((db) => db.query("select status from inventory.purchase_orders where org_id = $1 and po_id = $2", [orgId, poId]));
        return r.rows[0]?.status !== "sent";
      });
      if (received) return { poId, outcome: "finished" as const };
      try {
        await step.waitForEvent(`wait-for-delivery-${i}`, { type: DELIVERY_EVENT, timeout: `${i === 0 ? Math.max(1, leadTimeDays) + 2 : 2} days` });
        return { poId, outcome: "received" as const };
      } catch {
        await step.do(`remind-${i}`, { retries: RETRIES, timeout: "1 minute" }, async () => {
          const data = await this.data(orgId);
          // "reminders = i + 1" (not "reminders + 1"), so running this step twice records the same number.
          await data.run((db) =>
            db.query("update inventory.purchase_orders set reminders = $3, updated_at = now() where org_id = $1 and po_id = $2 and status = 'sent'", [orgId, poId, i + 1]),
          );
        });
      }
    }
    return { poId, outcome: "late" as const };
  }
}
