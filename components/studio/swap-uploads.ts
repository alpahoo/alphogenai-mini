import { createClient } from "@/lib/supabase/client";

/** Private uploads shared by the character swap pages (Model Jutsu, Viggle Remake). */
export const prepareReferenceImage = async (file: File) => {
  if (file.size <= 3 * 1024 * 1024) return file;
  const bitmap = await createImageBitmap(file);
  const maxDimension = 2048;
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare reference image");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not prepare reference image")), "image/jpeg", 0.88));
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.jpg`, { type: "image/jpeg" });
};

/** The face of a portrait, as a second view of the character. */
export const prepareFaceCrop = async (file: File) => {
  const bitmap = await createImageBitmap(file);
  const cropSize = Math.min(bitmap.width, bitmap.height) * 0.68;
  const centerX = bitmap.width / 2;
  const centerY = bitmap.height * 0.42;
  const left = Math.max(0, Math.min(bitmap.width - cropSize, centerX - cropSize / 2));
  const top = Math.max(0, Math.min(bitmap.height - cropSize, centerY - cropSize / 2));
  const outputSize = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = outputSize; canvas.height = outputSize;
  const context = canvas.getContext("2d");
  if (!context) { bitmap.close(); throw new Error("Could not prepare face crop"); }
  context.drawImage(bitmap, left, top, cropSize, cropSize, 0, 0, outputSize, outputSize);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not prepare face crop")), "image/jpeg", 0.9));
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-face-crop.jpg`, { type: "image/jpeg" });
};

export const uploadImage = async (file: File) => {
  const form = new FormData(); form.append("file", file);
  const response = await fetch("/api/admin/modeljutsu/upload", { method: "POST", body: form });
  const data = await response.json() as { storage_path?: string; error?: string };
  if (!response.ok || !data.storage_path) throw new Error(data.error ?? "Upload failed");
  return data.storage_path;
};
// The video goes straight to private storage: the site's own routes cannot receive files over about 4.5 MB.
export const uploadVideo = async (file: File) => {
  const response = await fetch("/api/admin/modeljutsu/upload/video", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mime: file.type, size: file.size }) });
  const data = await response.json() as { bucket?: string; storage_path?: string; token?: string; error?: string };
  if (!response.ok || !data.bucket || !data.storage_path || !data.token) throw new Error(data.error ?? "Upload failed");
  const { error } = await createClient().storage.from(data.bucket).uploadToSignedUrl(data.storage_path, data.token, file, { contentType: file.type });
  if (error) throw new Error(error.message || "Video upload failed");
  return data.storage_path;
};
