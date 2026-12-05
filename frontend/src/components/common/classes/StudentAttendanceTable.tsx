import { useMemo, useState } from 'react';
import { ArrowUpDown, Search, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { AttendanceRow } from '@/services/classes';
import { formatDurationMinutes } from '@/utils/classSchedule';

export type AttendanceStatusFilter = 'all' | 'present' | 'absent';
export type AttendanceSortOrder = 'default' | 'desc' | 'asc';

export interface StudentAttendanceTableProps {
  rows: AttendanceRow[];
  onSelectStudent: (row: AttendanceRow) => void;
  formatMetric?: (value: number | string | null, unit: string) => string;
}

const defaultFormatMetric = (value: number | string | null, unit: string) =>
  value == null
    ? '—'
    : `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit}`;

function attendanceStatusPill(status: string) {
  const normalized = status.toLowerCase();
  if (normalized === 'present') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  if (normalized === 'absent') {
    return 'bg-rose-50 text-rose-700 border-rose-200';
  }
  return 'bg-amber-50 text-amber-700 border-amber-200';
}

function formatStatusLabel(status: string) {
  return status.replaceAll('_', ' ');
}

function toNumericPercentage(value: number | string | null | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : -1;
}

const STATUS_FILTERS: { value: AttendanceStatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'present', label: 'Present' },
  { value: 'absent', label: 'Absent' },
];

export function StudentAttendanceTable({
  rows,
  onSelectStudent,
  formatMetric = defaultFormatMetric,
}: StudentAttendanceTableProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] =
    useState<AttendanceStatusFilter>('all');
  const [sortOrder, setSortOrder] = useState<AttendanceSortOrder>('default');

  const filteredAndSortedRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    const filtered = rows.filter((row) => {
      if (
        statusFilter !== 'all' &&
        row.attendance_status.toLowerCase() !== statusFilter
      ) {
        return false;
      }

      if (query) {
        const nameMatch = row.full_name.toLowerCase().includes(query);
        const emailMatch = row.email.toLowerCase().includes(query);
        if (!nameMatch && !emailMatch) {
          return false;
        }
      }

      return true;
    });

    if (sortOrder === 'default') {
      return filtered;
    }

    return [...filtered].sort((a, b) => {
      const aPct = toNumericPercentage(a.attendance_percentage);
      const bPct = toNumericPercentage(b.attendance_percentage);
      return sortOrder === 'desc' ? bPct - aPct : aPct - bPct;
    });
  }, [rows, searchQuery, statusFilter, sortOrder]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 || statusFilter !== 'all';

  if (rows.length === 0) {
    return (
      <div className='rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-10 text-center'>
        <Users className='mx-auto mb-2.5 h-8 w-8 text-slate-400' />
        <p className='text-sm font-medium text-slate-700'>
          No attendance records were found.
        </p>
      </div>
    );
  }

  return (
    <div className='space-y-4'>
      {/* Controls: Search, Status Filter, Percentage Sort */}
      <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
        <div className='relative w-full sm:max-w-xs'>
          <Search className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400' />
          <Input
            type='text'
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder='Search by name or email…'
            aria-label='Search students by name or email'
            className='h-9 rounded-xl border-slate-200 bg-white pl-9 pr-8 text-sm text-[#1e2653] placeholder:text-slate-400'
          />
          {searchQuery && (
            <button
              type='button'
              onClick={() => setSearchQuery('')}
              aria-label='Clear student search'
              className='absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600'
            >
              <X className='h-3.5 w-3.5' />
            </button>
          )}
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          <div
            role='group'
            aria-label='Filter by attendance status'
            className='inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5'
          >
            {STATUS_FILTERS.map((option) => {
              const active = statusFilter === option.value;
              return (
                <Button
                  key={option.value}
                  type='button'
                  size='xs'
                  variant='ghost'
                  onClick={() => setStatusFilter(option.value)}
                  aria-pressed={active}
                  className={cn(
                    'h-7 rounded-lg px-3 text-xs font-semibold transition-colors',
                    active
                      ? 'bg-[#333d7c] text-white hover:bg-[#1e2653] hover:text-white shadow-xs'
                      : 'text-slate-600 hover:bg-white hover:text-[#1e2653]',
                  )}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>

          <Select
            value={sortOrder}
            onValueChange={(value) =>
              setSortOrder(value as AttendanceSortOrder)
            }
          >
            <SelectTrigger
              size='sm'
              aria-label='Sort by attendance percentage'
              className='h-9 rounded-xl border-slate-200 bg-white text-xs font-medium text-[#1e2653]'
            >
              <ArrowUpDown className='h-3.5 w-3.5 text-slate-400' />
              <SelectValue placeholder='Sort attendance' />
            </SelectTrigger>
            <SelectContent className='rounded-xl'>
              <SelectItem value='default'>Default order</SelectItem>
              <SelectItem value='desc'>Attendance: Highest to Lowest</SelectItem>
              <SelectItem value='asc'>Attendance: Lowest to Highest</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Result summary when filtered */}
      {hasActiveFilters && (
        <div className='flex items-center justify-between text-xs text-slate-500'>
          <span>
            Showing {filteredAndSortedRows.length} of {rows.length} students
          </span>
          <button
            type='button'
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
            className='font-medium text-[#333d7c] hover:text-[#1e2653] hover:underline'
          >
            Clear filters
          </button>
        </div>
      )}

      {/* Table or Filtered Empty State */}
      {filteredAndSortedRows.length === 0 ? (
        <div className='rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-10 text-center'>
          <Search className='mx-auto mb-2.5 h-7 w-7 text-slate-400' />
          <p className='text-sm font-semibold text-[#1e2653]'>
            No matching students found
          </p>
          <p className='mt-1 text-xs text-slate-500'>
            Try adjusting your search query or attendance status filter.
          </p>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='mt-4 rounded-xl border-slate-200 text-[#1e2653]'
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
          >
            Reset filters
          </Button>
        </div>
      ) : (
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
              {filteredAndSortedRows.map((row) => (
                <TableRow key={row.student_id}>
                  <TableCell>
                    <button
                      type='button'
                      className='text-left font-semibold text-[#333d7c] hover:text-[#1e2653] hover:underline'
                      onClick={() => onSelectStudent(row)}
                    >
                      {row.full_name}
                    </button>
                    <div className='text-xs text-slate-500'>{row.email}</div>
                  </TableCell>
                  <TableCell>
                    {Number(row.attended_minutes) > 0 ? 'Yes' : 'No'}
                  </TableCell>
                  <TableCell>
                    {formatDurationMinutes(row.attended_minutes)}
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
                      {formatStatusLabel(row.attendance_status)}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
