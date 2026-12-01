import { loadConfig } from "@graelo/pi-ext-config";

export type ModelRef = { provider: string; id: string };

const DEFAULT_PROMPT_GUIDELINES = [
  "When the user asks you to classify items against explicit criteria, call classify before answering, even if the labels seem obvious.",
  "Batch items with the same rubric and report uncertainty or errors rather than guessing.",
];

function readConfig(cwd?: string) {
  return loadConfig<{ model?: unknown; promptGuidelines?: unknown }>(
    "pi-classification", {}, { cwd, includeProject: false },
  );
}

export function loadPromptGuidelines(): { guidelines: string[]; warning?: string } {
  const { config, candidates, diagnostics } = readConfig();
  const custom = config.promptGuidelines;
  const defaults = [...DEFAULT_PROMPT_GUIDELINES];

  if (diagnostics.length) return { guidelines: defaults, warning: diagnostics.join("\n") };
  if (custom === undefined) return { guidelines: defaults };
  if (Array.isArray(custom) && custom.every(value => typeof value === "string" && value.trim().length > 0)) {
    return { guidelines: custom };
  }
  return {
    guidelines: defaults,
    warning: `promptGuidelines in ${candidates[0]} must be an array of non-blank strings. Using the default guidance.`,
  };
}

export function loadModel(cwd: string): ModelRef {
  const { config, candidates, diagnostics } = readConfig(cwd);
  if (diagnostics.length) throw new Error(diagnostics.join("\n"));
  const model = config.model;
  if (
    !model || typeof model !== "object" || !("provider" in model) || !("id" in model) ||
    !validField(model.provider) || !validField(model.id)
  ) {
    throw new Error(`Set model.provider and model.id to non-blank strings in ${candidates[0]}.`);
  }
  return { provider: model.provider, id: model.id };
}

function validField(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
