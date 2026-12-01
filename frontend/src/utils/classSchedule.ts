const timeOptions: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
};

const timeWithSecondsOptions: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
};

/** Format an ISO class timestamp using the user's device timezone in 12-hour AM/PM format. */
export function formatClassDateTime(
  value: string | null,
  { includeSeconds = false }: { includeSeconds?: boolean } = {},
) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(includeSeconds ? timeWithSecondsOptions : timeOptions),
  });
}

function formatTotalSeconds(totalSeconds: number): string {
  if (totalSeconds <= 0) return '0 min';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} hr`);
  if (minutes > 0) parts.push(`${minutes} min`);
  if (seconds > 0) parts.push(`${seconds} sec`);
  return parts.join(' ');
}

/** Convert decimal minutes (e.g. 48.84, 90) into base-60 hr / min / sec labels. */
export function formatDurationMinutes(
  value: number | string | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '—';
  const minutesValue = Number(value);
  if (!Number.isFinite(minutesValue) || minutesValue < 0) return '—';
  return formatTotalSeconds(Math.round(minutesValue * 60));
}

/** Format the elapsed duration between two ISO timestamps in base-60 hr / min / sec. */
export function formatDurationBetween(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): string {
  if (!startIso || !endIso) return '—';
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return '—';
  return formatTotalSeconds(Math.round(Math.max(0, endMs - startMs) / 1000));
}

/** Format start/end timestamps into concise date and 12-hour AM/PM time range labels. */
export function formatScheduleRange(startIso: string, endIso: string) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return {
      dateLabel: formatClassDateTime(startIso),
      timeLabel: formatClassDateTime(endIso),
    };
  }

  const sameDay = start.toDateString() === end.toDateString();
  if (sameDay) {
    return {
      dateLabel: start.toLocaleDateString(undefined, { dateStyle: 'medium' }),
      timeLabel: `${start.toLocaleTimeString(undefined, timeOptions)} – ${end.toLocaleTimeString(undefined, timeOptions)}`,
    };
  }

  return {
    dateLabel: `${start.toLocaleDateString(undefined, { dateStyle: 'medium' })} – ${end.toLocaleDateString(undefined, { dateStyle: 'medium' })}`,
    timeLabel: `${formatClassDateTime(startIso)} – ${formatClassDateTime(endIso)}`,
  };
}
