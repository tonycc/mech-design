/** 虚构的一条结论；字段与向模型要求的相同，故意改坏时可以少写或写错 */
export type Said = Record<string, unknown> & { quotes?: { page: number; text: string }[] };

const reply = (answer: unknown) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });

/** 虚构的大模型：把“XX limit is 0.2 mm”这样的每一行拆成一条结论。扫描页认不出图，按顺序给出预先写好的文字 */
export class DocumentModel {
  scans: { text: string; clear?: boolean; problem?: string }[] = [];
  /** 故意改坏一条；attempt 是第几次问，从 1 开始 */
  spoil: ((said: Said, attempt: number) => Said | Said[]) | undefined;
  /** 优先于正常回答 */
  special: ((step: string, prompt: string) => Response | undefined | Promise<Response | undefined>) | undefined;
  /** 复核一条：返回理由表示不支持，null 表示支持，undefined 表示漏答；prompt 里有所在页的原文 */
  judge: ((said: Record<string, any>, prompt: string) => string | null | undefined) = () => null;
  /** 复核时认为与已有的哪一条意思相同，返回它的编号 */
  same: (said: Record<string, any>, known: { id: string; statement: string }[]) => string | undefined = () => undefined;
  /** 每条结论标哪些用语 */
  terms: string[] = ['cup'];
  asked: { step: string; prompt: string; image?: Buffer }[] = [];
  count(step: string): number {
    return this.asked.filter((a) => a.step === step).length;
  }
  private say(line: string, page: number): Said {
    const [, name, value, unit] = /^(\w+) limit is ([\d.]+)(?: ([\w/]+))?/.exec(line)!;
    const amount = `${value}${unit ? ` ${unit}` : ''}`;
    return { kind: 'baseline', statement: `${name} 的限值为 ${amount}`, conditions: '', metric: `${name}限值`, value: Number(value), unit: unit ?? '', slots: [], symptoms: [], quotes: [{ page, text: line }] };
  }
  private spoiled(said: Said, attempt: number): Said[] {
    return [this.spoil?.(said, attempt) ?? said].flat();
  }
  readonly fetch = (async (_: unknown, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body)) as { messages: { content: string | { type: string; text?: string; image_url?: { url: string } }[] }[] };
    const system = messages[0]!.content as string;
    const content = messages[1]!.content;
    const prompt = typeof content === 'string' ? content : content.find((c) => c.type === 'text')!.text!;
    const url = typeof content === 'string' ? undefined : content.find((c) => c.type === 'image_url')?.image_url?.url;
    const step = /"clear"/.test(system) ? 'scan' : /"items"/.test(system) ? 'terms' : /"reviews"/.test(system) ? 'knowledge_review' : 'conclusions';
    this.asked.push({ step, prompt, ...(url ? { image: Buffer.from(url.split(',')[1]!, 'base64') } : {}) });
    const special = await this.special?.(step, prompt);
    if (special) return special;
    if (step === 'scan') return reply({ clear: true, ...this.scans.shift()! });
    if (step === 'knowledge_review') {
      const list = prompt.split('要复核的结论：\n')[1]!;
      const asked = JSON.parse(list.slice(0, list.lastIndexOf(']') + 1)) as Record<string, any>[];
      const known = [...(prompt.split('已有的设计知识（编号｜结论）：\n')[1]?.split('\n\n')[0] ?? '').matchAll(/^(\w+)｜(.+)$/gm)].map((m) => ({ id: m[1]!, statement: m[2]! }));
      return reply({ reviews: asked.flatMap((x) => { const problem = this.judge(x, prompt); return problem === undefined ? [] : [{ id: x.id, supported: problem === null, problem: problem ?? '', same_as: this.same(x, known) ?? '' }]; }) });
    }
    if (step === 'terms') {
      return reply({ items: [...prompt.matchAll(/^(K\d+)：/gm)].map((m) => ({ id: m[1], terms: this.terms })), new_terms: this.terms.includes('cup') ? [{ id: 'cup', kind: '零件', name: '油杯' }] : [] });
    }
    const failing = prompt.split('没有通过的结论：\n')[1];
    if (failing) {
      const attempt = this.asked.filter((a) => a.step === 'conclusions' && a.prompt.split('要提炼的内容：')[1]!.split('没有通过的结论')[0]!.trim() === prompt.split('要提炼的内容：')[1]!.split('没有通过的结论')[0]!.trim()).length;
      const list = JSON.parse(failing.slice(0, failing.lastIndexOf(']') + 1)) as { id: string; conclusion: Said }[];
      return reply({ fixes: list.map(({ id, conclusion }) => ({ id, conclusions: this.spoiled(conclusion, attempt) })) });
    }
    const body = prompt.split('要提炼的内容：\n')[1]!.split('\n\n后一页的开头')[0]!;
    const conclusions = body.split(/(?=【)/).flatMap((block) => {
      const page = Number(/page 写 (\d+)】/.exec(block)?.[1]);
      return [...block.matchAll(/^\w+ limit is .+$/gm)].flatMap((m) => this.spoiled(this.say(m[0].trim(), page), 1));
    });
    return reply({ language: 'en', conclusions });
  }) as typeof fetch;
}
export const failWith = (status: number) => new Response('', { status });
export { reply };
