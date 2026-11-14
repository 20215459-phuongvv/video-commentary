'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Row = { id: number; title: string; mode: string; status: string; createdAt: string };
const MODE: Record<string, string> = { numbered: 'Đã đánh số sẵn', raw: 'Video thô' };

export default function ProjectsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: { projects: Row[] }) => setRows(d.projects))
      .catch(() => setError(true));
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-heading text-2xl font-semibold">Dự án</h2>
        <Button render={<Link href="/projects/new" />}>Dự án mới</Button>
      </div>
      {error ? (
        <p className="text-sm text-destructive">Không thể tải danh sách dự án.</p>
      ) : rows === null ? (
        <p className="text-sm text-muted-foreground">Đang tải…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Chưa có dự án nào.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tiêu đề</TableHead>
              <TableHead>Loại</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead>Ngày tạo</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <Link href={`/projects/${r.id}`} className="font-medium hover:underline">{r.title}</Link>
                </TableCell>
                <TableCell>{MODE[r.mode] ?? r.mode}</TableCell>
                <TableCell>{r.status}</TableCell>
                <TableCell>{new Date(r.createdAt).toLocaleString('vi-VN')}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
