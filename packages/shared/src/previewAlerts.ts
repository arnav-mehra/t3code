import { listensOnLoopback } from "./hostClassification.ts";

/** The development frontend can mount before its local API starts listening. */
export function ignoredPreviewAlert(href: string): string | null {
  const url = URL.parse(href);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (!listensOnLoopback(url.hostname) && !url.hostname.endsWith(".localhost")) return null;
  return "Failed connecting to local server";
}
