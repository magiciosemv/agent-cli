import { proxyFetch } from "../proxy-fetch";

export interface HttpFetchConfig {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  jq_query?: string;
}

export interface TaskOutput {
  result: any;
  timestamp: string;
  metadata?: Record<string, any>;
}

export class HttpFetchRunner {
  async run(config: HttpFetchConfig): Promise<TaskOutput> {
    const resp = await proxyFetch(config.url, {
      method: config.method || "GET",
      headers: config.headers,
      body: config.body,
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
    }

    const contentType = resp.headers.get("content-type") || "";
    let data: any;

    if (contentType.includes("application/json")) {
      data = await resp.json();
    } else {
      data = await resp.text();
    }

    // jq-like query (dot notation) — only works on JSON responses
    if (config.jq_query && typeof data === "object" && data !== null) {
      const keys = config.jq_query.split(".").filter(Boolean);
      for (const key of keys) {
        data = data?.[key];
      }
    }

    return {
      result: data,
      timestamp: new Date().toISOString(),
      metadata: {
        url: config.url,
        status: resp.status,
      },
    };
  }
}
