import { describe, expect, it } from 'vitest';
import { goesDirect } from '../../scripts/outbound.ts';

describe('访问外网的代理', () => {
  it.each(['localhost', 'llm-server', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.5', '[::1]', '[fd00::1]', '[fe80::1]'])('%s 在内网，不走代理', (host) => {
    expect(goesDirect(host)).toBe(true);
  });
  it.each(['patents.google.com', '8.8.8.8', '172.32.0.1', '11.0.0.1', '[2001:4860::1]', '10.example.com'])('%s 走代理', (host) => {
    expect(goesDirect(host)).toBe(false);
  });
  it('另外指明的域名和它的子域名不走代理', () => {
    const noProxy = ['.corp.example', ' LLM.example.com', ''];
    for (const host of ['corp.example', 'llm.corp.example', 'llm.example.com']) expect(goesDirect(host, noProxy)).toBe(true);
    for (const host of ['notcorp.example', 'example.com']) expect(goesDirect(host, noProxy)).toBe(false);
  });
});
