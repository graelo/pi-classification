# pi-classification

A Pi 1.7 extension that adds one `classify` tool for routine categorization,
yes/no judgments, and ratings. It uses a decision model already registered in
Pi. No skill, codemode, or llama.cpp installation is required.

## Setup

Install from npm and run `/reload` in Pi:

```sh
pi install npm:@graelo/pi-classification
```

For a local checkout, run `npm ci` and then `pi install "$PWD"`. For a
one-off run from that checkout, use `pi -e "$PWD/src/index.ts"` instead.

Set the exact provider and model ID in
`extensions/pi-classification/config.json` under your Pi agent directory (e.g.
`~/.config/pi/agent` or `~/.pi/agent`). Example for a local oMLX model
registered by `pi-model-discovery`:

```json
{
  "model": {
    "provider": "omlx",
    "id": "clef-flash-oQ4e"
  }
}
```

Use the provider name from your own discovery config; `omlx` is just an example
label. A llama.cpp decision model works the same way: set `provider` to
`llama.cpp` and use its registered model ID. Classifiers do not appear in
`/model`.

The model setting is read on each call. There is no default model or fallback,
and project config cannot override the selection. Items and images go to the
configured provider, so select a local model for data that must stay on your
machine. As with other Pi tools, the tool call and result become part of the
chat session.

### Customize when Pi uses the tool

By default, the tool tells the chat model to call `classify` before answering
explicit classification requests, even when the labels seem obvious. To change
that guidance, add a top-level `promptGuidelines` array to the same config
file:

```json
{
  "model": { "provider": "omlx", "id": "clef-flash-oQ4e" },
  "promptGuidelines": [
    "Use classify for batches with at least four items and a shared rubric.",
    "Report uncertainty or tool errors rather than guessing."
  ]
}
```

Omit `promptGuidelines` for the defaults, or set it to `[]` to omit the
guidance without disabling the tool. A custom array replaces the defaults
rather than appending to them. Run `/reload` after changing the guidance.

## Use

Ask naturally: “Classify these support messages as urgent or routine. Use
urgent for a current outage or blocker.” Pi can call the tool directly. If
codemode is enabled, scripts can also use it:

```js
return await tools.classify({
  items: [
    { id: "A", text: "Nobody can log in since the deploy." },
    { id: "B", text: "Could you add a dark theme?" },
  ],
  questions: [{
    id: "urgency",
    type: "choice",
    instructions: "How urgently does this support request need attention?",
    criteria: [
      { label: "urgent", description: "Current outage or blocker" },
      { label: "routine", description: "Feedback or a non-blocking request" },
    ],
  }],
});
```

- **Choice:** Give each criterion a unique label. Returns the chosen label, its
  confidence, and the per-label probabilities.
- **Bool:** Use exactly the labels `true` and `false`. Returns the probability
  of true.
- **Score:** Omit labels and list levels from lowest to highest. Returns the
  (possibly fractional) expected zero-based level and confidence.

The same questions are sent once per item. Results include the selected model
and an ordered `items` array with the original IDs. Successful items have
`status: "ok"` and `answers` keyed by question ID. Failures have `status:
"error"` or `"aborted"` and an `error` message; check each item's status even
if the overall call succeeds. Reported classifier usage counts toward the Pi
session.

A batch can contain up to 16 items and 8 questions, with up to 4 items
processed at once. Each item needs text and/or up to 4 `imagePaths` (PNG, JPEG
or WebP). Images require a classifier that supports them and an available
`read` tool; Pi's normal tool hooks and permission checks still apply. The
selected provider may impose tighter limits.

Treat classifications as probabilistic judgments, not as facts or permission to
act.

## Development

```sh
npm ci
npm run check
npm test
```
