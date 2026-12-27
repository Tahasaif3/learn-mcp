# Step 13: tenant isolation for durable jobs

A Workflow can sleep for days, so the person who started it, and the person who approves it, can change role or leave the company before it finishes. These are the rules the report job follows, and the tests that prove them (`test/reports.test.ts`).

## What a run carries

`start_sales_report` takes no company or user id. It builds the tenant envelope (`orgId`, `userId`, `requestId`) from the verified caller with `makeEnvelope` and passes it as the Workflow's params. Every step reads the company from that envelope only and reaches the database through the Step 07 tenant router, so row-level security applies to every query. The run id is a random UUID and is also the Workflow instance id.

## Finding a run

A tool that is given a run id looks the row up in `reports` first, under row-level security, so only the caller's company's rows can be found. Only if that succeeds does it ask the Workflow engine (`workflow.get(id)`). A run id from another company finds no row and gets "Not found."; the engine is never asked. A member also gets "Not found." for a run another member started, and an admin sees every run of the company (tests: "shows a run only to its starter and to company admins, and never to another company", for status and for approval).

## Who may approve, and the check that counts

- `approve_report` is for owners and admins. A member gets `403 Forbidden` (test: "refuses members"), and the report must be waiting for approval, or nothing is sent.
- That check is only the first one. The approval event can be sent now and the report published much later, so the `publish` step asks the sign-in database again, right before it writes:
  1. is the approver still a member of the company? If not, the run ends `refused` ("no longer a member");
  2. is the approver still an admin or owner? If not, `refused` ("no longer an admin, their role is now …");
  3. is the person who started the report still a member? If not, `refused`.
  An approval event that does not say who approved is also refused. A refused report is never published, and records why.
- Tests: the approver is demoted while the run is asleep after the report was built; the approver is removed; the starter is removed; the approval has no approver. In each the report ends `refused`, `published_at` is empty, and the reason says which right was lost.

## Not trusting the event

The approver's id inside the event comes from the verified caller when the tool sends it, but the Workflow does not trust it as proof of anything: it only uses it as the name of the person to look up in the sign-in database. What decides publication is what the database says at that moment.

## Data

The `reports` table carries `org_id`, with `enable` and `force row level security` and a policy that checks `current_setting('app.tenant_id', true)` for both reading and writing. The connector role has no delete right. A test runs a report for company A and checks that the report counts only A's orders, and that company B sees none of A's reports.

## Limits

- The status tool shows the approver's display name from the sign-in database. That person is a member of the company, because the publish step refuses anyone who is not.
- A demotion that happens in the instant between the role check and the final write is not caught by this run; it takes effect on the next report. The window is the length of one database call.
- Another admin can approve a report that a different admin or member started. That is intended: approval is a company-level right, and the starter's own membership is re-checked too.
