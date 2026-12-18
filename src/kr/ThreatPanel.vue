<script setup>
// 위협 피드·취약점 패널 (계획서 7.7 ①). 왼쪽 패널 스택에 Teleport로 들어가
// Data Layers·Tools와 같은 RailPanel이 된다: 레일 아이콘·접기·한 번에 하나만
// 열기를 원본 PanelChrome이 그대로 맡는다.
// 모든 외부 텍스트는 {{ }}로만 넣는다 (v-html 금지): IOC·공지 제목은 남이 쓴 글이다.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import RailPanel from '../ui/rail/RailPanel.vue';
import {
  ageText,
  fetchThreatPanel,
  kevRows,
  kisaRows,
  malwareCounts,
  statusLine,
  topCounts,
} from './threatPanelModel.js';

const REFRESH_MS = 10 * 60_000;
const data = ref({ kev: null, kisa: null, iocs: null, countries: null });
const now = ref(Date.now());
let timer = null;
let controller = null;

async function refresh() {
  controller?.abort();
  controller = new AbortController();
  try {
    data.value = await fetchThreatPanel({ signal: controller.signal });
    now.value = Date.now();
  } catch {
    // 중단된 요청: 다음 주기에 다시 받는다.
  }
}
onMounted(() => {
  refresh();
  timer = setInterval(refresh, REFRESH_MS);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  controller?.abort();
});

const kev = computed(() => kevRows(data.value.kev));
const kisa = computed(() => kisaRows(data.value.kisa));
const countries = computed(() => topCounts(data.value.countries?.counts));
const malware = computed(
  () => topCounts(malwareCounts(data.value.iocs), 5).rows,
);
const meta = (entry) =>
  [statusLine(entry), ageText(entry?.fetchedAt, now.value)]
    .filter(Boolean)
    .join(' · ');
</script>

<template>
  <Teleport to="#left-panel-stack">
    <RailPanel
      id="kr-threat-panel"
      start-collapsed
      title="위협 피드·취약점"
      hint="CISA KEV, KISA 보호나라, abuse.ch ThreatFox"
      scroll
    >
      <section class="kr-threat-section" aria-label="CISA KEV">
        <h3 class="data-layer-group-heading">CISA KEV 최근 추가</h3>
        <p class="kr-threat-meta">{{ meta(data.kev) }}</p>
        <ol class="kr-threat-list">
          <li v-for="row in kev" :key="row.id">
            <a
              v-if="row.href"
              :href="row.href"
              target="_blank"
              rel="noopener noreferrer"
              >{{ row.id }}</a
            >
            <span v-else>{{ row.id }}</span>
            <span class="kr-threat-date">{{ row.date }}</span>
            <span v-if="row.ransomware" class="kr-threat-tag">랜섬웨어</span>
            <div class="kr-threat-sub">{{ row.name || row.title }}</div>
          </li>
        </ol>
      </section>

      <section class="kr-threat-section" aria-label="KISA 보안공지">
        <h3 class="data-layer-group-heading">KISA 보안공지</h3>
        <p class="kr-threat-meta">{{ meta(data.kisa) }}</p>
        <ol class="kr-threat-list">
          <li v-for="row in kisa" :key="row.id">
            <a
              v-if="row.href"
              :href="row.href"
              target="_blank"
              rel="noopener noreferrer"
              >{{ row.title }}</a
            >
            <span v-else>{{ row.title }}</span>
            <span class="kr-threat-date">{{ row.date }}</span>
          </li>
        </ol>
      </section>

      <section class="kr-threat-section" aria-label="ThreatFox">
        <h3 class="data-layer-group-heading">ThreatFox IOC (최근 24시간)</h3>
        <p class="kr-threat-meta">
          {{ meta(data.iocs)
          }}<template v-if="data.iocs?.count">
            · {{ data.iocs.count }}건</template
          >
        </p>
        <template v-if="data.iocs?.count">
          <h4 class="kr-threat-sub-heading">악성코드 상위</h4>
          <ol class="kr-threat-list">
            <li v-for="row in malware" :key="row.key"
              >{{ row.key }}
              <span class="kr-threat-date">{{ row.count }}</span></li
            >
          </ol>
          <h4 class="kr-threat-sub-heading">국가별 (IP IOC)</h4>
          <ol class="kr-threat-list">
            <li v-for="row in countries.rows" :key="row.key"
              >{{ row.key }}
              <span class="kr-threat-date">{{ row.count }}</span></li
            >
          </ol>
          <p class="kr-threat-meta"
            >국가 미상 {{ countries.unknown }}건 (GeoIP 연결 전)</p
          >
        </template>
      </section>
    </RailPanel>
  </Teleport>
</template>

<style scoped>
.kr-threat-section {
  margin-bottom: 12px;
}
.kr-threat-meta {
  margin: 2px 0 6px;
  font-size: 11px;
  opacity: 0.7;
}
.kr-threat-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
}
.kr-threat-list li {
  margin-bottom: 4px;
}
.kr-threat-list a {
  color: inherit;
}
.kr-threat-date {
  margin-left: 6px;
  opacity: 0.6;
}
.kr-threat-tag {
  margin-left: 6px;
  padding: 0 4px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-size: 10px;
}
.kr-threat-sub {
  opacity: 0.75;
}
.kr-threat-sub-heading {
  margin: 6px 0 2px;
  font-size: 11px;
}
</style>

<style>
/* Tools 패널(#utilities-panel)과 같은 자리 규칙: 레일이 나눠 준 높이 안에서 스크롤. */
#kr-threat-panel {
  --panel-expanded-width: 300px;
  width: var(--panel-expanded-width);
}
#kr-threat-panel .panel-glow {
  display: none;
}
.kr-threat-panel-inner {
  position: relative;
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: var(--panel-radius);
  padding: 14px 16px 12px;
  backdrop-filter: var(--glass-backdrop);
  -webkit-backdrop-filter: var(--glass-backdrop);
  box-shadow: var(--glass-elevation);
  max-height: min(
    620px,
    calc(100vh - var(--left-stack-top) - var(--left-stack-gap) - 36px)
  );
  display: flex;
  flex-direction: column;
  min-height: 0;
}
#left-panel-stack > #kr-threat-panel:not(.collapsed) {
  box-sizing: border-box;
  flex: 0 1 var(--left-panel-allocated-height, auto);
  height: var(--left-panel-allocated-height, auto);
  max-height: var(--left-panel-allocated-height, 100%);
}
#left-panel-stack.layout-tail > #kr-threat-panel:not(.collapsed) {
  flex: 0 0 var(--left-panel-allocated-height);
}
#left-panel-stack > #kr-threat-panel:not(.collapsed) .kr-threat-panel-inner {
  height: 100%;
  max-height: 100%;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
</style>
