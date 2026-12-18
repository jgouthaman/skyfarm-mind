// List prices used to cost each AI call when it is recorded. Checked
// 2026-12-18 against platform.claude.com/docs/en/about-claude/pricing and
// console.groq.com/docs/model/openai/gpt-oss-120b. Update here when a price
// or model changes: rows already saved keep the cost they were recorded with.

const USD_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
};

const USD_PER_WEB_SEARCH = 0.01; // Claude's web search tool, billed on top of tokens

// null = model with no price listed above, so the report can say the total is
// incomplete instead of counting the call as free.
export function callCostUsd(call: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
}): number | null {
  const price = USD_PER_MTOK[call.model];
  if (!price) return null;
  return (
    (call.inputTokens * price.input + call.outputTokens * price.output) / 1_000_000 +
    call.webSearches * USD_PER_WEB_SEARCH
  );
}
