export interface Marks { left: string; right: string; /** Plaats van de schuiflijn, of null voor één beeld. */ split: number | null; credits: string }

/** Zet opschrift, schuiflijn en bron op een beeld: zonder die gegevens is een periode of schets misleidend. */
export async function annotate(blob: Blob, { left, right, split, credits }: Marks): Promise<Blob> {
  const img = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const size = Math.max(14, Math.round(c.width / 70)), pad = size * 0.6;
  const tag = (text: string, x: number, y: number, right = false) => {
    const w = ctx.measureText(text).width + pad * 2;
    ctx.fillStyle = '#14191be0'; ctx.fillRect(right ? x - w : x, y, w, size * 1.9);
    ctx.fillStyle = '#eef0ea'; ctx.fillText(text, (right ? x - w : x) + pad, y + size * 1.32);
  };
  ctx.font = `600 ${size}px "IBM Plex Sans",sans-serif`;
  if (split !== null) {
    const x = Math.round(c.width * split);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(x - 1, 0, Math.max(2, size / 6), c.height);
    tag(left, x - pad, pad, true); tag(right, x + pad, pad);
  } else tag(left, pad, pad);
  ctx.font = `${Math.round(size * 0.75)}px "IBM Plex Sans",sans-serif`;
  tag(credits, 0, c.height - size * 1.9);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('De afbeelding kan niet gemaakt worden.'))), 'image/png'));
}
