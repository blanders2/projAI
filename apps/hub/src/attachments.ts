import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, type Attachment, type PromptImage, type StoredEvent } from "@projai/contracts";

const EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
/** `<uuid>.<ext>`: unguessable, and safe to join to the folder. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

/** Images sent with messages, kept as files in `<dataDir>/attachments` so transcripts can show them again. */
export class AttachmentStore {
  constructor(private dir: string) {}

  save(name: string, mimeType: string, base64: string): Attachment {
    if (!(IMAGE_TYPES as readonly string[]).includes(mimeType)) throw new Error("Only PNG, JPEG, GIF and WebP images can be attached");
    const data = Buffer.from(base64, "base64");
    if (!data.length) throw new Error("The image is empty");
    if (data.length > MAX_IMAGE_BYTES) throw new Error("Images must be 5 MB or smaller");
    fs.mkdirSync(this.dir, { recursive: true });
    const id = `${randomUUID()}${EXT[mimeType]}`;
    fs.writeFileSync(path.join(this.dir, id), data);
    return { kind: "image", id, name: name.slice(0, 200) || "image", mimeType };
  }

  /** The file for an id, or null if the id is malformed or unknown. */
  file(id: string): { path: string; mimeType: string } | null {
    if (!ID.test(id)) return null;
    const p = path.join(this.dir, id);
    return fs.existsSync(p) ? { path: p, mimeType: MIME[path.extname(id)]! } : null;
  }

  /** What the agent receives. Throws if an image has gone missing. */
  read(attachments: readonly Attachment[]): PromptImage[] {
    return attachments.map((a) => {
      const f = this.file(a.id);
      if (!f) throw new Error(`The attached image ${a.name} is no longer available`);
      return { mimeType: f.mimeType, data: fs.readFileSync(f.path).toString("base64") };
    });
  }

  /** Deletes the images a removed session's messages (and queue) referred to. */
  removeFor(events: readonly StoredEvent[], queued: readonly { attachments?: Attachment[] }[] = []) {
    const ids = [
      ...events.flatMap((e) => (e.event.kind === "user" ? (e.event.attachments ?? []) : [])),
      ...queued.flatMap((q) => q.attachments ?? []),
    ].map((a) => a.id);
    for (const id of ids) {
      const f = this.file(id);
      if (f) fs.rmSync(f.path, { force: true });
    }
  }
}
