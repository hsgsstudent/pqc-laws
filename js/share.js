// Circuits in links: JSON, compressed, as URL-safe base64 text.  The link does not contain Python code.
const to64 = (bytes) => { let t = ""; for (let i = 0; i < bytes.length; i += 8192) t += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(t).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""); };
const from64 = (t) => Uint8Array.from(atob(t.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function encodeLink(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return typeof CompressionStream === "undefined" ? `j${to64(bytes)}` : `z${to64(await pipe(bytes, new CompressionStream("deflate-raw")))}`;
}
export async function decodeLink(text) {
  const bytes = from64(text.slice(1)), out = text[0] === "z" ? await pipe(bytes, new DecompressionStream("deflate-raw")) : bytes;
  if (out.length > 5e6) throw new Error("The link is too large.");
  return JSON.parse(new TextDecoder().decode(out));
}
