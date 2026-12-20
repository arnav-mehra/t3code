import { RE2JS } from "re2js";
import type { FileDiffMetadata } from "@pierre/diffs";
import { resolveFileDiffPath } from "~/lib/diffRendering";

export function compileFileOrder(text: string) {
  const rules: RE2JS[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const pattern = line.trim();
    if (!pattern) continue;
    try {
      rules.push(RE2JS.compile(pattern));
    } catch {
      return { rules: [], invalidLine: index + 1 };
    }
  }
  return { rules, invalidLine: null };
}

type Files = readonly FileDiffMetadata[];
// The diff model already caches its default review order across renders.
// Keep just the latest rule order per model so edits don't trigger a patch reparse.
const ordered = new WeakMap<Files, { text: string; files: Files }>();
export function orderPullRequestFiles(files: Files, text: string): Files {
  if (!text || files.length < 2) return files;
  const cached = ordered.get(files);
  if (cached?.text === text) return cached.files;
  const { rules } = compileFileOrder(text);
  if (!rules.length) return files;
  const groups = rules.map((): FileDiffMetadata[] => []);
  const unmatched: FileDiffMetadata[] = [];
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const index = rules.findIndex((rule) => rule.test(path));
    (groups[index] ?? unmatched).push(file);
  }
  const result = groups.flat().concat(unmatched);
  ordered.set(files, { text, files: result });
  return result;
}
