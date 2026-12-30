# Step 19 plan: an intent-driven sales dashboard

Approved by Taha Saif on 30 December 2026, before any code was written. The model picks the screen; the server supplies the tools, the data and the rules.

## The idea

The user does not click through menus. They say what they want ("how did we do last quarter?", "show me the forecast", "which customers are buying less?") and the model decides which tool to call and so which screen opens. Every screen shows live data from the caller's own company in Neon, and every tool reads the company from the verified sign-in, never from its input.

## Widget library (five screens, one set of parts)

All screens are React, built into one self-contained HTML file each, and use the parts in `widgets/src/components.tsx` and the theme in `widgets/src/styles.css`, so they look and behave the same in Claude and in ChatGPT.

| Part | What it is | Used by |
| --- | --- | --- |
| `KpiCard` | One headline number and its change against the period before (arrow, sign and colour, so it does not rely on colour alone) | KPI dashboard |
| `DataTable` | Any table: rows, columns, optional footer, empty message | Orders table, KPI dashboard (top ten) |
| `BarChart` | Bars by month, product or customer; forecast bars are hollow with a dashed outline | Sales chart |
| `Report` | The finished sales report | Task status |
| Order form | The one screen that writes; it keeps its own file | Order form |

The screens: **kpi-dashboard** (new), **sales-chart** (now also draws the forecast), **orders-table** (now built on `DataTable`), **order-form**, **task-status** (now shows the finished report with `Report`).

Each screen is described to the model twice: by the resource description in `src/widgets.ts`, and, more importantly, by the description of the tool that opens it, which says when to use the tool and when not to.

## Ten intents mapped

| # | What the user says | Tool | Screen |
| --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `get_kpi_summary` | KPI cards |
| 2 | "Show last quarter's sales forecast" / "where are sales heading?" | `get_sales_forecast` | Chart with dashed forecast bars |
| 3 | "Which customers matter most this year?" | `get_sales_summary` by customer | Chart |
| 4 | "Which products are growing?" | `get_kpi_summary` with `breakdown: product` | KPI cards and a table with the change |
| 5 | "Show my latest orders" | `list_orders` | Orders table |
| 6 | "I want to enter an order" | `show_order_form` | Order form |
| 7 | "Give me the full 2026 report" | `start_sales_report`, then `show_task_status` | Task status, then the report |
| 8 | "Is my report ready?" | `show_task_status` | Task status or the report |
| 9 | "Are we ahead of our target?" | `get_company_playbook` and `get_kpi_summary` | KPI cards (the target is compared in words) |
| 10 | "What is our returns policy?" | `search_sales_policy` | None: a cited answer in words |

Intent 10 is there on purpose: the model also has to learn when a screen is the wrong answer.

## New tools

Both read only, need only the `stockroom:read` scope, and have no company or user field in their input.

- `get_kpi_summary` (`period` or `from_date` and `to_date`, optional `breakdown`): revenue, orders and average order for the period, each with the percent change against the period before. A period still running is compared with the same number of days of the one before, not with all of it. When the earlier figure is zero the change is `null` and the screen says "no earlier data" instead of inventing a percentage.
- `get_sales_forecast` (`months`, 1 to 6): a straight-line trend through the last 12 full months of the company's revenue, labelled as an estimate with its method. It leaves out the month that is not finished, treats a month with no sales as zero, never goes below zero, and says it cannot forecast with fewer than 6 full months.

Why a straight line and not a model: a manager can check it by eye, a test can pin its numbers, and it never claims more than it knows.

## Skill

`monthly-sales-review` now starts with a table that maps each intent to one tool and one screen, with the rules for forecasts, "no earlier data" and targets, and then keeps its steps for a full review (now with the KPI cards as step 2).

## Evaluation

`evals/dashboard-prompts.json` holds 20 realistic prompts, each with the tool and the widget it should lead to. `npm run evals -- --set dashboard` runs them against the tool definitions (no tool is executed); the same 20 are then run by hand in Claude and in ChatGPT and recorded in `TEST-PLAN.md`.

## Tenant isolation

- No input has a company or user field (the architecture check, rule A5, covers the new file too).
- `test/dashboard.test.ts` gives company A an order that exists nowhere else and shows that company B's cards, breakdown tables and forecast hold none of it (no revenue, no name), and that A sees it.
- Widgets hold no data and make no network request of their own; the only calls they make go through the host to the same tools.

## Left out on purpose

The Step 18 staging environment, release guard and pipeline are not carried forward: this step is not a release milestone, and the free plan has no room for more D1 databases or Hyperdrive configs, so it reuses Step 13's sign-in database and the two existing Hyperdrive configs. It deploys by hand with `npm run deploy`.
