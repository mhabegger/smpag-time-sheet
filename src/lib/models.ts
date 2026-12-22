/** Model tiers — shared between client (selector) and server (llm backend). */

export type ModelTier = "fast" | "balanced" | "best";

export const DEFAULT_TIER: ModelTier = "best";

export const TIERS: { id: ModelTier; label: string; hint: string }[] = [
  {
    id: "fast",
    label: "Fast",
    hint: "Haiku 5.5 for routine days.",
  },
  {
    id: "balanced",
    label: "Balanced",
    hint: "Sonnet 5.6 for everyday analysis.",
  },
  {
    id: "best",
    label: "Best",
    hint: "Opus 5.6 (default) for complex days.",
  },
];
