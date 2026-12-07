import type { ModelDiagnostics, ModelRejection, ModelSource } from './model-registry.js';

const sources: Record<ModelSource, string> = {
  config: '用户档案', 'string-profile': 'String档案',
  'plugin-reference': '插件参考（非String实测/账单）', 'pi-reference': 'Pi参考（非String实测/账单）',
  'key-catalog': 'Key目录自动接入（缺失能力使用保守客户端默认；费用未知不代表免费）',
};
const reasons: Record<ModelRejection, string> = {
  missing_profile: '缺少能力档案；更新插件或配置有来源的精确档案',
  unverified_capabilities: '已知型号但能力证据尚不完整；目录刷新不能补齐，暂不开放选择',
  reference_disabled: '参考匹配未启用；检查 useBuiltinModels 或显式档案',
  ambiguous_reference: '参考档案冲突；请提供显式档案',
  unsupported_api: '宿主参考协议不受支持；需核实协议及适配器',
  unsupported_type: '不是受支持的聊天模型',
};

// IDs are remote data: render JSON escapes for controls and bidi formatting, and bound output.
function displayId(id: string): string {
  return JSON.stringify(id).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => character.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
}

export function formatModelDiagnostics(diagnostics: ModelDiagnostics | undefined, stale: boolean, id = ''): string {
  if (!diagnostics) return 'String AI：当前身份没有已确认的模型目录，请先登录并刷新。';
  const { entries } = diagnostics;
  const unknown = entries.filter((entry) => entry.reason !== undefined);
  const matched = entries.filter((entry) => entry.source !== undefined);
  const selected = id ? entries.filter((entry) => entry.id === id) : [...unknown, ...matched];
  const lines = [
    `String AI：档案版本 ${diagnostics.registryVersion}；目录模型 ${entries.length}；已匹配 ${matched.length}；未匹配 ${unknown.length}。`,
  ];
  if (stale) lines.push('目录陈旧；以下为上次快照，请用 /string-ai-refresh 重新确认。');
  if (id && selected.length === 0) lines.push('当前目录没有该精确 ID；未选择模型。');
  for (const entry of selected.slice(0, 20)) {
    lines.push(`${displayId(entry.id)}：${entry.source !== undefined ? sources[entry.source] : reasons[entry.reason]}`);
  }
  if (selected.length > 20) lines.push(`还有 ${selected.length - 20} 项未显示；用 /string-ai-models <精确ID> 查询。`);
  return lines.join('\n');
}
