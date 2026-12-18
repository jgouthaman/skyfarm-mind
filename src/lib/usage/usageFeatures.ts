// Which feature an AI call belongs to, for Mission Hub's Usage Report. The
// key is stored in Platform_AiUsage.feature; the label is only for display,
// so a label can change without touching saved rows. Pure -- used by the
// server (recording) and the browser (display).

const FEATURE_LABELS: Record<string, string> = {
  mission: "Bay 01 · Mission Agent",
  concept: "Bay 02 · Concept Agent",
  "vehicle-design": "Bay 03 · Vehicle Design Agent",
  "cad-design": "Bay 04 · CAD Agent",
  simulation: "Bay 05 · Flight Dynamics",
  "cfd-analysis": "Bay 06 · CFD Agent",
  structural: "Bay 07 · Structural Agent",
  optimization: "Bay 08 · Optimization Agent",
  validation: "Bay 09 · Validation Agent",
  materials: "Bay 10 · Materials Agent",
  manufacturing: "Bay 11 · Manufacturing Agent",
  certification: "Bay 12 · Certification Agent",
  documentation: "Bay 13 · Documentation Agent",
  bernoulli: "Bay 14 · Bernoulli Agent",
  raman: "Bay 16 · Ask Raman",
};

export function featureLabel(key: string): string {
  return FEATURE_LABELS[key] ?? key;
}

// /api/hangar/process-<agent>/<stage>, /api/hangar/bernoulli-*,
// /api/hangar/raman/*. Anything unrecognised is recorded under its own path
// rather than dropped, so a new AI route still shows up in the report.
export function featureFromPath(pathname: string): string {
  const agent = /^\/api\/hangar\/process-([a-z-]+)/.exec(pathname)?.[1];
  if (agent) return agent;
  if (pathname.startsWith("/api/hangar/bernoulli-")) return "bernoulli";
  if (pathname.startsWith("/api/hangar/raman/")) return "raman";
  if (pathname.startsWith("/api/hangar/vehicle-design")) return "vehicle-design";
  if (pathname === "/api/hangar/resolve-mission") return "mission";
  if (pathname.startsWith("/api/hangar/cfd-runs")) return "cfd-analysis";
  return pathname;
}
