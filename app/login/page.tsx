'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CircleAlertIcon } from 'lucide-react';

const ERRORS: Record<string, string> = {
  not_allowed: 'Email này chưa được cấp quyền truy cập.',
  denied: 'Bạn đã huỷ đăng nhập.',
  invalid_state: 'Phiên đăng nhập không hợp lệ, vui lòng thử lại.',
  exchange_failed: 'Không thể xác thực với Google, vui lòng thử lại.',
};

export default function LoginPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('error');
    if (code) setError(ERRORS[code] ?? 'Đăng nhập thất bại.');
  }, []);

  useEffect(() => {
    if (user) window.location.replace('/');
  }, [user]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader>
            <CardTitle className="pb-4 text-center text-xl">Video Commentary</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {error && (
              <div role="alert" className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                <CircleAlertIcon className="size-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <Button className="w-full" onClick={() => window.location.assign('/api/auth/google')}>
              Đăng nhập bằng Google
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
