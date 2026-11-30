import type {
  AiObservationOutput,
  InferenceRoute,
  ObservationView,
} from "@beacongrid/mesh-core";
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource,
  type GenerativeModel,
} from "firebase/ai";
import { firebaseApp, firebaseConfigured, type Policy } from "../firebase.ts";
import { normalizeOutput, observationJsonSchema } from "./contract.ts";
import {
  CATCHUP_PROMPT_VERSION,
  SHORTEN_PROMPT_VERSION,
  catchUpJsonSchema,
  catchUpPrompt,
  threadPrompt,
  THREAD_PROMPT_VERSION,
  shortenJsonSchema,
  shortenPrompt,
  validateCatchUp,
  validateShortened,
  type CatchUpItem,
} from "./chatAi.ts";
import {
  preSendJsonSchema,
  preSendPrompt,
  rulesOnlyPreSend,
  validatePreSend,
  type NearbyReport,
  type PreSendResult,
} from "./fieldChecks.ts";
import {
  BRIEFING_PROMPT_VERSION,
  HANDOVER_PROMPT_VERSION,
  briefingInput,
  briefingJsonSchema,
  briefingPrompt,
  validateBriefing,
  type BriefingDraft,
} from "./briefing.ts";
import {
  CORRELATION_PROMPT_VERSION,
  correlationInput,
  correlationPrompt,
  leadsJsonSchema,
  validateLeads,
  type LeadDraft,
} from "./correlate.ts";
import {
  chooseMode,
  NoRouteError,
  type ModelState,
  type Purpose,
} from "./policy.ts";
import { promptFor } from "./prompts.ts";

export { NoRouteError, type ModelState, type Purpose } from "./policy.ts";

/**
 * The inference router for Command web. Every AI call goes through Firebase AI Logic; this
 * module decides the inference mode from connectivity, model availability, the record's
 * privacy class and the Remote Config policy, and records which route actually answered.
 *
 * Tiers: this device (Gemini Nano in Chrome) → cloud (Gemini via AI Logic). The third tier,
 * a capable mesh peer, is the mesh itself: a device with no model simply leaves the photo
 * untagged and the first capable node that receives it does the work.
 */

export interface AiResult {
  output: AiObservationOutput;
  route: InferenceRoute;
  model: string;
  promptVersion: string;
  latencyMs: number;
  repairs: string[];
}

interface LanguageModelGlobal {
  availability(opts?: unknown): Promise<string>;
}
const LM = (): LanguageModelGlobal | undefined =>
  (globalThis as { LanguageModel?: LanguageModelGlobal }).LanguageModel;

const IMAGE_INPUTS = {
  expectedInputs: [
    { type: "image" as const },
    { type: "text" as const, languages: ["en"] },
  ],
};

/** What Chrome says about the on-device model for text + image input. */
export async function onDeviceModelState(): Promise<ModelState> {
  const lm = LM();
  if (!lm) return "unsupported";
  try {
    const s = await lm.availability(IMAGE_INPUTS);
    return s === "available" || s === "downloadable" || s === "downloading"
      ? s
      : "unavailable";
  } catch {
    return "unavailable";
  }
}

const models = new Map<string, GenerativeModel>();

function model(mode: InferenceMode, cloudModel: string): GenerativeModel {
  const key = `${mode}|${cloudModel}`;
  let m = models.get(key);
  if (!m) {
    const ai = getAI(firebaseApp(), {
      backend: new GoogleAIBackend(),
      useLimitedUseAppCheckTokens: true,
    });
    m = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: cloudModel,
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: observationJsonSchema as unknown as Record<
            string,
            unknown
          >,
          temperature: 0.2,
        },
      },
      onDeviceParams: {
        createOptions: { ...IMAGE_INPUTS, temperature: 0.2, topK: 3 } as never,
        promptOptions: { responseConstraint: observationJsonSchema },
      },
    });
    models.set(key, m);
  }
  return m;
}

/** Starts the on-device model download. Must run inside a user gesture (a click). */
export async function prepareOnDeviceModel(
  policy: Policy,
  onProgress: (p: number) => void,
): Promise<void> {
  await model(
    InferenceMode.ONLY_ON_DEVICE,
    policy.cloud_model,
  ).initializeDeviceModel(onProgress);
}

export interface TagRequest {
  /** Absent for a typed note: the note alone is structured. */
  image?: Uint8Array;
  mime?: string;
  humanStatement: string;
  privacyClass: "general" | "person_related";
  purpose: Purpose;
}

export interface RouteContext {
  policy: Policy;
  /** Simulated uplink from RadioSim combined with navigator.onLine. */
  uplink: boolean;
  modelState: ModelState;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function tagPhoto(
  req: TagRequest,
  ctx: RouteContext,
): Promise<AiResult> {
  const mode: InferenceMode = chooseMode(req, {
    ...ctx,
    configured: firebaseConfigured,
  });
  const template = !req.image
    ? promptFor("note-capture-1", "note-capture")
    : req.purpose === "second_opinion"
      ? promptFor(ctx.policy.prompt_version_second_opinion, "second-opinion")
      : promptFor(ctx.policy.prompt_version_capture, "capture");

  const request = req.image
    ? [
        template.build(req.humanStatement),
        {
          type: "inlineData" as const,
          inlineData: {
            data: toBase64(req.image),
            mimeType: req.mime ?? "image/jpeg",
          },
        },
      ]
    : [template.build(req.humanStatement)];
  const started = performance.now();
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await model(mode, ctx.policy.cloud_model).generateContent(
        request,
      );
      break;
    } catch (err) {
      // Cloud capacity errors ("high demand", 429/500/503) are transient: back off and retry.
      const msg = String((err as Error)?.message ?? err);
      if (
        attempt >= 2 ||
        !/\[(429|500|503)\b|high demand|unavailable/i.test(msg)
      )
        throw err;
      await new Promise((r) => setTimeout(r, 2000 * 3 ** attempt));
    }
  }
  const latencyMs = Math.round(performance.now() - started);

  const source = result.response.inferenceSource;
  const route: InferenceRoute =
    source === InferenceSource.ON_DEVICE ? "ON_DEVICE" : "IN_CLOUD";
  const { output, repairs } = normalizeOutput(result.response.text());
  return {
    output,
    route,
    model:
      route === "ON_DEVICE"
        ? `${ctx.policy.ondevice_model_tier} (Chrome)`
        : ctx.policy.cloud_model,
    promptVersion: template.version,
    latencyMs,
    repairs,
  };
}

export interface CorrelationResult {
  leads: LeadDraft[];
  dropped: number;
  model: string;
  promptVersion: string;
  latencyMs: number;
}

let correlationModel: { name: string; model: GenerativeModel } | null = null;

/** Cross-report correlation. Cloud only: it needs every report at once, which only the cloud model can hold. */
export async function correlate(
  observations: ObservationView[],
  centre: { lat: number; lon: number },
  ctx: Pick<RouteContext, "policy" | "uplink">,
): Promise<CorrelationResult> {
  if (!ctx.policy.ai_enabled)
    throw new NoRouteError("AI is switched off by policy");
  if (!firebaseConfigured) throw new NoRouteError("Firebase is not configured");
  if (!ctx.uplink)
    throw new NoRouteError(
      "correlation needs the uplink: it runs in the cloud",
    );
  const input = correlationInput(observations, centre);
  if (input.length < 2)
    throw new NoRouteError(
      "need at least two general (non person-related) reports",
    );

  const name = ctx.policy.correlation_model;
  if (correlationModel?.name !== name) {
    const ai = getAI(firebaseApp(), {
      backend: new GoogleAIBackend(),
      useLimitedUseAppCheckTokens: true,
    });
    correlationModel = {
      name,
      model: getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: name,
          generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: leadsJsonSchema as unknown as Record<
              string,
              unknown
            >,
            temperature: 0.2,
          },
        },
      }),
    };
  }
  const started = performance.now();
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await correlationModel.model.generateContent(
        correlationPrompt(input),
      );
      break;
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if (
        attempt >= 2 ||
        !/\[(429|500|503)\b|high demand|unavailable/i.test(msg)
      )
        throw err;
      await new Promise((r) => setTimeout(r, 2000 * 3 ** attempt));
    }
  }
  const { leads, dropped } = validateLeads(
    result.response.text(),
    new Set(input.map((i) => i.id)),
  );
  return {
    leads,
    dropped,
    model: name,
    promptVersion: CORRELATION_PROMPT_VERSION,
    latencyMs: Math.round(performance.now() - started),
  };
}

export interface BriefingResult {
  briefing: BriefingDraft;
  route: InferenceRoute;
  model: string;
  promptVersion: string;
  latencyMs: number;
  reportCount: number;
  dropped: number;
  /** Set for a shift handover: the briefing covers changes since this time. */
  since?: string;
}

const briefingModels = new Map<string, GenerativeModel>();

/**
 * Offline incident briefing. On-device first: this is the job a team lead needs when the
 * network is down. With the uplink and no local model it goes to the cloud; with neither,
 * there is no route.
 */
export async function brief(
  observations: ObservationView[],
  centre: { lat: number; lon: number },
  ctx: RouteContext,
  since?: string,
  overdue: { minutesSilent: number; lastPositionMetres?: string }[] = [],
  sos: { minutesAgo: number; positionMetres?: string; reasons: string[] }[] = [],
  outcomes: {
    task: string;
    outcome: string;
    note: string;
    minutesAgo: number;
    reportId: string | null;
  }[] = [],
): Promise<BriefingResult> {
  if (!ctx.policy.ai_enabled)
    throw new NoRouteError("AI is switched off by policy");
  const input = briefingInput(
    observations,
    centre,
    since,
    overdue,
    sos,
    outcomes,
  );
  if (!input.reports.length)
    throw new NoRouteError(
      since
        ? "nothing new or updated since then"
        : "no general reports to brief on yet",
    );
  const local = ctx.modelState === "available";
  if (!local && !(ctx.uplink && firebaseConfigured))
    throw new NoRouteError("no uplink and no on-device model on this station");
  if (!firebaseConfigured) throw new NoRouteError("Firebase is not configured");
  const mode = local
    ? ctx.uplink
      ? InferenceMode.PREFER_ON_DEVICE
      : InferenceMode.ONLY_ON_DEVICE
    : InferenceMode.ONLY_IN_CLOUD;

  const key = `${mode}|${ctx.policy.cloud_model}`;
  let m = briefingModels.get(key);
  if (!m) {
    const ai = getAI(firebaseApp(), {
      backend: new GoogleAIBackend(),
      useLimitedUseAppCheckTokens: true,
    });
    m = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: ctx.policy.cloud_model,
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: briefingJsonSchema as unknown as Record<
            string,
            unknown
          >,
          temperature: 0.2,
        },
      },
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: "text", languages: ["en"] }],
          temperature: 0.2,
          topK: 3,
        } as never,
        promptOptions: { responseConstraint: briefingJsonSchema },
      },
    });
    briefingModels.set(key, m);
  }
  const started = performance.now();
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await m.generateContent(briefingPrompt(input));
      break;
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if (
        attempt >= 2 ||
        !/\[(429|500|503)\b|high demand|unavailable/i.test(msg)
      )
        throw err;
      await new Promise((r) => setTimeout(r, 2000 * 3 ** attempt));
    }
  }
  const route: InferenceRoute =
    result.response.inferenceSource === InferenceSource.ON_DEVICE
      ? "ON_DEVICE"
      : "IN_CLOUD";
  const { briefing, dropped } = validateBriefing(
    result.response.text(),
    new Set(input.reports.map((r) => r.id)),
  );
  if (!briefing)
    throw new Error(
      "the model gave no briefing grounded in the reports; try again",
    );
  return {
    briefing,
    route,
    model:
      route === "ON_DEVICE"
        ? `${ctx.policy.ondevice_model_tier} (Chrome)`
        : ctx.policy.cloud_model,
    promptVersion: since ? HANDOVER_PROMPT_VERSION : BRIEFING_PROMPT_VERSION,
    latencyMs: Math.round(performance.now() - started),
    reportCount: input.reports.length,
    dropped,
    since,
  };
}

let preSendModel: GenerativeModel | null = null;

/**
 * Pre-send check for a report entered at this station (see fieldChecks.ts). On-device only:
 * with no local model, only the rule check for personal details runs. Never the cloud.
 */
export async function preSendCheck(
  req: {
    note: string;
    image?: Uint8Array;
    mime?: string;
    nearby: NearbyReport[];
  },
  ctx: Pick<RouteContext, "modelState">,
): Promise<PreSendResult & { latencyMs: number }> {
  const started = performance.now();
  if (ctx.modelState !== "available" || !firebaseConfigured)
    return { ...rulesOnlyPreSend(req.note), latencyMs: 0 };
  if (!preSendModel) {
    const ai = getAI(firebaseApp(), {
      backend: new GoogleAIBackend(),
      useLimitedUseAppCheckTokens: true,
    });
    preSendModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: { ...IMAGE_INPUTS, temperature: 0.1, topK: 3 } as never,
        promptOptions: { responseConstraint: preSendJsonSchema },
      },
    });
  }
  const text = preSendPrompt(req.note, !!req.image, req.nearby);
  const request = req.image
    ? [
        text,
        {
          type: "inlineData" as const,
          inlineData: {
            data: toBase64(req.image),
            mimeType: req.mime ?? "image/jpeg",
          },
        },
      ]
    : [text];
  const result = await preSendModel.generateContent(request);
  return {
    ...validatePreSend(
      result.response.text(),
      req.note,
      !!req.image,
      req.nearby,
    ),
    latencyMs: Math.round(performance.now() - started),
  };
}

const textModels = new Map<string, GenerativeModel>();

/** A short text-only JSON call: this station's model first; the cloud only with the uplink. */
async function textCall(
  schema: object,
  prompt: string,
  ctx: RouteContext,
): Promise<{
  text: string;
  route: InferenceRoute;
  model: string;
  latencyMs: number;
}> {
  if (!ctx.policy.ai_enabled)
    throw new NoRouteError("AI is switched off by policy");
  if (!firebaseConfigured) throw new NoRouteError("Firebase is not configured");
  const local = ctx.modelState === "available";
  if (!local && !ctx.uplink)
    throw new NoRouteError("no uplink and no on-device model on this station");
  const mode = local
    ? ctx.uplink
      ? InferenceMode.PREFER_ON_DEVICE
      : InferenceMode.ONLY_ON_DEVICE
    : InferenceMode.ONLY_IN_CLOUD;
  const key = `${mode}|${ctx.policy.cloud_model}|${JSON.stringify(schema).length}|${Object.keys((schema as { properties: object }).properties).join()}`;
  let m = textModels.get(key);
  if (!m) {
    const ai = getAI(firebaseApp(), {
      backend: new GoogleAIBackend(),
      useLimitedUseAppCheckTokens: true,
    });
    m = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: ctx.policy.cloud_model,
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: schema as Record<string, unknown>,
          temperature: 0.2,
        },
      },
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: "text", languages: ["en"] }],
          temperature: 0.2,
          topK: 3,
        } as never,
        promptOptions: { responseConstraint: schema },
      },
    });
    textModels.set(key, m);
  }
  const started = performance.now();
  const result = await m.generateContent(prompt);
  const route: InferenceRoute =
    result.response.inferenceSource === InferenceSource.ON_DEVICE
      ? "ON_DEVICE"
      : "IN_CLOUD";
  return {
    text: result.response.text(),
    route,
    model:
      route === "ON_DEVICE"
        ? `${ctx.policy.ondevice_model_tier} (Chrome)`
        : ctx.policy.cloud_model,
    latencyMs: Math.round(performance.now() - started),
  };
}

export interface CatchUpResult {
  points: { text: string; item: number }[];
  needsReply: string;
  items: CatchUpItem[];
  ids: string[];
  route: InferenceRoute;
  model: string;
  promptVersion: string;
  latencyMs: number;
}

/** "What did I miss": the chat since the last look, every point citing an item. */
export async function catchUp(
  input: { items: CatchUpItem[]; ids: string[]; personRelated: number },
  ctx: RouteContext,
): Promise<CatchUpResult> {
  if (!input.items.length)
    throw new NoRouteError("nothing new since your last look");
  const r = await textCall(catchUpJsonSchema, catchUpPrompt(input), ctx);
  const v = validateCatchUp(r.text, input.items.length);
  if (!v)
    throw new Error(
      "the model gave no summary grounded in the messages; try again",
    );
  return {
    ...v,
    items: input.items,
    ids: input.ids,
    route: r.route,
    model: r.model,
    promptVersion: CATCHUP_PROMPT_VERSION,
    latencyMs: r.latencyMs,
  };
}

/** A broadcast rewritten for one glance; null when the rewrite changed facts or ran long. */
export async function shortenBroadcast(
  text: string,
  ctx: RouteContext,
): Promise<{
  text: string | null;
  route: InferenceRoute;
  latencyMs: number;
  promptVersion: string;
}> {
  const r = await textCall(shortenJsonSchema, shortenPrompt(text), ctx);
  return {
    text: validateShortened(r.text, text),
    route: r.route,
    latencyMs: r.latencyMs,
    promptVersion: SHORTEN_PROMPT_VERSION,
  };
}

/** Summarise a comment thread: current state first, every point citing a comment. On-device first. */
export async function summarizeThread(
  subject: string,
  input: { items: CatchUpItem[]; ids: string[]; personRelated: number },
  ctx: RouteContext,
): Promise<CatchUpResult> {
  if (input.items.length < 2)
    throw new NoRouteError("too few comments to summarise");
  const r = await textCall(
    catchUpJsonSchema,
    threadPrompt(subject, input),
    ctx,
  );
  const v = validateCatchUp(r.text, input.items.length);
  if (!v)
    throw new Error(
      "the model gave no summary grounded in the comments; try again",
    );
  return {
    ...v,
    items: input.items,
    ids: input.ids,
    route: r.route,
    model: r.model,
    promptVersion: THREAD_PROMPT_VERSION,
    latencyMs: r.latencyMs,
  };
}
