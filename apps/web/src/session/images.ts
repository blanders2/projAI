import { IMAGE_TYPES, MAX_IMAGE_BYTES, type Attachment } from "@projai/contracts";
import { call } from "../hub.ts";

/** Longest edge sent to the agent when an image has to be shrunk (Claude scales anything bigger down anyway). */
const MAX_EDGE = 2048;

export const isImageFile = (f: File) => (IMAGE_TYPES as readonly string[]).includes(f.type);

/** Uploads an image to the hub, shrinking it first if it is too big for the agent. */
export async function uploadImage(file: File): Promise<Attachment> {
  if (!isImageFile(file)) throw new Error(`${file.name || "That file"} is not a PNG, JPEG, GIF or WebP image`);
  let blob: Blob = file;
  let mimeType = file.type;
  if (file.size > MAX_IMAGE_BYTES * 0.9 || (await longestEdge(file)) > 8000) {
    if (file.type === "image/gif") throw new Error("GIFs must be under 5 MB");
    blob = await shrink(file);
    mimeType = "image/jpeg";
    if (blob.size > MAX_IMAGE_BYTES) throw new Error("The image is too large even after shrinking it");
  }
  return call("attachments.upload", { name: file.name || "pasted image", mimeType, data: await base64(blob) });
}

async function longestEdge(file: Blob): Promise<number> {
  try {
    const bmp = await createImageBitmap(file);
    const edge = Math.max(bmp.width, bmp.height);
    bmp.close();
    return edge;
  } catch {
    return 0;
  }
}

async function shrink(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not shrink the image"))), "image/jpeg", 0.88));
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("Could not read the image"));
    r.readAsDataURL(blob);
  });
}
