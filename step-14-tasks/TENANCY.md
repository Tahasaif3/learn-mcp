# Step 14: tenant isolation for Tasks

A task is a handle to a Step 13 report run, so it can outlive the request that created it, and the people behind it can change role or leave the company while it waits. These are the rules the task layer follows, and the tests that prove them (`test/tasks.test.ts`).

## What a task is, and its id

The task id **is** the report run id, which is also the Workflow instance id: a random UUID, never counted, never derived from the company or the user. `tasks/get`, `tasks/update` and `tasks/cancel` take only that id. No company or user id is ever an input. The company and the caller come from the verified token, and the caller's role is re-read from the database on every request (Step 07 tenant module), exactly as for tools.

## Every task request is authorised first

`tasks/get`, `tasks/update` and `tasks/cancel` all start with the same lookup: the `reports` row for that id, read under forced row-level security for the caller's company, and then checked against the caller (see below). Only then does anything touch the Workflow engine. So:

- A task id from **another company** finds no row. A random or unknown id finds no row. A malformed id is never looked up. All three give the **same** answer, `-32602 "No such task."`, so the reply cannot be used to learn whether an id exists in someone else's company (tests: "shows a task only to its starter and to company admins, and says the same 'no such task' to everyone else", "refuses to cancel or answer another company's task, and leaves its run alone").
- A member sees the tasks they started. An admin or owner sees every task of the company. A member asking about a colleague's task gets the same "No such task.".

## Capability gate

A server may only return a task to a client that declared the Tasks extension on that request (`io.modelcontextprotocol/clientCapabilities` in the request's `_meta`). The check reads the verified envelope the SDK builds from the request, not a tool argument. A client that did not declare it gets a plain result with the run id and the fallback tools (`get_report_status`, `confirm_sales_report`, `approve_report`) and never a task handle. Calling a Tasks-only path without the capability gives `-32021` (missing required client capability). Tests: "gives a client that supports Tasks a task handle at once…", "keeps the Step 13 fallback for a client that does not declare Tasks", "refuses the task methods from a client that did not declare the extension (-32021)".

## Who may answer, and the check that counts

When a report covers more than one year, the Workflow counts the orders, moves the row to `awaiting_confirmation` and waits (up to one hour) for the person who started it to confirm the size. The task shows `input_required` with an `inputRequests.confirm` form.

- `tasks/update` (and the fallback tool `confirm_sales_report`) is for the **starter only**. An admin who did not start the report is refused, because the question is "do you want to spend this much of *your* request", not an approval. Anyone else gets "No such task.". Keys in `inputResponses` that are not outstanding are ignored. The answer is accepted only as `action: "accept"` with `confirm: true`; a decline, a cancel or any other value cancels the report.
- That check only decides whether the event is sent. The Workflow does not trust the event: its `check-confirmation` step asks the sign-in database again, **after the wait**, and cancels the report, with the reason written to the row, if: nobody answered in time, the answering user is not the user who started it, or the starter is **no longer a member** of the company. Tests: "cancels when the starter was removed from the company while the question waited" (the removal is done while the run is asleep, and the run ends `cancelled` with "no longer a member" instead of continuing), "cancels when the answer comes from someone other than the starter", and "cancels when nobody answers in time".
- A late repeat of the same answer is ignored, because the report is no longer in the waiting state (covered in "lets only the starter answer, and then builds the report").
- The approval that comes after (Step 13) keeps its own re-check at publish time: approver still a member and still admin or owner, starter still a member.

## Cancel

`tasks/cancel` is for the starter or a company admin. It terminates the Workflow instance and sets the row to `cancelled`, with the reason ("Cancelled by the person who started it" or "…a company admin"). A run that has already finished is left as it is. A task from another company cannot be cancelled (test above). Cancel is cooperative: a step already in flight finishes its single database call, but the run writes nothing further.

## Data

No new table. Migration 0011 only adds columns to `reports` (`report_years` with a check of 1 to 3, `order_count`) and widens the status check to include `awaiting_confirmation` and `cancelled`. Row-level security on `reports` is unchanged (`enable` and `force`, policy on `current_setting('app.tenant_id', true)` for reading and writing, no delete right for the connector role).

## Sign-in database

Step 14 shares Step 13's D1 sign-in database (the free plan's ten databases are used up), with the same `BETTER_AUTH_SECRET`, because the token signing keys stored there are encrypted with it. The two Workers therefore verify tokens against the same signing keys, and each is its own OAuth issuer at its own URL. Members and roles are the same in both, because they live in that one database.

## Limits

- A removal or demotion in the instant between the Workflow's membership check and its final write is not caught by that run; the window is one database call.
- Task ids are unguessable UUIDs, but they are bearer references: anyone in the company who is allowed to see the task (starter, admins) and holds the id can follow it. They carry no secret data themselves.
- The `show_task_status` screen polls with the same tool and is subject to the same checks, so it shows nothing for a task the viewer cannot see.
