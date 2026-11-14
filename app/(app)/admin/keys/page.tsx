'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { responseError } from '@/lib/ui/errors';

type ApiKey = {
  id: number;
  label: string;
  status: 'active' | 'disabled' | 'exhausted';
  last4: string;
  last_error: string | null;
  cooldown_until: string | null;
};

const STATUS_LABEL: Record<ApiKey['status'], string> = {
  active: 'Hoạt động',
  disabled: 'Đã tắt',
  exhausted: 'Hết hạn mức',
};


export default function KeysPage() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch('/api/admin/keys');
      if (!res.ok) throw new Error();
      setKeys(((await res.json()) as { keys: ApiKey[] }).keys);
    } catch {
      setError('Không thể tải danh sách API key.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim() || !value.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label, key: value }),
      });
      if (!res.ok) {
        toast.error(await responseError(res));
        return;
      }
      setLabel('');
      setValue('');
      toast.success('Đã thêm API key.');
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(k: ApiKey, status: 'active' | 'disabled') {
    const res = await fetch(`/api/admin/keys/${k.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) toast.error(await responseError(res));
    await load();
  }

  async function remove(k: ApiKey) {
    if (!window.confirm(`Xóa key "${k.label}"? Thao tác này không thể hoàn tác.`)) return;
    const res = await fetch(`/api/admin/keys/${k.id}`, { method: 'DELETE' });
    if (!res.ok) toast.error(await responseError(res));
    await load();
  }

  const cooling = (k: ApiKey) => k.cooldown_until && new Date(k.cooldown_until).getTime() > Date.now();

  return (
    <div>
      <h2 className="font-heading text-2xl font-semibold">API keys Gemini</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Các key được mã hóa khi lưu và xoay vòng tự động. Key đầy đủ không bao giờ được hiển thị lại.
      </p>

      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <Input className="w-48" placeholder="Nhãn" aria-label="Nhãn" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Input
          className="w-80"
          type="password"
          autoComplete="off"
          placeholder="Gemini API key"
          aria-label="Gemini API key"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={saving || !label.trim() || !value.trim()}>
          Thêm key
        </Button>
      </form>

      <div className="mt-4 rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nhãn</TableHead>
              <TableHead>Key</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead>Lỗi gần nhất</TableHead>
              <TableHead className="text-right">Thao tác</TableHead>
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
            ) : keys.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">
                  Chưa có API key nào.
                </TableCell>
              </TableRow>
            ) : (
              keys.map((k) => (
                <TableRow key={k.id}>
                  <TableCell>{k.label}</TableCell>
                  <TableCell className="font-mono text-xs">•••• {k.last4}</TableCell>
                  <TableCell>
                    <Badge variant={k.status === 'active' ? 'default' : 'secondary'}>{STATUS_LABEL[k.status]}</Badge>
                    {k.status === 'active' && cooling(k) && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        Tạm nghỉ đến {new Date(k.cooldown_until!).toLocaleTimeString('vi-VN')}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={k.last_error ?? ''}>
                    {k.last_error ?? '—'}
                  </TableCell>
                  <TableCell className="space-x-2 text-right">
                    {k.status === 'active' ? (
                      <Button variant="outline" size="sm" onClick={() => setStatus(k, 'disabled')}>
                        Tắt
                      </Button>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => setStatus(k, 'active')}>
                        Bật
                      </Button>
                    )}
                    <Button variant="destructive" size="sm" onClick={() => remove(k)}>
                      Xóa
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
