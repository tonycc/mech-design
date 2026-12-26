import { reply } from './document-model.ts';

export type Item = Record<string, any>;

/** 虚构的大模型：把“X gap is 0.2 mm.”“X wears because …”“X sags unless …”这样的句子各拆成一条；规避参考写“不采用”某个要件 */
export class KnowledgeModel {
  /** 改坏一条结论；attempt 是写这一条的第几次，从 1 开始 */
  spoil: ((said: Item, attempt: number) => Item | Item[]) | undefined;
  /** 改坏一条规避参考 */
  around: ((said: Item, item: Item, attempt: number) => Item | undefined) | undefined;
  /** 返回理由表示不支持，undefined 表示漏答 */
  judge: (item: Item, prompt: string) => string | null | undefined = () => null;
  /** 与已有的哪一条相同 */
  same: (item: Item, prompt: string) => string = () => '';
  /** 同族另一国是怎么写的；不给的算没有写到 */
  other: ((item: Item, country: string, prompt: string) => Item | undefined) | undefined;
  special: ((step: string, prompt: string) => Response | undefined | Promise<Response | undefined>) | undefined;
  asked: { step: string; prompt: string }[] = [];
  private readonly times = new Map<string, number>();
  count = (step: string) => this.asked.filter((a) => a.step === step).length;
  private nth(key: string): number {
    this.times.set(key, (this.times.get(key) ?? 0) + 1);
    return this.times.get(key)!;
  }
  private say(text: string): Item[] {
    const base = { conditions: '', metric: '', value: null, unit: '', slots: [], symptoms: [], required_measure: '', measure_quote: [], quotes: [{ text }] };
    const [, name, verb, rest = ''] = /^The (\w+) (gap is|wears because|sags unless|breaks after) (.+)\.$/.exec(text) ?? [];
    if (!name) return [];
    if (verb === 'gap is') {
      const [value, unit] = rest.split(' ');
      return [{ ...base, kind: 'tolerance', statement: `${name} 的间隙取 ${rest}`, metric: `${name}_gap`, value: Number(value), unit }];
    }
    if (verb === 'wears because') return [{ ...base, kind: 'mechanism', statement: `${name} 的磨损来自 ${rest}` }];
    const failing = { ...base, kind: 'failure_mode', statement: `${name} 会失效`, slots: ['pin_joint'], symptoms: ['leaf_sagging'] };
    return [verb === 'sags unless' ? { ...failing, required_measure: `须保证 ${rest}`, measure_quote: [{ text }] } : failing];
  }
  private spoiled = (said: Item, key: string): Item[] => [this.spoil?.(said, this.nth(key)) ?? said].flat();
  readonly fetch = (async (_: unknown, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body)) as { messages: { content: string }[] };
    const [system, prompt] = [messages[0]!.content, messages[1]!.content];
    const step = /"compared"/.test(system) ? 'versions' : /"reviews"/.test(system) ? 'review' : /"arounds"/.test(system) ? 'around' : /"fixes"/.test(system) ? 'fix' : 'split';
    this.asked.push({ step, prompt });
    const special = await this.special?.(step, prompt);
    if (special) return special;
    const listed = (mark: string) => { const list = prompt.split(mark)[1]!; return JSON.parse(list.slice(0, list.lastIndexOf('\n]') + 2)) as Item[]; };
    if (step === 'versions') {
      return reply({ compared: listed('要对照的结论：\n').map((x) => ({ id: x.id, versions: x['要对照的国家'].map((country: string) => ({ country, quotes: [], result: 'absent', problem: '', ...this.other?.(x, country, prompt) })) })) });
    }
    if (step === 'review') {
      return reply({ reviews: listed('要复核的结论：\n').flatMap((x) => { const problem = this.judge(x, prompt); return problem === undefined ? [] : [{ id: x.id, supported: problem === null, problem: problem ?? '', same_as: this.same(x, prompt) }]; }) });
    }
    if (step === 'around') {
      return reply({ arounds: listed(prompt.includes('没有通过的条目：') ? '没有通过的条目：\n' : '比对结果：\n').flatMap((x) => {
        const said = { id: x.id, statement: `不采用${x['要件']}`, lacking: x['要求这个要件的'] };
        return (this.around ? this.around(said, x, this.nth(x['要件'])) : said) ?? [];
      }) });
    }
    if (step === 'fix') return reply({ fixes: listed('没有通过的结论：\n').map(({ id, conclusion }) => ({ id, conclusions: this.spoiled(conclusion, conclusion.statement) })) });
    const own = prompt.split('要提炼的内容：\n')[1]!.split('\n\n后文：')[0]!;
    return reply({ conclusions: own.split(/(?<=\.) /).flatMap((s) => this.say(s.trim())).flatMap((said) => this.spoiled(said, said.statement)) });
  }) as typeof fetch;
}
