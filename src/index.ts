import type { ImageContent, Usage } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { loadModel, loadPromptGuidelines } from "./config.ts";
import { buildQuestions, outputSchema, parameters, type Input, type Output } from "./schema.ts";

const MAX_IN_FLIGHT = 4;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const TOKEN_SPLITS = ["cacheWrite1h", "reasoning", "imageOutput"] as const;

type ItemResult = Output["items"][number];

// Keep Pi's optional usage breakdowns, and sum billed totals rather than re-estimating them.
function combineUsage(a: Usage, b: Usage): Usage {
  const usage: Usage = {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    totalTokens: a.totalTokens + b.totalTokens,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
      totalFromProvider: a.cost.totalFromProvider === true && b.cost.totalFromProvider === true,
    },
  };
  for (const key of TOKEN_SPLITS) {
    if (a[key] !== undefined || b[key] !== undefined) usage[key] = (a[key] ?? 0) + (b[key] ?? 0);
  }
  return usage;
}

async function readImage(ctx: ExtensionToolContext, path: string, signal?: AbortSignal): Promise<ImageContent> {
  signal?.throwIfAborted();
  const { isError, result } = await ctx.executeTool("read", { path }, { signal });
  if (isError) {
    const reason = result.content.find(block => block.type === "text")?.text;
    throw new Error(`Could not read image ${JSON.stringify(path)}${reason ? `: ${reason.slice(0, 1000)}` : "."}`);
  }
  const image = result.content.find(block => block.type === "image");
  if (!image || !IMAGE_TYPES.has(image.mimeType)) {
    throw new Error(`The read tool did not return a PNG, JPEG or WebP image for ${JSON.stringify(path)}.`);
  }
  return image;
}

export const classifyTool = defineTool({
  name: "classify",
  label: "Classify",
  description: "Apply the same explicit rubric to one or more items using the configured decision model. Returns labels, probabilities or scores. Use for routine categorization, yes/no judgments, or ordered ratings, not as authorization.",
  promptSnippet: "Classify items using explicit criteria and a configured decision model",
  exposure: "direct",
  annotations: { readOnlyHint: true },
  parameters,
  outputSchema,
  reachesTools: ({ items }) => Array.isArray(items) && items.some(
    item => Array.isArray(item?.imagePaths) && item.imagePaths.length > 0,
  ) ? ["read"] : [],

  async execute(_toolCallId, params: Input, signal, _onUpdate, ctx) {
    const questions = buildQuestions(params);
    const selected = loadModel(ctx.cwd);
    const model = ctx.modelRegistry.findOfType("classifier", selected.provider, selected.id);
    if (!model) {
      throw new Error(`Configured classifier ${selected.provider}/${selected.id} is not registered. Check model discovery or update pi-classification/config.json.`);
    }

    const items: ItemResult[] = new Array(params.items.length);
    const usages: (Usage | undefined)[] = new Array(params.items.length);
    let next = 0;

    function aborted(id: string): ItemResult {
      return { id, status: "aborted", error: "Classification cancelled." };
    }

    const worker = async () => {
      while (!signal?.aborted && next < params.items.length) {
        const index = next++;
        const { id, text, imagePaths } = params.items[index];
        try {
          const images: ImageContent[] = [];
          if (imagePaths?.length && !model.input.includes("image")) {
            throw new Error(`Classifier ${selected.provider}/${selected.id} does not accept images.`);
          }
          for (const path of imagePaths ?? []) images.push(await readImage(ctx, path, signal));
          signal?.throwIfAborted();

          const result = await ctx.modelRegistry.classify(model, {
            state: text === undefined ? {} : { text },
            questions,
            ...(images.length ? { images } : {}),
          }, { signal });
          usages[index] = result.usage;
          items[index] = result.stopReason === "stop"
            ? { id, status: "ok", answers: result.answers, ...(result.responseId ? { responseId: result.responseId } : {}) }
            : { id, status: result.stopReason, error: result.errorMessage || (result.stopReason === "aborted" ? "Classification cancelled." : "Classifier request failed.") };
        } catch (error) {
          items[index] = signal?.aborted ? aborted(id) : {
            id, status: "error", error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, items.length) }, worker));
    // Pending items were never sent if the turn was cancelled. Preserve completed results.
    for (; next < items.length; next++) items[next] = aborted(params.items[next].id);

    const usage = usages.reduce<Usage | undefined>((total, current) => {
      if (!current) return total;
      return total ? combineUsage(total, current) : current;
    }, undefined);
    const structuredContent: Output = { model: selected, items };
    return {
      content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
      details: undefined,
      structuredContent,
      usage,
      isError: items.every(item => item.status !== "ok"),
    };
  },
});

export default function classificationExtension(pi: ExtensionAPI) {
  const { guidelines, warning } = loadPromptGuidelines();
  pi.registerTool({ ...classifyTool, promptGuidelines: guidelines });
  if (warning) {
    pi.on("session_start", (_event, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(warning, "warning");
      else console.warn(`[pi-classification] ${warning}`);
    });
  }
}
