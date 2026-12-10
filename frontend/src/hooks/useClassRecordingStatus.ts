import { useQuery } from '@tanstack/react-query';
import { getClassRecordingStatus } from '@/services/classes';

export const RECORDING_STATUS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

export function useClassRecordingStatus(id: string, facilitator: boolean, enabled = true) {
  return useQuery({
    queryKey: ['class-recordings', facilitator, id],
    queryFn: () => getClassRecordingStatus(id),
    enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data?.classEnded && (data.syncInProgress || data.status === 'processing')
        ? RECORDING_STATUS_REFRESH_INTERVAL_MS
        : false;
    },
  });
}
