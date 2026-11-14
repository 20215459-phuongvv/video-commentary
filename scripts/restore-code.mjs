// Khôi phục code từ file bundle do bundle-code.mjs tạo.
// Dùng: node scripts/restore-code.mjs [bundle.txt] [thư-mục-đích]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';

const src = process.argv[2] || 'code-bundle.txt';
const dest = resolve(process.argv[3] || 'restored');
const raw = readFileSync(src);
const buf = src.endsWith('.br') ? brotliDecompressSync(raw) : raw;
const HEAD = /^===== FILE: (.+) \((\d+) bytes\) =====$/;

let pos = 0, n = 0;
while (pos < buf.length) {
  const nl = buf.indexOf(10, pos);
  const m = nl < 0 ? null : HEAD.exec(buf.subarray(pos, nl).toString('utf8'));
  if (!m) throw new Error(`Header không hợp lệ tại byte ${pos}`);
  const start = nl + 1, len = Number(m[2]);
  const target = resolve(dest, m[1]);
  if (!target.startsWith(dest + sep)) throw new Error(`Đường dẫn không an toàn: ${m[1]}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, buf.subarray(start, start + len));
  pos = start + len + 1; // +1 cho "\n" ngăn cách
  n++;
}
console.log(`${n} files -> ${dest}`);
