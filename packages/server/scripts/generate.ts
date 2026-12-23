// 知识库与采集环境的表分开存放，各生成一套迁移；参数两边都传
import { execFileSync } from 'node:child_process';

for (const config of ['drizzle.config.ts', 'drizzle.collection.config.ts']) {
  execFileSync('drizzle-kit', ['generate', '--config', config, ...process.argv.slice(2)], { stdio: 'inherit' });
}
