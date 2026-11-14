'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboardIcon,
  FolderKanbanIcon,
  KeyRoundIcon,
  BarChart3Icon,
  ScrollTextIcon,
  UsersRoundIcon,
  SettingsIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  LogOutIcon,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';

const SIDEBAR_COLLAPSED_KEY = 'sidebar_collapsed';

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const role = user?.role;
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1');
    } catch {
      /* storage unavailable */
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  };

  return (
    <div className="flex h-screen bg-muted/30">
      <aside
        className={cn(
          'flex shrink-0 flex-col border-r bg-background transition-[width] duration-200',
          collapsed ? 'w-16' : 'w-56'
        )}
      >
        <div className={cn('flex items-center gap-2 border-b p-4', collapsed && 'justify-center px-2')}>
          {!collapsed && (
            <div className="min-w-0">
              <h1 className="font-heading text-lg font-semibold">Video Commentary</h1>
              <p className="mt-1 text-xs text-muted-foreground">Bình luận video</p>
            </div>
          )}
        </div>
        <nav className="flex flex-1 flex-col gap-1 p-3">
          <SidebarLink href="/" label="Dashboard" icon={LayoutDashboardIcon} exact collapsed={collapsed} />
          <SidebarLink href="/projects" label="Dự án" icon={FolderKanbanIcon} collapsed={collapsed} />
          {role === 'admin' && (
            <>
              <Separator className="my-2" />
              {!collapsed && (
                <p className="px-3 pb-1 text-xs font-medium uppercase text-muted-foreground">Admin</p>
              )}
              <SidebarLink href="/admin/keys" label="API keys" icon={KeyRoundIcon} collapsed={collapsed} />
              <SidebarLink href="/admin/usage" label="Sử dụng" icon={BarChart3Icon} collapsed={collapsed} />
              <SidebarLink href="/admin/logs" label="Nhật ký" icon={ScrollTextIcon} collapsed={collapsed} />
              <SidebarLink href="/admin/users" label="Người dùng" icon={UsersRoundIcon} collapsed={collapsed} />
              <SidebarLink href="/admin/settings" label="Cài đặt" icon={SettingsIcon} collapsed={collapsed} />
            </>
          )}
        </nav>
        <Separator />
        <div className={cn('flex items-center gap-2 p-3', collapsed ? 'flex-col' : 'justify-between')}>
          {user && (
            <>
              {!collapsed && (
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={user.email}>
                  {user.name}
                </span>
              )}
              <Button variant="ghost" size="icon-sm" onClick={logout} title="Đăng xuất">
                <LogOutIcon />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleCollapsed}
            title={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
          >
            {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
          </Button>
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto p-6">{children}</main>
    </div>
  );
}

function SidebarLink({
  href,
  label,
  icon: Icon,
  exact,
  collapsed,
}: {
  href: string;
  label: string;
  icon: React.ElementType;
  exact?: boolean;
  collapsed: boolean;
}) {
  const pathname = usePathname();
  const isActive = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors',
        collapsed && 'justify-center px-0',
        isActive
          ? 'bg-accent font-medium text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
      )}
    >
      <Icon className="size-4 shrink-0" />
      {!collapsed && label}
    </Link>
  );
}
