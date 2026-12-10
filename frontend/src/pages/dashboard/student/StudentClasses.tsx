import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Calendar,
  CalendarCheck,
  Clock,
  ExternalLink,
  RefreshCw,
  User,
  Video,
} from 'lucide-react';
import { useAppSelector } from '@/app/hooks';
import { selectUser } from '@/features/auth/authSelectors';
import {
  AttendanceSessionsTable,
  AttendanceSummaryCards,
  ClassPagination,
} from '@/components/common/classes/ClassUi';
import { ClassRecordingStatus } from '@/components/common/classes/ClassRecordingStatus';
import {
  formatDurationMinutes,
  formatScheduleRange,
} from '@/utils/classSchedule';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  classError,
  getStudentClassAttendance,
  joinStudentClass,
  listStudentClasses,
} from '@/services/classes';
import type { StudentClass } from '@/services/classes';

const pendingAttendance = ['ending', 'sync_pending', 'processing'];
const primaryActionButton =
  'bg-[#333d7c] text-white hover:bg-[#1e2653] rounded-xl h-9 px-4 font-semibold shadow-xs';

function getStatusMeta(item: StudentClass) {
  if (pendingAttendance.includes(item.status)) {
    return {
      label: 'Processing attendance',
      badge: 'bg-amber-50 text-amber-700 border-amber-200',
      iconWrap: 'bg-amber-50 text-amber-600',
      isLive: false,
    };
  }
  if (item.status === 'ended') {
    return {
      label: 'Completed',
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      iconWrap: 'bg-emerald-50 text-emerald-600',
      isLive: false,
    };
  }
  if (item.status === 'failed') {
    return {
      label: 'Unavailable',
      badge: 'bg-rose-50 text-rose-700 border-rose-200',
      iconWrap: 'bg-rose-50 text-rose-600',
      isLive: false,
    };
  }
  if (item.status === 'cancelled') {
    return {
      label: 'Cancelled',
      badge: 'bg-slate-100 text-slate-600 border-slate-200',
      iconWrap: 'bg-slate-100 text-slate-500',
      isLive: false,
    };
  }
  if (item.joinState === 'joinable') {
    return {
      label: 'Join window open',
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      iconWrap: 'bg-emerald-50 text-emerald-600',
      isLive: true,
    };
  }
  if (item.joinState === 'ended') {
    return {
      label: 'Join window closed',
      badge: 'bg-slate-100 text-slate-600 border-slate-200',
      iconWrap: 'bg-slate-100 text-slate-500',
      isLive: false,
    };
  }
  if (item.joinState === 'creating') {
    return {
      label: 'Setting up Meet',
      badge: 'bg-amber-50 text-amber-700 border-amber-200',
      iconWrap: 'bg-amber-50 text-amber-600',
      isLive: false,
    };
  }
  return {
    label: 'Scheduled',
    badge: 'bg-indigo-50 text-[#333d7c] border-indigo-200',
    iconWrap: 'bg-[#333d7c]/10 text-[#333d7c]',
    isLive: false,
  };
}

function PersonalAttendance({
  item,
  userId,
  close,
}: {
  item: StudentClass;
  userId?: string | number;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const report = useQuery({
    queryKey: ['student-personal-class-attendance', userId, item.id, page],
    queryFn: () => getStudentClassAttendance(item.id, 'me', page),
    refetchInterval: (query) =>
      query.state.data?.ready === false && query.state.status !== 'error'
        ? 5000
        : false,
  });
  const details = report.data?.ready ? report.data.data : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className='max-h-[90dvh] overflow-y-auto p-4 sm:max-w-2xl sm:p-6'>
        <DialogHeader className='pr-8 text-left'>
          <DialogTitle className='break-words text-lg font-bold text-[#1e2653] sm:text-xl'>
            {item.title}
          </DialogTitle>
          <DialogDescription className='break-words text-left'>
            My attendance · {item.subjectTitle}
          </DialogDescription>
        </DialogHeader>

        <dl className='min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 text-sm sm:p-3.5'>
          <dt className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>
            Recording
          </dt>
          <dd className='mt-1 font-semibold text-[#1e2653]'>
            <ClassRecordingStatus item={item} />
          </dd>
        </dl>

        {report.isPending && (
          <div
            role='status'
            className='rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600'
          >
            Loading your attendance…
          </div>
        )}

        {report.isError && (
          <div
            role='alert'
            className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700'
          >
            <p>{classError(report.error)}</p>
            <Button
              variant='outline'
              size='sm'
              className='bg-white'
              onClick={() => void report.refetch()}
            >
              Retry
            </Button>
          </div>
        )}

        {!report.isError && report.data?.ready === false && (
          <div
            role='status'
            className='rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800'
          >
            Attendance is processing. This view will update automatically.
          </div>
        )}

        {details && (
          <div className='min-w-0 space-y-4'>
            <AttendanceSummaryCards
              items={[
                {
                  label: 'Status',
                  value: details.summary.attendanceStatus ?? 'Unavailable',
                  capitalize: true,
                },
                {
                  label: 'Total attended',
                  value: formatDurationMinutes(details.summary.attendedMinutes),
                },
                {
                  label: 'Attendance',
                  value:
                    details.summary.attendancePercentage == null
                      ? '—'
                      : `${details.summary.attendancePercentage}%`,
                },
              ]}
            />

            <AttendanceSessionsTable
              sessions={details.sessions}
              emptyText='No Meet sessions were matched to your account.'
            />

            <ClassPagination
              page={page}
              total={report.data?.pagination?.totalPages ?? 1}
              onChange={setPage}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function StudentClasses() {
  const userId = useAppSelector(selectUser)?.id;
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<'upcoming' | 'all'>('all');
  const [selected, setSelected] = useState<StudentClass | null>(null);

  const classes = useQuery({
    queryKey: ['student-classes', userId, filter, page],
    queryFn: () => listStudentClasses(page, false, filter),
    refetchOnMount: 'always',
  });
  const { data: classPage, dataUpdatedAt, refetch: refreshClasses } = classes;

  useEffect(() => {
    const now = Date.now();
    let nextStart = Infinity;
    for (const item of classPage?.data ?? []) {
      if (item.joinState !== 'too_early' && item.status !== 'creating') continue;
      const start = Date.parse(item.scheduledStartAt);
      if (start > now && start < nextStart) nextStart = start;
    }
    if (!Number.isFinite(nextStart)) return;

    let timer: number;
    function scheduleRefresh() {
      const remaining = nextStart - Date.now();
      if (remaining <= 0) {
        void refreshClasses({ cancelRefetch: false });
        return;
      }
      // Browser timers cannot represent delays longer than a signed 32-bit integer.
      timer = window.setTimeout(scheduleRefresh, Math.min(remaining, 2_147_483_647));
    }
    scheduleRefresh();
    return () => window.clearTimeout(timer);
  }, [classPage, dataUpdatedAt, refreshClasses]);

  const join = useMutation({
    mutationFn: joinStudentClass,
    onSettled: () => {
      void classes.refetch();
    },
  });

  async function joinClass(id: string) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const url = await join.mutateAsync(id);
      if (tab && !tab.closed) tab.location.href = url;
      else if (!tab) window.location.assign(url);
    } catch {
      tab?.close();
    }
  }

  const classList = classes.data?.data ?? [];
  const needsMeetVerification = classList.some(
    (item) =>
      !['ended', 'failed', 'cancelled'].includes(item.status) &&
      item.meetIdentityStatus !== 'verified',
  );

  return (
    <section className='p-4 sm:p-6 md:p-8 max-w-7xl mx-auto space-y-6'>
      {/* Page Header */}
      <header className='flex flex-col sm:flex-row sm:items-end justify-between gap-4'>
        <div>
          <h1 className='text-2xl sm:text-3xl font-bold text-[#1e293b] tracking-tight'>
            Classes
          </h1>
          <p className='text-slate-500 mt-1 text-sm sm:text-base'>
            Join scheduled live sessions and view your attendance records
          </p>
        </div>
        <Button
          type='button'
          variant='outline'
          className='self-start sm:self-auto shrink-0 rounded-xl h-10 px-4 font-semibold border-slate-200 bg-white text-[#1e2653] hover:bg-slate-50 shadow-xs'
          disabled={classes.isFetching}
          onClick={() => void refreshClasses({ cancelRefetch: false })}
        >
          <RefreshCw
            className={cn('h-4 w-4', classes.isFetching && 'animate-spin')}
            aria-hidden='true'
          />
          {classes.isFetching ? 'Refreshing…' : 'Refresh classes'}
        </Button>
      </header>

      {/* Filter Control */}
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div
          role='group'
          aria-label='Filter classes'
          className='inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white p-1 shadow-2xs'
        >
          {(['all', 'upcoming'] as const).map((value) => {
            const active = value === filter;
            return (
              <Button
                key={value}
                type='button'
                size='sm'
                variant={active ? 'default' : 'ghost'}
                aria-pressed={active}
                className={cn(
                  'capitalize rounded-lg px-3.5 font-semibold',
                  active
                    ? 'bg-[#333d7c] text-white hover:bg-[#1e2653]'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-[#1e2653]',
                )}
                onClick={() => {
                  setFilter(value);
                  setPage(1);
                }}
              >
                {value}
              </Button>
            );
          })}
        </div>
      </div>

      {/* Meet Verification Reminder */}
      {needsMeetVerification && (
        <div className='rounded-2xl border border-amber-200 bg-amber-50/90 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3'>
          <div className='flex items-start sm:items-center gap-3'>
            <div className='p-2 rounded-xl bg-amber-100 text-amber-700 shrink-0'>
              <AlertTriangle className='w-4 h-4' />
            </div>
            <div className='text-sm'>
              <p className='font-semibold text-amber-950'>
                Verify your Google Meet account
              </p>
              <p className='text-amber-800 text-xs sm:text-sm'>
                Link and verify your Google account in Settings so you can join
                classes and record attendance automatically.
              </p>
            </div>
          </div>
          <Link
            to='/dashboard/student/settings'
            className={cn(
              buttonVariants({ variant: 'outline', size: 'sm' }),
              'border-amber-300 bg-white text-amber-900 hover:bg-amber-100 hover:text-amber-950 rounded-xl shrink-0',
            )}
          >
            Verify Meet account
          </Link>
        </div>
      )}

      {/* Join Error Alert */}
      {join.isError && (
        <div
          role='alert'
          className='flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700'
        >
          <AlertCircle className='w-4 h-4 shrink-0' />
          <span>{classError(join.error)}</span>
        </div>
      )}

      {/* Loading State */}
      {classes.isPending && (
        <div role='status' aria-label='Loading classes' className='space-y-4'>
          {[...Array(3)].map((_, idx) => (
            <div
              key={idx}
              className='rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4'
            >
              <div className='flex items-start gap-4 flex-1'>
                <Skeleton className='w-12 h-12 rounded-2xl shrink-0' />
                <div className='space-y-2.5 flex-1'>
                  <Skeleton className='h-5 w-28 rounded-full' />
                  <Skeleton className='h-6 w-2/3 max-w-sm' />
                  <Skeleton className='h-4 w-1/2 max-w-xs' />
                </div>
              </div>
              <div className='flex items-center gap-2'>
                <Skeleton className='h-9 w-36 rounded-xl' />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Error State */}
      {classes.isError && (
        <div
          role='alert'
          className='flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700'
        >
          <div className='flex items-center gap-2.5'>
            <AlertCircle className='w-4 h-4 shrink-0' />
            <span>{classError(classes.error)}</span>
          </div>
          <Button
            variant='outline'
            size='sm'
            className='bg-white rounded-xl'
            onClick={() => void classes.refetch()}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Empty State */}
      {!classes.isPending && !classes.isError && classList.length === 0 && (
        <div className='rounded-2xl border border-slate-200/80 bg-white p-10 sm:p-14 text-center flex flex-col items-center justify-center gap-3 shadow-xs'>
          <div className='w-14 h-14 rounded-2xl bg-[#333d7c]/10 text-[#333d7c] flex items-center justify-center'>
            <Calendar className='w-7 h-7' />
          </div>
          <h2 className='text-lg font-bold text-[#1e2653]'>
            {filter === 'upcoming' ? 'No upcoming classes' : 'No classes yet'}
          </h2>
          <p className='text-sm text-slate-500 max-w-md'>
            {filter === 'upcoming'
              ? 'Upcoming sessions from your facilitator will appear here.'
              : 'Scheduled classes from your facilitator will appear here.'}
          </p>
        </div>
      )}

      {/* Classes List */}
      {classList.length > 0 && (
        <div className='space-y-4'>
          {classList.map((item) => {
            const canReview =
              item.status === 'ended' || pendingAttendance.includes(item.status);
            const statusMeta = getStatusMeta(item);
            const schedule = formatScheduleRange(
              item.scheduledStartAt,
              item.plannedEndAt,
            );
            const StatusIcon = canReview ? CalendarCheck : Video;

            return (
              <article
                key={item.id}
                className='rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-xs hover:shadow-md hover:border-indigo-200/80 transition-all'
              >
                <div className='flex flex-col lg:flex-row lg:items-center justify-between gap-4 lg:gap-6'>
                  {/* Left: Icon & Class Details */}
                  <div className='flex items-start gap-4 min-w-0 flex-1'>
                    <div
                      className={cn(
                        'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0',
                        statusMeta.iconWrap,
                      )}
                    >
                      <StatusIcon className='w-5 h-5' />
                    </div>

                    <div className='min-w-0 flex-1 space-y-1.5'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700'>
                          <BookOpen className='w-3 h-3 text-[#333d7c]' />
                          {item.subjectTitle || 'Course'}
                        </span>
                      </div>

                      <div className='flex flex-wrap items-center gap-2.5'>
                        <h2 className='text-base sm:text-lg font-bold text-[#1e2653] break-words leading-snug'>
                          {canReview ? (
                            <button
                              type='button'
                              className='text-left hover:text-[#333d7c] hover:underline'
                              onClick={() => setSelected(item)}
                            >
                              {item.title}
                            </button>
                          ) : (
                            item.title
                          )}
                        </h2>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap shrink-0',
                            statusMeta.badge,
                          )}
                        >
                          {statusMeta.isLive && (
                            <span className='w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse' />
                          )}
                          {statusMeta.label}
                        </span>
                      </div>

                      <div className='flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm text-slate-500 pt-0.5'>
                        <span className='inline-flex items-center gap-1.5'>
                          <User className='w-3.5 h-3.5 text-slate-400 shrink-0' />
                          <span>{item.facilitatorName}</span>
                        </span>
                        <span className='inline-flex items-center gap-1.5'>
                          <Calendar className='w-3.5 h-3.5 text-slate-400 shrink-0' />
                          <span>{schedule.dateLabel}</span>
                        </span>
                        <span className='inline-flex items-center gap-1.5'>
                          <Clock className='w-3.5 h-3.5 text-slate-400 shrink-0' />
                          <span>{schedule.timeLabel}</span>
                        </span>
                      </div>

                      {item.joinState === 'joinable' &&
                        item.meetIdentityStatus !== 'verified' && (
                          <div className='pt-1'>
                            <Link
                              className='inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-amber-700 underline underline-offset-4 hover:text-amber-900'
                              to='/dashboard/student/settings'
                            >
                              Verify Meet account before joining
                            </Link>
                          </div>
                        )}
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div className='flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 pt-3 lg:pt-0 border-t lg:border-t-0 border-slate-100 shrink-0'>
                    {canReview ? (
                      <Button
                        size='sm'
                        className={cn(primaryActionButton, 'w-full sm:w-auto')}
                        onClick={() => setSelected(item)}
                      >
                        View my attendance
                      </Button>
                    ) : !['failed', 'cancelled'].includes(item.status) ? (
                      <Button
                        size='sm'
                        className={cn(primaryActionButton, 'w-full sm:w-auto')}
                        disabled={
                          classes.isError || !item.canJoin || join.isPending
                        }
                        onClick={() => void joinClass(item.id)}
                      >
                        {join.isPending && join.variables === item.id ? (
                          'Opening Meet…'
                        ) : (
                          <>
                            <span>Join class</span>
                            <ExternalLink className='w-3.5 h-3.5' />
                          </>
                        )}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ClassPagination
        page={page}
        total={classes.data?.pagination.totalPages ?? 1}
        onChange={setPage}
      />

      {selected && (
        <PersonalAttendance
          key={selected.id}
          item={selected}
          userId={userId}
          close={() => setSelected(null)}
        />
      )}
    </section>
  );
}
