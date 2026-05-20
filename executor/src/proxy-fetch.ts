/**
 * Proxy-aware fetch for Node.js.
 * Node.js native fetch doesn't respect HTTP_PROXY env vars.
 * This uses undici's ProxyAgent when a proxy is configured.
 */
export async function proxyFetch(url: string | URL | Request, opts?: RequestInit): Promise<Response> {
  const proxy = process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy;
  if (!proxy) {
    return fetch(url, opts);
  }

  try {
    const { ProxyAgent, fetch: undiciFetch } = require("undici");
    const dispatcher = new ProxyAgent(proxy);
    return await undiciFetch(url, { ...opts, dispatcher });
  } catch (err: any) {
    if (err?.code === "ECONNREFUSED" || err?.code === "ENOTFOUND" || err?.message?.includes("ProxyAgent")) {
      return fetch(url, opts);
    }
    throw err;
  }
}
