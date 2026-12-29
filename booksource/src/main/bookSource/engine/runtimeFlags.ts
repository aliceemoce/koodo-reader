/**
 * 书源引擎运行期开关（对齐 Legado SearchModel.allowWebView = !largeSourcePool）。
 *
 * 大源池（>30 个书源）批量搜索时禁用 AnalyzeUrl 的 webView/webJs 路径，
 * 改走 HTTP 请求，避免为 3000+ 源打开隐藏 WebView 并弹出页面 JS 对话框/阻塞搜索。
 */
let webViewAllowed = true;

export function setWebViewAllowed(allowed: boolean): void {
  webViewAllowed = allowed;
}

export function isWebViewAllowed(): boolean {
  return webViewAllowed;
}
