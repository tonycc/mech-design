// 知识库与采集、处理用的表分开存放，各生成一套迁移；--only 只生成其中一套
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const CONFIGS: Record<string, string> = { tables: 'drizzle.config.ts', collection: 'drizzle.collection.config.ts' };
const { values } = parseArgs({ options: { only: { type: 'string' }, name: { type: 'string' }, custom: { type: 'boolean' } } });
const { only, name, custom } = values;
if (only !== undefined && !Object.hasOwn(CONFIGS, only)) throw new Error('--only 只能是 tables（知识库）或 collection（采集和处理）');
if (custom && !only) throw new Error('手写迁移须用 --only tables 或 --only collection 指明写给哪一套，免得另一套多出空迁移');
for (const config of only ? [CONFIGS[only]!] : Object.values(CONFIGS)) {
  execFileSync('drizzle-kit', ['generate', '--config', config, ...(name ? ['--name', name] : []), ...(custom ? ['--custom'] : [])], { stdio: 'inherit' });
}
