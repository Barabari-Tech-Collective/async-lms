import { useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  Plus,
  Users,
  Video,
} from 'lucide-react';
import {
  AttendanceSessionsTable,
  AttendanceSummaryCards,
  ClassPagination,
} from '@/components/common/classes/ClassUi';
import { ClassRecordingStatus } from '@/components/common/classes/ClassRecordingStatus';
import {
  formatClassDateTime,
  formatScheduleRange,
} from '@/utils/classSchedule';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { getFacilitatorAccess } from '@/services/attendance';
import type { UpcomingClass } from '@/services/attendance';
import {
  classError,
  createScheduledClass,
  endScheduledClass,
  getClassAttendance,
  getClassDetails,
  getStudentClassAttendance,
  listClasses,
  listClassCourses,
  loadClassRoster,
} from '@/services/classes';
import type { AttendanceRow, ClassFilter } from '@/services/classes';

const pendingStatuses = ['creating', 'ending', 'sync_pending', 'processing'];
const primaryButton =
  'bg-[#333d7c] text-white hover:bg-[#1e2653] rounded-xl h-10 px-4 font-semibold shadow-xs';

const formatMetric = (value: number | string | null, unit: string) =>
  value == null
    ? '—'
    : `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit}`;

const statusLabels: Record<string, string> = {
  creating: 'Setting up Meet',
  active: 'In progress',
  scheduled: 'Scheduled',
  ended: 'Ended',
  ending: 'Ending class',
  sync_pending: 'Processing attendance',
  processing: 'Processing attendance',
};
const statusLabel = (status: string) =>
  statusLabels[status] ?? status.replaceAll('_', ' ');
const canEnd = (status: string) =>
  ['scheduled', 'active', 'ending'].includes(status);

function classStatus(item: UpcomingClass, refreshedAt: number) {
  if (
    item.status === 'scheduled' &&
    refreshedAt >= Date.parse(item.scheduledStartAt)
  ) {
    return refreshedAt < Date.parse(item.plannedEndAt)
      ? 'In scheduled session'
      : 'Awaiting manual end';
  }
  return statusLabel(item.status);
}

function getFacilitatorStatusMeta(item: UpcomingClass, refreshedAt: number) {
  const label = classStatus(item, refreshedAt);

  if (pendingStatuses.includes(item.status)) {
    return {
      label,
      badge: 'bg-amber-50 text-amber-700 border-amber-200',
      iconWrap: 'bg-amber-50 text-amber-600',
      icon: Clock,
      isLive: false,
    };
  }
  if (item.status === 'ended') {
    return {
      label,
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      iconWrap: 'bg-emerald-50 text-emerald-600',
      icon: CalendarCheck,
      isLive: false,
    };
  }
  if (item.status === 'failed') {
    return {
      label,
      badge: 'bg-rose-50 text-rose-700 border-rose-200',
      iconWrap: 'bg-rose-50 text-rose-600',
      icon: AlertCircle,
      isLive: false,
    };
  }
  if (item.status === 'cancelled') {
    return {
      label,
      badge: 'bg-slate-100 text-slate-600 border-slate-200',
      iconWrap: 'bg-slate-100 text-slate-500',
      icon: Video,
      isLive: false,
    };
  }
  if (label === 'Awaiting manual end') {
    return {
      label,
      badge: 'bg-amber-50 text-amber-700 border-amber-200',
      iconWrap: 'bg-amber-50 text-amber-600',
      icon: AlertTriangle,
      isLive: false,
    };
  }
  if (item.status === 'active' || label === 'In scheduled session') {
    return {
      label,
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      iconWrap: 'bg-emerald-50 text-emerald-600',
      icon: Video,
      isLive: true,
    };
  }
  return {
    label,
    badge: 'bg-indigo-50 text-[#333d7c] border-indigo-200',
    iconWrap: 'bg-[#333d7c]/10 text-[#333d7c]',
    icon: Video,
    isLive: false,
  };
}

function attendanceStatusPill(status: string) {
  if (status === 'present') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  if (status === 'absent') {
    return 'bg-rose-50 text-rose-700 border-rose-200';
  }
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function QueryError({
  error,
  retry,
  box = false,
}: {
  error: unknown;
  retry: () => void;
  box?: boolean;
}) {
  return (
    <div
      role='alert'
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 text-sm text-rose-700',
        box && 'rounded-2xl border border-rose-200 bg-rose-50 p-4 sm:p-5',
      )}
    >
      <div className='flex items-center gap-2'>
        <AlertCircle className='w-4 h-4 shrink-0' />
        <span>{classError(error)}</span>
      </div>
      <Button
        type='button'
        variant='outline'
        size='sm'
        className='bg-white rounded-xl'
        onClick={retry}
      >
        Retry
      </Button>
    </div>
  );
}

function CreateClassDialog({
  close,
  created,
}: {
  close: () => void;
  created: () => void;
}) {
  const [course, setCourse] = useState('');
  const [validation, setValidation] = useState('');
  const submission = useRef<{ fingerprint: string; key: string } | null>(null);
  const courses = useQuery({
    queryKey: ['class-courses'],
    queryFn: listClassCourses,
  });
  const roster = useQuery({
    queryKey: ['class-roster', course],
    queryFn: ({ signal }) => loadClassRoster(course, signal),
    enabled: Boolean(course),
    staleTime: 0,
  });
  const create = useMutation({
    mutationFn: createScheduledClass,
    onSuccess: created,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      create.isPending ||
      roster.isFetching ||
      roster.isError ||
      !roster.data?.length
    ) {
      return;
    }
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title')).trim();
    const start = new Date(String(form.get('start')));
    const end = new Date(String(form.get('end')));
    if (!title || !Number.isFinite(start.getTime()) || !(end > start)) {
      setValidation('Enter a title and an end time after the start time.');
      return;
    }
    const payload = {
      title,
      subjectId: course,
      studentIds: roster.data,
      scheduledStartAt: start.toISOString(),
      plannedEndAt: end.toISOString(),
      attendanceThresholdPercent: Number(form.get('threshold')),
      gracePeriodMinutes: Number(form.get('grace')),
    };
    const fingerprint = JSON.stringify(payload);
    if (submission.current?.fingerprint !== fingerprint) {
      submission.current = { fingerprint, key: crypto.randomUUID() };
    }
    setValidation('');
    create.mutate({ ...payload, idempotencyKey: submission.current.key });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !create.isPending) close();
      }}
    >
      <DialogContent className='max-h-[90dvh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle className='text-xl font-bold text-[#1e2653]'>
            Schedule a class
          </DialogTitle>
          <DialogDescription>
            All eligible students enrolled in the selected course will be
            included.
          </DialogDescription>
        </DialogHeader>
        <form className='space-y-4 pt-1' onSubmit={submit}>
          <fieldset disabled={create.isPending} className='grid gap-4'>
            <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
              Course
              <select
                required
                value={course}
                onChange={(event) => setCourse(event.target.value)}
                className='h-10 rounded-xl border border-slate-200 bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#333d7c]/20'
              >
                <option value=''>
                  {courses.isPending ? 'Loading courses…' : 'Select a course'}
                </option>
                {courses.data?.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {courses.isError && (
              <QueryError
                error={courses.error}
                retry={() => void courses.refetch()}
                box
              />
            )}
            {courses.data?.length === 0 && (
              <p className='rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600'>
                You have no assigned courses.
              </p>
            )}
            {course && (
              <div
                aria-live='polite'
                className='rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-sm text-slate-600'
              >
                {roster.isFetching ? (
                  'Loading enrolled students…'
                ) : roster.isError ? (
                  <QueryError
                    error={roster.error}
                    retry={() => void roster.refetch()}
                  />
                ) : roster.data?.length ? (
                  `${roster.data.length} enrolled students included`
                ) : (
                  'No eligible students are enrolled in this course.'
                )}
              </div>
            )}
            <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
              Class title
              <Input name='title' required className='h-10 rounded-xl' />
            </label>
            <p className='text-xs text-slate-500'>
              Times use your device time zone (
              {Intl.DateTimeFormat().resolvedOptions().timeZone}).
            </p>
            <div className='grid gap-3 sm:grid-cols-2'>
              <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
                Starts at
                <Input
                  name='start'
                  type='datetime-local'
                  required
                  className='h-10 rounded-xl'
                />
              </label>
              <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
                Ends at
                <Input
                  name='end'
                  type='datetime-local'
                  required
                  className='h-10 rounded-xl'
                />
              </label>
            </div>
            <div className='grid grid-cols-2 gap-3'>
              <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
                Attendance threshold (%)
                <Input
                  name='threshold'
                  type='number'
                  min={0}
                  max={100}
                  step='0.01'
                  defaultValue={70}
                  required
                  className='h-10 rounded-xl'
                />
              </label>
              <label className='grid gap-1.5 text-sm font-medium text-slate-700'>
                Grace period (minutes)
                <Input
                  name='grace'
                  type='number'
                  min={1}
                  max={1440}
                  defaultValue={30}
                  required
                  className='h-10 rounded-xl'
                />
              </label>
            </div>
          </fieldset>
          {(validation || create.isError) && (
            <div
              role='alert'
              className='flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700'
            >
              <AlertCircle className='w-4 h-4 shrink-0' />
              <span>{validation || classError(create.error)}</span>
            </div>
          )}
          <div className='flex justify-end gap-2 pt-2'>
            <Button
              type='button'
              variant='outline'
              className='rounded-xl'
              disabled={create.isPending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              className={primaryButton}
              disabled={
                create.isPending ||
                roster.isFetching ||
                roster.isError ||
                !roster.data?.length
              }
            >
              {create.isPending ? 'Scheduling…' : 'Schedule class'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StudentAttendanceDialog({
  classId,
  student,
  close,
}: {
  classId: string;
  student: AttendanceRow;
  close: () => void;
}) {
  const [page, setPage] = useState(1);
  const report = useQuery({
    queryKey: ['class-student-attendance', classId, student.student_id, page],
    queryFn: () => getStudentClassAttendance(classId, student.student_id, page),
  });
  const details = report.data?.ready ? report.data.data : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className='max-h-[90dvh] overflow-y-auto sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle className='text-xl font-bold text-[#1e2653]'>
            {student.full_name}
          </DialogTitle>
          <DialogDescription>{student.email}</DialogDescription>
        </DialogHeader>

        {report.isPending && (
          <div
            role='status'
            className='rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600'
          >
            Loading student attendance…
          </div>
        )}

        {report.isError && (
          <QueryError
            error={report.error}
            retry={() => void report.refetch()}
            box
          />
        )}

        {report.data && !details && (
          <div
            role='status'
            className='rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800'
          >
            Attendance is still processing.
          </div>
        )}

        {details && (
          <div className='space-y-4'>
            <AttendanceSummaryCards
              items={[
                {
                  label: 'Attended time',
                  value: formatMetric(details.summary.attendedMinutes, ' min'),
                },
                {
                  label: 'Attendance',
                  value: formatMetric(
                    details.summary.attendancePercentage,
                    '%',
                  ),
                },
                {
                  label: 'Status',
                  value: statusLabel(details.summary.attendanceStatus ?? '—'),
                  capitalize: true,
                },
              ]}
            />

            <AttendanceSessionsTable
              sessions={details.sessions}
              emptyText='No Google Meet sessions were matched to this student.'
              formatDuration={(minutes) => formatMetric(minutes, ' min')}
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

function ClassAttendance({
  item,
  back,
  onEnd,
  onJoin,
  joinError,
}: {
  item: UpcomingClass;
  back: () => void;
  onEnd: (item: UpcomingClass) => void;
  onJoin: (id: string) => void;
  joinError: string;
}) {
  const [page, setPage] = useState(1);
  const [anonymousPage, setAnonymousPage] = useState(1);
  const [student, setStudent] = useState<AttendanceRow | null>(null);

  const details = useQuery({
    queryKey: ['class-details', item.id, page],
    queryFn: () => getClassDetails(item.id, page),
    refetchInterval: (query) => {
      const status = query.state.data?.data.status;
      if (!status || pendingStatuses.includes(status)) return 4000;
      return ['scheduled', 'active'].includes(status) ? 10000 : false;
    },
  });

  const current = details.data?.data;
  const status = current?.status ?? item.status;

  const report = useQuery({
    queryKey: ['class-attendance', item.id, page],
    queryFn: () => getClassAttendance(item.id, page),
    enabled: status === 'ended',
    refetchInterval: (query) =>
      query.state.data?.ready === false && query.state.status !== 'error'
        ? 4000
        : false,
  });

  const anonymous = useQuery({
    queryKey: ['class-anonymous-attendance', item.id, anonymousPage],
    queryFn: () => getClassAttendance(item.id, anonymousPage),
    enabled: status === 'ended' && anonymousPage !== page,
  });

  const rows = report.data?.ready ? report.data.data.attendance : undefined;
  const unmatched = anonymousPage === page ? report : anonymous;
  const duration = (start: string, end: string) =>
    formatMetric(
      Math.max(0, (Date.parse(end) - Date.parse(start)) / 60_000),
      ' min',
    );
  const metrics = current
    ? [
        [
          'Scheduled duration',
          duration(current.scheduledStartAt, current.plannedEndAt),
        ],
        [
          'Class duration',
          current.actualEndAt
            ? duration(current.scheduledStartAt, current.actualEndAt)
            : '—',
        ],
        ['Students on roster', current.rosterCount],
        ['Students who attended', current.attendanceCounts?.attended ?? '—'],
        ['Marked present', current.attendanceCounts?.present ?? '—'],
      ]
    : [];

  const activeItem = current ?? item;
  const statusMeta = getFacilitatorStatusMeta(
    activeItem,
    details.dataUpdatedAt,
  );

  return (
    <section className='space-y-6'>
      <div>
        <Button
          variant='outline'
          size='sm'
          className='rounded-xl bg-white border-slate-200 text-[#1e2653] hover:bg-slate-50'
          onClick={back}
        >
          <ArrowLeft className='w-4 h-4' />
          Back to classes
        </Button>
      </div>

      {/* Hero Header */}
      <header className='relative overflow-hidden rounded-2xl sm:rounded-[1.5rem] bg-[#1e293b] p-5 sm:p-8 text-white shadow-md'>
        <div className='relative z-10 flex flex-wrap items-start justify-between gap-4'>
          <div className='space-y-2.5 min-w-0 flex-1'>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold capitalize',
                statusMeta.isLive
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                  : 'border-white/20 bg-white/10 text-yellow-300',
              )}
            >
              {statusMeta.isLive && (
                <span className='w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse' />
              )}
              {statusMeta.label}
            </span>
            <h1 className='text-2xl sm:text-3xl font-bold tracking-tight break-words'>
              {current?.title ?? item.title}
            </h1>
            <p className='text-slate-300 text-sm sm:text-base flex items-center gap-2'>
              <BookOpen className='w-4 h-4 text-yellow-400 shrink-0' />
              <span>{current?.subjectTitle ?? item.subjectTitle}</span>
            </p>
          </div>

          <div className='flex flex-wrap items-center gap-2.5 shrink-0'>
            {current?.canJoin && (
              <Button
                variant='secondary'
                className='rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 h-10 px-4 font-semibold'
                onClick={() => onJoin(item.id)}
              >
                <span>Join Meet</span>
                <ExternalLink className='w-3.5 h-3.5' />
              </Button>
            )}
            {canEnd(status) && (
              <Button
                className='rounded-xl bg-yellow-400 text-[#1e2653] hover:bg-yellow-300 h-10 px-4 font-semibold'
                onClick={() => onEnd(current ?? item)}
              >
                {status === 'ending' ? 'Retry ending' : 'End class'}
              </Button>
            )}
          </div>
        </div>
        <div className='pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-indigo-500/20 blur-3xl' />
      </header>

      {joinError && (
        <div
          role='alert'
          className='flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700'
        >
          <AlertCircle className='w-4 h-4 shrink-0' />
          <span>{joinError}</span>
        </div>
      )}

      {details.isPending && (
        <div className='space-y-4' role='status' aria-label='Loading class details'>
          <div className='grid grid-cols-2 gap-3 lg:grid-cols-5'>
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className='h-24 rounded-2xl' />
            ))}
          </div>
          <Skeleton className='h-32 rounded-2xl' />
        </div>
      )}

      {details.isFetching && !details.isPending && (
        <p role='status' className='text-xs sm:text-sm text-slate-500'>
          Refreshing class details…
        </p>
      )}

      {details.isError && (
        <QueryError
          error={details.error}
          retry={() => void details.refetch()}
          box
        />
      )}

      {current && (
        <>
          <dl className='grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5'>
            {metrics.map(([label, value]) => (
              <div
                key={label}
                className='rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs'
              >
                <dt className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>
                  {label}
                </dt>
                <dd className='mt-1.5 text-xl sm:text-2xl font-bold text-[#1e2653]'>
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          <dl className='grid gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 text-sm shadow-xs sm:grid-cols-2 lg:grid-cols-4'>
            {([
              ['Scheduled start', formatClassDateTime(current.scheduledStartAt)],
              ['Planned end', formatClassDateTime(current.plannedEndAt)],
              ['Actual end', formatClassDateTime(current.actualEndAt ?? null)],
              ['Google Meet', current.hasMeetSpace ? 'Created' : 'Unavailable'],
              [
                'Attendance threshold',
                formatMetric(current.attendanceThresholdPercent, '%'),
              ],
              ['Grace period', formatMetric(current.gracePeriodMinutes, ' min')],
              ['Created', formatClassDateTime(current.createdAt)],
              ['Last updated', formatClassDateTime(current.updatedAt)],
              ['Recording', <ClassRecordingStatus item={current} facilitator />],
            ] satisfies Array<[string, ReactNode]>).map(([label, value]) => (
              <div key={label} className='space-y-0.5'>
                <dt className='text-xs font-medium text-slate-500'>{label}</dt>
                <dd className='font-semibold text-[#1e2653]'>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}

      {/* Student Attendance Section */}
      <div className='rounded-2xl border border-slate-200/80 bg-white shadow-xs overflow-hidden'>
        <div className='border-b border-slate-100 px-5 py-4 flex items-center justify-between gap-3'>
          <h2 className='text-base sm:text-lg font-bold text-[#1e2653]'>
            Student attendance
          </h2>
        </div>

        <div className='space-y-4 p-5'>
          {['ending', 'sync_pending', 'processing'].includes(status) && (
            <p
              role='status'
              className='rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900'
            >
              Attendance is processing. Results will appear automatically.
            </p>
          )}
          {status === 'failed' && (
            <p
              role='alert'
              className='rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700'
            >
              Class processing failed. Attendance is unavailable.
            </p>
          )}
          {status === 'ended' && report.isFetching && (
            <p role='status' className='text-sm text-slate-500'>
              Loading attendance…
            </p>
          )}
          {report.isError && (
            <QueryError
              error={report.error}
              retry={() => void report.refetch()}
              box
            />
          )}
          {report.data?.ready === false && (
            <p
              role='status'
              className='rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900'
            >
              Attendance is still processing.
            </p>
          )}

          {!rows && !!current?.students.length && (
            <div className='overflow-hidden rounded-xl border border-slate-200'>
              <Table>
                <TableHeader className='bg-slate-50'>
                  <TableRow>
                    <TableHead>Student</TableHead>
                    <TableHead>Meet identity</TableHead>
                    <TableHead>Attendance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {current.students.map((entry) => (
                    <TableRow key={entry.studentId}>
                      <TableCell>
                        <div className='font-medium text-[#1e2653]'>
                          {entry.fullName}
                        </div>
                        <div className='text-xs text-slate-500'>
                          {entry.email}
                        </div>
                      </TableCell>
                      <TableCell className='capitalize'>
                        {statusLabel(entry.meetIdentityStatus ?? 'Unlinked')}
                      </TableCell>
                      <TableCell>
                        {status === 'failed' || status === 'cancelled'
                          ? 'Unavailable'
                          : 'Pending'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {rows?.length === 0 && (
            <p className='text-sm text-slate-600'>
              No attendance records were found.
            </p>
          )}

          {!!rows?.length && (
            <div className='overflow-hidden rounded-xl border border-slate-200'>
              <Table>
                <TableHeader className='bg-slate-50'>
                  <TableRow>
                    <TableHead>Student</TableHead>
                    <TableHead>Attended</TableHead>
                    <TableHead>Attended time</TableHead>
                    <TableHead>Attendance</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.student_id}>
                      <TableCell>
                        <button
                          type='button'
                          className='font-semibold text-[#333d7c] hover:text-[#1e2653] hover:underline text-left'
                          onClick={() => setStudent(row)}
                        >
                          {row.full_name}
                        </button>
                        <div className='text-xs text-slate-500'>
                          {row.email}
                        </div>
                      </TableCell>
                      <TableCell>
                        {Number(row.attended_minutes) > 0 ? 'Yes' : 'No'}
                      </TableCell>
                      <TableCell>
                        {formatMetric(row.attended_minutes, ' min')}
                      </TableCell>
                      <TableCell>
                        {formatMetric(row.attendance_percentage, '%')}
                      </TableCell>
                      <TableCell>
                        <span
                          className={cn(
                            'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize',
                            attendanceStatusPill(row.attendance_status),
                          )}
                        >
                          {statusLabel(row.attendance_status)}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <ClassPagination
            page={page}
            total={
              report.data?.pagination?.attendance.totalPages ??
              details.data?.pagination.totalPages ??
              1
            }
            onChange={setPage}
          />
        </div>
      </div>

      {/* Unmatched Meet Participants */}
      {unmatched.data?.ready &&
        (unmatched.data.data.anonymousUsers.length > 0 ||
          anonymousPage > 1) && (
          <section className='rounded-2xl border border-slate-200/80 bg-white shadow-xs overflow-hidden'>
            <div className='border-b border-slate-100 px-5 py-4'>
              <h2 className='text-base sm:text-lg font-bold text-[#1e2653]'>
                Unmatched Meet participants
              </h2>
            </div>
            <div className='space-y-4 p-5'>
              <div className='overflow-hidden rounded-xl border border-slate-200'>
                <Table>
                  <TableHeader className='bg-slate-50'>
                    <TableRow>
                      <TableHead>Participant</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Joined</TableHead>
                      <TableHead>Left</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unmatched.data.data.anonymousUsers.map(
                      (participant, index) => (
                        <TableRow key={index}>
                          <TableCell className='font-medium'>
                            {participant.displayName}
                          </TableCell>
                          <TableCell>{participant.participantType}</TableCell>
                          <TableCell>
                            {formatClassDateTime(participant.joinedAt)}
                          </TableCell>
                          <TableCell>
                            {formatClassDateTime(participant.leftAt)}
                          </TableCell>
                        </TableRow>
                      ),
                    )}
                  </TableBody>
                </Table>
              </div>
              <ClassPagination
                page={anonymousPage}
                total={unmatched.data.pagination?.anonymousUsers.totalPages ?? 1}
                onChange={setAnonymousPage}
              />
            </div>
          </section>
        )}

      {anonymous.isFetching && (
        <p role='status' className='text-sm text-slate-500'>
          Loading unmatched participants…
        </p>
      )}
      {anonymous.isError && (
        <QueryError
          error={anonymous.error}
          retry={() => void anonymous.refetch()}
          box
        />
      )}
      {student && (
        <StudentAttendanceDialog
          classId={item.id}
          student={student}
          close={() => setStudent(null)}
        />
      )}
    </section>
  );
}

export default function FacilitatorClasses() {
  const [filter, setFilter] = useState<ClassFilter>('upcoming');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [ending, setEnding] = useState<UpcomingClass | null>(null);
  const [report, setReport] = useState<UpcomingClass | null>(null);
  const [notice, setNotice] = useState('');
  const [joinError, setJoinError] = useState('');
  const client = useQueryClient();

  const classes = useQuery({
    queryKey: ['facilitator-classes', filter, page],
    queryFn: () => listClasses(filter, page),
    refetchInterval: (query) => {
      const items = query.state.data?.data ?? [];
      if (items.some((item) => pendingStatuses.includes(item.status))) {
        return 4000;
      }
      return items.some((item) => item.status === 'scheduled') ? 30000 : false;
    },
  });

  const end = useMutation({
    mutationFn: endScheduledClass,
    onSuccess: (_, id) => {
      if (ending) setReport({ ...ending, status: 'ending' });
      setEnding(null);
      void client.invalidateQueries({ queryKey: ['facilitator-classes'] });
      void client.invalidateQueries({ queryKey: ['class-details', id] });
    },
  });

  async function joinClass(id: string) {
    setJoinError('');
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const url = await getFacilitatorAccess(id);
      if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (error) {
      tab?.close();
      setJoinError(classError(error));
    }
  }

  function openEnd(item: UpcomingClass) {
    end.reset();
    setEnding(item);
  }

  const classList = classes.data?.data ?? [];

  return (
    <>
      {report ? (
        <ClassAttendance
          key={report.id}
          item={report}
          back={() => {
            setReport(null);
            setJoinError('');
          }}
          onEnd={openEnd}
          onJoin={(id) => void joinClass(id)}
          joinError={joinError}
        />
      ) : (
        <section className='space-y-6'>
          {/* Page Header */}
          <header className='flex flex-col sm:flex-row sm:items-end justify-between gap-4'>
            <div>
              <h1 className='text-2xl sm:text-3xl font-bold text-[#1e293b] tracking-tight'>
                Classes
              </h1>
              <p className='text-slate-500 mt-1 text-sm sm:text-base'>
                Schedule live Google Meet sessions, manage active classes, and
                review attendance
              </p>
            </div>
            <Button
              className={cn(primaryButton, 'self-start sm:self-auto shrink-0')}
              onClick={() => {
                setNotice('');
                setCreating(true);
              }}
            >
              <Plus aria-hidden='true' />
              Create new class
            </Button>
          </header>

          {/* Filter Control */}
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div
              role='group'
              aria-label='Filter classes'
              className='inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white p-1 shadow-2xs'
            >
              {(['all', 'upcoming', 'past'] as const).map((value) => {
                const active = value === filter;
                return (
                  <Button
                    key={value}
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

          {notice && (
            <div
              role='status'
              className='flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800'
            >
              <CheckCircle2 className='w-4 h-4 shrink-0 text-emerald-600' />
              <span>{notice}</span>
            </div>
          )}

          {joinError && (
            <div
              role='alert'
              className='flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700'
            >
              <AlertCircle className='w-4 h-4 shrink-0' />
              <span>{joinError}</span>
            </div>
          )}

          {/* Loading State */}
          {classes.isPending && (
            <div
              role='status'
              aria-label='Loading classes'
              className='space-y-4'
            >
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
                  <div className='flex items-center gap-2.5'>
                    <Skeleton className='h-7 w-28 rounded-full' />
                    <Skeleton className='h-9 w-28 rounded-xl' />
                    <Skeleton className='h-9 w-32 rounded-xl' />
                  </div>
                </div>
              ))}
            </div>
          )}

          {classes.isError && (
            <QueryError
              error={classes.error}
              retry={() => void classes.refetch()}
              box
            />
          )}

          {/* Empty State */}
          {!classes.isPending && !classes.isError && classList.length === 0 && (
            <div className='rounded-2xl border border-slate-200/80 bg-white p-10 sm:p-14 text-center flex flex-col items-center justify-center gap-3 shadow-xs'>
              <div className='w-14 h-14 rounded-2xl bg-[#333d7c]/10 text-[#333d7c] flex items-center justify-center'>
                <Calendar className='w-7 h-7' />
              </div>
              <h2 className='text-lg font-bold text-[#1e2653]'>
                No classes found
              </h2>
              <p className='text-sm text-slate-500 max-w-md'>
                Schedule a new Google Meet class to automatically generate
                attendance tracking for your enrolled students.
              </p>
            </div>
          )}

          {/* Classes List */}
          {classList.length > 0 && (
            <div className='space-y-4'>
              {classList.map((item) => {
                const statusMeta = getFacilitatorStatusMeta(
                  item,
                  classes.dataUpdatedAt,
                );
                const StatusIcon = statusMeta.icon;
                const schedule = formatScheduleRange(
                  item.scheduledStartAt,
                  item.plannedEndAt,
                );
                const isJoinable =
                  item.hasMeetSpace &&
                  ['scheduled', 'active'].includes(item.status) &&
                  (item.canJoin ??
                    (classes.dataUpdatedAt >=
                      Date.parse(item.scheduledStartAt) - 5 * 60_000 &&
                      !item.actualEndAt));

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

                          <h2 className='text-base sm:text-lg font-bold text-[#1e2653] break-words leading-snug'>
                            <button
                              type='button'
                              className='text-left hover:text-[#333d7c] hover:underline'
                              onClick={() => {
                                setJoinError('');
                                setReport(item);
                              }}
                            >
                              {item.title}
                            </button>
                          </h2>

                          <div className='flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-sm text-slate-500 pt-0.5'>
                            <span className='inline-flex items-center gap-1.5'>
                              <Users className='w-3.5 h-3.5 text-slate-400 shrink-0' />
                              <span>{item.rosterCount} students</span>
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
                        </div>
                      </div>

                      {/* Right: Status Badge & Actions */}
                      <div className='flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-2.5 pt-3 lg:pt-0 border-t lg:border-t-0 border-slate-100 shrink-0'>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold whitespace-nowrap',
                            statusMeta.badge,
                          )}
                        >
                          {statusMeta.isLive && (
                            <span className='w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse' />
                          )}
                          {statusMeta.label}
                        </span>

                        <div className='flex flex-wrap items-center gap-2'>
                          {isJoinable && (
                            <Button
                              size='sm'
                              variant='outline'
                              className='rounded-xl h-9 px-3.5 font-semibold border-slate-200 hover:bg-slate-50'
                              onClick={() => void joinClass(item.id)}
                            >
                              <span>Join Meet</span>
                              <ExternalLink className='w-3.5 h-3.5' />
                            </Button>
                          )}
                          {canEnd(item.status) && (
                            <Button
                              size='sm'
                              variant='outline'
                              className={cn(
                                'rounded-xl h-9 px-3.5 font-semibold',
                                item.status === 'ending'
                                  ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                  : 'border-rose-200 text-rose-700 hover:bg-rose-50 hover:text-rose-800',
                              )}
                              onClick={() => openEnd(item)}
                            >
                              {item.status === 'ending'
                                ? 'Retry ending'
                                : 'End class'}
                            </Button>
                          )}
                          <Button
                            size='sm'
                            className='bg-[#333d7c] text-white hover:bg-[#1e2653] rounded-xl h-9 px-4 font-semibold shadow-xs'
                            onClick={() => {
                              setJoinError('');
                              setReport(item);
                            }}
                          >
                            View details
                          </Button>
                        </div>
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

          {creating && (
            <CreateClassDialog
              close={() => setCreating(false)}
              created={() => {
                setCreating(false);
                setFilter('all');
                setPage(1);
                setNotice('Class created. Google Meet setup may take a moment.');
                void client.invalidateQueries({
                  queryKey: ['facilitator-classes'],
                });
              }}
            />
          )}
        </section>
      )}

      {ending && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !end.isPending) setEnding(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle className='text-xl font-bold text-[#1e2653]'>
                End {ending.title}?
              </DialogTitle>
              <DialogDescription>
                This closes the Google Meet and starts attendance processing.
              </DialogDescription>
            </DialogHeader>
            {end.isError && (
              <div
                role='alert'
                className='flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700'
              >
                <AlertCircle className='w-4 h-4 shrink-0' />
                <span>{classError(end.error)}</span>
              </div>
            )}
            <div className='flex justify-end gap-2 pt-2'>
              <Button
                variant='outline'
                className='rounded-xl'
                disabled={end.isPending}
                onClick={() => setEnding(null)}
              >
                Cancel
              </Button>
              <Button
                variant='destructive'
                className='rounded-xl'
                disabled={end.isPending}
                onClick={() => end.mutate(ending.id)}
              >
                {end.isPending ? 'Ending…' : 'End class'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
