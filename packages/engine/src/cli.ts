import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectDomain } from './domain-loader.ts';

const root = resolve(process.argv[2] ?? 'domains');
if (!existsSync(root)) throw new Error(`找不到目录 ${root}`);
for (const entry of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const report = await inspectDomain(join(root, entry.name));
  console.log(`${report.domainId}：${report.mountable ? '可以挂载' : '不能挂载'}`);
  for (const p of report.problems) console.log(`  ${p.asset}  ${p.message}`);
  if (!report.mountable) process.exitCode = 1;
}
