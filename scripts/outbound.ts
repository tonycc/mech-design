// 按设置让访问外网的请求走代理。Node 自带的 NODE_USE_ENV_PROXY 不认 IP 段，会把发给内网大模型的内容也交给外网代理，所以自己判断
import { BlockList, isIP } from 'node:net';
import { Agent, Dispatcher, ProxyAgent, setGlobalDispatcher } from 'undici';

const INSIDE = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) INSIDE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) INSIDE.addSubnet(net, bits, 'ipv6');

/** 内网的不走代理：内网 IP、不带点的主机名，以及 noProxy 里列出的域名和它们的子域名 */
export function goesDirect(host: string, noProxy: string[] = []): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(name);
  if (version ? INSIDE.check(name, version === 4 ? 'ipv4' : 'ipv6') : !name.includes('.')) return true;
  return noProxy.map((x) => x.trim().toLowerCase().replace(/^\*?\./, '')).some((x) => x && (name === x || name.endsWith(`.${x}`)));
}

/** proxy 为空时全部直连 */
export function useProxy(proxy = process.env.OUTBOUND_PROXY, noProxy = process.env.OUTBOUND_NO_PROXY): void {
  if (!proxy) return;
  const direct = new Agent();
  const outside = new ProxyAgent(proxy);
  const exceptions = noProxy?.split(',') ?? [];
  setGlobalDispatcher(new (class extends Dispatcher {
    override dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers): boolean {
      return (goesDirect(new URL(String(options.origin)).hostname, exceptions) ? direct : outside).dispatch(options, handler);
    }
  })());
}
