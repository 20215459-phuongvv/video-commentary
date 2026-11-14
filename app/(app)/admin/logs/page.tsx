'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ActivityRow } from '@/lib/activity';

const PAGE_SIZE = 50;

export default function LogsPage() {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page) });
      if (action.trim()) qs.set('action', action.trim());
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const res = await fetch(`/api/admin/logs?${qs}`);
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { rows: ActivityRow[]; total: number };
      setRows(data.rows);
      setTotal(data.total);
    } catch {
      setError('Không thể tải nhật ký hoạt động.');
    } finally {
      setLoading(false);
    }
  }, [page, action, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filter = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    setPage(1);
  };

  return (
    <div>
      <h2 className="font-heading text-2xl font-semibold">Nhật ký hoạt động</h2>
      <p className="mt-2 text-sm text-muted-foreground">Lịch sử đăng nhập và các thay đổi của quản trị viên.</p>

      <div className="mt-4 flex flex-wrap gap-2">
        <Input className="w-48" placeholder="Hành động (vd: auth.login)" value={action} onChange={filter(setAction)} />
        <Input className="w-40" type="date" aria-label="Từ ngày" value={from} onChange={filter(setFrom)} />
        <Input className="w-40" type="date" aria-label="Đến ngày" value={to} onChange={filter(setTo)} />
      </div>

      <div className="mt-4 rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Thời gian</TableHead>
              <TableHead>Người dùng</TableHead>
              <TableHead>Hành động</TableHead>
              <TableHead>Đối tượng</TableHead>
              <TableHead>Chi tiết</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-destructive">
                  {error}
                </TableCell>
              </TableRow>
            ) : loading ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">
                  Đang tải...
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">
                  Chưa có hoạt động nào.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap">{new Date(r.createdAt).toLocaleString('vi-VN')}</TableCell>
                  <TableCell>{r.userEmail ?? '—'}</TableCell>
                  <TableCell className="font-mono text-xs">{r.action}</TableCell>
                  <TableCell>{r.target ?? '—'}</TableCell>
                  <TableCell className="max-w-xs truncate font-mono text-xs">
                    {r.detail ? JSON.stringify(r.detail) : '—'}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total} bản ghi · Trang {page}/{pages}
        </span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            <ChevronLeftIcon data-icon="inline-start" />
            Trước
          </Button>
          <Button variant="outline" size="sm" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>
            Sau
            <ChevronRightIcon data-icon="inline-end" />
          </Button>
        </div>
      </div>
    </div>
  );
}
