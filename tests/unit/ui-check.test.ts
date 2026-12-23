import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkUi } from '../../packages/web/scripts/ui-check.ts';
import { REPO } from '../library.ts';

const WEB = join(REPO, 'packages/web');
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mech-ui-'));
  cpSync(join(WEB, 'src'), join(root, 'src'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const page = (body: string) => writeFileSync(join(root, 'src/views/BadView.vue'), body.startsWith('<style') || body.startsWith('<script') ? `<template><p /></template>\n${body}\n` : `<template>\n${body}\n</template>\n`);
const styles = (change: (css: string) => string) => {
  const file = join(root, 'src/styles.css');
  writeFileSync(file, change(readFileSync(file, 'utf8')));
};

it('现有页面全部通过', () => {
  expect(checkUi(WEB)).toEqual([]);
});

const bad: [string, string, string][] = [
  ['十六进制色值', '<style>p { color: #ff0000; }</style>', '写死了色值 #ff0000'],
  ['rgb 色值', '<style>p { box-shadow: 0 0 2px rgba(0, 0, 0, .2); }</style>', '写死了色值 rgba('],
  ['行内样式里的 hsl', '<p style="color: hsl(0 100% 50%)">x</p>', '写死了色值 hsl('],
  ['颜色名称', '<style>p { border: 1px solid red; }</style>', '写死了色值 red'],
  ['不常见的颜色名称', '<style>p { color: tomato; }</style>', '写死了色值 tomato'],
  ['渐变里的颜色', '<style>p { background-image: linear-gradient(red, blue); }</style>', '写死了色值 red'],
  ['自定义变量里的颜色', '<style>p { --mine: red; }</style>', '写死了色值 red'],
  ['变量的备用颜色', '<style>p { color: var(--color-primary, blue); }</style>', '写死了色值 blue'],
  ['color() 色值', '<style>p { color: color(srgb 1 0 0); }</style>', '写死了色值 color('],
  ['跨行的颜色', '<style>p { color:\n red; }</style>', '写死了色值 red'],
  ['绑定样式里的颜色名称', `<p :style="{ color: 'red' }" />`, '写死了色值 red'],
  ['绑定样式里的模板字符串', '<p :style="`border: 1px solid ${x} red`" />', '写死了色值 red'],
  ['组件属性里的颜色名称', '<ElIcon color="red" />', '写死了色值 red'],
  ['绑定属性里的颜色名称', `<ElIcon :color="ok ? 'green' : undefined" />`, '写死了色值 green'],
  ['脚本里的颜色名称', "<script>const tone = { color: 'red' };</script>", '写死了色值 red'],
  ['带 /* 的属性后面的表格', '<input accept="image/*"><table /> <!-- */ -->', '改用 el-table'],
  ['组件属性里的色值', '<ElIcon color="#fff" />', '写死了色值 #fff'],
  ['原生表格', '<table><tr /></table>', '改用 el-table'],
  ['内容区的 h1', '<h1>标题</h1>', '页面标题只在顶栏'],
];
it.each(bad)('写了%s会报错，并指出位置', (_name, body, message) => {
  page(body);
  expect(checkUi(root)).toEqual([expect.stringMatching(/^src\/views\/BadView\.vue:2 /)]);
  expect(checkUi(root)[0]).toContain(message);
});
it('子目录里的组件和脚本也检查', () => {
  mkdirSync(join(root, 'src/components/deep'));
  writeFileSync(join(root, 'src/components/deep/Bad.vue'), '<template><p style="color:#abc" /></template>');
  writeFileSync(join(root, 'src/lib/bad.ts'), "export const tone = '#123456';");
  expect(checkUi(root)).toHaveLength(2);
});
it('注释、链接里的 # 和变量不算色值', () => {
  page('<!-- #fff --><RouterLink to="/#/abc" /><p style="color: var(--color-danger-strong); white-space: pre">{{ "蓝 blue" }}</p><p title="red" />');
  expect(checkUi(root)).toEqual([]);
  page('<style>/* #fff */ p { font-family: "Red Hat"; animation-name: tan; background: url(red.png); color: color-mix(in srgb, var(--color-primary) 50%, transparent); }</style>');
  expect(checkUi(root)).toEqual([]);
});
it('读不懂的页面报错，不跳过', () => {
  page('<p');
  expect(checkUi(root).join()).toContain('读不懂这个文件');
});
it('缺少或改了规定的变量、缺少通用类', () => {
  styles((css) => css.replace('--color-primary: #2563eb;', '--color-primary: #000000;').replace(/\s--color-danger: [^;]+;/, '').replaceAll('.stack-cell', '.other-cell'));
  expect(checkUi(root)).toEqual([
    'src/styles.css 的 --color-primary 应为 #2563eb，现为 #000000',
    'src/styles.css 缺少变量 --color-danger',
    'src/styles.css 缺少通用类 .stack-cell',
  ]);
});
it('一个页面都没扫到时报错', () => {
  rmSync(join(root, 'src/views'), { recursive: true });
  rmSync(join(root, 'src/components'), { recursive: true });
  rmSync(join(root, 'src/App.vue'));
  expect(checkUi(root)).toEqual(['没有找到任何页面，检查没有生效']);
});
