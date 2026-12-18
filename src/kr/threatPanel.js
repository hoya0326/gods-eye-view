import { createApp } from 'vue';
import { applicationPinia } from '../ui/vueRuntime.js';
import { applicationI18n } from '../ui/i18n.js';
import ThreatPanel from './ThreatPanel.vue';

/**
 * 위협 피드·취약점 패널을 왼쪽 패널 스택에 붙인다. mountApplicationViews 뒤,
 * PanelChrome이 패널을 모으기 전에 불러야 한다. Data Layers 뷰가 없는
 * 페이지에서는 아무것도 하지 않는다.
 * @param {Document} [doc]
 * @returns {?import('vue').App}
 */
export function mountKrThreatPanel(doc = globalThis.document) {
  if (!doc?.getElementById?.('left-panel-stack')) return null;
  // 패널 자체는 Teleport로 스택에 들어가고, 이 빈 host는 앱의 자리만 잡는다.
  const host = doc.createElement('div');
  host.hidden = true;
  doc.body.append(host);
  const app = createApp(ThreatPanel)
    .use(applicationPinia())
    .use(applicationI18n());
  app.mount(host);
  return app;
}
