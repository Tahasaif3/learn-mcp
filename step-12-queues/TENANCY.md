# Step 12: tenant isolation for background imports

Background work runs long after the request that started it, so it is the place where an old role or a wrong company is most dangerous. These are the rules the import follows, and the tests that prove them (`test/imports.test.ts`).

## What a message carries

Every message on `learn-mcp-step-12-order-imports` is wrapped in the Step 07 tenant envelope (`orgId`, `userId`, `requestId`), built from the verified caller by `makeEnvelope`, never from tool input. The tools take no company or user id. The consumer reads the company and the person from the envelope only, and routes to the company's own database with the Step 07 tenant router. A message with no envelope, or no valid body, is acknowledged and dropped, because retrying cannot fix it.

## What the consumer checks before it writes

1. **The import is this company's.** It looks the import up under the company in the envelope, with row-level security forced on `imports` and `import_rows`. An envelope for company B with company A's import id finds nothing: the message is dropped and nothing is written (test: "never lets a message reach another company's import").
2. **The sender is the starter.** The import's `created_by` must equal the envelope's user (test: "drops a message from someone other than the import's owner").
3. **The person is still allowed.** The consumer asks the sign-in database now, not at the time the import started, whether the user is still a member of the company and still an owner or admin. If not, the import is marked `refused` with the reason (no longer a member, or no longer allowed, with the new role), and no order is written (tests: a demoted admin, and a removed admin).
4. **Row-level security applies to every write.** The transaction sets the company with the same helper as every tool, under the `stockroom_connector` role (no `BYPASSRLS`). A bug in the consumer could not write into another company's rows.

## Who can see an import

`get_import_status` takes no company or user id and returns only imports whose `created_by` is the caller, in the caller's company. Another user of the same company, and another company, get "Not found." for the same import id (test: "shows an import only to the person who started it"). Failure reasons are fixed texts that contain row numbers, never other people's data.

## Names and keys

The only keys are database rows that carry `org_id`: `imports`, `import_rows`, and `orders.source_ref` (`import:<importId>:<row>` or `draft:<draftId>`), with a unique index on `(org_id, source_ref)`, so two companies can never collide on a key. The order number lock is per company (`orders:<orgId>`). The queues themselves are shared by every company, which is why the envelope, not the queue name, carries the tenant.

## Dead-letter queue

The dead-letter consumer reads the same envelope, finds the import under that company, and only marks rows `failed` (never overwriting a row already saved). A dead message for an import that does not exist in that company is dropped.

## Limits

- The role check happens once per message, right before that batch is saved. A demotion that happens while one batch is being written takes effect at the next batch, not in the middle of one.
- A refused import is refused for the whole import from the first message that sees the change. Messages already saved stay saved (they were allowed when they ran).
- The file travels through the model's context today (a 500-row limit); the planned upload path would add a key check that the object name starts with the company in the envelope.
