/**
 * gamevault.pricing@1 —— billMinutes 边界/取整/校验测试。
 *
 * 契约来源：spec.md「规则」PR-1..3 与「边界验收」表（refs/dsh/specs/gamevault.pricing/1）。
 *
 * 已知契约冲突（实现以 PR-2 公式为权威，见 CCR refs/dsh/ccr/gamevault.pricing/1）：
 * spec 边界表 `| 61／89／90 | ROUND_HALF_THEN_HOUR | 0 | 90／90／120 |` 的 90 分钟单元格写作 120，
 * 但 PR-2 公式 `h=floor(90/60)=1, r=90%60=30, r≤30 → 60h+30 = 90`。
 * 本文件仍覆盖该行（90 分钟），断言公式值 90，并把冲突显式记录在用例名与注释里。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { BILLING_POLICIES, billMinutes } from '../../server/domain/pricing.js';

const MS_PER_MINUTE = 60000;
const START_AT = 0;

/** @param {number} minutes */
function endAt(minutes) {
  return START_AT + minutes * MS_PER_MINUTE;
}

test('BILLING_POLICIES 与契约完全一致且顺序稳定', () => {
  assert.deepEqual(BILLING_POLICIES, ['ROUND_HALF_THEN_HOUR', 'ROUND_UP_HOUR', 'EXACT_MINUTE']);
});

// spec「边界验收」表逐行覆盖（每行一个独立用例）。
const BOUNDARY_ROWS = [
  { duration: 0, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 0, note: 'd=0 → 0' },
  { duration: 1, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 30, note: 'd=1 → 30' },
  { duration: 29, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 30, note: 'd=29 → 30' },
  { duration: 30, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 30, note: 'd=30 → 30' },
  { duration: 31, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 60, note: 'd=31 → 60' },
  { duration: 59, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 60, note: 'd=59 → 60' },
  { duration: 60, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 60, note: 'd=60 → 60' },
  { duration: 61, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 90, note: 'd=61 → 90' },
  { duration: 89, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 90, note: 'd=89 → 90' },
  {
    duration: 90,
    policy: 'ROUND_HALF_THEN_HOUR',
    min: 0,
    billed: 90,
    note: 'd=90 → 90（公式值；spec 表该单元格写 120，冲突见 CCR）',
  },
  { duration: 91, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 120, note: 'd=91 → 120' },
  { duration: 119, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 120, note: 'd=119 → 120' },
  { duration: 120, policy: 'ROUND_HALF_THEN_HOUR', min: 0, billed: 120, note: 'd=120 → 120' },
  { duration: 1, policy: 'ROUND_HALF_THEN_HOUR', min: 60, billed: 60, note: 'd=1, min=60 → 60' },
  { duration: 61, policy: 'ROUND_UP_HOUR', min: 0, billed: 120, note: 'd=61, ROUND_UP_HOUR → 120' },
  { duration: 30, policy: 'EXACT_MINUTE', min: 0, billed: 30, note: 'd=30, EXACT_MINUTE → 30' },
];

for (const row of BOUNDARY_ROWS) {
  test(`边界表：${row.note}`, () => {
    const result = billMinutes({
      start_at: START_AT,
      end_at: endAt(row.duration),
      policy: row.policy,
      min_bill_minutes: row.min,
    });
    assert.deepEqual(result, {
      duration_minutes: row.duration,
      billed_minutes: row.billed,
    });
  });
}

test('默认 policy=ROUND_HALF_THEN_HOUR 且默认 min_bill_minutes=0', () => {
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: endAt(61) }), {
    duration_minutes: 61,
    billed_minutes: 90,
  });
});

test('ROUND_HALF_THEN_HOUR：额外整点/半小时边界', () => {
  const cases = [
    [70, 90],
    [150, 150],
    [151, 180],
    [180, 180],
    [121, 150],
  ];
  for (const [duration, billed] of cases) {
    assert.deepEqual(
      billMinutes({
        start_at: START_AT,
        end_at: endAt(duration),
        policy: 'ROUND_HALF_THEN_HOUR',
        min_bill_minutes: 0,
      }),
      { duration_minutes: duration, billed_minutes: billed },
      `duration=${duration}`,
    );
  }
});

test('ROUND_UP_HOUR：整点向上取整', () => {
  const cases = [
    [0, 0],
    [1, 60],
    [30, 60],
    [59, 60],
    [60, 60],
    [61, 120],
    [120, 120],
    [121, 180],
  ];
  for (const [duration, billed] of cases) {
    assert.deepEqual(
      billMinutes({
        start_at: START_AT,
        end_at: endAt(duration),
        policy: 'ROUND_UP_HOUR',
        min_bill_minutes: 0,
      }),
      { duration_minutes: duration, billed_minutes: billed },
      `duration=${duration}`,
    );
  }
});

test('EXACT_MINUTE：精确到分钟', () => {
  const cases = [
    [0, 0],
    [1, 1],
    [30, 30],
    [61, 61],
    [90, 90],
    [120, 120],
  ];
  for (const [duration, billed] of cases) {
    assert.deepEqual(
      billMinutes({
        start_at: START_AT,
        end_at: endAt(duration),
        policy: 'EXACT_MINUTE',
        min_bill_minutes: 0,
      }),
      { duration_minutes: duration, billed_minutes: billed },
      `duration=${duration}`,
    );
  }
});

test('最低计费只作用于 duration>0：1/30/31 分钟都抬到 60', () => {
  for (const duration of [1, 30, 31]) {
    const result = billMinutes({
      start_at: START_AT,
      end_at: endAt(duration),
      policy: 'ROUND_HALF_THEN_HOUR',
      min_bill_minutes: 60,
    });
    assert.deepEqual(result, { duration_minutes: duration, billed_minutes: 60 });
  }
});

test('最低计费取 max：61 分钟公式 90，min=120 → 120', () => {
  assert.deepEqual(
    billMinutes({
      start_at: START_AT,
      end_at: endAt(61),
      policy: 'ROUND_HALF_THEN_HOUR',
      min_bill_minutes: 120,
    }),
    { duration_minutes: 61, billed_minutes: 120 },
  );
});

test('最低计费取 max：EXACT_MINUTE 10 分钟 + min=60 → 60', () => {
  assert.deepEqual(
    billMinutes({ start_at: START_AT, end_at: endAt(10), policy: 'EXACT_MINUTE', min_bill_minutes: 60 }),
    { duration_minutes: 10, billed_minutes: 60 },
  );
});

test('最低计费取 max：ROUND_UP_HOUR 61 分钟 120 + min=200 → 200', () => {
  assert.deepEqual(
    billMinutes({ start_at: START_AT, end_at: endAt(61), policy: 'ROUND_UP_HOUR', min_bill_minutes: 200 }),
    { duration_minutes: 61, billed_minutes: 200 },
  );
});

test('duration=0 时忽略最低计费：billed 恒为 0', () => {
  for (const min of [0, 60, 120]) {
    assert.deepEqual(
      billMinutes({ start_at: START_AT, end_at: endAt(0), min_bill_minutes: min }),
      { duration_minutes: 0, billed_minutes: 0 },
      `min=${min}`,
    );
  }
});

test('不足一分钟按 floor 截断：59999ms → 0 分钟，61000ms → 1 分钟', () => {
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: START_AT + 59999 }), {
    duration_minutes: 0,
    billed_minutes: 0,
  });
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: START_AT + 61000 }), {
    duration_minutes: 1,
    billed_minutes: 30,
  });
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: START_AT + 119999 }), {
    duration_minutes: 1,
    billed_minutes: 30,
  });
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: START_AT + 60000 }), {
    duration_minutes: 1,
    billed_minutes: 30,
  });
});

test('非零起点与跨日计时：23:00 → 次日 01:00 = 120 分钟', () => {
  const dayMs = 24 * 60 * MS_PER_MINUTE;
  const start = 5 * dayMs + 23 * 60 * MS_PER_MINUTE;
  const end = start + 120 * MS_PER_MINUTE;
  assert.deepEqual(billMinutes({ start_at: start, end_at: end }), {
    duration_minutes: 120,
    billed_minutes: 120,
  });
});

test('end_at < start_at：时长按 0（PR-1），不抛错且不计最低消费', () => {
  assert.deepEqual(
    billMinutes({
      start_at: endAt(30),
      end_at: endAt(1),
      policy: 'ROUND_UP_HOUR',
      min_bill_minutes: 60,
    }),
    { duration_minutes: 0, billed_minutes: 0 },
  );
});

test('start_at === end_at → 0 / 0', () => {
  assert.deepEqual(billMinutes({ start_at: endAt(10), end_at: endAt(10) }), {
    duration_minutes: 0,
    billed_minutes: 0,
  });
});

test('输出均为非负整数，且不修改入参', () => {
  const input = { start_at: START_AT, end_at: endAt(91), policy: 'ROUND_HALF_THEN_HOUR', min_bill_minutes: 0 };
  const snapshot = { ...input };
  const result = billMinutes(input);
  assert.equal(Number.isInteger(result.duration_minutes), true);
  assert.equal(Number.isInteger(result.billed_minutes), true);
  assert.ok(result.duration_minutes >= 0);
  assert.ok(result.billed_minutes >= 0);
  assert.deepEqual(input, snapshot);
});

test('input 允许携带多余字段（只读声明字段）', () => {
  const result = billMinutes({
    start_at: START_AT,
    end_at: endAt(61),
    policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 0,
    id: 'row-1',
    status: 'ACTIVE',
    note: '多余字段',
  });
  assert.deepEqual(result, { duration_minutes: 61, billed_minutes: 90 });
});

// ---- 非法输入：TypeError，消息含字段名 ----

test('缺字段/非对象入参抛 TypeError 且消息含字段名', () => {
  assert.throws(() => billMinutes(), { name: 'TypeError', message: /start_at/ });
  assert.throws(() => billMinutes({ end_at: endAt(1) }), { name: 'TypeError', message: /start_at/ });
  assert.throws(() => billMinutes({ start_at: START_AT }), { name: 'TypeError', message: /end_at/ });
  assert.throws(() => billMinutes({ start_at: null, end_at: endAt(1) }), {
    name: 'TypeError',
    message: /start_at/,
  });
});

test('start_at / end_at 非 number / NaN / Infinity / 小数 / 负数均抛 TypeError', () => {
  const badStarts = ['0', NaN, Infinity, -Infinity, 1.5, -1];
  for (const bad of badStarts) {
    assert.throws(() => billMinutes({ start_at: bad, end_at: endAt(10) }), {
      name: 'TypeError',
      message: /start_at/,
    });
  }
  const badEnds = ['60000', NaN, Infinity, -Infinity, 1.5, -1];
  for (const bad of badEnds) {
    assert.throws(() => billMinutes({ start_at: START_AT, end_at: bad }), {
      name: 'TypeError',
      message: /end_at/,
    });
  }
});

test('未知 policy 抛 TypeError 且消息含 policy（即使 duration=0 也校验）', () => {
  for (const policy of ['ROUND_HALF', 'half_hour', '', null, 1, {}]) {
    assert.throws(
      () => billMinutes({ start_at: START_AT, end_at: endAt(61), policy }),
      { name: 'TypeError', message: /policy/ },
    );
    assert.throws(
      () => billMinutes({ start_at: START_AT, end_at: endAt(0), policy }),
      { name: 'TypeError', message: /policy/ },
    );
  }
  // 显式 undefined = 未提供，走默认策略，合法。
  assert.deepEqual(billMinutes({ start_at: START_AT, end_at: endAt(61), policy: undefined }), {
    duration_minutes: 61,
    billed_minutes: 90,
  });
});

test('min_bill_minutes 非整数/负数/字符串/null 抛 TypeError', () => {
  for (const min of [-1, 1.5, NaN, Infinity, '60', null]) {
    assert.throws(
      () => billMinutes({ start_at: START_AT, end_at: endAt(61), min_bill_minutes: min }),
      { name: 'TypeError', message: /min_bill_minutes/ },
    );
  }
});
