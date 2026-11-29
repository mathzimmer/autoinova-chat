/**
 * Cliente LLM Unificado do CRM (OpenAI -> OpenRouter -> Forge).
 *
 * Aceita model, temperature, maxTokens, tools e response_format (json_object / json_schema)
 * com timeout de 45s. Garante que qualquer módulo interno funcione quer a VPS tenha
 * OPENAI_API_KEY, OPENROUTER_API_KEY ou BUILT_IN_FORGE_API_KEY.
 */
import { ENV } from "./_core/env";
import { invokeLLM as invokeForge, type InvokeParams, type InvokeResult } from "./_core/llm";

const OPENAI_API_URL = "https://api.openai.com/v1/chat/completions";
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const DEFAULT_OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini";

export type UnifiedInvokeParams = InvokeParams & {
  model?: string;
  temperature?: number;
};

function buildPayload(params: UnifiedInvokeParams, model: string): Record<string, unknown> {
  const {
    messages,
    tools,
    toolChoice,
    tool_choice,
    responseFormat,
    response_format,
    maxTokens,
    max_tokens,
    temperature,
  } = params;

  const normalizedMessages = messages.map((msg: any) => {
    const normalized: any = { role: msg.role };
    if (msg.tool_call_id) normalized.tool_call_id = msg.tool_call_id;
    if (msg.name) normalized.name = msg.name;

    if (typeof msg.content === "string") {
      normalized.content = msg.content;
    } else if (Array.isArray(msg.content)) {
      normalized.content = msg.content.map((part: any) => {
        if (typeof part === "string") return { type: "text", text: part };
        if (part.type === "text" || part.type === "image_url") return part;
        if (part.type === "file_url") return { type: "text", text: `[File: ${part.file_url?.url}]` };
        return part;
      });
    } else {
      normalized.content = msg.content;
    }

    if (msg.tool_calls) normalized.tool_calls = msg.tool_calls;
    return normalized;
  });

  const payload: Record<string, unknown> = {
    model,
    messages: normalizedMessages,
    max_tokens: maxTokens || max_tokens || 2048,
  };
  if (typeof temperature === "number") payload.temperature = temperature;
  if (tools && tools.length > 0) payload.tools = tools;

  const tc = toolChoice || tool_choice;
  if (tc) {
    if (tc === "none" || tc === "auto") {
      payload.tool_choice = tc;
    } else if (tc === "required") {
      payload.tool_choice = tools && tools.length === 1
        ? { type: "function", function: { name: tools[0].function.name } }
        : "auto";
    } else if (typeof tc === "object" && "name" in tc) {
      payload.tool_choice = { type: "function", function: { name: (tc as any).name } };
    } else {
      payload.tool_choice = tc;
    }
  }

  const rf = responseFormat || response_format;
  if (rf) payload.response_format = rf;
  return payload;
}

export async function invokeAgentLLM(params: UnifiedInvokeParams): Promise<InvokeResult> {
  const errors: string[] = [];

  // 1) OpenAI direto (quando OPENAI_API_KEY configurada)
  if (ENV.openaiApiKey) {
    const model = params.model && !params.model.includes("/") ? params.model : DEFAULT_OPENAI_MODEL;
    try {
      const response = await fetch(OPENAI_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${ENV.openaiApiKey}`,
        },
        body: JSON.stringify(buildPayload(params, model)),
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 300);
        throw new Error(`OpenAI ${response.status}: ${errorText}`);
      }
      const result = (await response.json()) as InvokeResult;
      return result;
    } catch (err: any) {
      const msg = err?.message || String(err);
      errors.push(msg);
      console.error(`[LLM] OpenAI falhou (${msg}), tentando fallback...`);
    }
  }

  // 2) OpenRouter (quando OPENROUTER_API_KEY configurada)
  const orKey = process.env.OPENROUTER_API_KEY;
  if (orKey) {
    const model = params.model
      ? (params.model.includes("/") ? params.model : `openai/${params.model}`)
      : DEFAULT_OPENROUTER_MODEL;
    try {
      const response = await fetch(OPENROUTER_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${orKey}`,
          "HTTP-Referer": "https://autoinovacrm.com.br",
          "X-Title": "Auto Inova CRM",
        },
        body: JSON.stringify(buildPayload(params, model)),
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 300);
        throw new Error(`OpenRouter ${response.status}: ${errorText}`);
      }
      const result = (await response.json()) as InvokeResult;
      return result;
    } catch (err: any) {
      const msg = err?.message || String(err);
      errors.push(msg);
      console.error(`[LLM] OpenRouter falhou (${msg}), tentando fallback Forge...`);
    }
  }

  // 3) Fallback Manus Forge (se configurado)
  if (ENV.forgeApiKey) {
    try {
      return await invokeForge(params);
    } catch (err: any) {
      errors.push(`Forge: ${err?.message || String(err)}`);
    }
  }

  throw new Error(`Nenhum provedor de LLM respondeu (${errors.join(" | ") || "nenhuma chave configurada"})`);
}
