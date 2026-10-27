/**
 * Per-day OCR cache: .cache/ocr/YYYY-MM-DD.json maps screenshot path → text.
 *
 * Screenshots never change once written, so re-analysis only OCRs samples it
 * hasn't seen (today keeps gaining new ones). The cache is dropped once the
 * day is fully submitted to ZEP — nothing will re-analyze it after that.
 */

import { mkdir, readFile, rm, writeFile, rename } from "fs/promises";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { ocrImages } from "../manictime/ocr.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OCR_DIR = resolve(__dirname, "../../.cache/ocr");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type DayOcr = Record<string, string>;

function fileFor(date: string): string {
  if (!DATE_RE.test(date)) throw new Error(`Invalid date: ${date}`);
  return resolve(OCR_DIR, `${date}.json`);
}

async function load(date: string): Promise<DayOcr> {
  try {
    return JSON.parse(await readFile(fileFor(date), "utf-8")) as DayOcr;
  } catch {
    return {}; // missing or corrupt — just OCR again
  }
}

// Serialize read-merge-write per date (analysis vs. on-demand OCR clicks).
const g = globalThis as { __tsOcrChain?: Map<string, Promise<unknown>> };
const chain = (g.__tsOcrChain ??= new Map<string, Promise<unknown>>());

function serialized<T>(date: string, fn: () => Promise<T>): Promise<T> {
  const prev = chain.get(date) ?? Promise.resolve();
  const result = prev.then(fn, fn);
  const tail = result.catch(() => undefined);
  chain.set(date, tail);
  void tail.then(() => {
    if (chain.get(date) === tail) chain.delete(date);
  });
  return result;
}

/** OCR text for each path ("" when OCR found nothing). Only misses hit OCR. */
export function getOcrTexts(date: string, paths: string[]): Promise<Map<string, string>> {
  return serialized(date, async () => {
    const cached = await load(date);
    const missing = paths.filter((p) => !(p in cached));
    if (missing.length > 0) {
      let added = 0;
      for (const r of await ocrImages(missing)) {
        if (r.error) continue; // transient failures are retried next time
        cached[r.path] = r.text?.trim() ?? "";
        added++;
      }
      if (added > 0) {
        const file = fileFor(date);
        await mkdir(OCR_DIR, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(cached), "utf-8");
        await rename(tmp, file).catch(() => rm(tmp, { force: true }));
      }
    }
    return new Map(paths.map((p) => [p, cached[p] ?? ""]));
  });
}

/** Forget a day's OCR results (called once the day is fully submitted). */
export function clearOcrCache(date: string): Promise<void> {
  return serialized(date, () => rm(fileFor(date), { force: true }));
}
