// The choice-only eval: shows the model the server's tool definitions (evals/tools.json, a snapshot that
// test/evals.test.ts keeps equal to the live tools/list) and one realistic prompt at a time, and records which tool it
// chooses and with what arguments. It runs NO tool, so it cannot change any data and needs no sign-in.
//
//   npm run evals                 (reads ANTHROPIC_API_KEY from .dev.vars or the environment)
//   npm run evals -- --only 6,20  (a few prompts)
//   npm run evals -- --set dashboard   (the 20 Step 19 dashboard prompts; results go to evals/results-dashboard.*)
//   npm run evals -- --set billing     (the 6 Step 20 plan prompts; results go to evals/results-billing.*)
//
// Results go to evals/results-choice.json and evals/results-choice.md. The key is never printed or written.

import { readFileSync, writeFileSync } from "node:fs";

const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-6";
const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.error("ANTHROPIC_API_KEY is not set. Add it to .dev.vars (it is git-ignored), or run the manual pass in the clients instead.");
  process.exit(2);
}

type Tool = { name: string; description: string; input_schema: unknown; widget: string | null };
type Prompt = { id: number; persona: string; prompt: string; expect_tool: string; expect_any_of?: string[]; expect_args?: Record<string, unknown>; expect_widget?: string };

const tools = (JSON.parse(readFileSync("evals/tools.json", "utf8")) as { tools: Tool[] }).tools;
const setArg = process.argv.indexOf("--set");
const setName = setArg > 0 ? process.argv[setArg + 1] : "";
if (setName && setName !== "dashboard" && setName !== "billing") {
  console.error("--set takes dashboard (the 20 Step 19 prompts) or billing (the 6 Step 20 prompts); leave it out for the 30 general prompts.");
  process.exit(2);
}
const promptFile = setName ? `evals/${setName}-prompts.json` : "evals/prompts.json";
const resultBase = setName ? `evals/results-${setName}` : "evals/results-choice";
const all = (JSON.parse(readFileSync(promptFile, "utf8")) as { prompts: Prompt[] }).prompts;
const onlyArg = process.argv.indexOf("--only");
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(",").map(Number)) : null;
const prompts = only ? all.filter((p) => only.has(p.id)) : all;

const SYSTEM =
  "You are the sales assistant of Stockroom, back-office software for small distributors and retailers. " +
  "The person talking to you is a sales manager or a member of the sales staff of one company. " +
  "Use the tools to do what they ask. Choose the single tool that fits best and fill in its arguments from what they said.";

async function choose(p: Prompt): Promise<{ tool: string | null; input: Record<string, unknown>; text: string }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1024,
        system: SYSTEM,
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
        tool_choice: { type: "auto" },
        messages: [{ role: "user", content: p.prompt }],
      }),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 4) throw new Error(`the API answered ${res.status} four times in a row`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`the API answered ${res.status}: ${(await res.text()).slice(0, 300).replace(key!, "[key]")}`);
    const body = (await res.json()) as { content: { type: string; name?: string; input?: Record<string, unknown>; text?: string }[] };
    const use = body.content.find((c) => c.type === "tool_use");
    const text = body.content.filter((c) => c.type === "text").map((c) => c.text).join(" ").slice(0, 200);
    return { tool: use?.name ?? null, input: use?.input ?? {}, text };
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const results = [];
for (const p of prompts) {
  const got = await choose(p);
  const acceptable = p.expect_any_of ?? [p.expect_tool];
  const toolOk = got.tool !== null && acceptable.includes(got.tool);
  // Arguments are compared only when the tool is the one the expectation was written for.
  const wrongArgs = toolOk && got.tool === p.expect_tool ? Object.entries(p.expect_args ?? {}).filter(([k, v]) => !same(got.input[k], v)).map(([k]) => k) : [];
  const widget = tools.find((t) => t.name === got.tool)?.widget ?? null;
  const widgetOk = p.expect_widget ? widget === p.expect_widget : true;
  const pass = toolOk && wrongArgs.length === 0 && widgetOk;
  results.push({ id: p.id, persona: p.persona, expected: acceptable.join(" or "), chose: got.tool ?? "(no tool: answered in words)", wrong_args: wrongArgs, widget_ok: widgetOk, pass, said: got.tool ? undefined : got.text });
  console.log(`${String(p.id).padStart(2)} ${pass ? "PASS" : "FAIL"}  expected ${acceptable.join(" or ")}  chose ${got.tool ?? "(none)"}${wrongArgs.length ? `  wrong args: ${wrongArgs.join(",")}` : ""}`);
}

const passed = results.filter((r) => r.pass).length;
const stamp = new Date().toISOString();
if (!only) {
  writeFileSync(`${resultBase}.json`, JSON.stringify({ model: MODEL, run_at: stamp, passed, total: results.length, results }, null, 1));
  const rows = results.map((r) => `| ${r.id} | ${r.persona} | ${r.expected} | ${r.chose} | ${r.wrong_args.join(", ") || "-"} | ${r.pass ? "pass" : "FAIL"} |`);
  writeFileSync(
    `${resultBase}.md`,
    `# Choice-only eval (automated)\n\nModel \`${MODEL}\`, run ${stamp}. No tool was executed. **${passed} of ${results.length} passed.**\n\n| # | Who | Expected | Chose | Wrong arguments | Result |\n| --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`,
  );
}
console.log(`\n${passed} of ${results.length} passed${only ? " (partial run: results files not written)" : `; wrote ${resultBase}.json and ${resultBase}.md`}`);
// The eval gate (from Step 18): evals/baseline.json holds the lowest pass count a release may have. Below it, exit 1 and CI stops
// the release before production. Without the file every prompt must pass.
let minPassed = results.length;
if (setName) process.exit(0); // the dashboard set is read by a person, not a release gate
try {
  minPassed = JSON.parse(readFileSync("evals/baseline.json", "utf8")).min_passed;
} catch {
  // no baseline file: strict
}
console.log(`Release gate: ${passed} passed, at least ${minPassed} needed.`);
process.exit(passed >= minPassed ? 0 : 1);
