// 命令行里显示拆解的过程和结果
import { type SplitResult } from './split-family.ts';

export const showStep = (docId: string, message: string) => console.log(`  ${docId}  ${message}`);

/** 有问题时返回 false */
export function showSplit({ done, failed, left, error }: SplitResult): boolean {
  if (done.length) console.log(`已拆解 ${done.length} 件：${done.join('、')}`);
  for (const f of failed) console.log(`未拆解  ${f.docId}：${f.problem}`);
  if (error) console.error(`拆解停在 ${left[0]}，还有 ${left.length} 件没有处理：${error}\n排除问题后运行 pnpm patents:split`);
  return !error;
}
