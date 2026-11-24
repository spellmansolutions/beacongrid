import type { Policy } from "../firebase.ts";

/**
 * Routing rules, kept free of Firebase imports so they can be unit-tested in Node.
 * The mode strings are Firebase AI Logic's InferenceMode values.
 */

export type ModelState =
  "unsupported" | "unavailable" | "downloadable" | "downloading" | "available";
export type Purpose = "capture_tags" | "second_opinion";
export type Mode =
  "prefer_on_device" | "only_on_device" | "only_in_cloud" | "prefer_in_cloud";

const MODES: Mode[] = [
  "prefer_on_device",
  "only_on_device",
  "only_in_cloud",
  "prefer_in_cloud",
];

export class NoRouteError extends Error {}

export interface RouteContext {
  policy: Pick<Policy, "ai_enabled" | "route_capture_tags">;
  /** Firebase configured for this build (no config means no cloud and no AI Logic at all). */
  configured: boolean;
  /** Simulated uplink from RadioSim combined with navigator.onLine. */
  uplink: boolean;
  modelState: ModelState;
}

export interface RouteRequest {
  privacyClass: "general" | "person_related";
  purpose: Purpose;
}

/** Decide the inference mode for one request, or explain why there is no route right now. */
export function chooseMode(req: RouteRequest, ctx: RouteContext): Mode {
  if (!ctx.policy.ai_enabled)
    throw new NoRouteError("AI is switched off by policy");
  if (!ctx.configured) throw new NoRouteError("Firebase is not configured");
  const local = ctx.modelState === "available";

  if (req.purpose === "second_opinion") {
    // Person-related records never leave the device for a model.
    if (req.privacyClass === "person_related")
      throw new NoRouteError("person-related records never go to cloud");
    if (!ctx.uplink)
      throw new NoRouteError("second opinion waits for the uplink");
    return "only_in_cloud";
  }
  if (req.privacyClass === "person_related") {
    if (!local)
      throw new NoRouteError(
        "person-related: on-device only, and no local model",
      );
    return "only_on_device";
  }
  if (!ctx.uplink) {
    if (!local) throw new NoRouteError("offline and no local model");
    return "only_on_device";
  }
  const configuredMode =
    MODES.find((m) => m === ctx.policy.route_capture_tags.toLowerCase()) ??
    "prefer_on_device";
  if (configuredMode === "only_on_device" && !local)
    throw new NoRouteError("policy requires on-device and no local model");
  return configuredMode;
}
