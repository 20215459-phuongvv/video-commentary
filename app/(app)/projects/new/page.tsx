'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { UploadIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CHUNK_SIZE as CHUNK } from '@/lib/upload-constants';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { responseError } from '@/lib/ui/errors';

const MAX_TRIES = 3;
const EXTS = ['mp4', 'mov', 'mkv', 'webm'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));


export default function NewProjectPage() {
  const router = useRouter();
  // The shared Input is a plain function component (no forwardRef), so a ref on it is always null:
  // keep the chosen file in state instead.
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<'numbered' | 'raw'>('numbered');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function sendChunk(id: number, blob: Blob, index: number, total: number, size: number, ext: string) {
    let last = '';
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      if (attempt) await sleep(500 * 2 ** attempt);
      try {
        const res = await fetch(`/api/projects/${id}/upload?index=${index}&total=${total}&size=${size}&ext=${ext}`, {
          method: 'PUT',
          // Required by the server's CSRF guard (a cross-site page cannot send these without a preflight).
          headers: { 'content-type': 'application/octet-stream', 'x-requested-with': 'fetch' },
          body: blob,
        });
        if (res.ok) return;
        last = await responseError(res);
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) break;
      } catch {
        last = 'Mất kết nối mạng';
      }
    }
    throw new Error(last || 'Tải lên thất bại');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError('Vui lòng nhập tiêu đề.');
    if (!file) return setError('Vui lòng chọn tệp video.');
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!EXTS.includes(ext)) return setError('Chỉ hỗ trợ tệp mp4, mov, mkv hoặc webm.');
    setBusy(true);
    setPct(0);
    try {
      // Resume an interrupted upload for the same project if we remember it.
      const key = `vc-upload:${file.name}:${file.size}:${file.lastModified}`;
      let id: number | null = null;
      try {
        const saved = Number(localStorage.getItem(key));
        if (saved) {
          const r = await fetch(`/api/projects/${saved}/upload`);
          if (r.ok) id = saved;
        }
      } catch {}
      if (id === null) {
        const res = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: title.trim(), mode }) });
        if (!res.ok) throw new Error(await responseError(res));
        id = ((await res.json()) as { id: number }).id;
        try {
          localStorage.setItem(key, String(id));
        } catch {}
      }
      const total = Math.max(1, Math.ceil(file.size / CHUNK));
      const st = await fetch(`/api/projects/${id}/upload`);
      const have = new Set<number>(st.ok ? ((await st.json()) as { received: number[] }).received : []);
      setPct(Math.round((have.size / total) * 100));
      for (let i = 0; i < total; i++) {
        if (have.has(i)) continue;
        await sendChunk(id, file.slice(i * CHUNK, (i + 1) * CHUNK), i, total, file.size, ext);
        have.add(i);
        setPct(Math.round((have.size / total) * 100));
      }
      try {
        localStorage.removeItem(key);
      } catch {}
      router.push(`/projects/${id}`);
    } catch (err) {
      setError((err instanceof Error ? err.message : 'Tải lên thất bại') + ' Bạn có thể chọn lại cùng tệp để tiếp tục.');
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl">
      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-xl">Dự án mới</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-5">
            <div className="space-y-2">
              <label htmlFor="title" className="text-sm font-medium">Tiêu đề</label>
              <Input id="title" value={title} maxLength={200} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <fieldset className="space-y-2" disabled={busy}>
              <legend className="text-sm font-medium">Loại video</legend>
              {(
                [
                  ['numbered', 'Đã đánh số sẵn'],
                  ['raw', 'Video thô cần đánh số'],
                ] as const
              ).map(([v, label]) => (
                <label key={v} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="mode" value={v} checked={mode === v} onChange={() => setMode(v)} />
                  {label}
                </label>
              ))}
            </fieldset>
            <div className="space-y-2">
              <label htmlFor="file" className="text-sm font-medium">Tệp video</label>
              <Input id="file" type="file" accept=".mp4,.mov,.mkv,.webm,video/*" disabled={busy} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </div>
            {busy && (
              <div className="space-y-1" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
                <p className="text-xs text-muted-foreground">Đang tải lên… {pct}%</p>
              </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={busy}>
              <UploadIcon /> {busy ? 'Đang tải lên' : 'Tải lên'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
