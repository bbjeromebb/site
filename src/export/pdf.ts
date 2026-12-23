/** Kleine pdf-schrijver: paden, tekst en jpeg-beelden, met maten in millimeter vanaf linksonder. */
export type Pt = [number, number];
export interface Style { fill?: string; stroke?: string; width?: number; alpha?: number; fillAlpha?: number }
export interface Picture { jpeg: Uint8Array<ArrayBuffer>; width: number; height: number }

const MM = 72 / 25.4;
const n = (v: number) => String(+v.toFixed(3));
const rgb = (hex: string) => [1, 3, 5].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
/** WinAnsi: Latijn 1 plus enkele leestekens die in titels voorkomen. */
const EXTRA: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, 'œ': 0x9c };
const hex = (t: string) => `<${[...t].map((c) => { const k = c.codePointAt(0)!; return (EXTRA[c] ?? (k >= 32 && k < 256 ? k : 63)).toString(16).padStart(2, '0'); }).join('')}>`;
/** Ruime schatting van de tekstbreedte in Helvetica. */
export const textWidth = (t: string, size: number, bold = false): number => [...t].reduce((s, c) => s + (/[iljt.,:;'|!()[\] ]/.test(c) ? 0.32 : /[A-Zmw%@]/.test(c) ? 0.76 : 0.56), 0) * size * (bold ? 1.06 : 1);
export function wrap(t: string, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const word of t.split(/\s+/)) { const last = lines[lines.length - 1]; if (last !== undefined && textWidth(`${last} ${word}`, size) <= width) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word); }
  return lines;
}

export class Sheet {
  readonly ops: string[] = [`${n(MM)} 0 0 ${n(MM)} 0 0 cm 1 j 1 J`];
  readonly pictures: Picture[] = [];
  readonly alphas = new Set<string>();
  constructor(readonly width: number, readonly height: number) {}

  private trace(rings: Pt[][], close: boolean): string { return rings.map((r) => r.map(([x, y], i) => `${n(x)} ${n(y)} ${i ? 'l' : 'm'}`).join(' ') + (close ? ' h' : '')).join(' '); }
  private state(fill: number, stroke: number): string { const key = `${n(fill)}_${n(stroke)}`; this.alphas.add(key); return `/G${key.replace(/\./g, 'p')} gs`; }
  path(rings: Pt[][], close: boolean, s: Style): void {
    const draw = rings.filter((r) => r.length > 1);
    if (!draw.length || (!s.fill && !s.stroke)) return;
    this.ops.push('q', this.state(s.fillAlpha ?? s.alpha ?? 1, s.alpha ?? 1));
    if (s.fill) this.ops.push(`${rgb(s.fill)} rg`);
    if (s.stroke) this.ops.push(`${rgb(s.stroke)} RG ${n(s.width ?? 0.2)} w`);
    this.ops.push(this.trace(draw, close), s.fill && s.stroke ? 'B*' : s.fill ? 'f*' : 'S', 'Q');
  }
  dot([x, y]: Pt, diameter: number, color: string, alpha = 1): void { this.ops.push('q', this.state(alpha, alpha), `${rgb(color)} RG ${n(diameter)} w ${n(x)} ${n(y)} m ${n(x)} ${n(y)} l S Q`); }
  text(x: number, y: number, size: number, t: string, o: { bold?: boolean; color?: string } = {}): void { this.ops.push(`BT /F${o.bold ? 2 : 1} ${n(size)} Tf ${rgb(o.color ?? '#1c211f')} rg ${n(x)} ${n(y)} Td ${hex(t)} Tj ET`); }
  /** Beeld met de hoeken linksonder, rechtsonder en linksboven. */
  picture(p: Picture, [cx, cy]: Pt, [rx, ry]: Pt, [tx, ty]: Pt): void { this.pictures.push(p); this.ops.push(`q ${[rx - cx, ry - cy, tx - cx, ty - cy, cx, cy].map(n).join(' ')} cm /I${this.pictures.length} Do Q`); }
  clip(ring: Pt[], draw: () => void): void { this.ops.push('q', this.trace([ring], true), 'W n'); draw(); this.ops.push('Q'); }
}

const bytes = (t: string) => new TextEncoder().encode(t);
async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> { return new Uint8Array(await new Response(new Response(data).body!.pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); }

export async function toPdf(sheets: Sheet[], title: string): Promise<Blob> {
  const objects: Uint8Array<ArrayBuffer>[][] = [];
  const add = (dict: string, stream?: Uint8Array<ArrayBuffer>) => objects.push(stream ? [bytes(`<<${dict}/Length ${stream.length}>>\nstream\n`), stream, bytes('\nendstream')] : [bytes(dict)]);
  add('<</Type/Catalog/Pages 2 0 R>>'); add('');
  for (const f of ['Helvetica', 'Helvetica-Bold']) add(`<</Type/Font/Subtype/Type1/BaseFont/${f}/Encoding/WinAnsiEncoding>>`);
  add(`<</Title${hex(title)}/Producer(Terreinmodel)>>`);
  const info = objects.length, pages: number[] = [];
  for (const s of sheets) {
    const images = s.pictures.map((p) => add(`/Type/XObject/Subtype/Image/Width ${p.width}/Height ${p.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode`, p.jpeg));
    const content = add('/Filter/FlateDecode', await deflate(bytes(s.ops.join('\n'))));
    const states = [...s.alphas].map((k) => { const [f, st] = k.split('_'); return `/G${k.replace(/\./g, 'p')}<</ca ${f}/CA ${st}>>`; }).join('');
    pages.push(add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(s.width * MM)} ${n(s.height * MM)}]/Contents ${content} 0 R/Resources<</Font<</F1 3 0 R/F2 4 0 R>>/ExtGState<<${states}>>/XObject<<${images.map((id, i) => `/I${i + 1} ${id} 0 R`).join('')}>>>>>>`));
  }
  objects[1] = [bytes(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((p) => `${p} 0 R`).join(' ')}]>>`)];
  const out: Uint8Array<ArrayBuffer>[] = [], offsets: number[] = [];
  let at = 0;
  const push = (b: Uint8Array<ArrayBuffer>) => { out.push(b); at += b.length; };
  push(bytes('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n'));
  objects.forEach((o, i) => { offsets.push(at); push(bytes(`${i + 1} 0 obj\n`)); o.forEach(push); push(bytes('\nendobj\n')); });
  const start = at;
  push(bytes(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objects.length + 1}/Root 1 0 R/Info ${info} 0 R>>\nstartxref\n${start}\n%%EOF\n`));
  return new Blob(out, { type: 'application/pdf' });
}
