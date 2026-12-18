import { Fragment, useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight } from "lucide-react";
import { MissionHubShell, MhCard, requireAdminGuard } from "@/components/mission-hub/Shell";
import { useMissionHubAuth } from "@/lib/mission-hub/context";
import { supabase } from "@/integrations/supabase/client";
import { describeInrCost, formatCostInr } from "@/lib/the-hangar/missionUsage";
import { featureLabel } from "@/lib/usage/usageFeatures";
import {
  costPerFinalized,
  sortUsers,
  type Totals,
  type UsageReport,
  type UserSort,
  type UserUsage,
} from "@/lib/usage/usageReport";

// Mission Hub -> Configurations -> Usage Report: what each feature costs in
// AI calls, and for every user when they were active, what they spent and how
// much they finalized for it. Admins only -- enforced by
// /api/mission-hub/usage-report, not just by this page.
export const Route = createFileRoute("/mission-hub/usage-report")({
  component: UsageReportPage,
});

const PERIODS = [
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
  { days: 0, label: "All time" },
];

type State =
  | { status: "loading" }
  | { status: "ready"; report: UsageReport }
  | { status: "setup" }
  | { status: "error"; message: string };

async function fetchReport(days: number): Promise<State> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { status: "error", message: "Your session has expired -- sign in again." };
  const res = await fetch(`/api/mission-hub/usage-report${days ? `?days=${days}` : ""}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = await res.json().catch(() => null);
  if (json?.setupNeeded) return { status: "setup" };
  if (!res.ok || !json)
    return { status: "error", message: json?.error ?? `Request failed (HTTP ${res.status}).` };
  return { status: "ready", report: json };
}

const num = (n: number) => n.toLocaleString("en-IN");
const tokens = (t: Totals) => t.inputTokens + t.outputTokens;
const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
    : "Never";
// A plain calendar date: format it as UTC so it can't shift by a day.
const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const displayName = (u: UserUsage) =>
  u.id === null ? "Deleted or unknown user" : (u.name ?? u.email ?? "Unnamed user");

function Cost({ usd }: { usd: number }) {
  return <span title={describeInrCost(usd)}>{formatCostInr(usd)}</span>;
}

function UsageReportPage() {
  const { profile, loading } = useMissionHubAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loading && profile) requireAdminGuard(profile.role, navigate);
  }, [loading, profile, navigate]);

  const [days, setDays] = useState(30);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ status: "loading" });

  const profileId = profile?.id;
  useEffect(() => {
    if (!profileId) return;
    let stale = false; // a slower reply for the previous period must not win
    setState({ status: "loading" });
    fetchReport(days)
      .catch((): State => ({ status: "error", message: "Couldn't reach the server." }))
      .then((next) => {
        if (!stale) setState(next);
      });
    return () => {
      stale = true;
    };
  }, [profileId, days, attempt]);

  return (
    <MissionHubShell title="Usage Report">
      <style>{UR_CSS}</style>
      <div className="ur">
        <div className="ur-bar">
          <select
            aria-label="Period"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {PERIODS.map((p) => (
              <option key={p.days} value={p.days}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        {state.status === "loading" && (
          <MhCard className="ur-card">
            <p className="ur-dim">Loading…</p>
          </MhCard>
        )}
        {state.status === "error" && (
          <MhCard className="ur-card">
            <p className="ur-dim">
              {state.message}{" "}
              <button type="button" className="ur-link" onClick={() => setAttempt((n) => n + 1)}>
                Retry
              </button>
            </p>
          </MhCard>
        )}
        {state.status === "setup" && (
          <MhCard className="ur-card">
            <p className="ur-dim">
              Usage isn't being recorded yet. Run{" "}
              <code>20261218000000_platform_usage_report.sql</code> in the Supabase SQL editor, then
              reload this page.
            </p>
          </MhCard>
        )}
        {state.status === "ready" && (
          <>
            <Summary report={state.report} />
            <Features report={state.report} />
            <UsersCard users={state.report.users} />
          </>
        )}
      </div>
    </MissionHubShell>
  );
}

function Summary({ report }: { report: UsageReport }) {
  const { totals } = report;
  return (
    <>
      <div className="ur-tiles">
        <MhCard className="ur-tile">
          <span>AI cost</span>
          <b>
            <Cost usd={totals.costUsd} />
          </b>
        </MhCard>
        <MhCard className="ur-tile">
          <span>Tokens</span>
          <b>{num(tokens(totals))}</b>
        </MhCard>
        <MhCard className="ur-tile">
          <span>AI requests</span>
          <b>{num(totals.calls)}</b>
        </MhCard>
        <MhCard className="ur-tile">
          <span>Active users</span>
          <b>{num(report.activeUsers)}</b>
        </MhCard>
      </div>
      {totals.unpricedCalls > 0 && (
        <div className="ur-warn">
          {num(totals.unpricedCalls)} requests used a model with no price on file, so the costs
          below leave them out. Add its price in <code>src/lib/usage/aiPricing.ts</code>.
        </div>
      )}
    </>
  );
}

function Features({ report }: { report: UsageReport }) {
  return (
    <MhCard className="ur-card">
      <h2>Cost by agent</h2>
      {report.features.length === 0 ? (
        <p className="ur-dim">No AI usage in this period.</p>
      ) : (
        <div className="ur-scroll">
          <table>
            <thead>
              <tr>
                <th>Bay / agent</th>
                <th className="n">Users</th>
                <th className="n">Requests</th>
                <th className="n">Input tokens</th>
                <th className="n">Output tokens</th>
                <th className="n">Cost per request</th>
                <th className="n">Total cost</th>
                <th className="n">Share</th>
              </tr>
            </thead>
            <tbody>
              {report.features.map((f) => (
                <tr key={f.feature}>
                  <td>{featureLabel(f.feature)}</td>
                  <td className="n">{num(f.users)}</td>
                  <td className="n">{num(f.calls)}</td>
                  <td className="n">{num(f.inputTokens)}</td>
                  <td className="n">{num(f.outputTokens)}</td>
                  <td className="n">
                    <Cost usd={f.calls ? f.costUsd / f.calls : 0} />
                  </td>
                  <td className="n">
                    <b>
                      <Cost usd={f.costUsd} />
                    </b>
                  </td>
                  <td className="n">
                    {report.totals.costUsd
                      ? `${Math.round((f.costUsd / report.totals.costUsd) * 100)}%`
                      : "--"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </MhCard>
  );
}

function UsersCard({ users }: { users: UserUsage[] }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<UserSort>("cost");
  const [openId, setOpenId] = useState<string | null>(null);

  const q = search.trim().toLowerCase();
  const shown = sortUsers(
    users.filter(
      (u) =>
        !q || displayName(u).toLowerCase().includes(q) || (u.email ?? "").toLowerCase().includes(q),
    ),
    sort,
  );

  return (
    <MhCard className="ur-card">
      <h2>Users</h2>
      <div className="ur-bar ur-bar-in">
        <input
          type="search"
          aria-label="Search users"
          placeholder="Search name or email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Sort users"
          value={sort}
          onChange={(e) => setSort(e.target.value as UserSort)}
        >
          <option value="cost">Highest cost first</option>
          <option value="efficiency">Most efficient first</option>
          <option value="recent">Last active first</option>
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="ur-dim">No users match.</p>
      ) : (
        <div className="ur-scroll">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Last active</th>
                <th className="n">Active days</th>
                <th className="n">Tokens</th>
                <th className="n">Total cost</th>
                <th className="n">Finalized</th>
                <th className="n">Cost per finalized</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((u) => {
                const key = u.id ?? "unknown";
                const open = openId === key;
                const each = costPerFinalized(u);
                return (
                  <Fragment key={key}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          className="ur-user"
                          aria-expanded={open}
                          onClick={() => setOpenId(open ? null : key)}
                        >
                          {open ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>
                            <b>{displayName(u)}</b>
                            {u.name && u.email && <small>{u.email}</small>}
                          </span>
                        </button>
                      </td>
                      <td>{u.id === null ? "--" : when(u.lastActiveAt)}</td>
                      <td className="n">{num(u.activeDates.length)}</td>
                      <td className="n">{num(tokens(u))}</td>
                      <td className="n">
                        <b>
                          <Cost usd={u.costUsd} />
                        </b>
                      </td>
                      <td className="n">{num(u.finalized)}</td>
                      <td className="n">{each === null ? "--" : <Cost usd={each} />}</td>
                    </tr>
                    {open && (
                      <tr className="ur-detail">
                        <td colSpan={7}>
                          <UserDetail user={u} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="ur-note">
        Cost per finalized is a user's total AI cost divided by the missions and concepts they
        started in this period and finalized; lower is more efficient. Last active is the latest
        sign-in or Hangar / Mission Hub activity, whatever the period. Active days are in UTC.
      </p>
      <p className="ur-note">
        Costs are estimates at list price, not a bill. Before this report was added, tokens were
        only kept for the Mission, Concept, Vehicle Design and Bernoulli agents.
      </p>
    </MhCard>
  );
}

function UserDetail({ user }: { user: UserUsage }) {
  return (
    <div className="ur-detail-grid">
      <div>
        <h3>Usage by agent</h3>
        {user.features.length === 0 ? (
          <p className="ur-dim">No AI usage in this period.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Bay / agent</th>
                <th className="n">Requests</th>
                <th className="n">Input</th>
                <th className="n">Output</th>
                <th className="n">Cost</th>
              </tr>
            </thead>
            <tbody>
              {user.features.map((f) => (
                <tr key={f.feature}>
                  <td>{featureLabel(f.feature)}</td>
                  <td className="n">{num(f.calls)}</td>
                  <td className="n">{num(f.inputTokens)}</td>
                  <td className="n">{num(f.outputTokens)}</td>
                  <td className="n">
                    <Cost usd={f.costUsd} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div>
        <h3>Active on</h3>
        {user.activeDates.length === 0 ? (
          <p className="ur-dim">No recorded activity in this period.</p>
        ) : (
          <ul className="ur-days">
            {user.activeDates.map((d) => (
              <li key={d}>{day(d)}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const UR_CSS = `
.ur{ display:flex; flex-direction:column; gap:16px; max-width:1180px; font-size:13px; color:var(--mh-paper); }
.ur-bar{ display:flex; gap:10px; flex-wrap:wrap; }
.ur-bar-in{ margin-bottom:10px; }
.ur-bar select,.ur-bar input{ padding:8px 12px; font-size:13px; color:var(--mh-ink); background:var(--mh-bg); border:1px solid var(--mh-hairline); border-radius:6px; }
.ur-bar input{ flex:1; min-width:180px; max-width:320px; }
.ur-card{ padding:18px 20px; }
.ur h2{ margin:0 0 10px; font-size:15px; font-weight:600; color:var(--mh-ink); }
.ur h3{ margin:0 0 6px; font-size:12px; font-weight:600; color:var(--mh-ink); }
.ur-dim{ margin:0; color:var(--mh-dim); }
.ur code{ font-family:'IBM Plex Mono',monospace; font-size:12px; overflow-wrap:anywhere; }
.ur-link{ background:none; border:none; padding:0; font-weight:600; color:var(--mh-blue); cursor:pointer; }
.ur-warn{ padding:10px 14px; line-height:1.6; color:#8A5A12; background:#FDF3E3; border:1px solid var(--mh-amber); border-radius:6px; }
.ur-tiles{ display:grid; grid-template-columns:repeat(4,1fr); gap:12px; }
@media(max-width:760px){ .ur-tiles{ grid-template-columns:1fr 1fr; } }
.ur-tile{ display:flex; flex-direction:column; gap:4px; padding:14px 16px; }
.ur-tile > span{ font-size:12px; color:var(--mh-dim); }
.ur-tile b{ font-size:20px; font-weight:600; color:var(--mh-ink); }
.ur-scroll{ overflow-x:auto; }
.ur table{ width:100%; border-collapse:collapse; }
.ur th{ padding:8px 10px; text-align:left; font-size:12px; font-weight:600; color:var(--mh-dim); border-bottom:1px solid var(--mh-hairline); white-space:nowrap; }
.ur td{ padding:9px 10px; border-bottom:1px solid var(--mh-hairline); vertical-align:middle; }
.ur th.n,.ur td.n{ text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
.ur-user{ display:flex; align-items:center; gap:8px; padding:0; background:none; border:none; text-align:left; color:inherit; cursor:pointer; }
.ur-user svg{ flex-shrink:0; color:var(--mh-dim); }
.ur-user span{ display:flex; flex-direction:column; }
.ur-user b{ font-weight:600; color:var(--mh-ink); }
.ur-user small{ font-size:12px; color:var(--mh-dim); }
.ur-detail > td{ background:var(--mh-panel); padding:14px 16px 16px 32px; }
.ur-detail-grid{ display:grid; grid-template-columns:3fr 2fr; gap:24px; }
@media(max-width:760px){ .ur-detail-grid{ grid-template-columns:1fr; } }
.ur-days{ display:flex; flex-wrap:wrap; gap:6px; max-height:180px; overflow-y:auto; margin:0; padding:0; list-style:none; }
.ur-days li{ padding:3px 8px; font-size:12px; background:var(--mh-bg); border:1px solid var(--mh-hairline); border-radius:4px; white-space:nowrap; }
.ur-note{ margin:12px 0 0; font-size:12px; line-height:1.6; color:var(--mh-dim); }
`;
