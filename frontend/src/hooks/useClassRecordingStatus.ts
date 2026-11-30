import { useQuery } from '@tanstack/react-query';
import { getClassRecordingStatus } from '@/services/classes';

export function useClassRecordingStatus(id: string, facilitator: boolean, enabled = true) {
  return useQuery({
    queryKey: ['class-recordings', facilitator, id],
    queryFn: () => getClassRecordingStatus(id),
    enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && (!data.classEnded || data.status === 'processing') ? 15000 : false;
    },
  });
}
