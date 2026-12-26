import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_BUSY_WAIT_SECONDS = 5;
const MAX_BUSY_RETRIES = 6;

export async function loadPrivateConfig(path = process.env.AGENT_SEARCH_CONFIG || join(homedir(), ".config/agent-search/client.json")) {
  let info;
  try { info = await stat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (process.platform !== "win32" && (info.mode & 0o077 || info.uid !== process.getuid())) {
    throw new Error("Private search configuration must be owner-only (0600)");
  }
  const text = await readFile(path, "utf8");
  try { return JSON.parse(text); }
  catch { throw new Error("Private search configuration must contain valid JSON"); }
}

function privateOrigin(config) {
  if (!config) throw new Error("Private search is not configured; install ~/.config/agent-search/client.json");
  let base;
  try { base = new URL(config.url); } catch { throw new Error("Invalid private search origin"); }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || base.pathname !== "/") {
    throw new Error("Private search requires an HTTPS origin without credentials or a path");
  }
  if (typeof config.token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(config.token)) throw new Error("Invalid private search identity");
  return base;
}

// Validates this machine's search identity without spending a search. Returns
// the problem as text, never the token. `reachable: false` means the network
// or service failed, which says nothing about the configuration.
export async function checkPrivateSearch(options = {}) {
  try {
    const config = options.config === undefined ? await loadPrivateConfig(options.configPath) : options.config;
    const base = privateOrigin(config);
    let response;
    try {
      response = await (options.fetchImpl ?? fetch)(new URL("/health", base), {
        headers: { Accept: "application/json", Authorization: "Bearer " + config.token, "User-Agent": "EdiAgentSearch/1.0" },
        redirect: "error", signal: AbortSignal.timeout(options.timeout ?? 10_000),
      });
      await response.body?.cancel();
    } catch { return { ok: true, reachable: false, message: "configured; service not reachable now" }; }
    if (response.status === 404) return { ok: false, reachable: true, message: "no search service at the configured url (HTTP 404)" };
    // The service itself answers 401. A 403 comes from the network edge.
    if (response.status === 401) return { ok: false, reachable: true, message: "the service rejected this machine's token" };
    if (!response.ok) return { ok: true, reachable: false, message: `configured; service returned HTTP ${response.status}` };
    return { ok: true, reachable: true, message: "configured; token accepted" };
  } catch (error) { return { ok: false, reachable: false, message: error.message }; }
}

export async function fetchPrivateResults(query, count, options = {}) {
  const config = options.config === undefined ? await loadPrivateConfig() : options.config;
  const base = privateOrigin(config);
  const url = new URL("/search", base);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  if (options.profile) url.searchParams.set("profile", options.profile);
  if (options.engines) url.searchParams.set("engines", options.engines);
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let response;
  for (let attempt = 0; ; attempt++) {
    response = await (options.fetchImpl ?? fetch)(url, {
      headers: { Accept: "application/json", Authorization: "Bearer " + config.token, "User-Agent": "EdiAgentSearch/1.0" },
      redirect: "error", signal: AbortSignal.timeout(170_000),
    });
    // A short wait means the engines are only busy or spacing requests, for
    // example during parallel searches. Longer waits are real pauses.
    const wait = Number(response.headers.get("retry-after"));
    if (response.status !== 429 || !(wait > 0 && wait <= MAX_BUSY_WAIT_SECONDS) || attempt >= MAX_BUSY_RETRIES) break;
    await response.body?.cancel();
    // Jitter keeps parallel searches from colliding again.
    await sleep(wait * 1000 + Math.random() * 1000);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const retry = response.headers.get("retry-after");
    throw new Error(`Private search HTTP ${response.status}${retry ? `; retry after ${retry} seconds` : ""}. Paid search was not called.`);
  }
  const data = await response.json();
  if (!Array.isArray(data.results)) throw new Error("Private search returned an invalid response");
  return data.results.slice(0, count).map(result => ({
    title: result.title ?? "", link: result.url ?? "", snippet: result.content ?? "",
  }));
}
