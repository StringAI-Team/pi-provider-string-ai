import assert from 'node:assert/strict';
import test from 'node:test';
const observed_at = '2026-10-26T03:04:05Z';
const endpoint = (url: string | URL | Request) => new URL(String(url), 'https://example.invalid').pathname;
const isBalance = (url: string | URL | Request) => endpoint(url).endsWith('/balance');
const fixture = async (url: string | URL | Request) => {
  const path = String(url);
  return Response.json(path.includes('/balance') ? { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -3, observed_at }
    : path.includes('/billing') ? { schema_version: 1, effective_rate_multiplier: 0.8, observed_at }
    : { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 0.8,
      data: [{ id: 'known', available: true, billing_mode: 'token', estimated: true, input: 2, output: 3, cache_read: null, cache_write: 0 }] });
};

test('auth revocation versions track new 401 events, not repeated snapshot notifications', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000);
  state.identify('fixture-repeated-401', 'https://example.invalid/v1');
  assert.equal(state.getAuthRevocationVersion(), 0);
  for (let round = 1; round <= 3; round++) {
    await state.refresh(['known'], async () => new Response('{}', { status: 401 }));
    assert.equal(state.getAuthRevocationVersion(), round, 'parallel 401s revoke only once per query');
    state.revokePricing();
    state.clearAuthResolution();
    assert.equal(state.getAuthRevocationVersion(), round);
  }
  state.clear('auth');
  assert.equal(state.getAuthRevocationVersion(), 4);
  state.identify('fixture-new', 'https://example.invalid/v1');
  await state.refresh([], fixture);
  await state.refresh([], async () => new Response('{}', { status: 403 }));
  assert.equal(state.getAuthRevocationVersion(), 4, 'non-auth changes never fabricate revocations');
});
test('新身份未查询与缺少端点分别提示，未满足前提不发请求', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); let requests = 0;
  const fetch = async () => { requests++; throw new Error('不应请求'); };
  state.identify(undefined, 'https://example.invalid/v1');
  await state.refresh([], fetch);
  assert.match(state.statusLabel(), /未配置 API Key/);
  state.identify('fixture-key', undefined);
  await state.refresh([], fetch);
  assert.match(state.statusLabel(), /未配置 API 地址/);
  assert.equal(requests, 0);
  state.identify('fixture-key', 'https://example.invalid/v1');
  assert.match(state.statusLabel(), /待查询.*尚未验证接口/);
  assert.doesNotMatch(state.statusLabel(), /后端未支持|接口未找到|USD 0|账本余额 0/);
});

test('钱包按积分展示原始账本数值，零值负数和小数不换算', async () => {
  const { AccountState } = await import('../src/account-state.js');
  for (const balance of [0, -3, 64.24597661, -0.125]) {
    const state = new AccountState(1000); state.identify('fixture-key', 'https://example.invalid/v1');
    await state.refresh([], async (url) => isBalance(url)
      ? Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance, observed_at })
      : fixture(url));
    const label = state.statusLabel();
    assert.ok(label.includes(`账本余额 ${balance} 积分`), label);
    assert.doesNotMatch(label, /USD|\$|美元|人民币|CNY|未换算/);
    assert.equal(state.snapshot().balance.value?.balance, balance, '不修改原始账本数值');
    await state.refresh([], async () => new Response('', { status: 500 }));
    assert.ok(state.statusLabel().includes(`账本余额 ${balance} 积分 stale`));
    state.identify('fixture-new-key', 'https://example.invalid/v1');
    assert.doesNotMatch(state.statusLabel(), /账本余额|积分|未换算/);
  }
});

for (const quote of [
  { name: '零价与零倍率', input: 0, output: 0, cache_read: 0, cache_write: null, key: 0, model: 0, text: 'in 0 out 0 cache R/W 0/?' },
  { name: '未知输入与小数报价', input: null, output: 0.000123, cache_read: null, cache_write: 0.125, key: 0.6, model: 1.5, text: 'in ? out 0.000123 cache R/W ?/0.125' },
  { name: '未知输出与模型倍率', input: 2.75, output: null, cache_read: 0, cache_write: null, key: 0, model: undefined, text: 'in 2.75 out ? cache R/W 0/?' },
]) {
  test(`条件估算按积分每百万token原值展示：${quote.name}`, async () => {
    const { AccountState } = await import('../src/account-state.js');
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    const price = { id: 'known', available: true, billing_mode: 'token', estimated: true,
      input: quote.input, output: quote.output, cache_read: quote.cache_read, cache_write: quote.cache_write,
      ...(quote.model === undefined ? {} : { price_multiplier: quote.model }) };
    await state.refresh(['known'], async (url) => {
      if (!endpoint(url).endsWith('/pricing')) return fixture(url);
      // 保留历史v1的USD契约；只要求展示积分，不修改解析或乘除数值。
      return Response.json({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens',
        observed_at, effective_rate_multiplier: quote.key, data: [price] });
    });
    const label = state.priceLabel('known');
    assert.match(label, /String 积分\/百万token/);
    assert.ok(label.includes(quote.text), label);
    assert.ok(label.includes(`Key ${quote.key}× 模型 ${quote.model ?? '?'}×`), label);
    assert.match(label, /条件未知/);
    assert.doesNotMatch(label, /USD|\$|美元/);
    const before = state.snapshot().pricing.value;
    assert.deepEqual(before?.data, [price], '报价数值与null、零值均原样保留');
    assert.equal(before?.multiplier, quote.key);
    await state.refresh(['known'], async () => new Response('', { status: 500 }));
    assert.deepEqual(state.snapshot().pricing.value, before, '普通失败保留同身份快照');
    assert.match(state.priceLabel('known'), /积分\/百万token.*stale/);
    assert.ok(state.priceLabel('known').includes(quote.text));
    assert.doesNotMatch(state.priceLabel('known'), /USD|\$|美元/);
  });
}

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
  assert.match(state.priceLabel('known'), /积分\/百万token.*in 2.*out 3/);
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
    assert.doesNotMatch(label, /USD|\$|积分\/百万token|in 0|out 0/);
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

test('账户查询错误按实际响应分类，不把404断言为后端未支持', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const cases = [
    { status: 401, text: /认证失败（401）/ },
    { status: 403, text: /权限不足（403）/ },
    { status: 404, text: /接口未找到（404）/ },
    { status: 429, text: /请求限流（429）/ },
    { status: 503, text: /服务暂时不可用/ },
  ];
  for (const item of cases) {
    const state = new AccountState(1000); state.identify('fixture-key', 'https://example.invalid/v1');
    await state.refresh(['known'], async () => new Response('', { status: item.status }));
    assert.match(state.statusLabel(), item.text);
    assert.match(state.priceLabel('known'), item.text);
    assert.doesNotMatch(state.statusLabel() + state.priceLabel('known'), /后端未支持|USD 0|账本余额 0/);
  }
  const network = new AccountState(1000); network.identify('fixture-key', 'https://example.invalid/v1');
  await network.refresh(['known'], async () => { throw new Error('fixture-private-error'); });
  assert.match(network.statusLabel(), /网络连接失败/);
  assert.doesNotMatch(network.statusLabel(), /fixture-private|后端未支持/);
  const timeout = new AccountState(10); timeout.identify('fixture-key', 'https://example.invalid/v1');
  await timeout.refresh(['known'], async () => new Promise<Response>(() => {}));
  assert.match(timeout.statusLabel(), /查询超时/);
});

test('404接口缺失和available=false不可伪装免费；状态栏保持精简且更新时间明确', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
  await state.refresh(['known'], fixture);
  assert.ok(state.statusLabel().length <= 78, state.statusLabel());
  assert.match(state.statusLabel(), /2026-10-26 11:04:05/);
  assert.doesNotMatch(state.statusLabel(), /Z/);
  await state.refresh(['known'], async () => new Response('', { status: 404 }));
  assert.match(state.statusLabel(), /接口未找到（404）/); assert.match(state.priceLabel('known'), /接口未找到（404）/);
  state.identify('b', 'https://example.invalid/v1');
  await state.refresh(['known'], async () => new Response('', { status: 404 }));
  assert.match(state.statusLabel(), /接口未找到（404）/); assert.doesNotMatch(state.statusLabel(), /USD 0|账本余额 0/);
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
      const isBalancePath = isBalance(url);
      if (isBalancePath !== balanceFirst) await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(isBalancePath || endpoint(url).endsWith('/billing'), '空目录不得查询pricing');
      return isBalancePath
        ? Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -6, observed_at })
        : Response.json({ error: { code: 'GROUP_REQUIRED', message: 'fixture-private-error' } }, { status: 403 });
    });
    const snapshot = state.snapshot();
    assert.equal(snapshot.balance.value?.balance, -6);
    assert.equal(snapshot.balance.stale, false);
    assert.deepEqual(snapshot.billing, { stale: false, error: 'permission' });
    assert.deepEqual(snapshot.pricing.value?.data, []);
    assert.match(state.statusLabel(), /账本余额 -6 积分.*Key 权限不足（403）/);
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
    await state.refresh(['known'], async (url) => denied.some((name) => name === 'balance' ? isBalance(url) : endpoint(url).endsWith(`/${name}`))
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
      if ((rejected === 'balance' ? isBalance(url) : endpoint(url).endsWith(`/${rejected}`))) return new Response('', { status: 401 });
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
    if (isBalance(url)) void fixture(url).then(resolve);
    else resolve(new Response('', { status: 403 }));
  })));
  state.identify('b', 'https://example.invalid/other/v1');
  await state.refresh(['known'], async () => new Response('', { status: 500 }));
  for (const release of releases) release(); await old;
  for (const slot of Object.values(state.snapshot())) assert.equal(slot.value, undefined);
  assert.ok(!state.statusLabel().includes('账本余额 -3'));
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
      if (pricingStatus === 401 && isBalance(url)) {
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
      releaseBalance!(await fixture('/balance'));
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

for (const unresolved of ['balance', 'billing', 'pricing'] as const) {
  test(`解析恢复逐槽清理${unresolved}，保留其他成功值且不取消在途查询`, async () => {
    const { AccountState } = await import('../src/account-state.js');
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    state.clear('auth_resolution');
    let release!: (response: Response) => void; let signal!: AbortSignal;
    const pending = state.refresh(['known'], async (url, init) => {
      if (!((unresolved === 'balance' && isBalance(url)) || (unresolved !== 'balance' && endpoint(url).endsWith(`/${unresolved}`)))) return fixture(url);
      signal = init!.signal!; return new Promise<Response>((resolve) => { release = resolve; });
    });
    for (let i = 0; i < 200 && Object.values(state.snapshot()).filter((slot) => slot.value).length !== 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const before = state.snapshot();
    assert.equal(Object.values(before).filter((slot) => slot.value).length, 2);
    assert.equal(before[unresolved].error, 'auth_resolution');
    let changes = 0; state.onChange(() => { changes++; });
    state.clearAuthResolution();
    assert.equal(changes, 1);
    assert.deepEqual(state.snapshot(), { ...before, [unresolved]: { stale: false } });
    state.clearAuthResolution(); assert.equal(changes, 1, '无解析错误时不重复通知');
    assert.equal(signal.aborted, false, '解析错误清理不是取消或全局失效');
    release(await fixture(unresolved === 'balance' ? 'https://example.invalid/v1/sub2api/balance' : `/${unresolved}`)); await pending;
    for (const slot of Object.values(state.snapshot())) assert.ok(slot.value, '合法在途结果仍可发布');
  });
}

for (const pricingStatus of [200, 500, 401]) {
  test(`混合错误恢复保留成功钱包和价卡撤销版本，迟到pricing ${pricingStatus}`, async () => {
    const { AccountState } = await import('../src/account-state.js');
    const state = new AccountState(1000); state.identify('a', 'https://example.invalid/v1');
    state.clear('auth_resolution');
    let releaseBilling!: (response: Response) => void; let releasePricing!: (response: Response) => void;
    let billingSignal!: AbortSignal; let pricingSignal!: AbortSignal;
    const pending = state.refresh(['known'], async (url, init) => {
      if (isBalance(url)) return fixture(url);
      return new Promise<Response>((resolve) => {
        if (String(url).endsWith('/billing')) { releaseBilling = resolve; billingSignal = init!.signal!; }
        else { releasePricing = resolve; pricingSignal = init!.signal!; }
      });
    });
    for (let i = 0; i < 200 && !state.snapshot().balance.value; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    const balance = state.snapshot().balance; assert.equal(balance.value?.balance, -3);
    state.revokePricing(); state.clearAuthResolution();
    assert.deepEqual(state.snapshot(), { balance, billing: { stale: false }, pricing: { stale: false, error: 'permission' } });
    assert.equal(billingSignal.aborted, false); assert.equal(pricingSignal.aborted, false);
    releasePricing(pricingStatus === 200 ? await fixture('pricing') : new Response('', { status: pricingStatus }));
    if (pricingStatus === 401) {
      await pending; assert.equal(billingSignal.aborted, true, '迟到401仍全局取消');
      releaseBilling(await fixture('/billing')); await new Promise<void>((resolve) => setImmediate(resolve));
      const auth = state.snapshot();
      for (const slot of Object.values(auth)) assert.deepEqual(slot, { stale: false, error: 'auth' });
      state.clearAuthResolution(); assert.deepEqual(state.snapshot(), auth, '解析恢复不清真实401');
    } else {
      releaseBilling(await fixture('/billing')); await pending;
      assert.deepEqual(state.snapshot().balance, balance);
      assert.equal(state.snapshot().billing.value?.multiplier, 0.8);
      assert.deepEqual(state.snapshot().pricing, { stale: false, error: 'permission' }, '迟到报价与普通失败均不能覆盖撤销');
      const unchanged = state.snapshot(); state.clearAuthResolution(); assert.deepEqual(state.snapshot(), unchanged);
    }
    await state.refresh(['known'], fixture);
    assert.equal(state.snapshot().pricing.value?.data[0].input, 2, '合法新查询可恢复报价');
  });
}

test('同身份错误保留stale快照；换Key/端点/ABA立即清空且晚到请求不能复活', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(60);
  state.identify('a', 'https://example.invalid/prefix/v1');
  await state.refresh(['known'], fixture);
  assert.equal(state.snapshot().balance.value?.balance, -3);
  assert.match(state.priceLabel('known'), /String 积分.*2/);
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
  release(await fixture('/balance')); await pending;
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
