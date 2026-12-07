import React from 'react';
import { Activity } from 'lucide-react';
import type { RecentStudent } from '@/services/attendance';
import { formatToDDMMYYYY } from '@/utils/dateFormat';

interface RecentStudentsCardProps {
  students: RecentStudent[];
  isLoading?: boolean;
}

export default function RecentStudentsCard({ students, isLoading }: RecentStudentsCardProps) {
  return (
    <div className='bg-white rounded-3xl p-6 shadow-xs border border-slate-100/80 h-full'>
      <div className='flex items-center gap-2 mb-5'>
        <Activity className='w-5 h-5 text-blue-600' />
        <h2 className='text-lg font-bold text-slate-900'>Recently added students</h2>
      </div>
      <div className='space-y-3'>
        {isLoading ? Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className='h-14 rounded-xl bg-slate-100 animate-pulse' />
        )) : students.length === 0 ? (
          <p className='py-10 text-center text-sm text-slate-400'>No recently added students.</p>
        ) : students.map((student) => (
          <div key={student.id} className='flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3'>
            <div className='flex min-w-0 items-center gap-3'>
              <div className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-bold text-slate-600'>
                {student.fullName.charAt(0).toUpperCase()}
              </div>
              <div className='min-w-0'>
                <p className='truncate text-sm font-bold text-slate-900'>{student.fullName}</p>
                <p className='truncate text-xs text-slate-500'>{student.email}</p>
              </div>
            </div>
            <div className='shrink-0 text-right'>
              <p className='text-xs text-slate-400'>{formatToDDMMYYYY(student.createdAt)}</p>
              <p className='text-[10px] font-bold uppercase tracking-wider text-slate-400'>Joined</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
