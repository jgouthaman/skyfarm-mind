// Turns the raw report rows into what the Usage Report page shows. Pure --
// no database, so usageReport.manualtest.ts can check it directly.

export interface UsageRow {
  user_id: string | null;
  feature: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  unpriced_calls: number;
}
export interface ActivityRow {
  user_id: string;
  last_seen_at: string;
  active_dates: string[];
}
export interface FinalizedRow {
  user_id: string;
  finalized: number;
}
export interface ReportUser {
  id: string;
  name: string | null;
  email: string | null;
  role: string | null;
  lastSignInAt: string | null;
}

export interface Totals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Calls to a model with no known price: costUsd leaves them out. */
  unpricedCalls: number;
}
export interface FeatureUsage extends Totals {
  feature: string;
}
export interface FeatureSummary extends FeatureUsage {
  users: number;
}
export interface UserUsage extends Totals {
  /** null = usage whose user has since been deleted (or was never known). */
  id: string | null;
  name: string | null;
  email: string | null;
  role: string | null;
  lastActiveAt: string | null;
  activeDates: string[];
  /** Missions and concepts started in the period and finalized. */
  finalized: number;
  features: FeatureUsage[];
}
export interface UsageReport {
  totals: Totals;
  activeUsers: number;
  features: FeatureSummary[];
  users: UserUsage[];
}

const zero = (): Totals => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  unpricedCalls: 0,
});

function add(to: Totals, row: UsageRow): void {
  to.calls += Number(row.calls);
  to.inputTokens += Number(row.input_tokens);
  to.outputTokens += Number(row.output_tokens);
  to.costUsd += Number(row.cost_usd);
  to.unpricedCalls += Number(row.unpriced_calls);
}

function latest(a: string | null, b: string | null): string | null {
  if (!a || !b) return a ?? b;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export function buildUsageReport(
  users: ReportUser[],
  rows: { usage: UsageRow[]; activity: ActivityRow[]; finalized: FinalizedRow[] },
): UsageReport {
  const activityByUser = new Map(rows.activity.map((a) => [a.user_id, a]));
  const finalizedByUser = new Map(rows.finalized.map((f) => [f.user_id, Number(f.finalized)]));
  const byUser = new Map<string | null, UserUsage>();
  for (const u of users) {
    const a = activityByUser.get(u.id);
    byUser.set(u.id, {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      lastActiveAt: latest(a?.last_seen_at ?? null, u.lastSignInAt),
      activeDates: a?.active_dates ?? [],
      finalized: finalizedByUser.get(u.id) ?? 0,
      features: [],
      ...zero(),
    });
  }

  const totals = zero();
  const byFeature = new Map<string, FeatureSummary>();
  for (const row of rows.usage) {
    const key = row.user_id !== null && byUser.has(row.user_id) ? row.user_id : null;
    let user = byUser.get(key);
    if (!user) {
      user = {
        id: null,
        name: null,
        email: null,
        role: null,
        lastActiveAt: null,
        activeDates: [],
        finalized: 0,
        features: [],
        ...zero(),
      };
      byUser.set(key, user);
    }
    let own = user.features.find((f) => f.feature === row.feature);
    if (!own) {
      own = { feature: row.feature, ...zero() };
      user.features.push(own);
    }
    let summary = byFeature.get(row.feature);
    if (!summary) {
      summary = { feature: row.feature, users: 0, ...zero() };
      byFeature.set(row.feature, summary);
    }
    if (key !== null) summary.users += 1; // rows are already one per user per feature
    for (const t of [totals, user, own, summary]) add(t, row);
  }

  const byCost = (a: Totals, b: Totals) => b.costUsd - a.costUsd;
  const list = [...byUser.values()];
  for (const u of list) u.features.sort(byCost);
  return {
    totals,
    activeUsers: list.filter((u) => u.activeDates.length > 0).length,
    features: [...byFeature.values()].sort(byCost),
    users: sortUsers(list, "cost"),
  };
}

// AI spend for each mission or concept the user finalized: lower is more
// efficient. null when there's nothing to divide (no spend, or nothing
// finalized yet).
export function costPerFinalized(u: UserUsage): number | null {
  return u.finalized > 0 && u.costUsd > 0 ? u.costUsd / u.finalized : null;
}

export type UserSort = "cost" | "efficiency" | "recent";

export function sortUsers(users: UserUsage[], by: UserSort): UserUsage[] {
  const seen = (u: UserUsage) => Date.parse(u.lastActiveAt ?? "") || 0;
  const recent = (a: UserUsage, b: UserUsage) => seen(b) - seen(a);
  const cost = (a: UserUsage, b: UserUsage) => b.costUsd - a.costUsd || recent(a, b);
  return [...users].sort((a, b) => {
    if (by === "recent") return recent(a, b);
    if (by === "cost") return cost(a, b);
    const ea = costPerFinalized(a);
    const eb = costPerFinalized(b);
    if (ea !== null && eb !== null) return ea - eb;
    if (ea !== null) return -1; // users with no figure go last
    if (eb !== null) return 1;
    return cost(a, b);
  });
}
