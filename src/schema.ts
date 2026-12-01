import type { ClassifierQuestion } from "@earendil-works/pi-ai";
import { Type, type Static } from "typebox";

const id = Type.String({ minLength: 1, maxLength: 64 });
const description = Type.String({ minLength: 1, maxLength: 1000 });
const closed = { additionalProperties: false };

export const parameters = Type.Object({
  items: Type.Array(Type.Object({
    id: Type.String({ ...id, description: "Unique item ID, echoed in the result." }),
    text: Type.Optional(Type.String({ minLength: 1, maxLength: 32000, description: "Text to judge, not the rubric." })),
    imagePaths: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), {
      minItems: 1, maxItems: 4, description: "PNG, JPEG or WebP paths relative to the session cwd, or absolute paths.",
    })),
  }, closed), { minItems: 1, maxItems: 16, description: "One or more items; each needs text and/or images." }),
  questions: Type.Array(Type.Object({
    id,
    type: Type.Enum(["choice", "bool", "score"]),
    instructions: Type.String({ ...description, description: "What to judge about each item." }),
    criteria: Type.Array(Type.Object({
      label: Type.Optional(Type.String({ ...id, description: 'Required for choice. Use "true" and "false" for bool. Omit for score.' })),
      description,
    }, closed), { minItems: 2, maxItems: 10, description: "Describe each outcome. List score levels from lowest to highest." }),
  }, closed), { minItems: 1, maxItems: 8, description: "The same rubric is applied separately to each item." }),
}, closed);

export type Input = Static<typeof parameters>;

const modelRef = Type.Object({ provider: Type.String(), id: Type.String() }, closed);
const probability = Type.Number({ minimum: 0, maximum: 1 });
const answer = Type.Union([
  Type.Object({ type: Type.Literal("choice"), choice: Type.String(), probabilities: Type.Record(Type.String(), probability), confidence: probability }, closed),
  Type.Object({ type: Type.Literal("bool"), probability }, closed),
  Type.Object({ type: Type.Literal("score"), score: Type.Number({ minimum: 0 }), confidence: probability }, closed),
]);

export const outputSchema = Type.Object({
  model: modelRef,
  items: Type.Array(Type.Union([
    Type.Object({ id, status: Type.Literal("ok"), answers: Type.Record(Type.String(), answer), responseId: Type.Optional(Type.String()) }, closed),
    Type.Object({ id, status: Type.Enum(["error", "aborted"]), error: Type.String() }, closed),
  ])),
}, closed);

export type Output = Static<typeof outputSchema>;

function unique(key: string, seen: Set<string>, what: string): void {
  if (!key.trim() || key.trim() !== key || seen.has(key) || Object.hasOwn(Object.prototype, key)) {
    throw new Error(`${what} must be unique, non-blank and not reserved: ${JSON.stringify(key)}`);
  }
  seen.add(key);
}

export function buildQuestions({ items, questions }: Input): Record<string, ClassifierQuestion> {
  const itemIds = new Set<string>();
  for (const item of items) {
    unique(item.id, itemIds, "Item ID");
    if (!item.text?.trim() && !item.imagePaths?.length) throw new Error(`Item "${item.id}" needs text or an image.`);
    if (item.imagePaths?.some(path => !path.trim())) throw new Error(`Item "${item.id}" contains a blank image path.`);
  }

  const questionIds = new Set<string>();
  return Object.fromEntries(questions.map(({ id, type, instructions, criteria }): [string, ClassifierQuestion] => {
    unique(id, questionIds, "Question ID");
    if (!instructions.trim() || criteria.some(c => !c.description.trim())) {
      throw new Error(`Question "${id}" needs non-blank instructions and descriptions.`);
    }

    if (type === "score") {
      if (criteria.some(c => c.label !== undefined)) throw new Error(`Score question "${id}" must omit labels.`);
      return [id, { type, instructions, criteria: criteria.map(c => c.description) }];
    }

    if (type === "bool") {
      const yes = criteria.find(c => c.label === "true");
      const no = criteria.find(c => c.label === "false");
      if (criteria.length !== 2 || !yes || !no) throw new Error(`Bool question "${id}" requires exactly "true" and "false" labels.`);
      return [id, { type, instructions, criteria: { true: yes.description, false: no.description } }];
    }

    const labels = new Set<string>();
    const choices = criteria.map(({ label, description }) => {
      if (label === undefined) throw new Error(`Choice question "${id}" requires a label for each criterion.`);
      unique(label, labels, `Label for question "${id}"`);
      return [label, description];
    });
    return [id, { type, instructions, criteria: Object.fromEntries(choices) }];
  }));
}
