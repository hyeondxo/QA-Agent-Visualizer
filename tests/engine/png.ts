import { inflateSync } from 'node:zlib';

/** 8비트 RGB, RGBA PNG의 픽셀을 읽는다 */
export function decode(png: Buffer): { width: number; height: number; pixel(x: number, y: number): string } {
  const width = png.readUInt32BE(16);
  const channels = png[25] === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let p = 8; p < png.length; p += png.readUInt32BE(p) + 12) {
    if (png.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + png.readUInt32BE(p)));
  }
  const data = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const out = Buffer.alloc((data.length / (stride + 1)) * stride);
  for (let y = 0; y * (stride + 1) < data.length; y++) {
    const filter = data[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[y * stride + i - channels]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + i]! : 0;
      const c = i >= channels && y > 0 ? out[(y - 1) * stride + i - channels]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * stride + i] = data[y * (stride + 1) + 1 + i]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
  }
  return { width, height: png.readUInt32BE(20), pixel: (x, y) => out.subarray(y * stride + x * channels, y * stride + x * channels + 3).toString('hex') };
}
