export type Period = 'AM' | 'PM';

export interface ParsedLocalDate {
  year: number;
  month: number; // 0-indexed (0-11)
  day: number; // 1-31
}

export interface ParsedTime {
  hour24: number;
  minute: number;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function parseLocalDate(value: string): ParsedLocalDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const probe = new Date(year, month, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function serializeLocalDate(parts: ParsedLocalDate): string {
  return `${parts.year}-${pad2(parts.month + 1)}-${pad2(parts.day)}`;
}

export function getTodayLocalDate(): string {
  const now = new Date();
  return serializeLocalDate({
    year: now.getFullYear(),
    month: now.getMonth(),
    day: now.getDate(),
  });
}

export function parse24HourTime(value: string): ParsedTime | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) return null;
  return { hour24, minute };
}

export function serialize24HourTime(parts: ParsedTime): string {
  return `${pad2(parts.hour24)}:${pad2(parts.minute)}`;
}

export function from24Hour(hour24: number): { hour12: number; period: Period } {
  const period: Period = hour24 >= 12 ? 'PM' : 'AM';
  const rem = hour24 % 12;
  return { hour12: rem === 0 ? 12 : rem, period };
}

export function to24Hour(hour12: number, period: Period): number {
  if (period === 'AM') return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

export function format12HourTime(parts: ParsedTime): string {
  const { hour12, period } = from24Hour(parts.hour24);
  return `${pad2(hour12)}:${pad2(parts.minute)} ${period}`;
}

export function parseFlexibleTime(input: string): ParsedTime | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const colonMatch = /^(\d{1,2})(?::(\d{1,2}))?\s*(am|pm|a|p)?$/i.exec(trimmed);
  if (colonMatch) {
    const rawHour = Number(colonMatch[1]);
    const rawMinute = colonMatch[2] !== undefined ? Number(colonMatch[2]) : 0;
    const suffix = colonMatch[3]?.toUpperCase();

    if (rawMinute < 0 || rawMinute > 59) return null;

    if (suffix) {
      if (rawHour < 1 || rawHour > 12) return null;
      const period: Period = suffix.startsWith('P') ? 'PM' : 'AM';
      return { hour24: to24Hour(rawHour, period), minute: rawMinute };
    }

    if (colonMatch[2] === undefined) {
      return null;
    }

    if (rawHour < 0 || rawHour > 23) return null;
    return { hour24: rawHour, minute: rawMinute };
  }

  const compactMatch = /^(\d{3,4})\s*(am|pm|a|p)?$/i.exec(trimmed);
  if (compactMatch) {
    const digits = compactMatch[1];
    const suffix = compactMatch[2]?.toUpperCase();
    const splitIdx = digits.length === 3 ? 1 : 2;
    const rawHour = Number(digits.slice(0, splitIdx));
    const rawMinute = Number(digits.slice(splitIdx));

    if (rawMinute < 0 || rawMinute > 59) return null;

    if (suffix) {
      if (rawHour < 1 || rawHour > 12) return null;
      const period: Period = suffix.startsWith('P') ? 'PM' : 'AM';
      return { hour24: to24Hour(rawHour, period), minute: rawMinute };
    }

    if (rawHour < 0 || rawHour > 23) return null;
    return { hour24: rawHour, minute: rawMinute };
  }

  return null;
}
