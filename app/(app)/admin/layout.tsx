'use client';

import type { ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';

/** UI guard only; every /api/admin route enforces admin access itself. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user?.role !== 'admin') {
    return (
      <div role="alert" className="rounded-lg border p-6 text-center">
        <h2 className="font-heading text-xl font-semibold">Bạn không có quyền truy cập</h2>
        <p className="mt-2 text-sm text-muted-foreground">Trang này chỉ dành cho quản trị viên.</p>
      </div>
    );
  }
  return <>{children}</>;
}
