'use client';

import { useCallback, useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Totals = { inputTokens: number; outputTokens: number; calls: number };
type Usage = {
  total: Totals;
  byKey: (Totals & { apiKeyId: number | null; label: string | null })[];
  byUser: (Totals & { userId: number | null; email: string | null })[];
};

const fmt = (n: number) => n.toLocaleString('vi-VN');

function UsageTable({ title, rows }: { title: string; rows: { id: string; name: string; t: Totals }[] }) {
  return (
    <div className="mt-6">
      <h3 className="font-heading text-lg font-medium">{title}</h3>
      <div className="mt-2 rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tên</TableHead>
              <TableHead className="text-right">Token vào</TableHead>
              <TableHead className="text-right">Token ra</TableHead>
              <TableHead className="text-right">Số lần gọi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-muted-foreground">
                  Chưa có dữ liệu.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.name}</TableCell>
                  <TableCell className="text-right">{fmt(r.t.inputTokens)}</TableCell>
                  <TableCell className="text-right">{fmt(r.t.outputTokens)}</TableCell>
                  <TableCell className="text-right">{fmt(r.t.calls)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export default function UsagePage() {
  const [data, setData] = useState<Usage | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const res = await fetch(`/api/admin/usage?${qs}`);
      if (!res.ok) throw new Error();
      setData((await res.json()) as Usage);
    } catch {
      setError('Không thể tải dữ liệu sử dụng.');
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <h2 className="font-heading text-2xl font-semibold">Sử dụng</h2>
      <p className="mt-2 text-sm text-muted-foreground">Lượng token Gemini đã dùng, theo API key và theo người dùng.</p>

      <div className="mt-4 flex flex-wrap gap-2">
        <Input className="w-40" type="date" aria-label="Từ ngày" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input className="w-40" type="date" aria-label="Đến ngày" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>

      {error && <p className="mt-4 text-sm text-destructive">{error}</p>}
      {data && (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              ['Token vào', data.total.inputTokens],
              ['Token ra', data.total.outputTokens],
              ['Số lần gọi', data.total.calls],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border p-4">
                <p className="text-xs text-muted-foreground">{k}</p>
                <p className="mt-1 text-2xl font-semibold">{fmt(v as number)}</p>
              </div>
            ))}
          </div>
          <UsageTable
            title="Theo API key"
            rows={data.byKey.map((r) => ({
              id: String(r.apiKeyId),
              name: r.label ?? '(key đã xóa)',
              t: r,
            }))}
          />
          <UsageTable
            title="Theo người dùng"
            rows={data.byUser.map((r) => ({
              id: String(r.userId),
              name: r.email ?? '(người dùng đã xóa)',
              t: r,
            }))}
          />
        </>
      )}
    </div>
  );
}
