import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  FastForward,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings,
  Video,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { RecordingStatusBadge } from '@/components/common/classes/ClassRecordingStatus';
import { ClassPagination } from '@/components/common/classes/ClassUi';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  RECORDING_STATUS_REFRESH_INTERVAL_MS,
  useClassRecordingStatus,
} from '@/hooks/useClassRecordingStatus';
import { cn } from '@/lib/utils';
import api from '@/services/api';
import {
  classError,
  listClasses,
  listStudentClasses,
  refetchClassRecordings,
} from '@/services/classes';
import { formatClassDateTime, formatScheduleRange } from '@/utils/classSchedule';

const card =
  'rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs sm:p-6';
const primary =
  'rounded-xl bg-[#333d7c] font-semibold text-white hover:bg-[#1e2653] shadow-xs';
const secondary =
  'rounded-xl border-slate-200 bg-white text-[#1e2653] hover:bg-slate-50';
const playerFrame =
  'relative flex aspect-video w-full min-w-0 items-center justify-center overflow-hidden rounded-xl bg-black shadow-lg sm:rounded-2xl lg:aspect-auto lg:h-[85vh]';
const statusFrame =
  'relative flex min-h-[220px] w-full min-w-0 items-center justify-center overflow-hidden rounded-xl bg-slate-950 shadow-lg sm:min-h-0 sm:aspect-video sm:rounded-2xl lg:aspect-auto lg:h-[85vh]';

const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

type DrivePlayback =
  | { delivery: 'drive_embed'; state: 'ready'; embedUrl: string; openUrl: string }
  | { delivery: 'drive_embed'; state: 'identity_required' | 'preparing_access' | 'access_failed' };

function formatMediaTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getListStatusIcon(status?: string) {
  if (status === 'available') {
    return { wrap: 'bg-emerald-50 text-emerald-600', icon: Play };
  }
  if (status === 'processing') {
    return { wrap: 'bg-amber-50 text-amber-600', icon: Clock };
  }
  if (status === 'failed') {
    return { wrap: 'bg-rose-50 text-rose-600', icon: AlertCircle };
  }
  return { wrap: 'bg-[#333d7c]/10 text-[#333d7c]', icon: Video };
}

function RecordingPlayer({
  classId,
  clipId,
  title,
  facilitator,
}: {
  classId: string;
  clipId: string;
  title: string;
  facilitator: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const shouldResume = useRef(true);
  const reconnecting = useRef(false);
  const speedRef = useRef(1);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' }>({
    time: 0,
    side: 'left',
  });
  const singleClickTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const controlsTimerRef = useRef<number | null>(null);
  const seekFlashTimerRef = useRef<number | null>(null);
  const suppressTimerRef = useRef<number | null>(null);
  const didLongPressRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const isTouchRef = useRef(false);

  const [failed, setFailed] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [isHolding2x, setIsHolding2x] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [seekFlash, setSeekFlash] = useState<{
    side: 'left' | 'right';
    amount: number;
  } | null>(null);

  const playback = useQuery({
      queryKey: ['class-recording-playback', facilitator, classId, clipId],
    queryFn: async () => {
      const requestedAt = Date.now();
      const { data } = await api.post<{
        data: DrivePlayback | { path: string; expiresInSeconds?: number };
      }>(
        `/classes/${classId}/recordings/${clipId}/playback`,
      );
      if ('delivery' in data.data) return data.data;
      return {
        delivery: 'proxy' as const,
        url: `${api.defaults.baseURL}${data.data.path}`,
        expiresAt: requestedAt + (data.data.expiresInSeconds ?? 900) * 1000,
      };
    },
    staleTime: 10 * 60 * 1000,
    gcTime: 12 * 60 * 1000,
    retry: 1,
    refetchInterval: ({ state: { data } }) => {
      if (data?.delivery !== 'drive_embed') return false;
      if (data.state === 'preparing_access') return 10000;
      if (data.state === 'access_failed') return 30000;
      return false;
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  async function reconnectPlayback() {
    if (reconnecting.current) return;
    reconnecting.current = true;
    try {
      const result = await playback.refetch();
      if (result.isSuccess) setFailed(false);
    } finally {
      reconnecting.current = false;
    }
  }

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    clearTimer(controlsTimerRef);
    controlsTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 2500);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
    wakeControls();
  }, [wakeControls]);

  const seekBy = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      const maxTime = Number.isFinite(video.duration) ? video.duration : Infinity;
      const next = Math.min(maxTime, Math.max(0, video.currentTime + delta));
      video.currentTime = next;
      position.current = next;
      setCurrentTime(next);

      const side = delta < 0 ? 'left' : 'right';
      setSeekFlash((prev) =>
        prev && prev.side === side
          ? { side, amount: prev.amount + Math.abs(delta) }
          : { side, amount: Math.abs(delta) },
      );
      clearTimer(seekFlashTimerRef);
      seekFlashTimerRef.current = window.setTimeout(() => {
        setSeekFlash(null);
      }, 700);
      wakeControls();
    },
    [wakeControls],
  );

  const applySpeed = useCallback((nextSpeed: number) => {
    speedRef.current = nextSpeed;
    setSpeed(nextSpeed);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextSpeed;
    }
    setSettingsOpen(false);
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      const restored = volume > 0 ? volume : 1;
      video.muted = false;
      video.volume = restored;
      setMuted(false);
      setVolume(restored);
    } else {
      video.muted = true;
      setMuted(true);
    }
    wakeControls();
  }, [volume, wakeControls]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void container.requestFullscreen().catch(() => {});
    }
    wakeControls();
  }, [wakeControls]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
      wakeControls();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, [wakeControls]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onOutsidePointerDown = (event: PointerEvent) => {
      if (
        settingsRef.current &&
        !settingsRef.current.contains(event.target as Node)
      ) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutsidePointerDown);
    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown);
    };
  }, [settingsOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement ||
        target?.isContentEditable
      ) {
        return;
      }

      if (event.key === 'Escape' && settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (event.key === ' ' || event.key.toLowerCase() === 'k') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft' || event.key.toLowerCase() === 'j') {
        event.preventDefault();
        seekBy(-10);
      } else if (
        event.key === 'ArrowRight' ||
        event.key.toLowerCase() === 'l'
      ) {
        event.preventDefault();
        seekBy(10);
      } else if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        toggleFullscreen();
      } else if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    settingsOpen,
    togglePlay,
    seekBy,
    toggleFullscreen,
    toggleMute,
  ]);

  useEffect(() => {
    return () => {
      clearTimer(singleClickTimerRef);
      clearTimer(longPressTimerRef);
      clearTimer(controlsTimerRef);
      clearTimer(seekFlashTimerRef);
      clearTimer(suppressTimerRef);
    };
  }, []);

  const handleSurfacePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    isTouchRef.current = event.pointerType === 'touch';
    wakeControls();
    if (settingsOpen) return;

    didLongPressRef.current = false;
    clearTimer(longPressTimerRef);
    longPressTimerRef.current = window.setTimeout(() => {
      didLongPressRef.current = true;
      clearTimer(singleClickTimerRef);
      if (videoRef.current) {
        videoRef.current.playbackRate = 2;
      }
      setIsHolding2x(true);
    }, 350);
  };

  const endLongPress = (fromLeave = false) => {
    clearTimer(longPressTimerRef);
    if (!didLongPressRef.current) return;
    if (videoRef.current) {
      videoRef.current.playbackRate = speedRef.current;
    }
    setIsHolding2x(false);
    didLongPressRef.current = false;
    if (!fromLeave) {
      suppressNextClickRef.current = true;
      clearTimer(suppressTimerRef);
      suppressTimerRef.current = window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 150);
    }
  };

  const handleSurfaceClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      clearTimer(suppressTimerRef);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const side: 'left' | 'right' =
      event.clientX - rect.left < rect.width / 2 ? 'left' : 'right';
    const now = Date.now();

    if (
      now - lastTapRef.current.time < 280 &&
      lastTapRef.current.side === side
    ) {
      clearTimer(singleClickTimerRef);
      lastTapRef.current = { time: now, side };
      seekBy(side === 'left' ? -10 : 10);
      return;
    }

    lastTapRef.current = { time: now, side };
    clearTimer(singleClickTimerRef);
    singleClickTimerRef.current = window.setTimeout(() => {
      togglePlay();
    }, 230);
  };

  if (playback.isPending) {
    return (
      <div
        role='status'
        className={cn(statusFrame, 'flex-col gap-3 px-4 py-6 text-slate-300')}
      >
        <Loader2 className='h-8 w-8 animate-spin text-yellow-400' />
        <p className='text-sm font-medium'>Loading video player…</p>
      </div>
    );
  }

  if (playback.isError) {
    return (
      <div
        role='alert'
        className={cn(
          statusFrame,
          'flex-col gap-3 border border-rose-200 px-4 py-6 text-center text-white sm:px-6',
        )}
      >
        <AlertCircle className='h-8 w-8 text-rose-400' />
        <p className='max-w-md text-sm text-slate-200'>
          {classError(playback.error)}
        </p>
        <Button
          type='button'
          className={primary}
          disabled={playback.isFetching}
          onClick={() => void reconnectPlayback()}
        >
          <RotateCcw className='h-4 w-4' />
          Try again
        </Button>
      </div>
    );
  }

  if (playback.data.delivery === 'drive_embed') {
    const access = playback.data;
    if (access.state === 'ready') {
      return (
        <div className='w-full min-w-0 space-y-2.5 sm:space-y-3'>
          <div className='relative h-[360px] w-full min-w-0 max-h-[75dvh] overflow-hidden rounded-xl bg-black shadow-lg sm:h-auto sm:aspect-video sm:max-h-[80dvh] sm:rounded-2xl lg:aspect-auto lg:h-[85vh] lg:max-h-none'>
            <iframe
              src={access.embedUrl}
              title={`${title} recording`}
              className='absolute inset-0 block h-full w-full border-0'
              allow='autoplay; fullscreen; picture-in-picture'
              allowFullScreen
              referrerPolicy='no-referrer'
            />
          </div>
          <div className='flex flex-col gap-2 text-xs text-slate-600 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:text-sm'>
            <span className='min-w-0'>
              Use the Google account you linked in Settings.
            </span>
            <a
              className='inline-flex w-fit shrink-0 items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-[#333d7c] shadow-2xs hover:bg-slate-50 sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none sm:underline sm:underline-offset-2'
              href={access.openUrl}
              target='_blank'
              rel='noopener noreferrer'
            >
              Open in Google Drive
            </a>
          </div>
        </div>
      );
    }
    return (
      <div
        className={cn(
          statusFrame,
          'flex-col gap-3 bg-black px-4 py-6 text-center text-sm text-white sm:px-6 sm:text-base',
        )}
        role='status'
      >
        {access.state === 'identity_required' ? (
          <>
            <p className='max-w-md'>
              Verify your Google account to watch this recording.
            </p>
            <Link
              className='font-semibold underline underline-offset-2'
              to={facilitator ? '/dashboard/facilitator/settings' : '/dashboard/student/settings'}
            >
              Connect Google account
            </Link>
          </>
        ) : (
          <>
            <p className='max-w-md'>
              {access.state === 'preparing_access'
                ? 'Preparing access…'
                : 'Google Drive access is temporarily unavailable. We’ll try again.'}
            </p>
            <Button
              type='button'
              className={primary}
              disabled={playback.isFetching}
              onClick={() => void playback.refetch()}
            >
              Check access
            </Button>
          </>
        )}
      </div>
    );
  }

  const proxyPlayback = playback.data;
  if (failed) {
    return (
      <div
        role='status'
        className={cn(
          statusFrame,
          'flex-col gap-3 px-4 py-6 text-center text-white sm:px-6',
        )}
      >
        <AlertCircle className='h-8 w-8 text-amber-400' />
        <p className='max-w-md text-sm text-slate-200'>
          Playback was interrupted. Reconnect to resume where you left off.
        </p>
        <Button
          type='button'
          className={primary}
          disabled={playback.isFetching}
          onClick={() => void reconnectPlayback()}
        >
          <RotateCcw className='h-4 w-4' />
          {playback.isFetching ? 'Reconnecting…' : 'Reconnect playback'}
        </Button>
      </div>
    );
  }

  const playedPercent =
    duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPercent =
    duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;
  const showControls =
    controlsVisible || !isPlaying || settingsOpen || isHolding2x;

  return (
    <div
      ref={containerRef}
      className={cn(
        playerFrame,
        'max-h-[80dvh] select-none lg:max-h-none',
        isFullscreen && '!h-screen !max-h-none !w-screen !rounded-none',
      )}
      onMouseMove={wakeControls}
      onMouseLeave={() => {
        if (isPlaying && !settingsOpen) setControlsVisible(false);
      }}
    >
      <video
        ref={videoRef}
        key={proxyPlayback.url}
        src={proxyPlayback.url}
        controls={false}
        autoPlay={shouldResume.current}
        muted={muted}
        playsInline
        preload='metadata'
        className='h-full w-full bg-black object-contain'
        aria-label={`${title} recording player`}
        onError={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          setFailed(true);
          if (Date.now() >= proxyPlayback.expiresAt) void reconnectPlayback();
        }}
        onSeeking={(event) => {
          if (Date.now() < proxyPlayback.expiresAt) return;
          position.current = event.currentTarget.currentTime;
          setIsPlaying(false);
          setIsBuffering(false);
          setFailed(true);
          void reconnectPlayback();
        }}
        onPlay={() => {
          shouldResume.current = true;
          setIsPlaying(true);
          setIsBuffering(false);
          wakeControls();
        }}
        onPause={(event) => {
          if (!event.currentTarget.error) shouldResume.current = false;
          setIsPlaying(false);
          setControlsVisible(true);
        }}
        onEnded={() => {
          shouldResume.current = false;
          setIsPlaying(false);
          setControlsVisible(true);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onCanPlay={() => setIsBuffering(false)}
        onSeeked={() => setIsBuffering(false)}
        onProgress={(event) => {
          const video = event.currentTarget;
          if (video.buffered.length > 0) {
            setBufferedEnd(video.buffered.end(video.buffered.length - 1));
          }
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          position.current = video.currentTime;
          setCurrentTime(video.currentTime);
          if (video.buffered.length > 0) {
            setBufferedEnd(video.buffered.end(video.buffered.length - 1));
          }
        }}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          setDuration(Number.isFinite(video.duration) ? video.duration : 0);
          video.playbackRate = speedRef.current;
          video.volume = volume;
          if (position.current > 0) {
            video.currentTime = position.current;
            setCurrentTime(position.current);
          }
        }}
      />

      {/* Interactive Gesture Surface (single click, double-click +/-10s, hold 2x) */}
      <div
        className='absolute inset-0 z-10 cursor-pointer touch-manipulation'
        onPointerDown={handleSurfacePointerDown}
        onPointerUp={() => endLongPress(false)}
        onPointerCancel={() => endLongPress(false)}
        onPointerLeave={() => endLongPress(true)}
        onClick={handleSurfaceClick}
        onContextMenu={(event) => {
          if (isTouchRef.current) event.preventDefault();
        }}
      />

      {/* Hold-for-2x Speed Pill */}
      {isHolding2x && (
        <div
          aria-live='polite'
          className='pointer-events-none absolute top-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/80 px-3.5 py-1.5 text-xs font-semibold text-white shadow-md backdrop-blur-sm'
        >
          <span>2x Speed</span>
          <FastForward className='h-3.5 w-3.5 fill-current text-yellow-400' />
        </div>
      )}

      {/* Double-Click Seek Indicator (Left -10s / Right +10s) */}
      {seekFlash && (
        <div
          aria-live='polite'
          className={cn(
            'pointer-events-none absolute top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1 rounded-full bg-black/75 px-3 py-2 text-white shadow-lg backdrop-blur-sm sm:px-4 sm:py-3',
            seekFlash.side === 'left'
              ? 'left-[12%] sm:left-[18%]'
              : 'right-[12%] sm:right-[18%]',
          )}
        >
          {seekFlash.side === 'left' ? (
            <RotateCcw className='h-5 w-5 sm:h-6 sm:w-6' />
          ) : (
            <RotateCw className='h-5 w-5 sm:h-6 sm:w-6' />
          )}
          <span className='text-xs font-bold'>
            {seekFlash.side === 'left' ? '-' : '+'}
            {seekFlash.amount}s
          </span>
        </div>
      )}

      {/* Center Buffering / Paused Indicator */}
      {isBuffering ? (
        <div className='pointer-events-none absolute inset-0 z-20 flex items-center justify-center'>
          <div className='rounded-full bg-black/60 p-2.5 text-white backdrop-blur-xs sm:p-3'>
            <Loader2 className='h-6 w-6 animate-spin text-yellow-400 sm:h-7 sm:w-7' />
          </div>
        </div>
      ) : (
        !isPlaying && (
          <button
            type='button'
            aria-label='Play video'
            onClick={(event) => {
              event.stopPropagation();
              togglePlay();
            }}
            className='absolute top-1/2 left-1/2 z-20 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white shadow-xl backdrop-blur-xs transition-transform hover:scale-105 hover:bg-black/85 sm:h-16 sm:w-16'
          >
            <Play className='ml-0.5 h-5 w-5 fill-current sm:ml-1 sm:h-7 sm:w-7' />
          </button>
        )
      )}

      {/* Bottom Controls Bar */}
      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={cn(
          'absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2.5 pt-6 pb-2 text-white transition-opacity duration-200 sm:px-4 sm:pt-8 sm:pb-2.5',
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        {/* Scrubber Track */}
        <div className='group/scrub relative mb-1.5 flex h-5 cursor-pointer items-center sm:mb-2 sm:h-4'>
          <div className='relative h-1 w-full overflow-hidden rounded-full bg-white/25 transition-all group-hover/scrub:h-1.5'>
            <div
              className='absolute inset-y-0 left-0 bg-white/40'
              style={{ width: `${bufferedPercent}%` }}
            />
            <div
              className='absolute inset-y-0 left-0 bg-yellow-400'
              style={{ width: `${playedPercent}%` }}
            />
          </div>
          <input
            type='range'
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(currentTime, duration || 0)}
            aria-label='Seek video position'
            onChange={(event) => {
              const next = Number(event.target.value);
              if (videoRef.current) {
                videoRef.current.currentTime = next;
              }
              position.current = next;
              setCurrentTime(next);
              wakeControls();
            }}
            className='absolute inset-0 h-full w-full cursor-pointer opacity-0'
          />
        </div>

        {/* Control Buttons Row */}
        <div className='flex items-center justify-between gap-1 sm:gap-2'>
          <div className='flex min-w-0 items-center gap-0.5 sm:gap-2.5'>
            <button
              type='button'
              aria-label={isPlaying ? 'Pause' : 'Play'}
              onClick={togglePlay}
              className='flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-white/15 sm:h-9 sm:w-9'
            >
              {isPlaying ? (
                <Pause className='h-4 w-4 fill-current sm:h-5 sm:w-5' />
              ) : (
                <Play className='h-4 w-4 fill-current sm:h-5 sm:w-5' />
              )}
            </button>

            <button
              type='button'
              aria-label='Rewind 10 seconds'
              title='Back 10s (J / Left Arrow)'
              onClick={() => seekBy(-10)}
              className='hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-white/15 sm:flex'
            >
              <RotateCcw className='h-4 w-4' />
            </button>

            <button
              type='button'
              aria-label='Forward 10 seconds'
              title='Forward 10s (L / Right Arrow)'
              onClick={() => seekBy(10)}
              className='hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-white/15 sm:flex'
            >
              <RotateCw className='h-4 w-4' />
            </button>

            <div className='flex shrink-0 items-center gap-1.5'>
              <button
                type='button'
                aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
                onClick={toggleMute}
                className='flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/15 sm:h-9 sm:w-9'
              >
                {muted || volume === 0 ? (
                  <VolumeX className='h-4 w-4 sm:h-5 sm:w-5' />
                ) : (
                  <Volume2 className='h-4 w-4 sm:h-5 sm:w-5' />
                )}
              </button>
              <input
                type='range'
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                aria-label='Volume'
                onChange={(event) => {
                  const nextVol = Number(event.target.value);
                  setVolume(nextVol);
                  setMuted(nextVol === 0);
                  if (videoRef.current) {
                    videoRef.current.volume = nextVol;
                    videoRef.current.muted = nextVol === 0;
                  }
                  wakeControls();
                }}
                className='hidden h-1 w-20 cursor-pointer accent-yellow-400 sm:block'
              />
            </div>

            <span className='ml-0.5 truncate whitespace-nowrap text-[11px] font-medium tabular-nums text-white/90 sm:ml-1 sm:text-sm'>
              {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
            </span>
          </div>

          <div className='flex shrink-0 items-center gap-0.5 sm:gap-1.5'>
            {/* Settings Menu (Playback Speed) */}
            <div ref={settingsRef} className='relative'>
              {settingsOpen && (
                <div
                  role='menu'
                  aria-label='Playback settings'
                  className='absolute right-0 bottom-10 max-h-28 w-40 overflow-y-auto rounded-xl border border-white/15 bg-slate-900/95 p-1 text-white shadow-2xl backdrop-blur-md sm:bottom-11 sm:max-h-none sm:w-48 sm:overflow-visible sm:p-1.5'
                >
                  <div className='border-b border-white/10 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:px-2.5 sm:py-1.5 sm:text-[11px]'>
                    Playback speed
                  </div>
                  <div className='mt-1 space-y-0.5'>
                    {speedOptions.map((option) => {
                      const active = speed === option;
                      return (
                        <button
                          key={option}
                          type='button'
                          role='menuitemradio'
                          aria-checked={active}
                          onClick={() => applySpeed(option)}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] font-medium transition-colors sm:px-2.5 sm:py-1.5 sm:text-xs',
                            active
                              ? 'bg-white/15 text-yellow-400 font-semibold'
                              : 'text-slate-200 hover:bg-white/10',
                          )}
                        >
                          <span>
                            {option === 1 ? 'Normal (1x)' : `${option}x`}
                          </span>
                          {active && <Check className='h-3.5 w-3.5' />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type='button'
                aria-label='Playback settings'
                aria-expanded={settingsOpen}
                title='Playback speed'
                onClick={() => {
                  setSettingsOpen((prev) => !prev);
                  wakeControls();
                }}
                className='flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors hover:bg-white/15 sm:h-9 sm:gap-1.5 sm:px-2.5'
              >
                <Settings
                  className={cn(
                    'h-4 w-4 transition-transform duration-200',
                    settingsOpen && 'rotate-45 text-yellow-400',
                  )}
                />
                {speed !== 1 && (
                  <span className='text-yellow-400'>{speed}x</span>
                )}
              </button>
            </div>

            <button
              type='button'
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              title='Fullscreen (F)'
              onClick={toggleFullscreen}
              className='flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/15 sm:h-9 sm:w-9'
            >
              {isFullscreen ? (
                <Minimize className='h-4 w-4 sm:h-5 sm:w-5' />
              ) : (
                <Maximize className='h-4 w-4 sm:h-5 sm:w-5' />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function RecordingDetails({
  classId,
  facilitator,
}: {
  classId: string;
  facilitator: boolean;
}) {
  const status = useClassRecordingStatus(classId, facilitator);
  const queryClient = useQueryClient();
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const refetch = useMutation({
    mutationFn: () => refetchClassRecordings(classId),
    onSuccess: () => {
      void status.refetch();
      void queryClient.invalidateQueries({
        queryKey: ['recording-classes', facilitator],
      });
    },
  });

  if (status.isPending) {
    return (
      <div className='space-y-4' role='status' aria-label='Loading recording'>
        <Skeleton className='aspect-video w-full rounded-xl sm:rounded-2xl lg:aspect-auto lg:h-[85vh]' />
        <Skeleton className='h-32 w-full rounded-2xl' />
      </div>
    );
  }

  if (status.isError) {
    return (
      <div
        role='alert'
        className={cn(
          card,
          'flex flex-wrap items-center justify-between gap-3 border-rose-200 bg-rose-50 text-rose-700',
        )}
      >
        <div className='flex items-center gap-2.5 text-sm'>
          <AlertCircle className='h-4 w-4 shrink-0' />
          <span>{classError(status.error)}</span>
        </div>
        <Button
          variant='outline'
          size='sm'
          className={secondary}
          onClick={() => void status.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  }

  const data = status.data;
  const schedule = formatScheduleRange(data.scheduledStartAt, data.plannedEndAt);
  const activeClip =
    data.clips.find((clip) => clip.id === selectedClipId) ?? data.clips[0];
  const activeIndex = activeClip
    ? data.clips.findIndex((clip) => clip.id === activeClip.id)
    : 0;
  const isAvailable = data.clips.length > 0 || data.status === 'available';
  const showRefresh = !facilitator && (!isAvailable || data.syncInProgress || data.status === 'processing');
  const showRefetch = facilitator && data.canRefetch &&
    (!isAvailable || data.syncInProgress || data.status === 'processing' || Boolean(data.diagnostic));

  const recordingActions = (
    <>
      {data.diagnostic && (
        <p role='status' className='text-sm text-rose-700'>{data.diagnostic.message}</p>
      )}
      {facilitator && data.lastCheckedAt && (
        <p className='text-xs text-slate-500'>
          Last checked {formatClassDateTime(data.lastCheckedAt)}
        </p>
      )}
      {showRefresh && (
        <Button
          type='button'
          variant='outline'
          className={secondary}
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          <RefreshCw className={cn('h-4 w-4', status.isFetching && 'animate-spin')} />
          Refresh status
        </Button>
      )}
      {showRefetch && (
        <Button
          type='button'
          className={primary}
          disabled={refetch.isPending || status.isFetching}
          onClick={() => refetch.mutate()}
        >
          {refetch.isPending ? 'Requesting…' : 'Refetch from Google'}
        </Button>
      )}
      {refetch.isSuccess && (
        <p role='status' className='flex items-center gap-2 text-sm text-emerald-800'>
          <CheckCircle2 className='h-4 w-4 shrink-0' />
          Recording check requested.
        </p>
      )}
      {refetch.isError && (
        <p role='alert' className='text-sm text-rose-700'>{classError(refetch.error)}</p>
      )}
    </>
  );

  if (activeClip) {
    return (
      <div className='space-y-4'>
        {/* Top: Direct Video Player */}
        <RecordingPlayer
          key={activeClip.id}
          classId={classId}
          clipId={activeClip.id}
          title={data.classTitle}
          facilitator={facilitator}
        />

        {/* Optional Multi-Part Switcher */}
        {data.clips.length > 1 && (
          <div className='flex flex-wrap items-center gap-2'>
            <span className='text-xs font-semibold uppercase tracking-wider text-slate-500 mr-1'>
              Parts:
            </span>
            {data.clips.map((clip, index) => {
              const isActive = clip.id === activeClip.id;
              return (
                <Button
                  key={clip.id}
                  type='button'
                  size='sm'
                  variant={isActive ? 'default' : 'outline'}
                  className={cn(
                    'rounded-xl h-8 px-3 text-xs font-semibold',
                    isActive
                      ? 'bg-[#333d7c] text-white hover:bg-[#1e2653]'
                      : secondary,
                  )}
                  onClick={() => setSelectedClipId(clip.id)}
                >
                  Part {index + 1}
                  {clip.started_at
                    ? ` · ${new Date(clip.started_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })}`
                    : ''}
                </Button>
              );
            })}
          </div>
        )}

        {/* Bottom: YouTube-Style Lecture Details */}
        <section className={cn(card, 'space-y-4')}>
          <div className='flex flex-wrap items-start justify-between gap-3'>
            <h1 className='text-xl font-bold tracking-tight break-words text-[#1e2653] sm:text-2xl'>
              {data.classTitle}
            </h1>
            <RecordingStatusBadge status={data.status} />
          </div>

          <div className='flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600 sm:text-sm'>
            <span className='inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#333d7c]/10 px-3 py-1 text-xs font-semibold text-[#333d7c]'>
              <BookOpen className='h-3.5 w-3.5 shrink-0' />
              <span className='break-words'>{data.subjectTitle}</span>
            </span>
            <span className='inline-flex items-center gap-1.5'>
              <Calendar className='h-4 w-4 text-slate-400 shrink-0' />
              <span>{schedule.dateLabel}</span>
            </span>
            <span className='inline-flex items-center gap-1.5'>
              <Clock className='h-4 w-4 text-slate-400 shrink-0' />
              <span>{schedule.timeLabel}</span>
            </span>
          </div>

          <div className='flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5 text-xs text-slate-500 sm:text-sm'>
            <span>
              {data.autoRecordingEnabled
                ? 'class recording'
                : 'Google Meet recording'}
            </span>
            {data.clips.length > 1 && (
              <span>
                Part {activeIndex + 1} of {data.clips.length}
              </span>
            )}
          </div>
          {recordingActions}
        </section>
      </div>
    );
  }

  return (
    <div className='space-y-5'>
      <header className='space-y-2 rounded-2xl bg-[#1e293b] p-5 text-white shadow-md sm:rounded-[1.5rem] sm:p-8'>
        <h1 className='text-2xl font-bold tracking-tight break-words sm:text-3xl'>
          {data.classTitle}
        </h1>
        <p className='flex items-center gap-2 text-sm text-slate-300'>
          <BookOpen className='h-4 w-4 text-yellow-400 shrink-0' />
          {data.subjectTitle}
        </p>
        <p className='text-sm text-slate-300'>
          {schedule.dateLabel} · {schedule.timeLabel}
        </p>
      </header>

      <section className={cn(card, 'space-y-4')}>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div>
            <h2 className='font-bold text-[#1e2653]'>Recording Status</h2>
            <p className='text-sm text-slate-500'>
              {data.autoRecordingEnabled
                ? 'Automatic recording enabled'
                : 'Automatic recording not enabled'}
            </p>
          </div>
          <RecordingStatusBadge status={data.status} />
        </div>

        {data.status === 'scheduled' && (
          <p className='text-sm text-slate-600'>
            CodeGuru will check for the recording after the class ends.
          </p>
        )}
        {data.status === 'processing' && (
          <p className='text-sm text-slate-600'>
            {facilitator
              ? 'CodeGuru checks Google automatically for up to 3 hours after class ends.'
              : 'The recording is being prepared. It will appear here when it’s ready.'}
          </p>
        )}
        {['not_enabled', 'not_found', 'failed'].includes(data.status) &&
          data.canRefetch && (
            <p className='text-sm text-slate-600'>
              If the class was recorded in Google Meet, refetch to check every
              recording clip for this class again.
            </p>
          )}
        {recordingActions}
      </section>
    </div>
  );
}

export default function ClassRecordings({
  facilitator = false,
}: {
  facilitator?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const selected = params.get('class');

  const classes = useQuery({
    queryKey: ['recording-classes', facilitator, page],
    queryFn: () =>
      facilitator
        ? listClasses('all', page, true)
        : listStudentClasses(page, true),
    enabled: !selected,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.data.some((item) => item.recordingStatus === 'processing')
        ? RECORDING_STATUS_REFRESH_INTERVAL_MS
        : false,
  });

  if (selected) {
    return (
      <section
        className={cn(
          'w-full min-w-0 space-y-4 sm:space-y-5',
          !facilitator && 'mx-auto max-w-7xl px-2.5 py-3.5 sm:p-6 md:p-8',
        )}
      >
        <div>
          <Button
            variant='outline'
            size='sm'
            className={secondary}
            onClick={() => setParams({})}
          >
            <ArrowLeft className='h-4 w-4' />
            Back to recordings
          </Button>
        </div>
        <RecordingDetails
          key={selected}
          classId={selected}
          facilitator={facilitator}
        />
      </section>
    );
  }

  const classList = classes.data?.data ?? [];

  return (
    <section
      className={cn(
        'w-full min-w-0 space-y-6',
        !facilitator && 'mx-auto max-w-7xl p-3.5 sm:p-6 md:p-8',
      )}
    >
      <header>
        <h1 className='text-2xl font-bold tracking-tight text-[#1e293b] sm:text-3xl'>
          Recordings
        </h1>
        <p className='mt-1 text-sm text-slate-500 sm:text-base'>
          Watch recorded lectures and check class recording status.
        </p>
      </header>

      {classes.isPending && (
        <div role='status' aria-label='Loading recordings' className='space-y-4'>
          {[...Array(3)].map((_, idx) => (
            <div
              key={idx}
              className={cn(
                card,
                'flex flex-col justify-between gap-4 md:flex-row md:items-center',
              )}
            >
              <div className='flex flex-1 items-start gap-4'>
                <Skeleton className='h-12 w-12 shrink-0 rounded-2xl' />
                <div className='flex-1 space-y-2.5'>
                  <Skeleton className='h-5 w-28 rounded-full' />
                  <Skeleton className='h-6 w-2/3 max-w-sm' />
                  <Skeleton className='h-4 w-1/2 max-w-xs' />
                </div>
              </div>
              <div className='flex items-center gap-3'>
                <Skeleton className='h-7 w-24 rounded-full' />
                <Skeleton className='h-10 w-36 rounded-xl' />
              </div>
            </div>
          ))}
        </div>
      )}

      {classes.isError && (
        <div
          role='alert'
          className={cn(
            card,
            'flex flex-wrap items-center justify-between gap-3 border-rose-200 bg-rose-50 text-rose-700',
          )}
        >
          <div className='flex items-center gap-2 text-sm'>
            <AlertCircle className='h-4 w-4 shrink-0' />
            <span>{classError(classes.error)}</span>
          </div>
          <Button
            variant='outline'
            size='sm'
            className={secondary}
            onClick={() => void classes.refetch()}
          >
            Retry
          </Button>
        </div>
      )}

      {!classes.isPending && !classes.isError && classList.length === 0 && (
        <div
          className={cn(
            card,
            'flex flex-col items-center gap-3 p-10 text-center sm:p-14',
          )}
        >
          <div className='flex h-14 w-14 items-center justify-center rounded-2xl bg-[#333d7c]/10 text-[#333d7c]'>
            <Video className='h-7 w-7' />
          </div>
          <h2 className='text-lg font-bold text-[#1e2653]'>
            No recordings to show yet
          </h2>
          <p className='max-w-md text-sm text-slate-500'>
            Ended classes appear here while their recordings are processing or ready to watch.
          </p>
        </div>
      )}

      {classList.length > 0 && (
        <div className='space-y-4'>
          {classList.map((item) => {
            const schedule = formatScheduleRange(
              item.scheduledStartAt,
              item.plannedEndAt,
            );
            const iconMeta = getListStatusIcon(item.recordingStatus);
            const Icon = iconMeta.icon;
            const isAvailable = item.recordingStatus === 'available';

            return (
              <article
                key={item.id}
                className={cn(
                  card,
                  'transition-all hover:border-indigo-200/80 hover:shadow-md',
                )}
              >
                <div className='flex flex-col justify-between gap-4 md:flex-row md:items-center md:gap-6'>
                  <div className='flex min-w-0 flex-1 items-start gap-4'>
                    <div
                      className={cn(
                        'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl',
                        iconMeta.wrap,
                      )}
                    >
                      <Icon
                        className={cn('h-5 w-5', isAvailable && 'fill-current')}
                      />
                    </div>

                    <div className='min-w-0 flex-1 space-y-1.5'>
                      <span className='inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700'>
                        <BookOpen className='h-3 w-3 text-[#333d7c]' />
                        {item.subjectTitle}
                      </span>

                      <h2 className='text-base font-bold break-words leading-snug text-[#1e2653] sm:text-lg'>
                        <button
                          type='button'
                          className='text-left hover:text-[#333d7c] hover:underline'
                          onClick={() => setParams({ class: item.id })}
                        >
                          {item.title}
                        </button>
                      </h2>

                      <div className='flex flex-wrap gap-x-4 gap-y-1.5 pt-0.5 text-xs text-slate-500 sm:text-sm'>
                        <span className='inline-flex items-center gap-1.5'>
                          <Calendar className='h-3.5 w-3.5 text-slate-400 shrink-0' />
                          <span>{schedule.dateLabel}</span>
                        </span>
                        <span className='inline-flex items-center gap-1.5'>
                          <Clock className='h-3.5 w-3.5 text-slate-400 shrink-0' />
                          <span>{schedule.timeLabel}</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className='flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 sm:flex-nowrap md:justify-end md:border-t-0 md:pt-0 shrink-0'>
                    <RecordingStatusBadge status={item.recordingStatus} />
                    <Button
                      type='button'
                      className={cn(primary, 'h-10 px-4 sm:w-[168px]')}
                      onClick={() => setParams({ class: item.id })}
                    >
                      {isAvailable && (
                        <Play className='h-3.5 w-3.5 fill-current' />
                      )}
                      <span>{isAvailable ? 'View recording' : 'Recording details'}</span>
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ClassPagination
        page={page}
        total={classes.data?.pagination.totalPages ?? 1}
        onChange={setPage}
      />
    </section>
  );
}
