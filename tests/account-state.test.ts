import assert from 'node:assert/strict';
import test from 'node:test';
const observed_at = '2026-10-26T03:04:05Z';
const fixture = async (url: string | URL | Request) => {
  const path = String(url);
  return Response.json(path.includes('/balance') ? { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -3, observed_at }
    : path.includes('/billing') ? { schema_version: 1, effective_rate_multiplier: 0.8, observed_at }
    : { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 0.8,
      data: [{ id: 'known', available: true, billing_mode: 'token', estimated: true, input: 2, output: 3, cache_read: null, cache_write: 0 }] });
};
test('选模同时显示价卡Key与模型倍率，不重复乘已含倍率的价格', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], async (url) => {
    const response = await fixture(url); const data = await response.json();
    if (data.data) { data.effective_rate_multiplier = 0.6; data.data[0].price_multiplier = 1.5; }
    return Response.json(data);
  });
  const label = state.priceLabel('known');
  assert.match(label, /Key 0\.6×/);
  assert.match(label, /模型 1\.5×/);
  assert.match(label, /in 2 out 3 cache R\/W \?\/0/);
  assert.match(label, /已含倍率/);
  assert.equal(state.snapshot().pricing.value?.data[0].input, 2);
});

test('显式零倍率不丢失，缺失模型倍率保持未知而非默认1', async () => {
  const { AccountState } = await import('../src/account-state.js');
  for (const multiplier of [0, undefined]) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], async (url) => {
      const response = await fixture(url); const data = await response.json();
      if (data.data) { data.effective_rate_multiplier = 0; data.data[0].price_multiplier = multiplier; }
      return Response.json(data);
    });
    const label = state.priceLabel('known');
    assert.match(label, /Key 0×/); assert.ok(label.includes(`模型 ${multiplier ?? '?'}×`));
    assert.match(label, /in 2 out 3/);
  }
});

test('billing_mode是契约字符串而非插件推测枚举，available真且标准单位则展示后端估算', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], async (url) => {
    const response = await fixture(url); const data = await response.json();
    if (data.data) data.data[0].billing_mode = 'token';
    return Response.json(data);
  });
  assert.match(state.priceLabel('known'), /估算.*in 2.*out 3/);
});

test('不可用价卡按固定枚举本地化，未知原因不回显服务端文本', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const reasons = {
    invalid_model_id: '模型ID无效', model_not_available: '模型不可用或未授权',
    route_dependent: '价格取决于路由', account_dependent: '价格取决于账号',
    non_token_billing: '非token计费', pricing_missing: '缺少定价',
    pricing_incomplete: '定价不完整', pricing_invalid: '定价无效',
  };
  for (const reason of [...Object.keys(reasons), 'fixture-secret', '\x1b[31mfixture-secret', 'constructor', '__proto__']) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], async (url) => {
      const response = await fixture(url); const body = await response.json();
      if (body.data) Object.assign(body.data[0], { available: false, reason, input: null, output: null, cache_read: null, cache_write: null });
      return Response.json(body);
    });
    const label = state.priceLabel('known');
    const expected = Object.hasOwn(reasons, reason) ? reasons[reason as keyof typeof reasons] : '原因未知';
    assert.ok(label.includes(expected), label);
    assert.ok(!label.includes(reason), label);
    assert.ok(!label.includes('USD/M'));
    assert.ok(!label.includes('fixture-secret'));
    assert.ok(!label.includes('\x1b'));
  }
});

test('仅展示顶层已知条件的固定文本，条件缺失或未知不得假称standard短上下文', async () => {
  const { AccountState } = await import('../src/account-state.js');
  for (const conditions of [undefined, [], ['fixture-private-condition'], ['standard_tier', 'short_context', 'default_reasoning', '\x1b[31mprivate']]) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], async (url) => {
      const response = await fixture(url); const body = await response.json();
      if (body.data) body.conditions = conditions;
      return Response.json(body);
    });
    const label = state.priceLabel('known');
    if (conditions?.includes('standard_tier')) {
      assert.match(label, /standard.*短上下文/); assert.match(label, /默认reasoning/);
    } else {
      assert.match(label, /条件未知/); assert.ok(!label.includes('standard')); assert.ok(!label.includes('短上下文'));
    }
    assert.ok(!label.includes('private')); assert.ok(!label.includes('\x1b'));
  }
});

test('价格刷新期间目录变化不能保留已删除模型的旧价卡标签', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], fixture);
  await state.refresh([], fixture);
  assert.equal(state.snapshot().pricing.value?.data.length, 0);
  assert.match(state.priceLabel('known'), /不可用/);
});

test('404后端未支持和available=false不可伪装免费；状态栏保持精简且更新时间明确', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], fixture);
  assert.ok(state.statusLabel().length <= 78, state.statusLabel());
  assert.match(state.statusLabel(), /03:04:05Z/);
  await state.refresh(['known'], async () => new Response('', { status: 404 }));
  assert.match(state.statusLabel(), /后端未支持/); assert.match(state.priceLabel('known'), /后端未支持/);
  state.identify('b', 'https://example.invalid/v1');
  await state.refresh(['known'], async () => new Response('', { status: 404 }));
  assert.match(state.statusLabel(), /后端未支持/); assert.ok(!state.statusLabel().includes('USD 0'));
  await state.refresh(['known'], async (url) => {
    if (!String(url).includes('/pricing')) return fixture(url);
    return Response.json({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at,
      effective_rate_multiplier: 1, data: [{ id: 'known', available: false, billing_mode: 'per_request', estimated: true,
        input: 0, output: 0, cache_read: 0, cache_write: 0 }] });
  });
  assert.match(state.priceLabel('known'), /价格不可用/);
});

test('无分组Key的billing独立403不能清空余额200，空目录清除旧价卡', async () => {
  const { AccountState } = await import('../src/account-state.js');
  for (const balanceFirst of [true, false]) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], fixture);
    await state.refresh([], async (url) => {
      const isBalance = String(url).endsWith('/balance');
      if (isBalance !== balanceFirst) await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(isBalance || String(url).endsWith('/billing'), '空目录不得查询pricing');
      return isBalance
        ? Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -6, observed_at })
        : Response.json({ error: { code: 'GROUP_REQUIRED', message: 'fixture-private-error' } }, { status: 403 });
    });
    const snapshot = state.snapshot();
    assert.equal(snapshot.balance.value?.balance, -6);
    assert.equal(snapshot.balance.stale, false);
    assert.deepEqual(snapshot.billing, { stale: false, error: 'permission' });
    assert.deepEqual(snapshot.pricing.value?.data, []);
    assert.match(state.statusLabel(), /USD -6.*Key 认证\/权限失败/);
    assert.ok(!state.statusLabel().includes('0.8'));
    assert.ok(!state.statusLabel().includes('fixture-private-error'));
    assert.match(state.priceLabel('known'), /不可用/);
  }
});

test('各接口403只清自身旧值；全体拒绝及401及时清理且晚到响应不能复活', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const names = ['balance', 'billing', 'pricing'] as const;
  for (const denied of [['billing', 'pricing'], ['balance'], [...names]]) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], fixture);
    await state.refresh(['known'], async (url) => denied.some((name) => String(url).includes(`/${name}`))
      ? new Response('', { status: 403 }) : fixture(url));
    const snapshot = state.snapshot();
    for (const name of names) {
      if (denied.includes(name)) assert.deepEqual(snapshot[name], { stale: false, error: 'permission' });
      else assert.ok(snapshot[name].value, `${name}权限成功应独立保留`);
    }
    if (denied.includes('pricing')) assert.ok(!state.priceLabel('known').includes('in 2'));
  }
  for (const rejected of names) {
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], fixture);
    const releases: (() => void)[] = [];
    const pending = state.refresh(['known'], async (url) => {
      if (String(url).includes(`/${rejected}`)) return new Response('', { status: 401 });
      return new Promise<Response>((resolve) => releases.push(() => { void fixture(url).then(resolve); }));
    });
    await pending;
    for (const slot of Object.values(state.snapshot())) assert.deepEqual(slot, { stale: false, error: 'auth' });
    for (const release of releases) release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const slot of Object.values(state.snapshot())) assert.equal(slot.value, undefined);
  }
});

test('独立403后换身份与端点，失败的新端点不能保留旧钱包', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], fixture);
  const releases: (() => void)[] = [];
  const old = state.refresh(['known'], async (url) => new Promise<Response>((resolve) => releases.push(() => {
    if (String(url).endsWith('/balance')) void fixture(url).then(resolve);
    else resolve(new Response('', { status: 403 }));
  })));
  state.identify('b', 'https://example.invalid/other/v1');
  await state.refresh(['known'], async () => new Response('', { status: 500 }));
  for (const release of releases) release(); await old;
  for (const slot of Object.values(state.snapshot())) assert.equal(slot.value, undefined);
  assert.ok(!state.statusLabel().includes('USD -3'));
  state.identify('a', 'https://example.invalid/v1');
  for (const slot of Object.values(state.snapshot())) assert.equal(slot.value, undefined);
});

for (const pricingStatus of [200, 500, 401]) {
  test(`目录撤销价卡后迟到pricing ${pricingStatus}不得恢复报价或覆盖撤销；401仍全局失效`, async () => {
    const { AccountState } = await import('../src/account-state.js');
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    await state.refresh(['known'], fixture);
    let release!: (response: Response) => void;
    let signal!: AbortSignal;
    let releaseBalance: ((response: Response) => void) | undefined;
    const pending = state.refresh(['known'], async (url, init) => {
      // 已完成请求会解除取消订阅；401取消检查必须观察尚在途的钱包。
      if (pricingStatus === 401 && String(url).endsWith('/balance')) {
        signal = init!.signal!;
        return new Promise<Response>((resolve) => { releaseBalance = resolve; });
      }
      if (!String(url).includes('/pricing')) return fixture(url);
      if (pricingStatus !== 401) signal = init!.signal!;
      return new Promise<Response>((resolve) => { release = resolve; });
    });
    state.revokePricing();
    assert.equal(signal.aborted, false, '仅撤销价卡不能取消独立账户请求');
    assert.deepEqual(state.snapshot().pricing, { stale: false, error: 'permission' });
    release(pricingStatus === 200 ? await fixture('pricing') : new Response('', { status: pricingStatus }));
    await pending;
    if (pricingStatus === 401) {
      assert.equal(signal.aborted, true, '迟到401仍必须取消全账户请求');
      releaseBalance!(await fixture('balance'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      for (const slot of Object.values(state.snapshot())) assert.deepEqual(slot, { stale: false, error: 'auth' });
    } else {
      assert.equal(state.snapshot().balance.value?.balance, -3);
      assert.equal(state.snapshot().billing.value?.multiplier, 0.8);
      assert.deepEqual(state.snapshot().pricing, { stale: false, error: 'permission' });
    }
    await state.refresh(['known'], fixture);
    assert.equal(state.snapshot().pricing.value?.data[0].input, 2, '新的合法报价仍可更新，不永久禁用价卡');
  });
}

test('同身份错误保留stale快照；换Key/端点/ABA立即清空且晚到请求不能复活', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(60);
  state.identify('a', 'https://example.invalid/prefix/v1');
  await state.refresh(['known'], fixture);
  assert.equal(state.snapshot().balance.value?.balance, -3);
  assert.match(state.priceLabel('known'), /String.*估算.*2/);
  assert.match(state.statusLabel(), /-3.*0.8/);
  await state.refresh(['known'], async () => new Response('', { status: 500 }));
  assert.equal(state.snapshot().balance.value?.balance, -3);
  assert.equal(state.snapshot().balance.stale, true);
  assert.match(state.priceLabel('known'), /stale/);
  let release!: (r: Response) => void; let signal!: AbortSignal;
  const pending = state.refresh(['known'], async (_u, init) => { signal = init!.signal!; return new Promise((r) => { release = r; }); });
  await new Promise((r) => setTimeout(r, 0));
  state.identify('b', 'https://example.invalid/prefix/v1');
  assert.equal(signal.aborted, true); assert.equal(state.snapshot().balance.value, undefined);
  state.identify('a', 'https://example.invalid/prefix/v1');
  release(await fixture('balance')); await pending;
  assert.equal(state.snapshot().balance.value, undefined); assert.equal(state.priceLabel('known'), '');
  await state.refresh(['known'], fixture);
  state.identify('a', 'https://example.invalid/other/v1');
  assert.equal(state.snapshot().pricing.value, undefined);
  await state.refresh(['known'], fixture);
  await state.refresh(['known'], async () => new Response('', { status: 401 }));
  assert.equal(state.snapshot().balance.value, undefined); assert.equal(state.snapshot().pricing.value, undefined);
  assert.match(state.statusLabel(), /认证/);
  state.identify(undefined, 'https://example.invalid/other/v1');
  let calls = 0; await state.refresh([], async () => { calls++; throw new Error(); }); assert.equal(calls, 0);
});
