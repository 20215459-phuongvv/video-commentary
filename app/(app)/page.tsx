'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

type Project = { id: number; title: string; mode: string; status: string; createdAt: string };

const MODE: Record<string, string> = { numbered: 'Đã đánh số sẵn', raw: 'Video thô' };
const STATUS_LABEL: Record<string, string> = {
  uploading: 'Đang tải lên',
  assembling: 'Đang ghép tệp',
  processing: 'Đang xử lý',
  ready_for_cuts: 'Đang tìm cắt',
  ready_for_edit: 'Sẵn sàng',
  describing: 'Đang mô tả',
  described: 'Đã mô tả',
  commenting: 'Đang tạo bình luận',
  commented: 'Đã xong',
  failed: 'Lỗi',
};
const IN_PROGRESS = new Set(['uploading', 'assembling', 'processing', 'ready_for_cuts', 'describing', 'commenting']);
const DONE = new Set(['commented']);

export default function DashboardPage() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    fetch('/api/projects')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: { projects: Project[] }) => setProjects(d.projects))
      .catch(() => setError(true));
  }, []);

  const total = projects?.length ?? 0;
  const inProgress = projects?.filter((p) => IN_PROGRESS.has(p.status)).length ?? 0;
  const done = projects?.filter((p) => DONE.has(p.status)).length ?? 0;
  const recent = projects?.slice(0, 5) ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="font-heading text-2xl font-semibold">Dashboard</h2>
        <Button render={<Link href="/projects/new" />}>Dự án mới</Button>
      </div>

      {/* Stats */}
      {projects !== null && (
        <div className="grid grid-cols-3 gap-4">
          <div className="rounded-lg border bg-background p-4">
            <p className="text-sm text-muted-foreground">Tổng dự án</p>
            <p className="mt-1 text-3xl font-semibold">{total}</p>
          </div>
          <div className="rounded-lg border bg-background p-4">
            <p className="text-sm text-muted-foreground">Đang xử lý</p>
            <p className="mt-1 text-3xl font-semibold">{inProgress}</p>
          </div>
          <div className="rounded-lg border bg-background p-4">
            <p className="text-sm text-muted-foreground">Hoàn thành</p>
            <p className="mt-1 text-3xl font-semibold">{done}</p>
          </div>
        </div>
      )}

      {/* Recent projects */}
      <div className="rounded-lg border bg-background">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h3 className="font-medium">Dự án gần đây</h3>
          <Link href="/projects" className="text-sm text-primary hover:underline">Xem tất cả →</Link>
        </div>

        {error ? (
          <p className="p-4 text-sm text-destructive">Không thể tải dữ liệu.</p>
        ) : projects === null ? (
          <p className="p-4 text-sm text-muted-foreground">Đang tải…</p>
        ) : recent.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10">
            <p className="text-sm text-muted-foreground">Chưa có dự án nào.</p>
            <Button render={<Link href="/projects/new" />} variant="outline">Tạo dự án đầu tiên</Button>
          </div>
        ) : (
          <ul className="divide-y">
            {recent.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-muted/40">
                <div className="min-w-0">
                  <Link href={`/projects/${p.id}`} className="truncate font-medium hover:underline">
                    {p.title}
                  </Link>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {MODE[p.mode] ?? p.mode} · {new Date(p.createdAt).toLocaleString('vi-VN')}
                  </p>
                </div>
                <Badge variant={p.status === 'failed' ? 'destructive' : p.status === 'commented' ? 'default' : 'secondary'}>
                  {STATUS_LABEL[p.status] ?? p.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
