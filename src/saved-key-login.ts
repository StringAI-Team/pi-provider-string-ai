import { stripVTControlCharacters } from 'node:util';
import type { ApiKeyCredential, ProviderAuthInteraction } from '@earendil-works/pi-ai';
import { CatalogError, discoverModels } from './catalog.js';
import type { StringAiConfig } from './config.js';
import { resolveModelCatalog } from './model-registry.js';
import type { Profile, ProfileStore } from './profiles.js';

type Login = (interaction: ProviderAuthInteraction) => Promise<ApiKeyCredential>;
type Store = Pick<ProfileStore, 'read' | 'credential' | 'add' | 'update' | 'remove'>;

const selectionMessages = {
  offline: '离线模式无法确认 Key 的模型权限；未保存或启用。',
  name: '名称不能为空，也不能包含 API Key；未保存或启用。',
  key: 'API Key 格式或长度无效；未保存或启用。',
  empty: '此 Key 的模型目录为空，未保存或启用；请检查分组模型权限。',
  unknown: '此 Key 有目录但没有匹配的可用能力档案，未保存或启用；请检查模型档案。',
  conflict: '本地 Key 记录已被其他操作修改；未启用，请重新选择。',
};
class KeySelectionError extends Error {
  constructor(readonly code: keyof typeof selectionMessages) { super(selectionMessages[code]); }
}

function displayName(value: string): string {
  return [...stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '').trim()].slice(0, 120).join('');
}

function label(profile: Profile): string {
  return `${displayName(profile.localAlias || (profile.nameSyncStatus === 'verified' ? profile.serverName : undefined) || '未命名')} [${profile.id}]`;
}

// Pi recognizes this exact message and restores its editor without showing a login failure.
function cancelled(): never { throw new DOMException('Login cancelled', 'AbortError'); }

function safeFailure(error: unknown): Error {
  if (error instanceof KeySelectionError) return new Error(selectionMessages[error.code]);
  if (error instanceof CatalogError) {
    const messages: Partial<Record<CatalogError['code'], string>> = {
      auth: '401：此 Key 认证失败，未启用；已保存记录仍保留。',
      permission: '403：此 Key 无权读取模型目录，未启用；请检查分组权限。',
      rate_limit: '429：目录请求限流，未启用；请稍后重试。',
      timeout: '目录确认超时，未启用；请检查网络后重试。',
      network: '目录网络连接失败，未启用；请稍后重试。',
      server: '目录服务暂时不可用，未启用；请稍后重试。',
    };
    return new Error(messages[error.code] ?? '模型目录确认失败，未启用；请检查服务地址和目录格式。');
  }
  return new Error('命名 Key 操作未完成；请重新读取本地记录后重试。保存状态可能需核实，请勿重复提交。');
}

/** Native login owns active credentials. This library never writes auth.json or changes a live provider. */
export function createSavedKeyLogin(config: StringAiConfig, getStore: () => Store, nativeLogin: Login): Login {
  const settings = structuredClone(config);
  const baseUrl = settings.baseUrl;
  return async interaction => {
    const { signal } = interaction;
    const prompt: ProviderAuthInteraction['prompt'] = async input => {
      if (signal.aborted) cancelled();
      const answer = await interaction.prompt({ ...input, signal });
      if (signal.aborted) cancelled();
      return answer;
    };
    const confirm = async (message: string) => {
      if (await prompt({ type: 'select', message, options: [
        { id: 'confirm', label: '确认' }, { id: 'cancel', label: '取消' },
      ] }) !== 'confirm') cancelled();
    };
    let store: Store;
    let managed = true;
    try {
      if (!baseUrl || new URL(baseUrl).protocol !== 'https:') throw new Error('unsupported');
      if (signal.aborted) cancelled();
      store = getStore();
      interaction.notify({ type: 'info', message: '命名 Key 是本地标签，分组权限由服务端决定。启用后影响同一 Pi 运行时的 String AI 会话；已有历史不会隔离。需要隔离时请另开独立会话。Pi 仍按原生方式保存当前登录凭据。' });
      for (;;) {
        let index: Awaited<ReturnType<Store['read']>>;
        try { index = await store.read(); }
        catch {
          const choice = await prompt({ type: 'select', message: '命名 Key 库无法读取；未修改原记录。', options: [
            { id: 'once', label: '继续普通登录（不读取或修改命名库）' }, { id: 'cancel', label: '取消并检查本地存储' },
          ] });
          if (choice !== 'once') cancelled();
          managed = false;
          return await nativeLogin(interaction);
        }
        const profiles = Object.values(index.profiles).filter(profile => profile.baseUrl === baseUrl);
        const choice = await prompt({ type: 'select', message: 'String AI：选择已保存 Key / 管理本地名称', options: [
          ...profiles.map(profile => ({ id: profile.id, label: label(profile) })),
          { id: 'add', label: '新增命名 Key 并启用' },
          { id: 'once', label: '普通登录（不加入命名 Key 库）' },
          ...(profiles.length ? [
            { id: 'rename', label: '更改已保存 Key 的名称' },
            { id: 'remove', label: '移除已保存 Key' },
          ] : []),
          { id: 'cancel', label: '取消' },
        ] });
        if (choice === 'cancel') cancelled();
        if (choice === 'once') {
          managed = false;
          return await nativeLogin(interaction);
        }
        if (choice === 'rename' || choice === 'remove') {
          const id = await prompt({ type: 'select', message: '选择要管理的 Key', options: [
            ...profiles.map(profile => ({ id: profile.id, label: label(profile) })),
            { id: 'cancel', label: '取消' },
          ] });
          if (id === 'cancel') continue;
          const profile = profiles.find(item => item.id === id);
          if (!profile) throw new Error('invalid selection');
          if (choice === 'rename') {
            const name = displayName(await prompt({ type: 'text', message: 'Key 名称（仅本地，不修改官网名称）' }));
            if (!name) { interaction.notify({ type: 'info', message: '名称不能为空，未修改记录。' }); continue; }
            await store.update(id, { localAlias: name }, index.revision);
            interaction.notify({ type: 'info', message: '本地名称已更新，当前登录身份未变。' });
          } else {
            await confirm('仅移除本地索引，不退出当前登录、不吊销服务端 Key；加密记录可能保留。确认移除？');
            await store.remove(id, index.revision);
            interaction.notify({ type: 'info', message: '已移除本地记录；当前登录和服务端 Key 未改变。' });
          }
          continue;
        }
        const profile = profiles.find(item => item.id === choice);
        if (!profile && choice !== 'add') throw new Error('invalid selection');
        if (process.env.PI_OFFLINE !== undefined) throw new KeySelectionError('offline');
        await confirm(`确认向 ${baseUrl} 发送此 Key 并检查模型目录？启用后由宿主刷新，请用 /model 选择模型。`);
        let name: string | undefined;
        let key: string;
        if (profile) key = await store.credential(profile.id);
        else {
          const entered = await nativeLogin({ ...interaction, prompt });
          key = entered.key ?? '';
          name = displayName(await prompt({ type: 'text', message: '为此 Key 命名（例如：工作组、个人组；仅本地标签）' }));
          if (!name || name === key || (key.length >= 8 && name.includes(key))) throw new KeySelectionError('name');
        }
        if (signal.aborted) cancelled();
        if (!key || key.length > 4096 || /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(key)) throw new KeySelectionError('key');
        const catalog = await discoverModels({ baseUrl, apiKey: key, signal, timeoutMs: settings.timeoutMs });
        const resolved = resolveModelCatalog(catalog, settings, baseUrl);
        if (!resolved.models.length) throw new KeySelectionError(catalog.length ? 'unknown' : 'empty');
        if (signal.aborted) cancelled();
        // Do not reactivate a record deleted or renamed while its directory was being checked.
        if ((await store.read()).revision !== index.revision) throw new KeySelectionError('conflict');
        if (signal.aborted) cancelled();
        if (!profile) await store.add({ baseUrl, key, localAlias: name, nameSyncStatus: 'unsupported' }, index.revision);
        if (signal.aborted) cancelled();
        interaction.notify({ type: 'info', message: `此 Key 已确认 ${resolved.models.length} 个可用模型；等待宿主完成登录和目录刷新后，用 /model 选择并启用。命名库不修改专属启动器的默认 Key。` });
        return { type: 'api_key', key };
      }
    } catch (error) {
      if (!managed) throw error;
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) cancelled();
      // Pi's native select dialog rejects Escape without aborting its shared login signal.
      if (error instanceof Error && Object.getOwnPropertyDescriptor(error, 'message')?.value === 'Login cancelled') cancelled();
      throw safeFailure(error);
    }
  };
}
