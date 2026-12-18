import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAge,
  statusMessage,
  strikeAlpha,
  strikeCard,
  strikePoint,
} from './lightningModel.js';

const NOW = Date.UTC(2026, 6, 12, 6, 40);
const strike = (minutesAgo, props) => ({
  id: '1:654866',
  lat: 35.161,
  lon: 126.851,
  time: new Date(NOW - minutesAgo * 60000).toISOString(),
  props,
});

test('오래될수록 흐려지고 1시간이 지나면 그리지 않는다', () => {
  assert.equal(strikeAlpha(0), 1);
  assert.ok(Math.abs(strikeAlpha(30 * 60000) - 0.575) < 1e-9);
  assert.ok(Math.abs(strikeAlpha(60 * 60000) - 0.15) < 1e-9);
  assert.equal(strikePoint(strike(61, { polarity: '+' }), NOW), null);
});

test('극성에 따라 색이 다르고 구름방전은 작게', () => {
  const plus = strikePoint(
    strike(0, { polarity: '+', lgtType: 'ground' }),
    NOW,
  );
  const minus = strikePoint(
    strike(0, { polarity: '-', lgtType: 'cloud' }),
    NOW,
  );
  assert.equal(plus.id, 'kr-lightning:1:654866');
  assert.notDeepEqual(plus.color.slice(0, 3), minus.color.slice(0, 3));
  assert.equal(plus.color[3], 1);
  assert.ok(minus.pixelSize < plus.pixelSize);
});

test('카드: 발생 시각(KST), 강도, 극성, 데이터 나이', () => {
  const card = strikeCard(
    strike(10, { intensity: -21.4, polarity: '-', lgtType: 'ground' }),
    { fetchedAt: new Date(NOW - 3 * 60000).toISOString(), now: NOW },
  );
  assert.equal(card.title, '낙뢰 · 대지방전');
  assert.match(card.details[0], /15:30:00/);
  assert.match(card.details[0], /10분 전/);
  assert.equal(card.details[1], '강도 -21.4 kA');
  assert.equal(card.details[2], '극성 음(−)');
  assert.equal(card.details[3], '데이터 나이 3분 전');
  assert.equal(formatAge(72 * 60000), '1시간 12분 전');
});

test('empty와 error는 다른 문구', () => {
  assert.equal(statusMessage({ status: 'ok', fetchedAt: 'x' }), null);
  assert.equal(
    statusMessage({ status: 'empty', fetchedAt: null }),
    '불러오는 중',
  );
  assert.notEqual(
    statusMessage({ status: 'empty', fetchedAt: 'x' }),
    statusMessage({ status: 'error' }),
  );
  assert.equal(
    statusMessage({ status: 'weird' }),
    statusMessage({ status: 'error' }),
  );
});
