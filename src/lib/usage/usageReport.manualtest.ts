// Manual verification script for the Usage Report's pure parts. Run directly:
//
//   node src/lib/usage/usageReport.manualtest.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { callCostUsd } from "./aiPricing.ts";
import { getUsageContext, registerUsageContextStore, type UsageContext } from "./usageContext.ts";
import { featureFromPath, featureLabel } from "./usageFeatures.ts";
import { buildUsageReport, costPerFinalized, sortUsers } from "./usageReport.ts";

let failCount = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
  if (!pass) {
    console.log(
      `      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`,
    );
    failCount++;
  }
}

console.log("--- feature from route ---");
for (const [path, label] of [
  ["/api/hangar/process-mission/input-processing", "Bay 01 · Mission Agent"],
  ["/api/hangar/process-concept/concept-ideation", "Bay 02 · Concept Agent"],
  ["/api/hangar/process-cad-design/model-generation", "Bay 04 · CAD Agent"],
  ["/api/hangar/process-simulation/flight-dynamics-assessment", "Bay 05 · Flight Dynamics"],
  ["/api/hangar/process-cfd-analysis/output-generation", "Bay 06 · CFD Agent"],
  ["/api/hangar/process-structural/structural-assessment", "Bay 07 · Structural Agent"],
  ["/api/hangar/process-optimization/trade-off-optimization", "Bay 08 · Optimization Agent"],
  ["/api/hangar/process-validation/compliance-validation", "Bay 09 · Validation Agent"],
  ["/api/hangar/process-materials/material-selection", "Bay 10 · Materials Agent"],
  ["/api/hangar/process-manufacturing/manufacturability-review", "Bay 11 · Manufacturing Agent"],
  ["/api/hangar/process-certification/regulatory-mapping", "Bay 12 · Certification Agent"],
  ["/api/hangar/process-documentation/content-compilation", "Bay 13 · Documentation Agent"],
  ["/api/hangar/process-bernoulli/review", "Bay 14 · Bernoulli Agent"],
  ["/api/hangar/bernoulli-rules-test", "Bay 14 · Bernoulli Agent"],
  ["/api/hangar/raman/fix-runs/abc/step", "Bay 16 · Ask Raman"],
  ["/api/hangar/cfd-runs", "Bay 06 · CFD Agent"],
  ["/api/something-new", "/api/something-new"],
]) {
  check(path, featureLabel(featureFromPath(path)), label);
}

console.log("--- cost of a call ---");
const mtok = { inputTokens: 1_000_000, outputTokens: 1_000_000, webSearches: 0 };
check("Sonnet 5: $2 + $10", callCostUsd({ model: "claude-sonnet-5", ...mtok }), 12);
check(
  "Opus 5.5 with 5 searches: $4 + $20 + $0.05",
  callCostUsd({ model: "claude-opus-5-5", ...mtok, webSearches: 5 }),
  24.05,
);
check(
  "Groq: $0.33 + $0.71",
  callCostUsd({ model: "openai/gpt-oss-120b", ...mtok })?.toFixed(2),
  "1.04",
);
check("unknown model has no cost, not a zero cost", callCostUsd({ model: "other", ...mtok }), null);

console.log("--- report ---");
const person = (id: string, lastSignInAt: string | null) => ({
  id,
  name: id,
  email: null,
  role: null,
  lastSignInAt,
});
const row = (
  user_id: string | null,
  feature: string,
  calls: number,
  input_tokens: number,
  output_tokens: number,
  cost_usd: number,
) => ({
  user_id,
  feature,
  calls,
  input_tokens,
  output_tokens,
  cost_usd,
  unpriced_calls: 0,
});
const report = buildUsageReport(
  [
    person("idle", null),
    person("light", "2026-12-10T00:00:00Z"),
    person("heavy", "2026-12-01T00:00:00Z"),
    person("unfinished", null),
  ],
  {
    usage: [
      row("heavy", "mission", 2, 900, 100, 2), // more tokens but cheaper than raman
      row("heavy", "raman", 1, 100, 50, 6),
      row("light", "mission", 1, 10, 5, 3),
      row("unfinished", "mission", 1, 1, 1, 0.5),
      row(null, "mission", 1, 1, 1, 0.25),
    ],
    activity: [
      { user_id: "heavy", last_seen_at: "2026-12-05T00:00:00+00:00", active_dates: ["2026-12-05"] },
    ],
    finalized: [
      { user_id: "heavy", finalized: 4 },
      { user_id: "light", finalized: 1 },
    ],
  },
);
check(
  "costliest user first, idle users kept",
  report.users.map((u) => u.id),
  ["heavy", "light", "unfinished", null, "idle"],
);
check(
  "features ranked by cost, not tokens",
  report.features.map((f) => f.feature),
  ["raman", "mission"],
);
check(
  "a user's features ranked by cost",
  report.users[0].features.map((f) => f.feature),
  ["raman", "mission"],
);
check("totals include deleted users", report.totals, {
  calls: 6,
  inputTokens: 1012,
  outputTokens: 157,
  costUsd: 11.75,
  unpricedCalls: 0,
});
check(
  "feature user count skips deleted users",
  report.features.find((f) => f.feature === "mission")?.users,
  3,
);
check("cost per finalized", report.users.map(costPerFinalized), [2, 3, null, null, null]);
check(
  "most efficient first, no figure last",
  sortUsers(report.users, "efficiency").map((u) => u.id),
  ["heavy", "light", "unfinished", null, "idle"],
);
check("most recent first", sortUsers(report.users, "recent")[0].id, "light");
check(
  "last active: activity newer than sign-in",
  report.users[0].lastActiveAt,
  "2026-12-05T00:00:00+00:00",
);
check("last active: falls back to sign-in", report.users[1].lastActiveAt, "2026-12-10T00:00:00Z");
check("active users", report.activeUsers, 1);

console.log("--- request context ---");
check("no context outside a request", getUsageContext(), undefined);
const als = new AsyncLocalStorage<UsageContext>();
registerUsageContextStore(als);
const tick = () => new Promise((r) => setTimeout(r, 5));
async function request(userId: string) {
  // Same shape as production: auth sets the user, then a later await reads it.
  await (async () => {
    await tick();
    getUsageContext()!.userId = userId;
  })();
  await tick();
  return getUsageContext()!.userId;
}
const seen = await Promise.all(
  ["a", "b", "c"].map((u) => als.run({ feature: "mission", userId: null }, () => request(u))),
);
check("concurrent requests keep their own user", seen, ["a", "b", "c"]);

console.log(failCount ? `\n${failCount} FAILED` : "\nAll passed");
if (failCount) process.exit(1);
