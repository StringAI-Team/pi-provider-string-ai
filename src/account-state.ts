import { AccountError, fetchBalance, fetchBilling, fetchPricing, type Balance, type Billing, type PriceCondition, type PriceReason, type Pricing } from './account-api.js';

type AccountIssue = AccountError['code'] | 'auth_resolution';
type Slot<T> = { value?: T; stale: boolean; error?: AccountIssue };
export interface AccountSnapshot { balance: Slot<Balance>; billing: Slot<Billing>; pricing: Slot<Pricing> }
const conditionText: Record<PriceCondition, string> = { standard_tier: 'standard', short_context: '短上下文', default_reasoning: '默认reasoning' };
const reasonText: Record<PriceReason, string> = {
  invalid_model_id: '模型ID无效', model_not_available: '模型不可用或未授权',
  route_dependent: '价格取决于路由', account_dependent: '价格取决于账号',
  non_token_billing: '非token计费', pricing_missing: '缺少定价',
  pricing_incomplete: '定价不完整', pricing_invalid: '定价无效',
};
const empty = (): AccountSnapshot => ({ balance: { stale: false }, billing: { stale: false }, pricing: { stale: false } });
const accountErrorText: Record<AccountIssue, string> = {
  auth_resolution: '认证解析失败',
  auth: '认证失败（401）', permission: '权限不足（403）', unsupported: '接口未找到（404）',
  rate_limit: '请求限流（429）', server: '服务暂时不可用', http: 'HTTP 查询失败',
  network: '网络连接失败', timeout: '查询超时', cancelled: '查询已取消',
  too_large: '响应过大', invalid_schema: '响应格式不兼容',
};
const errorText = (code?: AccountIssue) => code ? accountErrorText[code] : '待查询';
const shanghaiTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function displayTime(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? shanghaiTime.format(new Date(time)) : value;
}

/** 展示数据仅保留在当前身份的内存中，不持久化凭据，也不修改 Model.cost。 */
export class AccountState {
  private key?: string;
  private endpoint?: string;
  private generation = 0;
  private identityVersion = 0;
  private pricingVersion = 0;
  private authRevocationVersion = 0;
  getAuthRevocationVersion(): number { return this.authRevocationVersion; }
  authGuard(): (key: string | undefined) => boolean {
    const version = this.identityVersion; const keyBefore = this.key; const endpointBefore = this.endpoint;
    return (key) => this.key === key && (this.identityVersion === version
      || (this.identityVersion === version + 1 && key !== keyBefore && (this.endpoint === endpointBefore || endpointBefore === undefined)));
  }
  private controller?: AbortController;
  private data = empty();
  private listeners = new Set<() => void>();
  constructor(private timeoutMs: number) {}
  onChange(listener: () => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private emit(): void { for (const listener of this.listeners) { try { listener(); } catch { /* 展示失败不能影响推理或目录。 */ } } }
  identify(key: string | undefined, endpoint: string | undefined): void {
    if (this.key === key && this.endpoint === endpoint) return;
    this.identityVersion++;
    this.cancel(); this.key = key; this.endpoint = endpoint; this.data = empty(); this.emit();
  }
  cancel(): void { this.generation++; this.controller?.abort(); this.controller = undefined; }
  clear(error?: AccountIssue): void {
    this.cancel(); this.data = empty();
    if (error === 'auth') this.authRevocationVersion++;
    if (error) for (const slot of Object.values(this.data)) slot.error = error;
    this.emit();
  }
  /** 本地解析恢复只清对应错误，不改变服务端结果或在途查询。 */
  clearAuthResolution(): void {
    let changed = false;
    for (const name of ['balance', 'billing', 'pricing'] as const) {
      if (this.data[name].error !== 'auth_resolution') continue;
      this.data[name] = { stale: false }; changed = true;
    }
    if (changed) this.emit();
  }
  /** 目录权限撤销只影响价卡，不取消独立的钱包与倍率查询。 */
  revokePricing(): void {
    this.pricingVersion++;
    this.data.pricing = { stale: false, error: 'permission' }; this.emit();
  }
  snapshot(): AccountSnapshot { return structuredClone(this.data); }
  async refresh(modelIds: string[], fetch?: typeof globalThis.fetch): Promise<void> {
    if (!this.key || !this.endpoint) return;
    this.cancel();
    const ticket = this.generation;
    const pricingTicket = this.pricingVersion;
    const controller = new AbortController(); this.controller = controller;
    const options = { baseUrl: this.endpoint, apiKey: this.key, signal: controller.signal, timeoutMs: this.timeoutMs, fetch };
    const valid = () => ticket === this.generation && !controller.signal.aborted;
    const currentPrice = (name: keyof AccountSnapshot) => name !== 'pricing' || pricingTicket === this.pricingVersion;
    const run = async <K extends keyof AccountSnapshot>(name: K, pending: Promise<NonNullable<AccountSnapshot[K]['value']>>) => {
      try {
        const value = await pending;
        if (valid() && currentPrice(name)) { this.data[name] = { value, stale: false } as AccountSnapshot[K]; this.emit(); }
      } catch (error) {
        if (!valid()) return;
        const code = error instanceof AccountError ? error.code : 'network';
        // 旧价卡响应不能覆盖撤销；401仍代表整个身份失效。
        if (code !== 'auth' && !currentPrice(name)) return;
        if (code === 'auth') {
          this.clear('auth');
          return;
        } else if (code === 'permission') {
          // 独立接口的权限拒绝只清除该槽位；无分组不能抹掉允许查询的钱包。
          this.data[name] = { stale: false, error: code };
        } else this.data[name] = { ...this.data[name], stale: this.data[name].value !== undefined, error: code };
        this.emit();
      }
    };
    await Promise.all([run('balance', fetchBalance(options)), run('billing', fetchBilling(options)), run('pricing', fetchPricing({ ...options, modelIds }))]);
    if (ticket === this.generation) this.controller = undefined;
  }
  statusLabel(): string {
    if (this.data.balance.error === 'auth_resolution') return 'String：认证解析失败，请检查本地凭据或重新 /login string-ai';
    if (!this.key) return 'String：未配置 API Key，请先 /login string-ai';
    if (!this.endpoint) return 'String：未配置 API 地址，请检查 baseUrl 后 /reload';
    if (Object.values(this.data).every((slot) => !slot.value && !slot.error)) return 'String：账户信息待查询，尚未验证接口';
    const { balance, billing } = this.data;
    const wallet = balance.value ? `账本余额 ${balance.value.balance} 积分${balance.stale ? ' stale' : ''}` : errorText(balance.error);
    const rate = billing.value ? `${billing.value.multiplier}×${billing.stale ? ' stale' : ''}` : errorText(billing.error);
    const times = [balance.value?.observedAt, billing.value?.observedAt].filter((v): v is string => !!v);
    const time = times.sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const unsupported = balance.error === 'unsupported' || billing.error === 'unsupported' ? ' · 接口未找到（404）' : '';
    return `String ${balance.value ? '' : '余额 '}${wallet} · Key ${rate} · 更新 ${time ? displayTime(time) : '—'}${unsupported}`;
  }
  priceLabel(id: string, compact = false): string {
    const slot = this.data.pricing;
    if (compact) {
      if (!slot.value && !slot.error) return '';
      const price = slot.value?.data.find(item => item.id === id);
      const number = (value: number | null | undefined) => value == null ? '?' : String(Number(value.toPrecision(12)));
      const fresh = slot.value !== undefined && !slot.stale && !slot.error;
      const points = fresh && price?.available
        ? `积分/百万token in ${number(price.input)} out ${number(price.output)}`
        : slot.stale ? '积分待更新' : '积分未知';
      return ` [String ${points} · Key ${fresh ? number(slot.value?.multiplier) : '?'}× 模型 ${fresh ? number(price?.price_multiplier) : '?'}×]`;
    }
    if (!slot.value) return slot.error ? ` [String 价格${errorText(slot.error)}]` : '';
    const price = slot.value.data.find((item) => item.id === id);
    const suffix = `${slot.stale ? ' stale' : ''}${slot.error === 'unsupported' ? ' 接口未找到（404）' : ''}${slot.value.observedAt ? ` @${displayTime(slot.value.observedAt)}` : ''}`;
    if (!price?.available) {
      const reason = price?.reason ? reasonText[price.reason] : '原因未知';
      return ` [String 价格不可用：${reason}${suffix}]`;
    }
    const n = (value: number | null) => value === null ? '?' : String(value);
    // 价卡已含倍率：仅标注同一次报价的倍率，不重算价格或 Model.cost。
    const rates = `Key ${slot.value.multiplier ?? '?'}× 模型 ${price.price_multiplier ?? '?'}×`;
    const conditions = slot.value.conditions?.length ? slot.value.conditions.map((condition) => conditionText[condition]).join(' / ') : '条件未知';
    // v1 的 currency=USD 是历史账本契约；仅显示积分条件估算，不做美元换算。
    return ` [String 积分/百万token in ${n(price.input)} out ${n(price.output)} cache R/W ${n(price.cache_read)}/${n(price.cache_write)} · ${rates} · ${conditions}${suffix}]`;
  }
}
