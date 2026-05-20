import OpenAI from "openai";
import { proxyFetch } from "../proxy-fetch";

export interface LlmAnalysisConfig {
  prompt: string;
  data_source?: string;
  model: string;
  api_key?: string;
  base_url?: string;
}

export interface TaskOutput {
  result: string;
  timestamp: string;
  metadata?: Record<string, any>;
  rawApiResponse?: any;
}

export class LlmAnalysisRunner {
  private client: OpenAI;

  constructor(apiKey: string, baseURL?: string) {
    this.client = new OpenAI({
      apiKey,
      timeout: 120_000, // 2 minutes
      fetch: proxyFetch,
      ...(baseURL ? { baseURL } : {}),
    });
  }

  async run(config: LlmAnalysisConfig): Promise<TaskOutput> {
    // Use per-task API key/base URL if provided, otherwise fall back to constructor defaults
    const client = (config.api_key || config.base_url)
      ? new OpenAI({
          apiKey: config.api_key || this.client.apiKey,
          timeout: 120_000,
          fetch: proxyFetch,
          ...(config.base_url ? { baseURL: config.base_url } : {}),
        })
      : this.client;

    let context = "";

    if (config.data_source) {
      const resp = await proxyFetch(config.data_source);
      context = await resp.text();
      // Truncate to ~8000 chars to stay within LLM context limits
      if (context.length > 8000) {
        context = context.substring(0, 8000) + "\n...(truncated)";
      }
    }

    const now = new Date();
    const dateStr = now.toISOString().split("T")[0]; // YYYY-MM-DD

    const messages: OpenAI.ChatCompletionMessageParam[] = [
      {
        role: "system",
        content: `You are a data analysis assistant. Current date: ${dateStr}. Provide concise, accurate analysis based on the most recent information available.`,
      },
      {
        role: "user",
        content: context
          ? `${config.prompt}\n\nData:\n${context}`
          : config.prompt,
      },
    ];

    const completion = await client.chat.completions.create({
      model: config.model,
      messages,
      max_tokens: 2000,
    });

    return {
      result: completion.choices[0].message.content || "",
      timestamp: new Date().toISOString(),
      metadata: {
        model: config.model,
        tokens_used: completion.usage?.total_tokens ?? 0,
      },
      rawApiResponse: completion,
    };
  }
}
