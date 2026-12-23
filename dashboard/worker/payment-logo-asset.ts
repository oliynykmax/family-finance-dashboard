const MAX_BASE64 = 9600;
const MAX_BYTES = (MAX_BASE64 / 4) * 3;

export async function paymentLogoAsset(origin: string, path: string, fetchAsset: (request: Request) => Promise<Response>): Promise<string> {
  const prefix = "data:image/png;base64,";
  if (path.startsWith(prefix)) return path.length <= prefix.length + MAX_BASE64 ? path.slice(prefix.length) : "";
  if (!/^\/logos\/[A-Za-z0-9._%~-]+\.(?:png|jpg)$/.test(path)) return "";
  try {
    const response = await fetchAsset(new Request(new URL(path, origin)));
    const mime = path.endsWith(".png") ? "image/png" : "image/jpeg";
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0] !== mime ||
      Number(response.headers.get("content-length")) > MAX_BYTES ||
      !response.body
    )
      return "";
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const buffer = new Uint8Array(MAX_BYTES);
    let used = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return btoa(String.fromCharCode(...buffer.subarray(0, used)));
      if (used + value.length > MAX_BYTES) {
        await reader.cancel();
        return "";
      }
      buffer.set(value, used);
      used += value.length;
    }
  } catch {
    return "";
  }
}
