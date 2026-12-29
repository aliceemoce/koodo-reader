/**
 * 隐藏书源 WebView 预加载脚本。
 * 对齐 Legado Android BackstageWebView（未实现 WebChromeClient 对话框）：忽略页面 alert/confirm/prompt，
 * 防止部分站点脚本 alert("搜索间隔: 30 秒") 等弹出原生窗口阻塞 3000+ 书源批量搜索。
 */
(() => {
  try {
    const noop = () => undefined;
    Object.defineProperty(window, "alert", {
      value: noop,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(window, "confirm", {
      value: () => false,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(window, "prompt", {
      value: () => null,
      writable: true,
      configurable: true,
    });
  } catch {
    try {
      window.alert = () => undefined;
      window.confirm = () => false;
      window.prompt = () => null;
    } catch {
      // 忽略只读环境
    }
  }
})();
