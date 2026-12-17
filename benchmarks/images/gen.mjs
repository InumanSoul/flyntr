// Synthetic local images for the 4.0 image-sidecar experiment: one 96x72
// RGB PNG per product (8x8 px blocks of seeded colors, ~1-3 KB each),
// deterministic from the product ID. No external assets.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";

export const W = 96, H = 72;
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
export function png(id) {
  let a = hash(id);
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const bw = W / 8, bh = H / 8, blocks = Array.from({ length: bw * bh }, () => [r() * 255, r() * 255, r() * 255].map(Math.floor));
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const b = blocks[Math.floor(y / 8) * bw + Math.floor(x / 8)], o = y * (W * 3 + 1) + 1 + x * 3;
      raw[o] = b[0]; raw[o + 1] = b[1]; raw[o + 2] = b[2];
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
/** Write dir/img/<id>.png and dir/images.json for every product. */
export function genImages(products, dir) {
  mkdirSync(join(dir, "img"), { recursive: true });
  const images = {};
  for (const p of products) {
    const f = `img/${p.id}.png`;
    writeFileSync(join(dir, f), png(p.id));
    images[p.id] = f;
  }
  writeFileSync(join(dir, "images.json"), JSON.stringify({ version: 1, images }) + "\n");
  return images;
}
