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

type AIModelSlotKey =
  | "aiTranslateModel"
  | "aiDictModel"
  | "aiPolishModel"
  | "aiAssistanceModel";

export const getAnyConfiguredAIModel = (
  preferred: AIModelSlotKey[]
): ResolvedAIModelConfig | null => {
  for (const slot of preferred) {
    const model = getConfiguredAIModel(slot);
    if (model) return model;
  }
  return null;
};

export const extractJSONBlock = (text: string): any => {
  if (!text) return null;
  const cleaned = String(text)
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through to bracket scanning
  }
  const firstArr = cleaned.indexOf("[");
  const firstObj = cleaned.indexOf("{");
  let start = -1;
  let open = "";
  let close = "";
  if (firstArr >= 0 && (firstObj < 0 || firstArr < firstObj)) {
    start = firstArr;
    open = "[";
    close = "]";
  } else if (firstObj >= 0) {
    start = firstObj;
    open = "{";
    close = "}";
  }
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
};

const toOptionalNumber = (value: any): number | undefined => {
  if (typeof value === "number" && !Number.isNaN(value)) return value;
  const matched = String(value ?? "").match(/\d+/);
  return matched ? parseInt(matched[0], 10) : undefined;
};

const normalizeWordDefinition = (raw: any, lang: string): any | null => {
  if (!raw || typeof raw !== "object") return null;
  const enMeaning = String(
    raw.meaning ?? raw.en_meaning ?? raw.definition ?? raw.en ?? ""
  ).trim();
  const cnMeaning = String(
    raw.cn_meaning ?? raw.cnMeaning ?? raw.zh_meaning ?? raw.chinese ?? ""
  ).trim();
  if (lang === "zh") {
    const simplified = String(
      raw.simplified ?? raw.word ?? raw.term ?? raw.text ?? ""
    ).trim();
    if (!simplified) return null;
    return {
      simplified,
      traditional: String(raw.traditional ?? simplified).trim() || simplified,
      pinyin: String(raw.pinyin ?? raw.pronunciation ?? "").trim(),
      meaning: enMeaning,
      cn_meaning: cnMeaning,
      level: toOptionalNumber(raw.level),
    };
  }
  const word = String(
    raw.word ?? raw.term ?? raw.text ?? raw.simplified ?? ""
  ).trim();
  if (!word) return null;
  if (lang === "ja") {
    return {
      word,
      furigana: String(raw.furigana ?? raw.reading ?? raw.kana ?? "").trim(),
      romaji: String(raw.romaji ?? "").trim(),
      meaning: enMeaning,
      cn_meaning: cnMeaning,
      level: toOptionalNumber(raw.level),
    };
  }
  return {
    word,
    pronunciation: String(
      raw.pronunciation ?? raw.phonetic ?? raw.ipa ?? ""
    ).trim(),
    meaning: enMeaning,
    cn_meaning: cnMeaning,
    level: toOptionalNumber(raw.level),
  };
};

export const localWordDefinitions = async (
  texts: string[],
  level: string,
  lang: string
): Promise<{ code: number; data: { results: { text: string; words: any[] }[] } }> => {
  const modelConfig = getAnyConfiguredAIModel([
    "aiDictModel",
    "aiTranslateModel",
    "aiAssistanceModel",
  ]);
  if (!modelConfig) {
    throw new Error("请先在设置 → AI 服务中配置 AI 词典模型");
  }
  const langName = lang === "zh" ? "中文" : lang === "ja" ? "日语" : "英语";
  const fieldSpec =
    lang === "zh"
      ? '{"simplified":"简体词","traditional":"繁体词","pinyin":"拼音","meaning":"English definition","cn_meaning":"中文释义","level":3}'
      : lang === "ja"
        ? '{"word":"词","furigana":"假名","romaji":"罗马音","meaning":"English definition","cn_meaning":"中文释义","level":3}'
        : '{"word":"word","pronunciation":"/音标/","meaning":"English definition","cn_meaning":"中文释义","level":"CET4"}';
  const results: { text: string; words: any[] }[] = [];
  for (const text of texts) {
    if (!text || !String(text).trim()) {
      results.push({ text, words: [] });
      continue;
    }
    const prompt =
      `你是专业的语言词典助手。请从下面这段${langName}文本中挑选难度高于 ${level} 的生词或难词（最多 15 个），为每个词给出简明释义。\n` +
      `只输出一个 JSON 数组，不要输出 Markdown 代码块或任何解释。字段格式：${fieldSpec}\n` +
      `文本：\n${text}`;
    let words: any[] = [];
    try {
      const content = await requestAICompletion(modelConfig, prompt, {
        forceDisableThinking: true,
      });
      const parsed = extractJSONBlock(content);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.words)
          ? parsed.words
          : [];
      words = list
        .map((item: any) => normalizeWordDefinition(item, lang))
        .filter(Boolean);
    } catch (error) {
      console.error("local word definition failed:", error);
      words = [];
    }
    results.push({ text, words });
  }
  return { code: 200, data: { results } };
};

export const localAnalyzeBookTitle = async (
  title: string
): Promise<{ code: number; data: { name: string; author: string } }> => {
  const modelConfig = getAnyConfiguredAIModel([
    "aiAssistanceModel",
    "aiTranslateModel",
    "aiDictModel",
  ]);
  if (!modelConfig) {
    throw new Error("请先在设置 → AI 服务中配置 AI 辅助模型");
  }
  const prompt =
    `请从下面这个文件名中识别书名与作者。只输出 JSON 对象，不要输出任何解释或 Markdown 代码块，格式：{"name":"书名","author":"作者"}；无法识别作者时 author 留空字符串。\n` +
    `文件名：${title}`;
  const content = await requestAICompletion(modelConfig, prompt, {
    forceDisableThinking: true,
  });
  const parsed = extractJSONBlock(content);
  if (!parsed || !parsed.name) {
    throw new Error("未能识别书名");
  }
  return {
    code: 200,
    data: {
      name: String(parsed.name).trim(),
      author: String(parsed.author ?? "").trim(),
    },
  };
};

export const localSplitSentences = async (
  items: { text: string; index: number }[]
): Promise<{
  code: number;
  data: { sentences: { text: string; role: string }[] };
}> => {
  const modelConfig = getAnyConfiguredAIModel([
    "aiAssistanceModel",
    "aiTranslateModel",
    "aiDictModel",
  ]);
  const sentences: { text: string; role: string }[] = [];
  const allowedRoles = ["narrator", "male", "female", "child"];
  if (!modelConfig) {
    return {
      code: 200,
      data: {
        sentences: items.map((item) => ({ text: item.text, role: "narrator" })),
      },
    };
  }
  let batch: { text: string }[] = [];
  let batchSize = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const lines = batch
      .map((item, i) => `${i + 1}. ${item.text}`)
      .join("\n");
    const prompt =
      `请判断下面每一句在小说朗读中应该由谁来说：旁白 narrator、男声 male、女声 female、童声 child。\n` +
      `只输出一个 JSON 数组，长度必须等于句子数量（${batch.length}），每个元素是 narrator/male/female/child 之一，按句子顺序排列，不要输出任何解释。\n` +
      `句子：\n${lines}`;
    let roles: string[] = [];
    try {
      const content = await requestAICompletion(modelConfig, prompt, {
        forceDisableThinking: true,
      });
      const parsed = extractJSONBlock(content);
      if (Array.isArray(parsed)) {
        roles = parsed.map((item: any) => {
          const role = typeof item === "string" ? item : item?.role;
          return allowedRoles.includes(String(role))
            ? String(role)
            : "narrator";
        });
      }
    } catch (error) {
      console.error("local split sentence failed:", error);
    }
    batch.forEach((item, i) => {
      sentences.push({ text: item.text, role: roles[i] || "narrator" });
    });
    batch = [];
    batchSize = 0;
  };
  for (const item of items) {
    batch.push({ text: item.text });
    batchSize += String(item.text).length;
    if (batch.length >= 20 || batchSize >= 3000) {
      await flush();
    }
  }
  await flush();
  return { code: 200, data: { sentences } };
};

export const localPolishText = async (text: string): Promise<string> => {
  const result = await localPolishTexts([text]);
  return result.data.texts[0] || "";
};