/**
 * 简体/繁体转换。Koodo 不随包携带 opencc 原生依赖，
 * 书源引擎里仅用于书源的简繁规则，这里保持原样返回，不改变正文。
 */
export function convertTextOpenCc(text: string, _config: string): string {
  return text;
}
