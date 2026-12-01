import * as React from 'react';
import { Popover } from 'radix-ui';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type Period = 'AM' | 'PM';

interface ParsedLocalDateTime {
  year: number;
  month: number; // 0-indexed (0-11)
  day: number; // 1-31
  hour24: number; // 0-23
  minute: number; // 0-59
}

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;
const HOURS_12 = Array.from({ length: 12 }, (_, i) => i + 1);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

const pad2 = (n: number) => String(n).padStart(2, '0');

function parseLocalDateTime(value: string): ParsedLocalDateTime | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour24 = Number(match[4]);
  const minute = Number(match[5]);
  if (
    month < 0 ||
    month > 11 ||
    day < 1 ||
    day > 31 ||
    hour24 < 0 ||
    hour24 > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  const probe = new Date(year, month, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day, hour24, minute };
}

function serializeLocalDateTime(parts: ParsedLocalDateTime): string {
  return `${parts.year}-${pad2(parts.month + 1)}-${pad2(parts.day)}T${pad2(parts.hour24)}:${pad2(parts.minute)}`;
}

function from24Hour(hour24: number): { hour12: number; period: Period } {
  const period: Period = hour24 >= 12 ? 'PM' : 'AM';
  const rem = hour24 % 12;
  return { hour12: rem === 0 ? 12 : rem, period };
}

function to24Hour(hour12: number, period: Period): number {
  if (period === 'AM') return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

function formatDisplayValue(parts: ParsedLocalDateTime): string {
  const date = new Date(parts.year, parts.month, parts.day, parts.hour24, parts.minute);
  const datePart = date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const { hour12, period } = from24Hour(parts.hour24);
  return `${datePart}, ${pad2(hour12)}:${pad2(parts.minute)} ${period}`;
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

export interface DateTimePickerProps {
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  'aria-describedby'?: string;
  className?: string;
  id?: string;
}

export function DateTimePicker({
  name,
  value,
  defaultValue = '',
  onChange,
  placeholder = 'dd-mm-yyyy --:-- AM/PM',
  disabled = false,
  invalid = false,
  'aria-describedby': ariaDescribedBy,
  className,
  id,
}: DateTimePickerProps) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = React.useState(defaultValue);
  const currentValue = isControlled ? value : internalValue;
  const parsed = React.useMemo(() => parseLocalDateTime(currentValue), [currentValue]);

  const [open, setOpen] = React.useState(false);

  const now = new Date();
  const [viewYear, setViewYear] = React.useState(parsed?.year ?? now.getFullYear());
  const [viewMonth, setViewMonth] = React.useState(parsed?.month ?? now.getMonth());

  const hourListRef = React.useRef<HTMLDivElement>(null);
  const minuteListRef = React.useRef<HTMLDivElement>(null);

  const parsedYear = parsed?.year;
  const parsedMonth = parsed?.month;

  React.useEffect(() => {
    if (parsedYear !== undefined && parsedMonth !== undefined) {
      setViewYear(parsedYear);
      setViewMonth(parsedMonth);
    }
  }, [parsedYear, parsedMonth]);

  React.useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      hourListRef.current
        ?.querySelector('[data-selected="true"]')
        ?.scrollIntoView({ block: 'center' });
      minuteListRef.current
        ?.querySelector('[data-selected="true"]')
        ?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const commit = React.useCallback(
    (next: string) => {
      if (!isControlled) {
        setInternalValue(next);
      }
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const activeTime = React.useMemo(() => {
    if (parsed) {
      return { hour24: parsed.hour24, minute: parsed.minute };
    }
    const d = new Date();
    return { hour24: d.getHours(), minute: d.getMinutes() };
  }, [parsed]);

  const { hour12, period } = from24Hour(activeTime.hour24);

  const handleSelectDate = (year: number, month: number, day: number) => {
    setViewYear(year);
    setViewMonth(month);
    commit(
      serializeLocalDateTime({
        year,
        month,
        day,
        hour24: activeTime.hour24,
        minute: activeTime.minute,
      }),
    );
  };

  const ensureDateParts = () => {
    if (parsed) {
      return { year: parsed.year, month: parsed.month, day: parsed.day };
    }
    const today = new Date();
    return {
      year: today.getFullYear(),
      month: today.getMonth(),
      day: today.getDate(),
    };
  };

  const handleHourChange = (nextHour12: number) => {
    const base = ensureDateParts();
    commit(
      serializeLocalDateTime({
        ...base,
        hour24: to24Hour(nextHour12, period),
        minute: activeTime.minute,
      }),
    );
  };

  const handleMinuteChange = (nextMinute: number) => {
    const base = ensureDateParts();
    commit(
      serializeLocalDateTime({
        ...base,
        hour24: activeTime.hour24,
        minute: nextMinute,
      }),
    );
  };

  const handlePeriodChange = (nextPeriod: Period) => {
    const base = ensureDateParts();
    commit(
      serializeLocalDateTime({
        ...base,
        hour24: to24Hour(hour12, nextPeriod),
        minute: activeTime.minute,
      }),
    );
  };

  const handleToday = () => {
    const today = new Date();
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
    commit(
      serializeLocalDateTime({
        year: today.getFullYear(),
        month: today.getMonth(),
        day: today.getDate(),
        hour24: parsed?.hour24 ?? today.getHours(),
        minute: parsed?.minute ?? today.getMinutes(),
      }),
    );
  };

  const handleClear = () => {
    commit('');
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
            {parsed ? formatDisplayValue(parsed) : placeholder}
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
          className='z-[60] w-[min(94vw,430px)] rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95'
        >
          <div className='flex flex-col gap-3 sm:flex-row'>
            {/* Calendar */}
            <div className='flex-1'>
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
                      aria-pressed={isSelected}
                      onClick={() =>
                        handleSelectDate(cell.year, cell.month, cell.day)
                      }
                      className={cn(
                        'flex h-8 w-full items-center justify-center rounded-lg text-xs font-medium transition-colors',
                        cell.inCurrentMonth ? 'text-slate-700' : 'text-slate-300',
                        !isSelected && 'hover:bg-slate-100',
                        isToday && !isSelected && 'ring-1 ring-[#333d7c]/40 font-semibold text-[#333d7c]',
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
                  onClick={handleToday}
                  className='text-xs font-semibold text-[#333d7c] hover:text-[#1e2653]'
                >
                  Today
                </button>
              </div>
            </div>

            {/* 12-hour AM/PM Time Selector */}
            <div className='flex flex-col border-t border-slate-100 pt-3 sm:w-44 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3'>
              <div className='mb-2 flex items-center justify-between text-xs font-semibold text-[#1e2653]'>
                <span className='inline-flex items-center gap-1'>
                  <Clock className='h-3.5 w-3.5 text-[#333d7c]' />
                  Time
                </span>
                <span className='rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700'>
                  {pad2(hour12)}:{pad2(activeTime.minute)} {period}
                </span>
              </div>

              <div className='grid grid-cols-3 gap-1.5'>
                {/* Hours 01-12 */}
                <div className='flex flex-col'>
                  <span className='mb-1 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-400'>
                    Hr
                  </span>
                  <div
                    ref={hourListRef}
                    onWheel={(e) => e.stopPropagation()}
                    className='h-44 overflow-y-auto rounded-lg border border-slate-100 p-0.5'
                  >
                    {HOURS_12.map((h) => {
                      const selected = h === hour12;
                      return (
                        <button
                          key={h}
                          type='button'
                          aria-pressed={selected}
                          data-selected={selected}
                          onClick={() => handleHourChange(h)}
                          className={cn(
                            'w-full rounded-md py-1 text-center text-xs font-medium transition-colors',
                            selected
                              ? 'bg-[#333d7c] text-white font-semibold'
                              : 'text-slate-700 hover:bg-slate-100',
                          )}
                        >
                          {pad2(h)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Minutes 00-59 */}
                <div className='flex flex-col'>
                  <span className='mb-1 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-400'>
                    Min
                  </span>
                  <div
                    ref={minuteListRef}
                    onWheel={(e) => e.stopPropagation()}
                    className='h-44 overflow-y-auto rounded-lg border border-slate-100 p-0.5'
                  >
                    {MINUTES.map((m) => {
                      const selected = m === activeTime.minute;
                      return (
                        <button
                          key={m}
                          type='button'
                          aria-pressed={selected}
                          data-selected={selected}
                          onClick={() => handleMinuteChange(m)}
                          className={cn(
                            'w-full rounded-md py-1 text-center text-xs font-medium transition-colors',
                            selected
                              ? 'bg-[#333d7c] text-white font-semibold'
                              : 'text-slate-700 hover:bg-slate-100',
                          )}
                        >
                          {pad2(m)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* AM / PM */}
                <div className='flex flex-col'>
                  <span className='mb-1 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-400'>
                    AM/PM
                  </span>
                  <div className='flex h-44 flex-col gap-1.5 rounded-lg border border-slate-100 p-1'>
                    {(['AM', 'PM'] as const).map((p) => {
                      const selected = p === period;
                      return (
                        <button
                          key={p}
                          type='button'
                          aria-pressed={selected}
                          onClick={() => handlePeriodChange(p)}
                          className={cn(
                            'flex-1 rounded-md text-xs font-semibold transition-colors',
                            selected
                              ? 'bg-[#333d7c] text-white shadow-xs'
                              : 'bg-slate-50 text-slate-700 hover:bg-slate-100',
                          )}
                        >
                          {p}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className='mt-2 flex justify-end border-t border-slate-100 pt-2'>
                <Button
                  type='button'
                  size='sm'
                  onClick={() => setOpen(false)}
                  className='h-7 rounded-lg bg-[#333d7c] px-3 text-xs font-semibold text-white hover:bg-[#1e2653]'
                >
                  Done
                </Button>
              </div>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
