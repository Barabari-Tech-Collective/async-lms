import * as React from 'react';
import { Popover } from 'radix-ui';
import { Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  type Period,
  format12HourTime,
  from24Hour,
  parse24HourTime,
  serialize24HourTime,
  to24Hour,
} from '@/utils/dateTimeInputs';

const ITEM_HEIGHT = 32;
const HOURS_12 = Array.from({ length: 12 }, (_, i) => i + 1);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);
const PERIODS: readonly Period[] = ['AM', 'PM'];

const pad2 = (n: number) => String(n).padStart(2, '0');

function WheelColumn<T extends string | number>({
  ariaLabel,
  items,
  selectedIndex,
  formatItem,
  onSelectIndex,
  onNavigateColumn,
  onConfirm,
  columnRef,
  open,
}: {
  ariaLabel: string;
  items: readonly T[];
  selectedIndex: number;
  formatItem: (item: T) => string;
  onSelectIndex: (index: number) => void;
  onNavigateColumn?: (direction: 'prev' | 'next') => void;
  onConfirm?: () => void;
  columnRef?: React.RefObject<HTMLDivElement | null>;
  open: boolean;
}) {
  const internalRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = columnRef ?? internalRef;
  const isProgrammaticScroll = React.useRef(false);
  const scrollTimeoutRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      isProgrammaticScroll.current = true;
      el.scrollTop = selectedIndex * ITEM_HEIGHT;
      requestAnimationFrame(() => {
        isProgrammaticScroll.current = false;
      });
    });
    return () => cancelAnimationFrame(raf);
    // Sync scroll position when popover opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current !== null) {
        window.clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, []);

  const scrollToIndex = (index: number) => {
    const el = scrollRef.current;
    if (!el) return;
    isProgrammaticScroll.current = true;
    el.scrollTo({ top: index * ITEM_HEIGHT, behavior: 'smooth' });
    if (scrollTimeoutRef.current !== null) {
      window.clearTimeout(scrollTimeoutRef.current);
    }
    scrollTimeoutRef.current = window.setTimeout(() => {
      isProgrammaticScroll.current = false;
    }, 220);
  };

  const handleScroll = () => {
    if (isProgrammaticScroll.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const nextIndex = Math.max(
      0,
      Math.min(items.length - 1, Math.round(el.scrollTop / ITEM_HEIGHT)),
    );
    if (nextIndex !== selectedIndex) {
      onSelectIndex(nextIndex);
    }
  };

  const handleClickItem = (index: number) => {
    onSelectIndex(index);
    scrollToIndex(index);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, selectedIndex - 1);
      onSelectIndex(next);
      scrollToIndex(next);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = Math.min(items.length - 1, selectedIndex + 1);
      onSelectIndex(next);
      scrollToIndex(next);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onNavigateColumn?.('prev');
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onNavigateColumn?.('next');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onConfirm?.();
    }
  };

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      role='listbox'
      aria-label={ariaLabel}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
      onWheel={(e) => e.stopPropagation()}
      className={cn(
        'relative z-10 h-40 w-full snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-lg outline-none',
        'focus-visible:ring-2 focus-visible:ring-[#333d7c]/25',
        '[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden',
      )}
    >
      <div className='h-16 shrink-0' aria-hidden='true' />
      {items.map((item, index) => {
        const distance = Math.abs(index - selectedIndex);
        const isSelected = distance === 0;
        return (
          <button
            key={String(item)}
            type='button'
            role='option'
            tabIndex={-1}
            aria-selected={isSelected}
            onClick={() => handleClickItem(index)}
            className={cn(
              'flex h-8 w-full snap-center items-center justify-center rounded-md transition-all select-none',
              isSelected && 'text-sm font-semibold text-[#1e2653]',
              distance === 1 && 'text-xs font-medium text-slate-500 hover:text-slate-800',
              distance >= 2 && 'text-xs font-normal text-slate-300 hover:text-slate-600',
            )}
          >
            {formatItem(item)}
          </button>
        );
      })}
      <div className='h-16 shrink-0' aria-hidden='true' />
    </div>
  );
}

export interface TimePickerProps {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  'aria-describedby'?: string;
  className?: string;
}

export function TimePicker({
  id,
  name,
  value,
  defaultValue = '',
  onChange,
  placeholder = 'Select time',
  disabled = false,
  invalid = false,
  'aria-describedby': ariaDescribedBy,
  className,
}: TimePickerProps) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = React.useState(defaultValue);
  const currentValue = isControlled ? value : internalValue;
  const parsed = React.useMemo(() => parse24HourTime(currentValue), [currentValue]);

  const [open, setOpen] = React.useState(false);

  const hourColRef = React.useRef<HTMLDivElement>(null);
  const minuteColRef = React.useRef<HTMLDivElement>(null);
  const periodColRef = React.useRef<HTMLDivElement>(null);

  const commit = React.useCallback(
    (next: string) => {
      if (!isControlled) {
        setInternalValue(next);
      }
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const activeTime = React.useMemo(
    () => parsed ?? { hour24: 9, minute: 0 },
    [parsed],
  );

  const { hour12, period } = from24Hour(activeTime.hour24);
  const hourIndex = hour12 - 1;
  const minuteIndex = activeTime.minute;
  const periodIndex = period === 'AM' ? 0 : 1;

  const updateTime = (nextHour24: number, nextMinute: number) => {
    commit(serialize24HourTime({ hour24: nextHour24, minute: nextMinute }));
  };

  const handleConfirm = () => {
    if (!parsed) {
      updateTime(activeTime.hour24, activeTime.minute);
    }
    setOpen(false);
  };

  const handleClear = () => {
    commit('');
    setOpen(false);
  };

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
            invalid &&
              'border-rose-400 focus-visible:border-rose-500 focus-visible:ring-rose-200',
            parsed ? 'text-foreground' : 'text-muted-foreground',
            className,
          )}
        >
          <span className='truncate'>
            {parsed ? format12HourTime(parsed) : placeholder}
          </span>
          <Clock className='h-4 w-4 shrink-0 text-slate-500' />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align='start'
          sideOffset={6}
          collisionPadding={12}
          onWheel={(e) => e.stopPropagation()}
          className='z-[60] w-[min(90vw,248px)] rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95'
        >
          {/* Header */}
          <div className='mb-2.5 flex items-center justify-between'>
            <span className='inline-flex items-center gap-1.5 text-xs font-semibold text-[#1e2653]'>
              <Clock className='h-3.5 w-3.5 text-[#333d7c]' />
              Select time
            </span>
            <span className='rounded-md bg-[#333d7c]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#1e2653]'>
              {format12HourTime(activeTime)}
            </span>
          </div>

          {/* Column Labels */}
          <div className='mb-1 grid grid-cols-3 gap-1 text-center text-[10px] font-semibold uppercase tracking-wider text-slate-400'>
            <span>Hour</span>
            <span>Min</span>
            <span>AM/PM</span>
          </div>

          {/* 3-Column Scroll Wheel */}
          <div className='relative'>
            {/* Center Selection Highlight */}
            <div
              aria-hidden='true'
              className='pointer-events-none absolute inset-x-0 top-1/2 z-0 h-8 -translate-y-1/2 rounded-lg border border-[#333d7c]/15 bg-[#333d7c]/[0.08]'
            />
            {/* Top & Bottom Fade Gradients */}
            <div
              aria-hidden='true'
              className='pointer-events-none absolute inset-x-0 top-0 z-20 h-12 bg-gradient-to-b from-white via-white/75 to-transparent'
            />
            <div
              aria-hidden='true'
              className='pointer-events-none absolute inset-x-0 bottom-0 z-20 h-12 bg-gradient-to-t from-white via-white/75 to-transparent'
            />

            <div className='grid grid-cols-3 gap-1'>
              <WheelColumn
                ariaLabel='Hour'
                items={HOURS_12}
                selectedIndex={hourIndex}
                formatItem={pad2}
                columnRef={hourColRef}
                open={open}
                onSelectIndex={(idx) =>
                  updateTime(to24Hour(HOURS_12[idx], period), activeTime.minute)
                }
                onNavigateColumn={(dir) => {
                  if (dir === 'next') minuteColRef.current?.focus();
                }}
                onConfirm={handleConfirm}
              />
              <WheelColumn
                ariaLabel='Minute'
                items={MINUTES}
                selectedIndex={minuteIndex}
                formatItem={pad2}
                columnRef={minuteColRef}
                open={open}
                onSelectIndex={(idx) =>
                  updateTime(activeTime.hour24, MINUTES[idx])
                }
                onNavigateColumn={(dir) => {
                  if (dir === 'prev') hourColRef.current?.focus();
                  if (dir === 'next') periodColRef.current?.focus();
                }}
                onConfirm={handleConfirm}
              />
              <WheelColumn
                ariaLabel='Period'
                items={PERIODS}
                selectedIndex={periodIndex}
                formatItem={(p) => p}
                columnRef={periodColRef}
                open={open}
                onSelectIndex={(idx) =>
                  updateTime(to24Hour(hour12, PERIODS[idx]), activeTime.minute)
                }
                onNavigateColumn={(dir) => {
                  if (dir === 'prev') minuteColRef.current?.focus();
                }}
                onConfirm={handleConfirm}
              />
            </div>
          </div>

          {/* Footer Actions */}
          <div className='mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2.5'>
            <button
              type='button'
              onClick={handleClear}
              className='text-xs font-medium text-slate-500 hover:text-slate-800'
            >
              Clear
            </button>
            <Button
              type='button'
              size='sm'
              onClick={handleConfirm}
              className='h-7 rounded-lg bg-[#333d7c] px-3 text-xs font-semibold text-white hover:bg-[#1e2653]'
            >
              Done
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
