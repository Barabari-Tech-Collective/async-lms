import * as React from 'react';
import { Popover } from 'radix-ui';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  type ParsedLocalDate,
  parseLocalDate,
  serializeLocalDate,
} from '@/utils/dateTimeInputs';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

function formatDisplayDate(parts: ParsedLocalDate): string {
  const date = new Date(parts.year, parts.month, parts.day);
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function buildCalendarCells(viewYear: number, viewMonth: number) {
  const firstDayOfWeek = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();

  const cells: Array<{
    year: number;
    month: number;
    day: number;
    inCurrentMonth: boolean;
  }> = [];

  for (let i = firstDayOfWeek - 1; i >= 0; i--) {
    const d = prevMonthDays - i;
    const prevDate = new Date(viewYear, viewMonth - 1, d);
    cells.push({
      year: prevDate.getFullYear(),
      month: prevDate.getMonth(),
      day: d,
      inCurrentMonth: false,
    });
  }

  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      year: viewYear,
      month: viewMonth,
      day: d,
      inCurrentMonth: true,
    });
  }

  const remaining = 42 - cells.length;
  for (let d = 1; d <= remaining; d++) {
    const nextDate = new Date(viewYear, viewMonth + 1, d);
    cells.push({
      year: nextDate.getFullYear(),
      month: nextDate.getMonth(),
      day: d,
      inCurrentMonth: false,
    });
  }

  return cells;
}

export interface DatePickerProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  minDate?: string;
  'aria-describedby'?: string;
  className?: string;
}

export function DatePicker({
  id,
  name,
  value,
  defaultValue = '',
  onChange,
  placeholder = 'Select class date',
  disabled = false,
  invalid = false,
  minDate,
  'aria-describedby': ariaDescribedBy,
  className,
}: DatePickerProps) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = React.useState(defaultValue);
  const currentValue = isControlled ? value : internalValue;
  const parsed = React.useMemo(() => parseLocalDate(currentValue), [currentValue]);

  const [open, setOpen] = React.useState(false);

  const now = new Date();
  const [viewYear, setViewYear] = React.useState(parsed?.year ?? now.getFullYear());
  const [viewMonth, setViewMonth] = React.useState(parsed?.month ?? now.getMonth());

  const parsedYear = parsed?.year;
  const parsedMonth = parsed?.month;

  React.useEffect(() => {
    if (parsedYear !== undefined && parsedMonth !== undefined) {
      setViewYear(parsedYear);
      setViewMonth(parsedMonth);
    }
  }, [parsedYear, parsedMonth]);

  const commit = React.useCallback(
    (next: string) => {
      if (!isControlled) {
        setInternalValue(next);
      }
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const handleSelectDate = (year: number, month: number, day: number) => {
    const serialized = serializeLocalDate({ year, month, day });
    if (minDate && serialized < minDate) return;
    setViewYear(year);
    setViewMonth(month);
    commit(serialized);
    setOpen(false);
  };

  const handleToday = () => {
    const today = new Date();
    const todayStr = serializeLocalDate({
      year: today.getFullYear(),
      month: today.getMonth(),
      day: today.getDate(),
    });
    if (minDate && todayStr < minDate) return;
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
    commit(todayStr);
    setOpen(false);
  };

  const handleClear = () => {
    commit('');
    setOpen(false);
  };

  const stepMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const cells = React.useMemo(
    () => buildCalendarCells(viewYear, viewMonth),
    [viewYear, viewMonth],
  );

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  const todayY = now.getFullYear();
  const todayM = now.getMonth();
  const todayD = now.getDate();
  const todayStr = serializeLocalDate({ year: todayY, month: todayM, day: todayD });
  const isTodayDisabled = Boolean(minDate && todayStr < minDate);

  return (
    <Popover.Root open={open} onOpenChange={(nextOpen) => !disabled && setOpen(nextOpen)}>
      {name && <input type='hidden' name={name} value={currentValue} />}
      <Popover.Trigger asChild>
        <button
          id={id}
          type='button'
          disabled={disabled}
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          aria-describedby={ariaDescribedBy}
          className={cn(
            'border-input bg-transparent flex h-10 w-full items-center justify-between gap-2 rounded-xl border px-3 py-1 text-left text-sm shadow-xs transition-[color,box-shadow] outline-none',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
            'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
            invalid && 'border-rose-400 focus-visible:border-rose-500 focus-visible:ring-rose-200',
            parsed ? 'text-foreground' : 'text-muted-foreground',
            className,
          )}
        >
          <span className='truncate'>
            {parsed ? formatDisplayDate(parsed) : placeholder}
          </span>
          <CalendarIcon className='h-4 w-4 shrink-0 text-slate-500' />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align='start'
          sideOffset={6}
          collisionPadding={12}
          onWheel={(e) => e.stopPropagation()}
          className='z-[60] w-[min(92vw,296px)] rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95'
        >
          <div className='mb-2 flex items-center justify-between'>
            <span className='text-sm font-semibold text-[#1e2653]'>
              {monthLabel}
            </span>
            <div className='flex items-center gap-1'>
              <button
                type='button'
                onClick={() => stepMonth(-1)}
                aria-label='Previous month'
                className='flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100'
              >
                <ChevronLeft className='h-4 w-4' />
              </button>
              <button
                type='button'
                onClick={() => stepMonth(1)}
                aria-label='Next month'
                className='flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100'
              >
                <ChevronRight className='h-4 w-4' />
              </button>
            </div>
          </div>

          <div className='grid grid-cols-7 gap-0.5 text-center'>
            {WEEKDAYS.map((dayName) => (
              <div
                key={dayName}
                className='py-1 text-[11px] font-semibold text-slate-400'
              >
                {dayName}
              </div>
            ))}
            {cells.map((cell) => {
              const cellStr = serializeLocalDate({
                year: cell.year,
                month: cell.month,
                day: cell.day,
              });
              const isDisabled = Boolean(minDate && cellStr < minDate);
              const isSelected =
                parsed?.year === cell.year &&
                parsed?.month === cell.month &&
                parsed?.day === cell.day;
              const isToday =
                todayY === cell.year &&
                todayM === cell.month &&
                todayD === cell.day;

              return (
                <button
                  key={`${cell.year}-${cell.month}-${cell.day}`}
                  type='button'
                  disabled={isDisabled}
                  aria-pressed={isSelected}
                  onClick={() =>
                    handleSelectDate(cell.year, cell.month, cell.day)
                  }
                  className={cn(
                    'flex h-8 w-full items-center justify-center rounded-lg text-xs font-medium transition-colors',
                    cell.inCurrentMonth ? 'text-slate-700' : 'text-slate-300',
                    isDisabled && 'opacity-35 cursor-not-allowed',
                    !isDisabled && !isSelected && 'hover:bg-slate-100',
                    isToday &&
                      !isSelected &&
                      'ring-1 ring-[#333d7c]/40 font-semibold text-[#333d7c]',
                    isSelected && 'bg-[#333d7c] text-white font-semibold',
                  )}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          <div className='mt-2 flex items-center justify-between border-t border-slate-100 pt-2'>
            <button
              type='button'
              onClick={handleClear}
              className='text-xs font-medium text-slate-500 hover:text-slate-800'
            >
              Clear
            </button>
            <button
              type='button'
              disabled={isTodayDisabled}
              onClick={handleToday}
              className='text-xs font-semibold text-[#333d7c] hover:text-[#1e2653] disabled:opacity-40 disabled:cursor-not-allowed'
            >
              Today
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
