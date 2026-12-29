import { ConfigService, KookitConfig } from "../../assets/lib/kookit-extra-browser.min";
import {
  aiRequest,
  getAIRequestParams,
  type AICustomRequestParams,
} from "./common";
import { DEFAULT_AI_POLISH_PROMPT } from "../../constants/aiPrompts";

export interface ResolvedAIModelConfig extends AICustomRequestParams {
  endpoint: string;
  providerId: string;
  apiKey: string;
  modelId: string;
  modelName?: string;
}

const parseModelConfig = (config: any): ResolvedAIModelConfig | null => {
  if (!config) return null;
  let parsed = config;
  if (typeof config === "string") {
    try {
      parsed = JSON.parse(config);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (!parsed.endpoint || !parsed.modelId) return null;
  return parsed as ResolvedAIModelConfig;
};

export const getConfiguredAIModel = (
  slotKey:
    | "aiTranslateModel"
    | "aiDictModel"
    | "aiPolishModel"
    | "aiAssistanceModel"
): ResolvedAIModelConfig | null => {
  const modelKey = ConfigService.getReaderConfig(slotKey);
  if (!modelKey) return null;
  const entry = ConfigService.getObjectConfig(modelKey, "aiModelConfig", null);
  if (entry && entry.key) {
    return parseModelConfig(entry.config);
  }
  return parseModelConfig(entry);
};

export const hasConfiguredAIModel = (
  slotKey:
    | "aiTranslateModel"
    | "aiDictModel"
    | "aiPolishModel"
    | "aiAssistanceModel"
): boolean => Boolean(getConfiguredAIModel(slotKey));

const stripThinking = (text: string): string =>
  text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

const getTextFromResponse = (body: string): string => {
  let data: any;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error("AI 返回的不是合法 JSON");
  }
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? data?.content ?? "";
  if (Array.isArray(content)) {
    return stripThinking(
      content
        .map((item: any) =>
          typeof item === "string" ? item : item?.text || item?.content || ""
        )
        .join("")
    );
  }
  return stripThinking(String(content || ""));
};

export const renderAIPrompt = (
  template: string,
  vars: Record<string, string>,
  text: string
): string => {
  let prompt = template || "";
  for (const [key, value] of Object.entries(vars)) {
    prompt = prompt.split(`{${key}}`).join(value);
  }
  if (!template.includes("{text}")) {
    prompt += "\n\n" + text;
  } else {
    prompt = prompt.split("{text}").join(text);
  }
  return prompt;
};

export const requestAICompletion = async (
  modelConfig: ResolvedAIModelConfig,
  prompt: string,
  options: { forceDisableThinking?: boolean } = {}
): Promise<string> => {
  const endpoint = String(modelConfig.endpoint || "").replace(/\/+$/, "");
  if (!endpoint || !modelConfig.modelId) {
    throw new Error("AI 模型配置不完整");
  }
  const chatUrl = endpoint + "/chat/completions";
  const providerId = modelConfig.providerId || "";
  const baseParams = getAIRequestParams(providerId, modelConfig);
  const shouldTryCustomThinkingOff =
    options.forceDisableThinking &&
    (!providerId || providerId === "custom") &&
    !("chat_template_kwargs" in baseParams) &&
    !("enable_thinking" in baseParams) &&
    !("thinking" in baseParams) &&
    !("reasoning_effort" in baseParams) &&
    !("think" in baseParams);
  const attemptParams = shouldTryCustomThinkingOff
    ? { ...baseParams, chat_template_kwargs: { enable_thinking: false } }
    : baseParams;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + (modelConfig.apiKey || ""),
  };
  const makePayload = (params: Record<string, any>) =>
    JSON.stringify({
      model: modelConfig.modelId,
      messages: [{ role: "user", content: prompt }],
      stream: false,
      ...params,
    });
  const invoke = (params: Record<string, any>) =>
    aiRequest(chatUrl, "POST", headers, makePayload(params));
  let response = await invoke(attemptParams);
  if (!response.ok && shouldTryCustomThinkingOff) {
    response = await invoke(baseParams);
  }
  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status} ${response.statusText}: ${String(
        response.body || ""
      ).slice(0, 200)}`
    );
  }
  const result = getTextFromResponse(response.body);
  if (!result) {
    throw new Error("AI 返回内容为空");
  }
  return result;
};

export const localTranslateTexts = async (
  texts: string[],
  from: string,
  to: string
): Promise<{ code: number; data: { texts: string[] } }> => {
  const modelConfig = getConfiguredAIModel("aiTranslateModel");
  if (!modelConfig) {
    throw new Error("请先在设置 → AI 服务中配置 AI 翻译模型");
  }
  const template =
    ConfigService.getReaderConfig("aiTranslatePrompt") ||
    KookitConfig.DefaultPrompts.aiTranslate;
  const results: string[] = [];
  for (const text of texts) {
    const prompt = renderAIPrompt(
      template,
      { from: from || "Automatic", to: to || "" },
      text
    );
    results.push(
      await requestAICompletion(modelConfig, prompt, {
        forceDisableThinking: true,
      })
    );
  }
  return { code: 200, data: { texts: results } };
};

export const localPolishTexts = async (
  texts: string[]
): Promise<{ code: number; data: { texts: string[] } }> => {
  const modelConfig = getConfiguredAIModel("aiPolishModel");
  if (!modelConfig) {
    throw new Error("请先在设置 → AI 服务中配置 AI 润色模型");
  }
  const template =
    ConfigService.getReaderConfig("aiPolishPrompt") || DEFAULT_AI_POLISH_PROMPT;
  const results: string[] = [];
  for (const text of texts) {
    const prompt = renderAIPrompt(template, {}, text);
    results.push(
      await requestAICompletion(modelConfig, prompt, {
        forceDisableThinking: true,
      })
    );
  }
  return { code: 200, data: { texts: results } };
};

export const localPolishText = async (text: string): Promise<string> => {
  const result = await localPolishTexts([text]);
  return result.data.texts[0] || "";
};