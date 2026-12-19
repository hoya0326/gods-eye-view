# Korean (`ko`)

Catalog: `src/i18n/locales/ko.json`. General rules: [TRANSLATORS.md](../TRANSLATORS.md).

## Style

- Sentences use the polite 합니다／하세요 forms: 「키를 저장했습니다」, 「다시 시도하세요」. Labels, buttons and HUD chips are short nouns or noun phrases with no final period: 「다시 시도」, 「저장」, 「실시간」, 「꺼짐」.
- Korean has no case: an UPPERCASE English label becomes the same short Korean label. Codes, units and names stay in their own case (HDG, ADS-B, km).
- Particles after a `{placeholder}` use the paired form, because the value is not known: 「{layer}을(를) 켜세요」, 「{name}이(가)」, 「{name}은(는)」, 「{place}(으)로 이동」. Direction words all end in 쪽, so 「{direction}으로」 is safe.
- Ordinals are 「{number}번째」; "{i} of {n}" is 「{n}개 중 {i}번째」.
- Keep `·` as the HUD separator, `…` for an ellipsis and `—`, `→`, `↗` as in English. Quotes in running text use “ ”.
- Key names keep their own case: Tab, Enter, Space (스페이스 in sentences), Esc.
- Product, provider and dataset names stay in Latin script: Google Maps, Cesium ion, OpenSky, CelesTrak, NASA FIRMS, Sentinel-2, Gemini, YouTube. Nepal place names are written in Hangul (보테코시).

## Numbers, units and dates

- Units: km, m, km/h, m/s, kt, ft, mph, hPa, MW, dB, °, % stay as written, with the English spacing (「250 km」, 「{frp} MW」). These are listed under `ko` in `src/i18n/same-as-english.json`.
- Time units are Korean words written straight after the number: 초, 분, 시간, 일 (「5분 전」, 「{n}시간」). `formatQuantity` drops the space before a Hangul unit word, as it does for Japanese; `Intl.RelativeTimeFormat('ko')` already writes 「5분 전」.
- Counters follow the thing counted: 대 (aircraft, cameras, vehicles), 척 (ships), 개 (satellites, generic), 곳 (sites), 건 (records, events), 회 (runs). Put the counter after the number: 「항공기 {n}대」, 「선박 {n}척」.
- Number ranges use ~ in prose (「{min}~{max} km」) and keep the en dash in fixed ranges copied from English.
- Dates come from `Intl` and read year first: 2026년 8월 26일. HUD hemisphere letters stay N, S, E, W.

## Plurals

`Intl.PluralRules('ko')` has one category, `other`: a `tn()` entry has only that form.

## Glossary

| English                             | 한국어                   |
| ----------------------------------- | ------------------------ |
| layer / data layer                  | 레이어 / 데이터 레이어   |
| feed                                | 피드                     |
| source / data source                | 출처 / 데이터 출처       |
| LIVE (status)                       | 실시간                   |
| unavailable                         | 사용 불가                |
| retry / try again                   | 다시 시도                |
| key (API key) / POWER UP            | 키(API 키) / 파워업      |
| Provider Settings                   | 제공자 설정              |
| globe / map                         | 지구본 / 지도            |
| aircraft / flight / military        | 항공기 / 항공편 / 군용기 |
| vessel, ship                        | 선박                     |
| satellite / pass                    | 위성 / 통과              |
| contact (tracked object)            | 접촉 대상                |
| swath / reach (imaging)             | 관측폭 / 도달 범위       |
| nadir / off-nadir                   | 천저 / 비천저            |
| cockpit                             | 조종석                   |
| Context (panel)                     | 주변 정보                |
| Inspect                             | 살펴보기                 |
| pin / dock                          | 고정 / 도킹              |
| scene / shot / Stories              | 장면 / 숏 / 스토리       |
| Visual (panel) / look               | 화면 / 화면 효과         |
| Street Level                        | 거리 뷰                  |
| Recent Imagery                      | 최근 영상                |
| telemetry                           | 원격 측정                |
| voice (assistant)                   | 음성                     |
| frame (bring into view)             | 화면에 담기              |
| workflow / run                      | 워크플로 / 실행          |
| HDG / BRG / CRS / FOV / TLE / NORAD | as written (HUD codes)   |
