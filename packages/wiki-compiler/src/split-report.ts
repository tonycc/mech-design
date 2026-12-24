// 命令行里显示拆解的过程和结果
import { type SplitResult } from './split-family.ts';

export const showStep = (docId: string, message: string) => console.log(`  ${docId}  ${message}`);

/** 有问题时返回 false */
export function showSplit({ done, failed, unlabelled, skipped, left, error }: SplitResult): boolean {
  if (done.length) console.log(`已处理 ${done.length} 件：${done.join('、')}`);
  for (const f of failed) console.log(`未拆解  ${f.docId}：${f.problem}`);
  for (const u of unlabelled) console.log(`部位待补  ${u.docId}：${u.problem}`);
  for (const s of skipped) console.log(`已跳过  ${s.docId}：${s.problem}`);
  if (error) console.error(`拆解已停下${left.length ? `，还有 ${left.length} 件没有处理` : ''}：${error}`);
  const complete = !error && !unlabelled.length && !skipped.length;
  if (!complete) console.error('排除问题后运行 pnpm patents:split，会接着处理');
  return complete;
}
