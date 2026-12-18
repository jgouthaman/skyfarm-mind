import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { callCostUsd } from "./aiPricing.ts";
import type { UsageContext } from "./usageContext.ts";

// Writes behind Mission Hub's Usage Report (20261218000000_platform_usage_
// report.sql). Server-only. Best-effort: a failed or slow write -- including
// the tables not existing yet -- never fails or holds up the user's request.
// Awaited rather than fired and forgotten, because a serverless instance can
// be frozen as soon as the response is sent.

const WRITE_TIMEOUT_MS = 2000;
const ACTIVITY_EVERY_MS = 5 * 60_000;

type WriteResult = PromiseLike<{ error: { message: string } | null }>;
const db = supabaseAdmin as unknown as {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => WriteResult;
    upsert: (row: Record<string, unknown>, opts: { onConflict: string }) => WriteResult;
  };
};

async function bestEffort(label: string, write: () => WriteResult): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<{ error: { message: string } }>((resolve) => {
      timer = setTimeout(() => resolve({ error: { message: "timed out" } }), WRITE_TIMEOUT_MS);
    });
    const { error } = await Promise.race([write(), timeout]);
    if (error) console.error(`[usage] ${label}: ${error.message}`);
  } catch (err) {
    console.error(`[usage] ${label}:`, err);
  } finally {
    clearTimeout(timer);
  }
}

export interface AiCall {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
}

export async function saveAiUsage(ctx: UsageContext, call: AiCall): Promise<void> {
  await bestEffort("AI usage not recorded", () =>
    db.from("Platform_AiUsage").insert({
      user_id: ctx.userId,
      feature: ctx.feature,
      provider: call.provider,
      model: call.model,
      input_tokens: call.inputTokens,
      output_tokens: call.outputTokens,
      cost_usd: callCostUsd(call),
    }),
  );
}

// At most one write per user per ACTIVITY_EVERY_MS per server instance.
const lastWrite = new Map<string, number>();

export async function saveUserActivity(userId: string): Promise<void> {
  const now = Date.now();
  if (now - (lastWrite.get(userId) ?? 0) < ACTIVITY_EVERY_MS) return;
  lastWrite.set(userId, now);
  const at = new Date(now).toISOString();
  await bestEffort("activity not recorded", () =>
    db
      .from("Platform_UserActivity")
      .upsert(
        { user_id: userId, activity_date: at.slice(0, 10), last_seen_at: at },
        { onConflict: "user_id,activity_date" },
      ),
  );
}
