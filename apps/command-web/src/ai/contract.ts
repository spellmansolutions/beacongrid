import type { AiObservationOutput } from "@beacongrid/mesh-core";
import taxonomy from "@beacongrid/event-schema/taxonomy.json" with { type: "json" };

/**
 * The on-device output contract shared by every platform. The JSON Schema constrains the
 * model where the runtime supports it; normalizeOutput enforces the same rules again on
 * whatever comes back, because a model's output is data, never trusted.
 */

export const AI_CATEGORIES: string[] = taxonomy.categories.filter(
  (c) => !taxonomy.humanOnlyCategories.includes(c),
);
export const AI_TAGS: string[] = taxonomy.tags;
export const ACCESS_STATES =
  taxonomy.accessStates as AiObservationOutput["accessState"][];
export const LIMITS = taxonomy.limits;

export const observationJsonSchema = {
  type: "object",
  properties: {
    category: { type: "string", enum: AI_CATEGORIES },
    tags: {
      type: "array",
      items: { type: "string", enum: AI_TAGS },
      maxItems: LIMITS.maxTags,
    },
    accessState: { type: "string", enum: ACCESS_STATES },
    summary: { type: "string", maxLength: LIMITS.maxSummaryChars },
    mentionsPerson: { type: "boolean" },
    needsHumanReview: { type: "boolean" },
  },
  required: [
    "category",
    "tags",
    "accessState",
    "summary",
    "mentionsPerson",
    "needsHumanReview",
  ],
  additionalProperties: false,
} as const;

/** Patterns a summary must never contain: coordinates, phone numbers, counts of people. */
const FORBIDDEN = [
  /-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/, // lat,lon
  /\+?\d[\d\s().-]{7,}\d/, // phone-like
  /\b\d+\s+(people|persons|victims|casualties|bodies|injured|dead)\b/i,
];

export class ContractViolation extends Error {}

/**
 * Parse and clamp model output to the contract. Returns the cleaned output and a list of
 * repairs made, so the UI can show when the model drifted. Throws only if nothing usable
 * remains (not JSON, or no valid category).
 */
export function normalizeOutput(raw: string): {
  output: AiObservationOutput;
  repairs: string[];
} {
  const repairs: string[] = [];
  let obj: Record<string, unknown>;
  try {
    const text = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```$/, "");
    obj = JSON.parse(text);
  } catch {
    throw new ContractViolation("model output is not JSON");
  }
  if (!obj || typeof obj !== "object")
    throw new ContractViolation("model output is not an object");

  let category = typeof obj.category === "string" ? obj.category : "";
  if (taxonomy.humanOnlyCategories.includes(category)) {
    repairs.push(`category "${category}" is human-only`);
    category = "unknown";
  }
  if (!AI_CATEGORIES.includes(category))
    throw new ContractViolation(`invalid category "${category}"`);

  const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
  let tags = [
    ...new Set(
      rawTags.filter(
        (t): t is string => typeof t === "string" && AI_TAGS.includes(t),
      ),
    ),
  ];
  if (tags.length !== rawTags.length)
    repairs.push("dropped unknown or duplicate tags");
  if (tags.length > LIMITS.maxTags) {
    tags = tags.slice(0, LIMITS.maxTags);
    repairs.push("trimmed tags");
  }

  let accessState = obj.accessState as AiObservationOutput["accessState"];
  if (!ACCESS_STATES.includes(accessState)) {
    repairs.push("invalid accessState");
    accessState = "unknown";
  }

  let summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  let needsHumanReview = obj.needsHumanReview === true;
  if (FORBIDDEN.some((re) => re.test(summary))) {
    repairs.push(
      "summary contained coordinates, a phone number or a casualty count",
    );
    summary = "";
    needsHumanReview = true;
  }
  if (summary.length > LIMITS.maxSummaryChars) {
    summary = summary.slice(0, LIMITS.maxSummaryChars - 1).trimEnd() + "…";
    repairs.push("trimmed summary");
  }

  const mentionsPerson = obj.mentionsPerson === true;
  if (repairs.length) needsHumanReview = true;
  return {
    output: {
      category,
      tags,
      accessState,
      summary,
      mentionsPerson,
      needsHumanReview,
    },
    repairs,
  };
}
