import type { AiObservationOutput, InferenceRoute } from '@beacongrid/mesh-core';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, InferenceSource, type GenerativeModel } from 'firebase/ai';
import { firebaseApp, firebaseConfigured, type Policy } from '../firebase.ts';
import { normalizeOutput, observationJsonSchema } from './contract.ts';
import { chooseMode, type ModelState, type Purpose } from './policy.ts';
import { promptFor } from './prompts.ts';

export { NoRouteError, type ModelState, type Purpose } from './policy.ts';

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
const LM = (): LanguageModelGlobal | undefined => (globalThis as { LanguageModel?: LanguageModelGlobal }).LanguageModel;

const IMAGE_INPUTS = { expectedInputs: [{ type: 'image' as const }, { type: 'text' as const, languages: ['en'] }] };

/** What Chrome says about the on-device model for text + image input. */
export async function onDeviceModelState(): Promise<ModelState> {
  const lm = LM();
  if (!lm) return 'unsupported';
  try {
    const s = await lm.availability(IMAGE_INPUTS);
    return s === 'available' || s === 'downloadable' || s === 'downloading' ? s : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

const models = new Map<string, GenerativeModel>();

function model(mode: InferenceMode, cloudModel: string): GenerativeModel {
  const key = `${mode}|${cloudModel}`;
  let m = models.get(key);
  if (!m) {
    const ai = getAI(firebaseApp(), { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true });
    m = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: cloudModel,
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: observationJsonSchema as unknown as Record<string, unknown>,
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
export async function prepareOnDeviceModel(policy: Policy, onProgress: (p: number) => void): Promise<void> {
  await model(InferenceMode.ONLY_ON_DEVICE, policy.cloud_model).initializeDeviceModel(onProgress);
}

export interface TagRequest {
  image: Uint8Array;
  mime: string;
  humanStatement: string;
  privacyClass: 'general' | 'person_related';
  purpose: Purpose;
}

export interface RouteContext {
  policy: Policy;
  /** Simulated uplink from RadioSim combined with navigator.onLine. */
  uplink: boolean;
  modelState: ModelState;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function tagPhoto(req: TagRequest, ctx: RouteContext): Promise<AiResult> {
  const mode: InferenceMode = chooseMode(req, { ...ctx, configured: firebaseConfigured });
  const template =
    req.purpose === 'second_opinion'
      ? promptFor(ctx.policy.prompt_version_second_opinion, 'second-opinion')
      : promptFor(ctx.policy.prompt_version_capture, 'capture');

  const request = [
    template.build(req.humanStatement),
    { type: 'inlineData' as const, inlineData: { data: toBase64(req.image), mimeType: req.mime } },
  ];
  const started = performance.now();
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await model(mode, ctx.policy.cloud_model).generateContent(request);
      break;
    } catch (err) {
      // Cloud capacity errors ("high demand", 429/500/503) are transient: back off and retry.
      const msg = String((err as Error)?.message ?? err);
      if (attempt >= 2 || !/\[(429|500|503)\b|high demand|unavailable/i.test(msg)) throw err;
      await new Promise((r) => setTimeout(r, 2000 * 3 ** attempt));
    }
  }
  const latencyMs = Math.round(performance.now() - started);

  const source = result.response.inferenceSource;
  const route: InferenceRoute = source === InferenceSource.ON_DEVICE ? 'ON_DEVICE' : 'IN_CLOUD';
  const { output, repairs } = normalizeOutput(result.response.text());
  return {
    output,
    route,
    model: route === 'ON_DEVICE' ? `${ctx.policy.ondevice_model_tier} (Chrome)` : ctx.policy.cloud_model,
    promptVersion: template.version,
    latencyMs,
    repairs,
  };
}
