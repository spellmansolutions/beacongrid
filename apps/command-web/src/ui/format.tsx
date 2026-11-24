import type {
  InferenceRoute,
  ObservationView,
  SuggestionView,
} from "@beacongrid/mesh-core";

import { label } from "./labels.ts";

export { label };

export function time(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function RouteBadge({
  route,
  model,
  by,
}: {
  route: InferenceRoute;
  model?: string;
  by?: string;
}) {
  const onDevice = route === "ON_DEVICE";
  return (
    <span className={`badge ${onDevice ? "ondevice" : "cloud"}`} title={model}>
      {onDevice ? "On-device" : "Cloud"}
      {model ? ` · ${model}` : ""}
      {by ? ` · ${by}` : ""}
    </span>
  );
}

/** The suggestion people should look at first: the human-confirmable capture tags. */
export function primarySuggestion(
  obs: ObservationView,
): SuggestionView | undefined {
  return obs.suggestions.find((s) => s.purpose === "capture_tags");
}

export function obsTitle(obs: ObservationView): string {
  const c = obs.confirmed?.category ?? primarySuggestion(obs)?.output.category;
  return c ? label(c) : obs.kind === "photo" ? "Photo report" : "Field note";
}
