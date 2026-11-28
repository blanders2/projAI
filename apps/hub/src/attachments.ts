import fs from "node:fs";
import path from "node:path";

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
/** `<uuid>.<ext>`: unguessable, and safe to join to the folder. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

/**
 * Images sent with messages back when sessions ran inside projAI, kept in `<dataDir>/attachments` and still served
 * for those sessions' logs. Nothing new is added: sessions now run in the agents' own apps.
 */
export class AttachmentStore {
  constructor(private dir: string) {}

  /** The file for an id, or null if the id is malformed or unknown. */
  file(id: string): { path: string; mimeType: string } | null {
    if (!ID.test(id)) return null;
    const p = path.join(this.dir, id);
    return fs.existsSync(p) ? { path: p, mimeType: MIME[path.extname(id)]! } : null;
  }
}
