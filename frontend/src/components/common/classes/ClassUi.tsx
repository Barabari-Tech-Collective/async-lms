import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import {
  formatClassDateTime,
  formatDurationMinutes,
} from '@/utils/classSchedule';

export function ClassPagination({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
}) {
  if (page === 1 && total <= 1) return null;
  return (
    <div className='flex flex-wrap items-center justify-between gap-2 pt-2 text-sm'>
      <p className='text-xs sm:text-sm text-slate-500 font-medium'>
        Page {page} of {Math.max(page, total)}
      </p>
      <div className='flex items-center gap-2'>
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='rounded-xl bg-white'
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft className='w-4 h-4 mr-1' />
          Previous
        </Button>
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='rounded-xl bg-white'
          disabled={page >= total}
          onClick={() => onChange(page + 1)}
        >
          Next
          <ChevronRight className='w-4 h-4 ml-1' />
        </Button>
      </div>
    </div>
  );
}

export function AttendanceSummaryCards({
  items,
}: {
  items: { label: string; value: string; capitalize?: boolean }[];
}) {
  return (
    <dl className='grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3'>
      {items.map((item) => (
        <div
          key={item.label}
          className='min-w-0 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 sm:p-3.5'
        >
          <dt className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>
            {item.label}
          </dt>
          <dd
            className={cn(
              'mt-1 break-words text-base font-bold text-[#1e2653]',
              item.capitalize && 'capitalize',
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export type SessionRow = {
  sessionIndex: number;
  joinedAt: string;
  leftAt: string | null;
  durationMinutes: number | null;
};

export function AttendanceSessionsTable({
  sessions,
  emptyText,
  formatDuration,
}: {
  sessions: SessionRow[];
  emptyText: string;
  formatDuration?: (minutes: number | null) => string;
}) {
  if (sessions.length === 0) {
    return (
      <p className='rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm text-slate-600'>
        {emptyText}
      </p>
    );
  }

  return (
    <>
      <div className='space-y-2.5 sm:hidden'>
        {sessions.map((session) => (
          <div
            key={session.sessionIndex}
            className='rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-2xs'
          >
            <div className='flex items-center justify-between gap-2 border-b border-slate-100 pb-2'>
              <span className='font-semibold text-[#1e2653]'>
                Session {session.sessionIndex}
              </span>
              <span className='rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-700'>
                {formatDuration
                  ? formatDuration(session.durationMinutes)
                  : formatDurationMinutes(session.durationMinutes)}
              </span>
            </div>
            <dl className='mt-2 space-y-1 text-slate-600'>
              <div className='flex items-start justify-between gap-3'>
                <dt className='shrink-0 font-medium text-slate-500'>Joined</dt>
                <dd className='text-right break-words text-slate-800'>
                  {formatClassDateTime(session.joinedAt, { includeSeconds: true })}
                </dd>
              </div>
              <div className='flex items-start justify-between gap-3'>
                <dt className='shrink-0 font-medium text-slate-500'>Left</dt>
                <dd className='text-right break-words text-slate-800'>
                  {formatClassDateTime(session.leftAt, { includeSeconds: true })}
                </dd>
              </div>
            </dl>
          </div>
        ))}
      </div>

      <div className='hidden min-w-0 overflow-hidden rounded-xl border border-slate-200 sm:block'>
        <Table>
          <TableHeader className='bg-slate-50'>
            <TableRow>
              <TableHead>Session</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead>Left</TableHead>
              <TableHead>Duration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions.map((session) => (
              <TableRow key={session.sessionIndex}>
                <TableCell className='font-medium'>
                  {session.sessionIndex}
                </TableCell>
                <TableCell>
                  {formatClassDateTime(session.joinedAt, { includeSeconds: true })}
                </TableCell>
                <TableCell>
                  {formatClassDateTime(session.leftAt, { includeSeconds: true })}
                </TableCell>
                <TableCell>
                  {formatDuration
                    ? formatDuration(session.durationMinutes)
                    : formatDurationMinutes(session.durationMinutes)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
