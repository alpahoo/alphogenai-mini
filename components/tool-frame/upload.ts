/** The server refuses bigger requests before our code can answer. */
const MAX_UPLOAD_BYTES = 4_400_000;

/** Sends one file and returns its public address. */
export async function send(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Ce fichier dépasse 4 Mo : réduisez-le, ou collez son adresse https://.");
  const data = new FormData();
  data.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: data });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.url) throw new Error(json.error || "L'envoi du fichier a échoué.");
  return json.url;
}
