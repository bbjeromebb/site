const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
export function crc32(data: Uint8Array): number { let c = 0xffffffff; for (const b of data) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export interface Entry { name: string; data: Uint8Array<ArrayBuffer> }
/** Zip zonder compressie: genoeg om een tekening en haar beeld samen te houden. */
export function zip(entries: Entry[], at = new Date()): Blob {
  const parts: Uint8Array<ArrayBuffer>[] = [], index: Uint8Array<ArrayBuffer>[] = [];
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1), day = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  let offset = 0, listed = 0;
  // Velden na de handtekening: [aantal bytes, waarde].
  const record = (sign: number, fields: [2 | 4, number][], name = new Uint8Array(0)) => {
    const out = new Uint8Array(4 + fields.reduce((s, [n]) => s + n, 0) + name.length), v = new DataView(out.buffer);
    v.setUint32(0, sign, true); let p = 4;
    for (const [n, x] of fields) { if (n === 2) v.setUint16(p, x, true); else v.setUint32(p, x, true); p += n; }
    out.set(name, p);
    return out;
  };
  for (const { name, data } of entries) {
    const bytes = new TextEncoder().encode(name);
    // Vlag 0x800: de naam staat in UTF-8.
    const common: [2 | 4, number][] = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, day], [4, crc32(data)], [4, data.length], [4, data.length], [2, bytes.length], [2, 0]];
    const head = record(0x04034b50, common, bytes), row = record(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]], bytes);
    parts.push(head, data); index.push(row);
    offset += head.length + data.length; listed += row.length;
  }
  const end = record(0x06054b50, [[2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, listed], [4, offset], [2, 0]]);
  return new Blob([...parts, ...index, end], { type: 'application/zip' });
}
