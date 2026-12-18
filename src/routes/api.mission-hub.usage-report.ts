import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { resolveUserId, UnauthorizedError } from "@/lib/the-hangar/apiAuth";
import { buildUsageReport, type ReportUser } from "@/lib/usage/usageReport";

// Mission Hub -> Configurations -> Usage Report. Mission Hub admins only:
// it lists every user's email, activity and AI cost.
//   GET ?days=7|30|90 (omit for all time) -> UsageReport
//   503 { setupNeeded: true } until 20261218000000_platform_usage_report.sql is run

type DbError = { message: string; code?: string };
const db = supabaseAdmin as unknown as {
  from: (table: string) => {
    select: (
      columns: string,
    ) => PromiseLike<{ data: Record<string, unknown>[] | null; error: DbError | null }>;
  };
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: Parameters<typeof buildUsageReport>[1] | null; error: DbError | null }>;
};

const PAGE_SIZE = 1000;

async function listAuthUsers() {
  const all = [];
  for (let page = 1; ; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
    if (error) throw new Error(`listUsers: ${error.message}`);
    all.push(...data.users);
    if (data.users.length < PAGE_SIZE) return all;
  }
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export const Route = createFileRoute("/api/mission-hub/usage-report")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await resolveUserId(request);
          const { data: hubUsers, error: hubError } = await db
            .from("mission_hub_users")
            .select("id, full_name, role, status");
          if (hubError) throw new Error(`mission_hub_users: ${hubError.message}`);
          const hubById = new Map((hubUsers ?? []).map((u) => [String(u.id), u]));
          const caller = hubById.get(userId);
          if (
            caller?.status !== "active" ||
            (caller.role !== "admin" && caller.role !== "super_admin")
          ) {
            return Response.json(
              { error: "Only Mission Hub admins can view the usage report." },
              { status: 403 },
            );
          }

          const days = Number(new URL(request.url).searchParams.get("days"));
          const from = [7, 30, 90].includes(days)
            ? new Date(Date.now() - days * 86_400_000).toISOString()
            : null;
          const [authUsers, { data, error }] = await Promise.all([
            listAuthUsers(),
            db.rpc("platform_usage_report", { p_from: from }),
          ]);
          if (error) {
            // PGRST202 / 42883: the function isn't there, i.e. migration not run.
            if (error.code === "PGRST202" || error.code === "42883") {
              return Response.json(
                { error: "The usage tables aren't set up yet.", setupNeeded: true },
                { status: 503 },
              );
            }
            throw new Error(`platform_usage_report: ${error.message}`);
          }
          if (!data) throw new Error("platform_usage_report returned nothing");

          const users: ReportUser[] = authUsers.map((u) => {
            const hub = hubById.get(u.id);
            return {
              id: u.id,
              name:
                text(hub?.full_name) ??
                text(u.user_metadata?.full_name) ??
                text(u.user_metadata?.name),
              email: u.email ?? null,
              role: text(hub?.role),
              lastSignInAt: u.last_sign_in_at ?? null,
            };
          });
          return Response.json(buildUsageReport(users, data));
        } catch (err) {
          if (err instanceof UnauthorizedError) {
            return Response.json(
              { error: "Your session has expired -- sign in again." },
              { status: 401 },
            );
          }
          console.error("[mission-hub/usage-report]", err);
          return Response.json(
            { error: "Something went wrong loading the usage report." },
            { status: 500 },
          );
        }
      },
    },
  },
});
