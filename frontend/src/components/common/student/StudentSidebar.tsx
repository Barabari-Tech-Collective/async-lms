import { useState } from 'react';
import {
  LayoutDashboard,
  BookOpen,
  ClipboardList,
  Trophy,
  User,
  Settings,
  MessageSquare,
  Code,
  FileText,
  BarChart2,
  CalendarCheck,
  ChevronDown,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useLocation, Link } from 'react-router';
import { useAppSelector } from '@/app/hooks';
import { selectUser } from '@/features/auth/authSelectors';
import Logo from '../Logo';

import SidebarToggleIcon from '@/components/common/icons/SidebarToggleIcon';

interface StudentSidebarProps {
  isOpen: boolean;
  isMobile?: boolean;
  onToggle: () => void;
  onCloseMobile?: () => void;
}

type MenuItem = {
  name: string;
  icon: LucideIcon;
  path: string;
  badge?: number;
};

const menuItems: MenuItem[] = [
  { name: 'Dashboard', icon: LayoutDashboard, path: '/dashboard/student' },
  { name: 'My Courses', icon: BookOpen, path: '/dashboard/student/courses' },
  {
    name: 'Assignments',
    icon: ClipboardList,
    path: '/dashboard/student/assignments',
  },
  {
    name: 'Code Playground',
    icon: Code,
    path: '/dashboard/student/editor-profile',
  },
  { name: 'Leaderboard', icon: Trophy, path: '/dashboard/student/leaderboard' },
  {
    name: 'AI Assistant',
    icon: MessageSquare,
    path: '/dashboard/student/ai-assistant',
  },
  {
    name: 'Resume Builder',
    icon: FileText,
    path: '/dashboard/student/resume-builder',
  },
  { name: 'Analytics', icon: BarChart2, path: '/dashboard/student/analytics' },
  { name: 'Profile', icon: User, path: '/dashboard/student/profile' },
  { name: 'Settings', icon: Settings, path: '/dashboard/student/settings' },
];

export default function StudentSidebar({
  isOpen,
  isMobile,
  onToggle,
  onCloseMobile,
}: StudentSidebarProps) {
  const { pathname } = useLocation();
  const user = useAppSelector(selectUser);
  const attendancePath = '/dashboard/student/attendance';
  const attendanceActive = pathname.startsWith(attendancePath);
  const [attendanceMenu, setAttendanceMenu] = useState<{ pathname: string; open: boolean }>();
  const attendanceOpen = attendanceMenu?.pathname === pathname ? attendanceMenu.open : attendanceActive;
  const expanded = isOpen || isMobile;

  const handleLinkClick = () => {
    if (isMobile && onCloseMobile) {
      onCloseMobile();
    }
  };

  const renderMenuItem = (item: MenuItem) => {
    const isActive = pathname === item.path;
    return (
      <Link
        key={item.name}
        to={item.path}
        onClick={handleLinkClick}
        className={cn(
          'flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all group relative min-h-[44px]',
          !isOpen && !isMobile ? 'justify-center' : 'justify-start',
          isActive
            ? 'bg-[#333d7c] text-white shadow-sm font-semibold'
            : 'hover:bg-[#f4f5f8] hover:text-[#1e2653] text-slate-600',
        )}
      >
        <item.icon
          size={20}
          className={cn(
            'shrink-0',
            isActive
              ? 'text-white'
              : 'text-slate-400 group-hover:text-[#1e2653]',
          )}
        />

        {(isOpen || isMobile) && (
          <>
            <span className='font-medium text-[14px] flex-1 truncate'>
              {item.name}
            </span>
            {item?.badge && !isActive && (
              <span className='bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full'>
                {item?.badge}
              </span>
            )}
            {isActive && (
              <div className='w-1.5 h-1.5 rounded-full bg-yellow-400 shrink-0' />
            )}
          </>
        )}
      </Link>
    );
  };

  return (
    <aside
      className={cn(
        'h-full flex flex-col transition-all duration-300 bg-white text-[#1e2653] border-r border-[#ebe5e5] shrink-0 overflow-hidden w-full',
        isMobile ? 'w-full' : isOpen ? 'w-64' : 'w-20',
      )}
    >
      {/* Brand Header */}
      <div
        className={cn(
          'h-16 flex items-center shrink-0 mt-2 border-b border-slate-100/80 transition-all',
          isOpen || isMobile
            ? 'justify-between px-4 sm:px-5'
            : 'flex-col justify-center gap-1 px-1 py-1'
        )}
      >
        <div className='flex items-center gap-2.5 min-w-0'>
          <Logo className={isOpen || isMobile ? 'h-9 w-9 sm:h-10 sm:w-10 shrink-0' : 'h-8 w-8 shrink-0'} iconOnly={!isOpen && !isMobile} />
          {(isOpen || isMobile) && (
            <span className='font-bold text-lg sm:text-xl text-blue-900 tracking-tight truncate'>
              CodeGuru
            </span>
          )}
        </div>

        {/* Toggle inside sidebar for desktop */}
        {!isMobile && (
          <button
            type='button'
            onClick={onToggle}
            className='p-1.5 rounded-lg text-slate-500 hover:text-blue-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0'
            aria-label={isOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            title={isOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          >
            <SidebarToggleIcon className='w-5 h-5' />
          </button>
        )}

        {/* Mobile Close Button */}
        {isMobile && onCloseMobile && (
          <button
            onClick={onCloseMobile}
            className='p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors'
            aria-label='Close Sidebar'
          >
            <X className='w-5 h-5' />
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav className='min-h-0 flex-1 py-3 px-3 space-y-1 overflow-x-hidden overflow-y-auto no-scrollbar'>
        {menuItems.slice(0, 3).map(renderMenuItem)}

        {/* Attendance Dropdown */}
        <div className='space-y-1'>
          <button
            type='button'
            aria-label='Attendance'
            aria-expanded={Boolean(expanded && attendanceOpen)}
            onClick={() => {
              if (!expanded) onToggle();
              setAttendanceMenu({ pathname, open: !expanded || !attendanceOpen });
            }}
            className={cn(
              'flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all group relative min-h-[44px] w-full',
              !expanded ? 'justify-center' : 'justify-start',
              attendanceActive
                ? 'bg-[#333d7c] text-white shadow-sm font-semibold'
                : 'hover:bg-[#f4f5f8] hover:text-[#1e2653] text-slate-600',
            )}
          >
            <CalendarCheck
              size={20}
              className={cn(
                'shrink-0',
                attendanceActive
                  ? 'text-white'
                  : 'text-slate-400 group-hover:text-[#1e2653]',
              )}
            />
            {expanded && (
              <>
                <span className='font-medium text-[14px] flex-1 truncate text-left'>
                  Attendance
                </span>
                <ChevronDown
                  size={16}
                  className={cn(
                    'shrink-0 transition-transform duration-200',
                    attendanceActive
                      ? 'text-white/80'
                      : 'text-slate-400 group-hover:text-[#1e2653]',
                    attendanceOpen && 'rotate-180',
                  )}
                />
              </>
            )}
          </button>

          {expanded && attendanceOpen && (
            <div className='space-y-1 pl-9 pr-1'>
              {[
                { label: 'Dashboard', path: attendancePath },
                { label: 'Classes', path: `${attendancePath}/classes` },
                { label: 'Recordings', path: `${attendancePath}/recordings` },
              ].map((item) => {
                const isSubActive = pathname === item.path;
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    onClick={handleLinkClick}
                    aria-current={isSubActive ? 'page' : undefined}
                    className={cn(
                      'flex items-center justify-between rounded-lg px-3 py-2 text-[13px] transition-colors',
                      isSubActive
                        ? 'bg-[#eef0f8] font-semibold text-[#333d7c]'
                        : 'text-slate-600 hover:bg-[#f4f5f8] hover:text-[#1e2653]',
                    )}
                  >
                    <span>{item.label}</span>
                    {isSubActive && (
                      <div className='w-1.5 h-1.5 rounded-full bg-[#333d7c] shrink-0' />
                    )}
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        {menuItems.slice(3).map(renderMenuItem)}
      </nav>

      {/* User Profile Section - Bottom */}
      <div className='p-4 border-t border-[#ebe5e5] bg-slate-50/50'>
        <div
          className={cn(
            'flex items-center gap-3',
            !isOpen && !isMobile && 'justify-center',
          )}
        >
          <div className='w-10 h-10 rounded-full bg-emerald-500 flex items-center justify-center text-white font-bold shrink-0 shadow-inner'>
            {user?.full_name?.charAt(0)?.toUpperCase() || 'S'}
          </div>
          {(isOpen || isMobile) && (
            <div className='min-w-0 flex-1'>
              <p className='text-sm font-bold text-[#1e2653] truncate leading-tight'>
                {user?.full_name || 'Student User'}
              </p>
              <p className='text-[11px] text-slate-400 font-medium truncate capitalize'>
                {user?.role || 'student'}
              </p>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

