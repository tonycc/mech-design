import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeTypes, type RootNode, type TemplateChildNode } from '@vue/compiler-core';
import postcss from 'postcss';
import ts from 'typescript';
import { parse } from 'vue/compiler-sfc';

// 规则见 docs/platform/admin_ui_spec.md 第 7 节
const TOKENS: Record<string, string> = {
  '--color-bg-base': '#ffffff', '--color-bg-page': '#f9fafb', '--color-bg-subtle': '#f3f4f6',
  '--color-border': '#e5e7eb', '--color-border-strong': '#d1d5db',
  '--color-text-heading': '#111827', '--color-text-primary': '#374151', '--color-text-secondary': '#6b7280', '--color-text-muted': '#9ca3af',
  '--color-primary': '#2563eb', '--color-primary-light': '#eff6ff', '--color-primary-dark': '#1d4ed8',
  '--color-success': '#10b981', '--color-success-light': '#ecfdf5', '--color-success-strong': '#047857',
  '--color-warning': '#f59e0b', '--color-warning-light': '#fffbeb', '--color-warning-strong': '#b45309',
  '--color-danger': '#ef4444', '--color-danger-light': '#fef2f2', '--color-danger-strong': '#dc2626',
};
const CLASSES = ['ops-page', 'overview-strip', 'status-tabs', 'tab-bar', 'filter-bar', 'content-panel', 'content-panel--flush', 'data-table', 'stack-cell'];
/** 唯一可以写 h1 的地方：顶栏 */
const SHELL = 'src/components/AppShell.vue';
/** 色值本身就能认出来，写在哪里都算 */
const VALUE = /(?<![\w&/#-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
/** 颜色名称也是普通单词，只在样式和颜色属性里算 */
const NAMED = new RegExp(
  `(?<![\\w-])(?:${`
aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse
chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green
greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey
snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
`.trim().split(/\s+/).join('|')})(?![\\w-])`,
  'i',
);
const COLORED = /color|background|fill|stroke|border|outline|shadow|gradient/i;
/** 这些属性的值是名称，不是颜色 */
const NOT_COLOR = /^(?:font|animation|grid|transition|content|will-change|container|counter|view-transition)/i;

type Report = (offset: number, message: string) => void;
const hardCoded = (value: string) => `写死了色值 ${value}，改用设计变量`;

function checkCss(css: string, report: Report) {
  postcss.parse(css).walkDecls((decl) => {
    // 引号里的文字和网址不是颜色
    const value = decl.value.replace(/(["'])(?:\\.|(?!\1).)*\1|url\([^)]*\)/gs, ' ');
    const color = VALUE.exec(value) ?? (NOT_COLOR.test(decl.prop) ? null : NAMED.exec(value));
    if (color) report(decl.source!.start!.offset, hardCoded(color[0]));
  });
}

/** 检查脚本或模板表达式里的字符串；styled 表示整段都是样式，颜色名称一律算 */
function checkScript(code: string, styled: boolean, report: Report) {
  const file = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node, colored: boolean) => {
    let inside = colored;
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) inside ||= COLORED.test(node.name.getText());
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) inside ||= COLORED.test(node.left.getText());
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const color = VALUE.exec(node.text) ?? (inside ? NAMED.exec(node.text) : null);
      if (color) report(node.getStart(), hardCoded(color[0]));
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(file, styled);
}

function checkTemplate(node: RootNode | TemplateChildNode, shell: boolean, report: Report) {
  if (node.type === NodeTypes.ELEMENT) {
    const at = node.loc.start.offset;
    if (/^table$/i.test(node.tag)) report(at, '不能用原生 table，改用 el-table');
    if (/^h1$/i.test(node.tag) && !shell) report(at, '内容区不能写 h1，页面标题只在顶栏');
    for (const prop of node.props) {
      if (prop.type === NodeTypes.ATTRIBUTE) {
        const value = prop.value?.content ?? '';
        const start = prop.loc.start.offset;
        if (prop.name === 'style') checkCss(value, (_offset, message) => report(start, message));
        // 链接里的 # 是页内地址
        else if (!/^(?:href|to|src|id)$/.test(prop.name)) {
          const color = VALUE.exec(value) ?? (COLORED.test(prop.name) ? NAMED.exec(value) : null);
          if (color) report(start, hardCoded(color[0]));
        }
      } else if (prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION) {
        const name = prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION ? prop.arg.content : '';
        if (/^(?:href|to|src|id)$/.test(name)) continue;
        const start = prop.exp.loc.start.offset;
        checkScript(`(${prop.exp.content})`, name === 'style' || COLORED.test(name), (_offset, message) => report(start, message));
      }
    }
  }
  if (node.type === NodeTypes.INTERPOLATION && node.content.type === NodeTypes.SIMPLE_EXPRESSION) {
    const start = node.loc.start.offset;
    checkScript(`(${node.content.content})`, false, (_offset, message) => report(start, message));
  }
  if ('children' in node) for (const child of node.children) if (typeof child === 'object') checkTemplate(child as TemplateChildNode, shell, report);
}

function checkFile(file: string, source: string, report: Report) {
  if (file.endsWith('.css')) return checkCss(source, report);
  if (file.endsWith('.ts')) return checkScript(source, false, report);
  const { descriptor, errors } = parse(source, { filename: file });
  if (errors.length) return report(0, `读不懂这个文件：${errors[0]!.message}`);
  if (descriptor.template?.ast) checkTemplate(descriptor.template.ast, file === SHELL, report);
  for (const block of [descriptor.script, descriptor.scriptSetup]) if (block) checkScript(block.content, false, (at, message) => report(block.loc.start.offset + at, message));
  for (const block of descriptor.styles) checkCss(block.content, (at, message) => report(block.loc.start.offset + at, message));
}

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
    const source = readFileSync(join(root, file), 'utf8');
    const report: Report = (offset, message) => problems.push(`${file}:${source.slice(0, offset).split('\n').length} ${message}`);
    try {
      checkFile(file, source, report);
    } catch (e) {
      report(0, `读不懂这个文件：${(e as Error).message}`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkUi(fileURLToPath(new URL('..', import.meta.url)));
  for (const p of problems) console.log(`错误  ${p}`);
  console.log(problems.length ? `页面规范检查不通过，共 ${problems.length} 处` : '页面规范检查通过');
  if (problems.length) process.exitCode = 1;
}
