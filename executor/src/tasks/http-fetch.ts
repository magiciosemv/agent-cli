import { proxyFetch } from "../proxy-fetch";

export interface HttpFetchConfig {
  url: string;
  method: string;
  headers?: Record<string, string>;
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
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
    }

    let data = await resp.json();

    // Simple jq-like query (dot notation)
    if (config.jq_query) {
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
