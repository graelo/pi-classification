import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ClassifierModel, ClassifierResult, ClassifierApi, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { loadModel, loadPromptGuidelines } from "../src/config.ts";
import classificationExtension, { classifyTool } from "../src/index.ts";
import { buildQuestions, outputSchema, parameters, type Input } from "../src/schema.ts";

const selected = { provider: "local-test", id: "decisions" };
const model: ClassifierModel<ClassifierApi> = {
  provider: selected.provider, id: selected.id, name: selected.id, type: "classifier",
  api: "typesafe-system-one", baseUrl: "http://localhost:1234/v1", input: ["text", "image"],
  contextWindow: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const questions: Input["questions"] = [{
  id: "color", type: "choice", instructions: "Which color?",
  criteria: [{ label: "red", description: "Red" }, { label: "blue", description: "Blue" }],
}];
const textInput: Input = { items: [{ id: "A", text: "A ripe tomato." }], questions };
const imageInput: Input = { items: [{ id: "A", imagePaths: ["sample.png"] }], questions };
const usage: Usage = {
  input: 5, output: 2, reasoning: 1, cacheRead: 1, cacheWrite: 0, totalTokens: 8,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: true },
};
const success: ClassifierResult = {
  provider: model.provider, model: model.id, api: model.api, timestamp: 0,
  stopReason: "stop", responseId: "response-1", usage,
  answers: { color: { type: "choice", choice: "red", probabilities: { red: 0.9, blue: 0.1 }, confidence: 0.9 } },
};

type Registry = Pick<ExtensionToolContext["modelRegistry"], "findOfType" | "classify">;

function profile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "pi-classification-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "profile");
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const config = join(dir, "profile", "extensions", "pi-classification", "config.json");
  mkdirSync(dirname(config), { recursive: true });
  return { dir, config, configure: () => writeFileSync(config, JSON.stringify({ model: selected })) };
}

function run(params: Input, mock: Partial<Registry> = {}, options: {
  signal?: AbortSignal;
  executeTool?: ExtensionToolContext["executeTool"];
} = {}) {
  const ctx = {
    cwd: process.cwd(),
    modelRegistry: {
      findOfType: (...args: unknown[]) => {
        assert.deepEqual(args, ["classifier", selected.provider, selected.id]);
        return model;
      },
      classify: async () => success,
      ...mock,
    },
    executeTool: options.executeTool ?? (() => { assert.fail("Unexpected nested call"); }),
  } as ExtensionToolContext;
  return classifyTool.execute("test-call", params, options.signal, undefined, ctx);
}

test("reads only the user profile and reports missing, malformed, or invalid configuration", t => {
  const { dir, config, configure } = profile(t);
  mkdirSync(join(dir, ".git"));
  const projectConfig = join(dir, ".pi", "extensions", "pi-classification", "config.json");
  mkdirSync(dirname(projectConfig), { recursive: true });
  writeFileSync(projectConfig, JSON.stringify({ model: { provider: "other", id: "hosted" } }));
  assert.throws(() => loadModel(dir), /Set model.provider and model.id/);
  writeFileSync(config, '{"model":');
  assert.throws(() => loadModel(dir), /config\.json/);
  writeFileSync(config, JSON.stringify({ model: { provider: " ", id: 2 } }));
  assert.throws(() => loadModel(dir), /non-blank strings/);
  configure();
  assert.deepEqual(loadModel(dir), selected);
});

test("registers the stronger default guidance and supports replacing or disabling it on reload", t => {
  const { config, configure } = profile(t);
  configure();
  const register = () => {
    let guidelines: string[] | undefined;
    const pi: Pick<ExtensionAPI, "registerTool"> = {
      registerTool: tool => { guidelines = tool.promptGuidelines; },
    };
    classificationExtension(pi as ExtensionAPI);
    return guidelines;
  };

  assert.match(register()?.[0] ?? "", /call classify before answering/);
  const custom = ["Use classify only when the user explicitly requests the tool."];
  writeFileSync(config, JSON.stringify({ model: selected, promptGuidelines: custom }));
  assert.deepEqual(register(), custom);
  writeFileSync(config, JSON.stringify({ model: selected, promptGuidelines: [] }));
  assert.deepEqual(register(), []);
});

test("invalid prompt guidance falls back to the defaults without changing model selection", t => {
  const { config, configure } = profile(t);
  configure();
  const defaults = loadPromptGuidelines().guidelines;
  for (const promptGuidelines of [null, "not an array", [42], [" "]]) {
    writeFileSync(config, JSON.stringify({ model: selected, promptGuidelines }));
    const result = loadPromptGuidelines();
    assert.deepEqual(result.guidelines, defaults);
    assert.match(result.warning ?? "", /promptGuidelines.*array of non-blank strings/);
    assert.deepEqual(loadModel(process.cwd()), selected);
  }
});

test("maps choice, bool and score to the Pi registry contract", () => {
  const input: Input = { ...textInput, questions: [...questions, {
    id: "warm", type: "bool", instructions: "Is the color warm?",
    criteria: [{ label: "false", description: "Cool" }, { label: "true", description: "Warm" }],
  }, {
    id: "lightness", type: "score", instructions: "How light is the color?",
    criteria: [{ description: "Dark" }, { description: "Light" }],
  }] };
  assert.equal(Value.Check(parameters, input), true);
  assert.equal(Value.Check(parameters, { ...input, model: selected }), false);
  assert.deepEqual(buildQuestions(input), {
    color: { type: "choice", instructions: "Which color?", criteria: { red: "Red", blue: "Blue" } },
    warm: { type: "bool", instructions: "Is the color warm?", criteria: { true: "Warm", false: "Cool" } },
    lightness: { type: "score", instructions: "How light is the color?", criteria: ["Dark", "Light"] },
  });
});

test("rejects unusable items and rubrics before model lookup", async () => {
  assert.throws(() => buildQuestions({ ...textInput, items: [{ id: "A", text: " " }] }), /needs text or an image/);
  assert.throws(() => buildQuestions({ ...textInput, items: [...textInput.items, ...textInput.items] }), /Item ID must be unique/);
  assert.throws(() => buildQuestions({ ...textInput, questions: [...questions, ...questions] }), /Question ID must be unique/);
  assert.throws(() => buildQuestions({ ...textInput, questions: [{ ...questions[0], type: "bool" }] }), /requires exactly/);
  assert.throws(() => buildQuestions({ ...textInput, questions: [{ ...questions[0], type: "score" }] }), /must omit labels/);
  const criteria = [questions[0].criteria[0], questions[0].criteria[0]];
  await assert.rejects(run({ ...textInput, questions: [{ ...questions[0], criteria }] }, {
    findOfType: () => assert.fail("Invalid rubric must not use a model"),
  }), /Label for question "color" must be unique/);
});

test("a missing registered model fails with no fallback", async t => {
  profile(t).configure();
  let lookups = 0;
  await assert.rejects(run(textInput, {
    findOfType: (...args) => { lookups++; assert.deepEqual(args, ["classifier", selected.provider, selected.id]); return undefined; },
    classify: async () => assert.fail("Must not classify without the configured model"),
  }), /local-test\/decisions is not registered/);
  assert.equal(lookups, 1);
});

test("batches with bounded concurrency, keeps order and partial failures, sums usage", { timeout: 3000 }, async t => {
  profile(t).configure();
  const items = Array.from({ length: 6 }, (_, index) => ({ id: String(index), text: String(index) }));
  let active = 0;
  let peak = 0;
  const completed: unknown[] = [];
  // Hold the first request while the following workers finish, to force out-of-order results.
  const first = Promise.withResolvers<void>();
  const result = await run({ items, questions }, { classify: async (resolved, context) => {
    assert.equal(resolved, model);
    assert.deepEqual(context.questions, buildQuestions(textInput));
    peak = Math.max(peak, ++active);
    const index = context.state.text;
    if (index === "0") await first.promise;
    else await Promise.resolve();
    completed.push(index);
    active--;
    if (index === "5") first.resolve();
    if (index === "2") return { ...success, stopReason: "error", answers: {}, errorMessage: "Backend unavailable" };
    return success;
  } });
  assert.notEqual(completed[0], "0");
  assert.equal(peak, 4);
  assert.equal(result.isError, false);
  assert.deepEqual(result.structuredContent, {
    model: selected,
    items: items.map(({ id }) => id === "2" ? { id, status: "error", error: "Backend unavailable" }
      : { id, status: "ok", answers: success.answers, responseId: success.responseId }),
  });
  assert.equal(Value.Check(outputSchema, result.structuredContent), true);
  assert.deepEqual(result.usage, { ...usage, input: 30, output: 12, reasoning: 6, cacheRead: 6, totalTokens: 48 });
});

test("cancellation reaches active calls and prevents queued calls", { timeout: 3000 }, async t => {
  profile(t).configure();
  const items = Array.from({ length: 6 }, (_, index) => ({ id: String(index), text: String(index) }));
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const pending = run({ items, questions }, { classify: async (_model, _context, options) => {
    assert.equal(options?.signal, controller.signal);
    await new Promise<void>(resolve => {
      controller.signal.addEventListener("abort", () => resolve(), { once: true });
      if (++calls === 4) started.resolve();
    });
    return { ...success, stopReason: "aborted", answers: {}, usage: undefined };
  } }, { signal: controller.signal });
  await started.promise;
  controller.abort();
  const result = await pending;
  assert.equal(calls, 4);
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, {
    model: selected, items: items.map(({ id }) => ({ id, status: "aborted", error: "Classification cancelled." })),
  });
});

test("uses nested read for images and forwards only the image block", async t => {
  profile(t).configure();
  const image = { type: "image" as const, mimeType: "image/png", data: "dGVzdA==" };
  const controller = new AbortController();
  const reads: unknown[] = [];
  const result = await run(imageInput, { classify: async (_model, context) => {
    assert.deepEqual(context.state, {});
    assert.deepEqual(context.images, [image]);
    return success;
  } }, { signal: controller.signal, executeTool: async (name, args, options) => {
    reads.push([name, args, options?.signal]);
    return {
      isError: false, toolCall: { type: "toolCall", id: "test-call/1", name, arguments: {} },
      result: { details: undefined, content: [{ type: "text", text: "Image" }, image] },
    };
  } });
  assert.deepEqual(reads, [["read", { path: "sample.png" }, controller.signal]]);
  assert.equal(result.isError, false);
  assert.deepEqual(classifyTool.reachesTools?.(textInput), []);
  assert.deepEqual(classifyTool.reachesTools?.(imageInput), ["read"]);
});

test("blocked or non-image reads and text-only models do not send image requests", async t => {
  profile(t).configure();
  const classify = async () => assert.fail("Must not send an image request");
  const unsupported = await run(imageInput, {
    findOfType: (() => ({ ...model, input: ["text"] })) as Registry["findOfType"], classify,
  });
  assert.equal(unsupported.isError, true);
  assert.match(JSON.stringify(unsupported.structuredContent), /does not accept images/);

  for (const [isError, message] of [[true, "Permission denied"], [false, "not an image"]] as const) {
    const result = await run(imageInput, { classify }, { executeTool: async name => ({
      isError, toolCall: { type: "toolCall", id: "test-call/1", name, arguments: {} },
      result: { details: undefined, content: [{ type: "text", text: message }] },
    }) });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.structuredContent), isError ? /Permission denied/ : /did not return a PNG/);
  }
});
