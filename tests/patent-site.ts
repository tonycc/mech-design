/** 虚构的专利站，按真实专利页的结构生成页面 */
export interface App { application: string; publications: string[]; status?: string; parent?: [application: string, publication: string | null, relation: string]; children?: string[]; /** 页面的 Worldwide Applications 列出它的申请号，不用打开它自己的页面就能知道 */ worldwide?: boolean; priority?: [application: string, publication?: string] }

const TEXT: Record<string, [claims: string[], description: string]> = {
  zh: [['一种铰链，包括两片页板和销轴。', '如权利要求1所述的铰链，其中销轴空心。'], '销轴由油槽润滑，页板为钢制。'],
  en: [['A hinge comprising two leaves and a pin.', 'The hinge of claim 1, wherein the pin is hollow.'], 'The pin is lubricated by an oil groove.'],
  ja: [['二枚の羽根と軸とを備える蝶番。', '前記軸は中空である、請求項１に記載の蝶番。'], '軸は油溝によって潤滑される。'],
  de: [['Scharnier mit zwei Platten und einem Stift.', 'Scharnier nach Anspruch 1, wobei der Stift hohl ist.'], 'Der Stift wird durch eine Nut mit dem Öl geschmiert.'],
};
export const OFFICE: Record<string, string> = { CN: 'zh', JP: 'ja', DE: 'de', US: 'en', EP: 'en', WO: 'ja', MY: 'en', HU: 'en' };

const row = (kind: string, values: Record<string, string | null | undefined>) =>
  `<tr itemprop="${kind}">${Object.entries(values).flatMap(([k, v]) => (v ? [`<td><span itemprop="${k}">${v}</span></td>`] : [])).join('')}</tr>`;

export class Site {
  readonly apps: App[];
  readonly broken = new Map<string, () => Response>();
  readonly asked: string[] = [];
  /** 页面上有 PDF 链接的公开号，和请求它时返回什么 */
  readonly pdfs = new Map<string, () => Response>();
  readonly askedPdfs: string[] = [];
  /** 链接指向哪里 */
  pdfUrl = (publication: string) => `https://patents.example.test/files/${publication}.pdf`;
  /** 这些件的德文页没有说明书，英文页只有一部分保留原文 */
  readonly partial = new Set<string>();
  constructor(apps: App[]) {
    this.apps = apps;
  }
  page(publication: string, language: string): string | undefined {
    // 不带种类代码的号码，返回授权文本的页面
    if (/\d$/.test(publication)) publication = this.apps.flatMap((a) => a.publications).findLast((p) => p.replace(/[A-Z]\d?$/, '') === publication) ?? publication;
    const app = this.apps.find((a) => a.publications.includes(publication));
    if (!app) return undefined;
    const original = OFFICE[publication.slice(0, 2)]!;
    const [claims, description] = TEXT[original]!;
    const [en, enDescription] = TEXT.en!;
    const shown = (text: string, translation: string) => (language === original ? text : `<span class="notranslate"><span class="google-src-text">${text}</span> ${translation}</span>`);
    const aside = language === original ? '' : '<aside><span itemprop="translatedLanguage">x</span></aside>';
    const partial = this.partial.has(publication);
    const html = `<html><body>${this.pdfs.has(publication) ? `<a href="${this.pdfUrl(publication)}" itemprop="pdfLink">Download PDF</a>` : ''}<dd itemprop="publicationNumber">${publication}</dd><dd itemprop="applicationNumber">${app.application}</dd>
      <span itemprop="title">${original === 'zh' ? '铰链' : 'Hinge'}</span><dd itemprop="assigneeOriginal">Example Co.</dd>
      ${app.status ? `<dd itemprop="legalStatusIfi"><span itemprop="status">${app.status}</span></dd>` : ''}
      <section itemprop="description"><h2>Description</h2>${aside}<div itemprop="content" html>${partial ? (language === original ? '' : `${shown(description, enDescription)}<p>This part was only translated.</p>`) : shown(description, enDescription)}</div></section>
      <section itemprop="claims"><h2>Claims (<span itemprop="count">2</span>)</h2>${aside}<div itemprop="content" html>${claims.map((c, i) => `<div class="claim" num="${i + 1}"><div class="claim-text">${shown(c, en[i]!)}</div></div>`).join('')}</div></section>
      <table>${app.publications.map((p, i) => row('pubs', { publicationNumber: p, publicationDate: `20${20 + i}-01-01` })).join('')}
      ${this.apps.filter((a) => a !== app && !a.parent).flatMap((a) => a.publications).map((p) => row('docdbFamily', { publicationNumber: p })).join('')}
      ${this.apps.filter((a) => a !== app && a.worldwide).flatMap((a) => a.publications.map((p) => row('applications', { applicationNumber: a.application, representativePublication: p }))).join('')}
      ${app.parent ? row('parentApps', { applicationNumber: app.parent[0], relationType: app.parent[2], representativePublication: app.parent[1] }) : ''}
      ${(app.children ?? []).map((p) => row('childApps', { representativePublication: p })).join('')}
      ${app.priority ? row('appsClaimingPriority', { applicationNumber: app.priority[0], representativePublication: app.priority[1], priorityDate: '2019-01-01' }) : ''}</table></body></html>`;
    // 只登记了申请的，页面没有权利要求和说明书
    return /[AD]0$/.test(publication) ? html.replace(/<section[\s\S]*?<\/section>/g, '') : html;
  }
  readonly fetch = (async (input: string | URL | Request) => {
    const pdf = /\/files\/([^/]+)\.pdf$/.exec(String(input))?.[1];
    if (pdf) {
      this.askedPdfs.push(pdf);
      return this.pdfs.get(pdf)!();
    }
    const [, publication, language] = /\/patent\/([^/]+)\/(\w+)$/.exec(String(input))!;
    this.asked.push(`${publication}/${language}`);
    const broken = this.broken.get(publication!);
    if (broken) return broken();
    const html = this.page(publication!, language!);
    return new Response(html ?? 'no such page', { status: html ? 200 : 404 });
  }) as typeof fetch;
}

/** 一个家族：美国、中国、日本和德国各一件，中国另有一件分案，还有一件国际申请和一件译本 */
export const sampleApps = (): App[] => [
  { application: 'US16/000,001', publications: ['US20200000001A1', 'US10000001B2'], status: 'Active', priority: ['JP2019000001A', 'JP7000001B2'] },
  { application: 'CN202010000001.5A', publications: ['CN111000001A', 'CN111000001B'], status: 'Active', children: ['CN222000002B'] },
  { application: 'CN202110000002.6A', publications: ['CN222000002A', 'CN222000002B'], status: 'Active', parent: ['CN202010000001.5A', 'CN111000001B', 'Division'] },
  { application: 'JP2019000001A', publications: ['JP2020000001A', 'JP7000001B2'], status: 'Expired - Fee Related' },
  { application: 'DE102020000001.2A', publications: ['DE102020000001A1', 'DE102020000001B4'], status: 'Active' },
  { application: 'PCT/JP2020/000001', publications: ['WO2020000001A1'] },
  { application: 'EP20000001.1A', publications: ['EP3000001A1', 'EP3000001B1'], status: 'Active' },
  { application: 'ES20000001T', publications: ['ES2000001T3'] },
];
