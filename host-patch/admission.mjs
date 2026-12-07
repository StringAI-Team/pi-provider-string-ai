import { createHash } from 'node:crypto';

// 已安装的npm发布产物：@earendil-works/pi-coding-agent@1.4.0。
// manifest声明的源码仓库：https://github.com/earendil-works/pi
// 对应源码：packages/coding-agent/src/core/provider-composer.ts。
// 仅为本地补丁，不是upstream发布，也不是模块加载hook。
export const hostVersion = '1.4.0';
export const manifestSha256 = 'df6883685382d6a914e5797232744c26579fe7db5576ea0e9c859d018ca2d54e';
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// 主动提供准入契约的Provider也拥有实际分发：通过准入不代表
// 授权扩展或全局适配器绕过该Provider自己的payload终检。
const admission = `    const validateRequest = base?.validateRequest === undefined ? undefined : async (model, options) => {
        if (typeof base.validateRequest !== "function")
            throw new Error("Invalid provider validateRequest hook");
        await base.validateRequest(model, options);
    };
`;
const guardedDispatch = `        if (validateRequest) {
            await validateRequest(model, options);
            return simple
                ? base.streamSimple(model, context, options)
                : base.stream(model, context, options);
        }
`;
export const patches = [
  {
    path: 'dist/core/provider-composer.js',
    before: '7ec4af06726158fa34377bed34fbb378d2d39c5c9d51ae5640ac459a4c78bec4',
    edits: [
      ['    const supportsBaseApi = (model) =>', admission + '    const supportsBaseApi = (model) =>'],
      ['    const streamWith = (model, context, options, simple) => lazyStream(model, async () => {\n', '    const streamWith = (model, context, options, simple) => lazyStream(model, async () => {\n' + guardedDispatch],
      ['    const provider = {\n        id: providerId,', '    const provider = {\n        ...(validateRequest ? { validateRequest } : {}),\n        id: providerId,'],
    ],
  },
  {
    path: 'dist/bundle/chunks/chunk-MM3LKT73.js',
    before: 'aa4c8b091657bda611f6fd58343561fa44cda1070ae4cd5dbd09ffe1d9a34aab',
    edits: [
      ['let supportsBaseApi=model=>', 'let validateRequest=base?.validateRequest===void 0?void 0:async(model,options)=>{if(typeof base.validateRequest!=="function")throw new Error("Invalid provider validateRequest hook");await base.validateRequest(model,options)};let supportsBaseApi=model=>'],
      ['streamWith=(model,context,options,simple)=>lazyStream(model,async()=>{if(extension?.streamSimple', 'streamWith=(model,context,options,simple)=>lazyStream(model,async()=>{if(validateRequest){await validateRequest(model,options);return simple?base.streamSimple(model,context,options):base.stream(model,context,options)}if(extension?.streamSimple'],
      ['}),provider={id:providerId,name:extension?.name', '}),provider={...validateRequest?{validateRequest}:{},id:providerId,name:extension?.name'],
    ],
  },
];

export function patchHostFile(path, bytes, version) {
  if (version !== hostVersion) throw new Error('Unsupported local host version');
  const patch = patches.find((item) => item.path === path);
  if (!patch || sha256(bytes) !== patch.before) throw new Error(`Host source hash mismatch: ${path}`);
  let text = bytes.toString('utf8');
  for (const [before, after] of patch.edits) {
    if (text.split(before).length !== 2) throw new Error(`Host patch anchor is not unique: ${path}`);
    text = text.replace(before, after);
  }
  return Buffer.from(text, 'utf8');
}
