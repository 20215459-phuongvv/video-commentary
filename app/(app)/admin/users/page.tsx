'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/context/AuthContext';
import { responseError } from '@/lib/ui/errors';

type Role = 'admin' | 'user';
type AllowedUser = { email: string; role: Role; addedBy: string | null; createdAt: string; lastLoginAt?: string };

const ROLE_LABEL: Record<Role, string> = { admin: 'Quản trị viên', user: 'Người dùng' };
const SELECT_CLASS = 'h-8 rounded-lg border border-input bg-background px-2 text-sm disabled:opacity-50';
const itemUrl = (email: string) => `/api/admin/users/${encodeURIComponent(email)}`;
const JSON_HEADERS = { 'content-type': 'application/json' };

export default function UsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<AllowedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const inFlight = useRef(false);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const res = await fetch('/api/admin/users');
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { users: AllowedUser[] };
      if (seq !== loadSeq.current) return; // a newer load superseded this one
      setUsers(body.users);
      setLoadError(null);
    } catch {
      if (seq === loadSeq.current) setLoadError('Không thể tải danh sách người dùng.');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** One write at a time for the whole page; returns true on success. */
  async function write(url: string, init: RequestInit, okMsg: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        setError(await responseError(res));
        return false;
      }
      toast.success(okMsg);
      return true;
    } catch {
      setError('Không thể kết nối máy chủ, vui lòng thử lại.');
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
      await load();
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    const ok = await write('/api/admin/users', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ email: email.trim(), role }) }, 'Đã thêm người dùng.');
    if (ok) setEmail('');
  }

  const changeRole = (u: AllowedUser, next: Role) =>
    write(itemUrl(u.email), { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ role: next }) }, 'Đã đổi vai trò.');

  async function confirmRemove() {
    const target = removing;
    if (!target) return;
    setRemoving(null);
    await write(itemUrl(target), { method: 'DELETE' }, 'Đã xóa người dùng.');
  }

  return (
    <div>
      <h2 className="font-heading text-2xl font-semibold">Người dùng</h2>
      <p className="mt-2 text-sm text-muted-foreground">Chỉ các email trong danh sách này mới đăng nhập được.</p>

      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <Input className="w-72" type="email" placeholder="email@congty.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <select className={SELECT_CLASS} aria-label="Vai trò" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="user">{ROLE_LABEL.user}</option>
          <option value="admin">{ROLE_LABEL.admin}</option>
        </select>
        <Button type="submit" disabled={busy || !email.trim()}>
          Thêm
        </Button>
      </form>

      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Vai trò</TableHead>
              <TableHead>Người thêm</TableHead>
              <TableHead>Ngày thêm</TableHead>
              <TableHead className="text-right">Thao tác</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loadError ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-destructive">{loadError}</TableCell>
              </TableRow>
            ) : loading ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">Đang tải...</TableCell>
              </TableRow>
            ) : users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">Chưa có email nào.</TableCell>
              </TableRow>
            ) : (
              users.map((u) => (
                <TableRow key={u.email}>
                  <TableCell>
                    {u.email}
                    {u.email === me?.email && <Badge className="ml-2" variant="secondary">Bạn</Badge>}
                  </TableCell>
                  <TableCell>
                    <select
                      className={SELECT_CLASS}
                      aria-label={`Vai trò của ${u.email}`}
                      value={u.role}
                      disabled={busy}
                      onChange={(e) => void changeRole(u, e.target.value as Role)}
                    >
                      <option value="user">{ROLE_LABEL.user}</option>
                      <option value="admin">{ROLE_LABEL.admin}</option>
                    </select>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{u.addedBy ?? '—'}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{new Date(u.createdAt).toLocaleDateString('vi-VN')}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="destructive" size="sm" aria-label={`Xóa ${u.email}`} disabled={busy} onClick={() => setRemoving(u.email)}>
                      Xóa
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xóa người dùng?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing} sẽ không thể đăng nhập nữa. Dữ liệu dự án của họ vẫn được giữ lại.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Hủy
            </Button>
            <AlertDialogAction variant="destructive" onClick={() => void confirmRemove()}>
              Xác nhận xóa
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
