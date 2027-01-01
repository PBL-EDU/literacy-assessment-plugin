import type { App } from "obsidian";
import { mimeForFile } from "./core";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片解码失败"));
    image.src = source;
  });
}

export async function imageToDataUrl(
  app: App,
  path: string,
  maxWidth = 1200,
): Promise<string | null> {
  try {
    const binary = await app.vault.adapter.readBinary(path);
    const bytes = new Uint8Array(binary);
    const mime = mimeForFile(path);
    if (!/^image\//.test(mime)) return null;
    if (bytes.length <= 650_000) return `data:${mime};base64,${bytesToBase64(bytes)}`;

    const source = `data:${mime};base64,${bytesToBase64(bytes)}`;
    const image = await loadImage(source);
    const scale = Math.min(1, maxWidth / Math.max(1, image.width));
    const canvas = document.body.createEl("canvas", { cls: "la-hidden-canvas" });
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) {
      canvas.remove();
      return null;
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL("image/jpeg", 0.72);
    canvas.remove();
    return result;
  } catch {
    return null;
  }
}
