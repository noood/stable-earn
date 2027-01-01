export const browserRefreshGroups = ["http", "background"] as const;
export type BrowserRefreshGroup = (typeof browserRefreshGroups)[number];
export const browserRefreshIdHeader = "x-stable-earn-refresh-id";
export const browserRefreshGroupHeader = "x-stable-earn-refresh-group";
export const browserRefreshResultHeader = "x-stable-earn-refresh-result";

export async function fetchBrowserRefresh(url: string, request: typeof fetch = fetch) {
  const runId = crypto.randomUUID();
  const post = (group: BrowserRefreshGroup | "cancel") => request(url, {
    method: "POST", cache: "no-store",
    headers: { [browserRefreshIdHeader]: runId, [browserRefreshGroupHeader]: group },
  });
  const parts = await Promise.allSettled(browserRefreshGroups.map(post));
  const replies = parts.flatMap((part) => part.status === "fulfilled" ? [part.value] : []);
  const final = replies.find((response) => response.headers.get(browserRefreshResultHeader) === "1");
  if (final) return final;

  const ordinary = replies.filter((response) => response.status !== 204);
  // One batch staged its data but the other could not return a usable result.
  // Release this run promptly so the user can retry with a new ID.
  if (replies.some((response) => response.status === 204)) {
    await post("cancel").catch(() => undefined);
  }
  if (ordinary.length) return ordinary.find((response) => response.ok) ?? ordinary[0]!;
  throw new Error("Refresh requests did not return a snapshot");
}
