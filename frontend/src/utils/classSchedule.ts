/** Format an ISO class timestamp using the user's device locale and timezone. */
export function formatClassDateTime(value: string | null) {
  return value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '—';
}

/** Format start/end timestamps into concise date and time range labels. */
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
      timeLabel: `${start.toLocaleTimeString(undefined, { timeStyle: 'short' })} – ${end.toLocaleTimeString(undefined, { timeStyle: 'short' })}`,
    };
  }

  return {
    dateLabel: `${start.toLocaleDateString(undefined, { dateStyle: 'medium' })} – ${end.toLocaleDateString(undefined, { dateStyle: 'medium' })}`,
    timeLabel: `${formatClassDateTime(startIso)} – ${formatClassDateTime(endIso)}`,
  };
}
