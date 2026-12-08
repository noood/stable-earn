// HMAC-SHA256 signing shared by the exchange integrations; each exchange only differs in how the
// digest is encoded.
async function hmacSha256(payload: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
}

export async function hmacHex(payload: string, secret: string) {
  return Array.from(await hmacSha256(payload, secret), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hmacBase64(payload: string, secret: string) {
  let binary = "";
  for (const byte of await hmacSha256(payload, secret)) binary += String.fromCharCode(byte);
  return btoa(binary);
}
