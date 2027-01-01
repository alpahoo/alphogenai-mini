/**
 * Passes one of our own stored videos through our address: the browser may play the storage's files,
 * but only reads the sound of files that come from the site. `url` must come from the caller's own row, never from the request.
 */
export async function passVideo(url: string): Promise<Response> {
  const source = await fetch(url, { signal: AbortSignal.timeout(50_000) }).catch(() => null);
  if (!source?.ok || !source.body) return Response.json({ error: "La vidéo est illisible pour le moment." }, { status: 502 });
  return new Response(source.body, { headers: { "Content-Type": "video/mp4", "Cache-Control": "private, max-age=3600" } });
}
