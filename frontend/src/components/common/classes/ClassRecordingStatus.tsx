import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Play, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import type { UpcomingClass } from '@/services/attendance';
import { classError, refetchClassRecordings } from '@/services/classes';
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
  showBadge = false,
}: {
  item: UpcomingClass;
  facilitator?: boolean;
  showBadge?: boolean;
}) {
  const cancelled = item.status === 'cancelled';
  const isEndedOrSyncing =
    Boolean(item.actualEndAt) ||
    ['ended', 'sync_pending', 'processing'].includes(item.status);
  const queryClient = useQueryClient();
  const recordingQuery = useClassRecordingStatus(
    item.id,
    facilitator,
    !cancelled && isEndedOrSyncing,
  );
  const { data } = recordingQuery;
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refetchMutation = useMutation({
    mutationFn: () => refetchClassRecordings(item.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['recording-classes', facilitator],
      });
    },
  });

  const enabled = data?.autoRecordingEnabled ?? item.autoRecordingEnabled;
  const available =
    !cancelled &&
    (data
      ? data.clips.length > 0 || data.status === 'available'
      : item.recordingStatus === 'available');
  const status = cancelled
    ? 'not_enabled'
    : (data?.status ?? item.recordingStatus);
  const canOpenDetails =
    !cancelled &&
    (available ||
      status === 'processing' ||
      status === 'scheduled' ||
      data?.canRefetch);

  const hasEnded = Boolean(data?.classEnded ?? item.actualEndAt);
  const isRefreshing = recordingQuery.isFetching || refetchMutation.isPending;
  const showRefreshButton = facilitator && !cancelled && hasEnded && !available;
  const displayedError =
    errorMessage ||
    (facilitator && !cancelled && recordingQuery.isError
      ? classError(recordingQuery.error)
      : null);

  const handleRefresh = async () => {
    if (!showRefreshButton || isRefreshing) return;
    setFeedback(null);
    setErrorMessage(null);
    try {
      if (data?.canRefetch) {
        await refetchMutation.mutateAsync();
        const result = await recordingQuery.refetch();
        if (result.isError) {
          setErrorMessage(classError(result.error));
          return;
        }
        setFeedback('Recording check requested.');
      } else {
        const result = await recordingQuery.refetch();
        if (result.isError) {
          setErrorMessage(classError(result.error));
          return;
        }
        setFeedback('Recording status updated.');
      }
    } catch (error) {
      setErrorMessage(classError(error));
    }
  };

  return (
    <div className='space-y-1'>
      <div className='flex flex-wrap items-center gap-2'>
        {showBadge && <RecordingStatusBadge status={status} />}
        {canOpenDetails ? (
          <Link
            className='inline-flex items-center gap-1.5 font-semibold text-[#333d7c] underline underline-offset-4 hover:text-[#1e2653]'
            to={`/dashboard/${facilitator ? 'facilitator' : 'student'}/attendance/recordings?class=${item.id}`}
          >
            {available && <Play className='h-3.5 w-3.5 fill-current shrink-0' />}
            <span>{available ? 'View recording' : 'Recording details'}</span>
          </Link>
        ) : (
          <span>Recording is not present</span>
        )}
        {showRefreshButton && (
          <button
            type='button'
            aria-label={
              data?.canRefetch
                ? 'Refetch recording status'
                : 'Refresh recording status'
            }
            title={
              data?.canRefetch
                ? 'Refetch recording status'
                : 'Refresh recording status'
            }
            disabled={isRefreshing}
            onClick={() => void handleRefresh()}
            className='inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-[#333d7c] transition-colors hover:bg-slate-50 hover:text-[#1e2653] disabled:cursor-not-allowed disabled:opacity-50'
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')}
            />
          </button>
        )}
      </div>
      {enabled !== undefined && (
        <span className='block text-xs font-normal text-slate-500'>
          Automatic recording {enabled ? 'enabled' : 'not enabled'}
        </span>
      )}
      {feedback && (
        <p
          role='status'
          className='flex items-center gap-1.5 text-xs font-medium text-emerald-700'
        >
          <CheckCircle2 className='h-3.5 w-3.5 shrink-0' />
          <span>{feedback}</span>
        </p>
      )}
      {displayedError && (
        <p
          role='alert'
          className='flex items-center gap-1.5 text-xs font-medium text-rose-700'
        >
          <AlertCircle className='h-3.5 w-3.5 shrink-0' />
          <span>{displayedError}</span>
        </p>
      )}
    </div>
  );
}
