import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 规则见 docs/platform/admin_ui_spec.md 第 7 节
const TOKENS: Record<string, string> = {
  '--color-bg-base': '#ffffff', '--color-bg-page': '#f9fafb', '--color-bg-subtle': '#f3f4f6',
  '--color-border': '#e5e7eb', '--color-border-strong': '#d1d5db',
  '--color-text-heading': '#111827', '--color-text-primary': '#374151', '--color-text-secondary': '#6b7280', '--color-text-muted': '#9ca3af',
  '--color-primary': '#2563eb', '--color-primary-light': '#eff6ff',
  '--color-success': '#10b981', '--color-success-light': '#ecfdf5', '--color-success-strong': '#047857',
  '--color-warning': '#f59e0b', '--color-warning-light': '#fffbeb', '--color-warning-strong': '#b45309',
  '--color-danger': '#ef4444', '--color-danger-light': '#fef2f2', '--color-danger-strong': '#dc2626',
};
const CLASSES = ['ops-page', 'overview-strip', 'status-tabs', 'filter-bar', 'content-panel', 'content-panel--flush', 'data-table', 'stack-cell'];
/** 唯一可以写 h1 的地方：顶栏 */
const SHELL = 'src/components/AppShell.vue';
const NAMED = 'black|white|red|green|blue|yellow|orange|purple|pink|gray|grey|brown|cyan|magenta|silver|gold|navy|teal|maroon|olive|lime|aqua|fuchsia';
const COLOR = new RegExp(
  `(?<![\\w&/#-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(|(?:color|background|border[\\w-]*|fill|stroke|outline|shadow)["']?\\s*:[^;"'\\n}]*(?<![\\w-])(?:${NAMED})(?![\\w-])`,
  'i',
);

/** 返回全部问题；root 是 packages/web */
export function checkUi(root: string): string[] {
  const problems: string[] = [];
  const stylesheet = join(root, 'src/styles.css');
  const styles = existsSync(stylesheet) ? readFileSync(stylesheet, 'utf8').replace(/\/\*[^]*?\*\//g, '') : '';
  if (!styles) problems.push('src/styles.css 缺失或为空');
  for (const [name, value] of Object.entries(TOKENS)) {
    const actual = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(styles)?.[1]?.trim().toLowerCase();
    if (actual === undefined) problems.push(`src/styles.css 缺少变量 ${name}`);
    else if (actual !== value) problems.push(`src/styles.css 的 ${name} 应为 ${value}，现为 ${actual}`);
  }
  for (const name of CLASSES) if (!new RegExp(`\\.${name}(?![\\w-])`).test(styles)) problems.push(`src/styles.css 缺少通用类 .${name}`);

  const files = globSync('src/**/*.{vue,ts,css}', { cwd: root }).map((f) => f.replaceAll('\\', '/')).filter((f) => f !== 'src/styles.css').sort();
  if (!files.some((f) => f.endsWith('.vue'))) problems.push('没有找到任何页面，检查没有生效');
  for (const file of files) {
    // 去掉注释但保留换行，报出的行号才对
    const source = readFileSync(join(root, file), 'utf8').replace(/<!--[^]*?-->|\/\*[^]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    source.split('\n').forEach((line, i) => {
      const at = `${file}:${i + 1}`;
      if (/<table\b/i.test(line)) problems.push(`${at} 不能用原生 table，改用 el-table`);
      if (/<h1\b/i.test(line) && file !== SHELL) problems.push(`${at} 内容区不能写 h1，页面标题只在顶栏`);
      const color = COLOR.exec(line);
      if (color) problems.push(`${at} 写死了色值 ${color[0].trim()}，改用设计变量`);
    });
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkUi(fileURLToPath(new URL('..', import.meta.url)));
  for (const p of problems) console.log(`错误  ${p}`);
  console.log(problems.length ? `页面规范检查不通过，共 ${problems.length} 处` : '页面规范检查通过');
  if (problems.length) process.exitCode = 1;
}
