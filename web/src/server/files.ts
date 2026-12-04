/**
 * The fight disk as files, for the explorer (registry-listed fight disks only, via getDisk). Page copies and raw
 * agent transcripts are listed but never served (src/lib/diskMap.ts: withheld).
 */
import { getDisk } from "./matchups";
import { withheld } from "../lib/diskMap";

export type DiskFile = { key: string; size: number; modified?: string };

const MAX_VIEW_BYTES = 300_000;
const listCache = new Map<string, { at: number; files: Promise<DiskFile[]> }>();

export async function listFightFiles(diskId: string): Promise<DiskFile[]> {
  const hit = listCache.get(diskId);
  if (hit && Date.now() - hit.at < 20_000) return hit.files;
  const files = (async () => {
    const disk = await getDisk(diskId);
    const out: DiskFile[] = [];
    for await (const page of disk.listObjectsPages("", { recursive: true })) {
      for (const o of page.objects) {
        if (o.key.endsWith("/")) continue; // directory markers
        out.push({ key: o.key, size: o.size ?? 0, modified: o.lastModified ? new Date(o.lastModified).toISOString() : undefined });
      }
    }
    return out.sort((x, y) => x.key.localeCompare(y.key));
  })();
  listCache.set(diskId, { at: Date.now(), files });
  files.catch(() => listCache.delete(diskId));
  return files;
}

export class FileNotShown extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A file's text, if it exists on this fight's disk and may be shown. JSON comes back pretty-printed. */
export async function readFightFile(diskId: string, key: string): Promise<{ key: string; size: number; text: string; truncated: boolean }> {
  const f = (await listFightFiles(diskId)).find((x) => x.key === key);
  if (!f) throw new FileNotShown("No such file on this disk.", 404);
  const w = withheld(key);
  if (w) throw new FileNotShown(w, 403);
  const disk = await getDisk(diskId);
  const bytes = await disk.getObject(key);
  const truncated = bytes.byteLength > MAX_VIEW_BYTES;
  let text = new TextDecoder().decode(truncated ? bytes.slice(0, MAX_VIEW_BYTES) : bytes);
  if (!truncated && key.endsWith(".json")) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {}
  }
  return { key, size: f.size, text: hidePeople(text), truncated };
}

/**
 * Who ran a fight or a what-if is stored on the disk (the site needs it to credit people who opted in), but the
 * explorer never shows it: the value is replaced, whatever the file type, before anything is sent.
 */
const PERSON_FIELDS = /("(?:created_by|forked_by|run_by|requested_by|login|email|user)"\s*:\s*)"(?:[^"\\]|\\.)*"/g;
export const hidePeople = (text: string) => text.replace(PERSON_FIELDS, '$1"(hidden)"');
