/** 页面只用到校验结果，不必认识 zod */
interface Schema<T> {
  safeParse: (value: unknown) => { data?: T | undefined; error?: { issues: { path: PropertyKey[]; message: string }[] } | undefined };
}
/** 按规则核对，每一栏的第一个问题写进 bag；没有通过时返回 undefined */
export function checkSchema<T>(schema: Schema<T>, value: unknown, bag: Record<string, string>): T | undefined {
  for (const k of Object.keys(bag)) delete bag[k];
  const result = schema.safeParse(value);
  for (const i of result.error?.issues ?? []) bag[String(i.path.at(-1) ?? '_')] ??= i.message;
  return result.data;
}
