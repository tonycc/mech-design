import type { z } from 'zod';

/** 把契约错误写成“字段路径：原因” */
export const describeError = (error: z.ZodError): string[] =>
  error.issues.map((i) => {
    const message = i.code === 'invalid_type' && i.message.endsWith('received undefined') ? '没有填写' : i.message;
    return i.path.length ? `${i.path.join('.')}：${message}` : message;
  });
