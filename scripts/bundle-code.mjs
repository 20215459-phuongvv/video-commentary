// Gom toàn bộ code trong repo vào 1 file txt.
// Dùng: node scripts/bundle-code.mjs [output.txt]
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, basename } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

const out = process.argv[2] || 'code-bundle.txt';
const SKIP_DIR = /(^|\/)(node_modules|\.next|\.git|\.superpowers)\//;
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.zip', '.mp4', '.mp3', '.woff', '.woff2', '.ttf', '.pdf', '.xlsx', '.diff']);
const SKIP_NAME = /^(\.env(\..*)?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
const MAX = 300 * 1024; // bỏ file > 300KB

// ls-files tôn trọng .gitignore; -co = tracked + untracked chưa ignore
const files = execSync('git ls-files -co --exclude-standard', { maxBuffer: 1 << 26 })
  .toString().split(/\r?\n/).filter(Boolean)
  .filter(f => f !== out && !SKIP_DIR.test(f) && !SKIP_EXT.has(extname(f).toLowerCase())
    && (!SKIP_NAME.test(basename(f)) || basename(f) === '.env.example'));

// Format: "===== FILE: <relative/path> (<bytes> bytes) =====\n" + nội dung đúng <bytes> byte + "\n"
// Có độ dài nên restore chính xác kể cả khi nội dung chứa dòng giống header.
const parts = []; let n = 0;
for (const f of files) {
  let buf;
  try { buf = readFileSync(f); } catch { continue; }
  if (buf.length > MAX || buf.includes(0)) continue; // quá lớn hoặc binary
  parts.push(Buffer.from(`===== FILE: ${f} (${buf.length} bytes) =====\n`), buf, Buffer.from('\n'));
  n++;
}
const all = Buffer.concat(parts);
writeFileSync(out, all);
// Nén brotli: code text thường giảm 4-6 lần. Dùng file .br này để gửi QR.
const br = brotliCompressSync(all, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: all.length } });
writeFileSync(out + '.br', br);
console.log(`${n} files -> ${out} (${(all.length / 1024).toFixed(0)} KB), ${out}.br (${(br.length / 1024).toFixed(0)} KB)`);
