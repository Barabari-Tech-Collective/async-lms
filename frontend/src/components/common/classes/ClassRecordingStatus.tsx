import { Play } from 'lucide-react';
import { Link } from 'react-router';
import type { UpcomingClass } from '@/services/attendance';
import { useClassRecordingStatus } from '@/hooks/useClassRecordingStatus';
import { cn } from '@/lib/utils';

const statusPresentation: Record<string, { label: string; className: string }> = {
  available: {
    label: 'Available',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  processing: {
    label: 'Processing',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  scheduled: {
    label: 'Scheduled',
    className: 'bg-indigo-50 text-[#333d7c] border-indigo-200',
  },
  not_found: {
    label: 'Not found',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
  },
  failed: {
    label: 'Check failed',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  not_enabled: {
    label: 'Not available',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
  },
};

export function RecordingStatusBadge({ status }: { status?: string }) {
  const presentation =
    statusPresentation[status || 'not_enabled'] || statusPresentation.not_enabled;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold whitespace-nowrap',
        presentation.className,
      )}
    >
      {presentation.label}
    </span>
  );
}

export function ClassRecordingStatus({
  item,
  facilitator = false,
}: {
  item: UpcomingClass;
  facilitator?: boolean;
}) {
  const cancelled = item.status === 'cancelled';
  const { data } = useClassRecordingStatus(item.id, facilitator, !cancelled);
  const enabled = data?.autoRecordingEnabled ?? item.autoRecordingEnabled;
  const available =
    !cancelled &&
    (data ? data.clips.length > 0 : item.recordingStatus === 'available');
  const status = cancelled
    ? 'not_enabled'
    : (data?.status ?? item.recordingStatus);
  const canOpenDetails = !cancelled &&
    (available || status === 'processing' || status === 'scheduled' || data?.canRefetch);

  return (
    <>
      {canOpenDetails ? (
        <Link
          className='inline-flex items-center gap-1.5 font-semibold text-[#333d7c] underline underline-offset-4 hover:text-[#1e2653]'
          to={`/dashboard/${facilitator ? 'facilitator' : 'student'}/attendance/recordings?class=${item.id}`}
        >
          {available && <Play className='h-3.5 w-3.5 fill-current shrink-0' />}
          <span>{available ? 'View recording' : 'Recording details'}</span>
        </Link>
      ) : (
        'Recording is not present'
      )}
      {enabled !== undefined && (
        <span className='mt-0.5 block text-xs font-normal text-slate-500'>
          Automatic recording {enabled ? 'enabled' : 'not enabled'}
        </span>
      )}
    </>
  );
}
