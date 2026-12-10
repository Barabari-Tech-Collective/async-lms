import { CalendarCheck } from 'lucide-react';
import { Link } from 'react-router';

/** Student attendance dashboard placeholder note while full analytics are built. */
export default function StudentAttendanceDashboard() {
  return (
    <section className='p-4 sm:p-6 md:p-8 max-w-7xl mx-auto space-y-6 sm:space-y-8'>
      <div>
        <h1 className='text-2xl sm:text-3xl font-bold text-[#1e293b] tracking-tight'>
          Attendance Dashboard
        </h1>
        <p className='text-slate-500 mt-1 text-sm sm:text-base'>
          View your overall class attendance summary and participation trends
        </p>
      </div>

      <div className='flex flex-col items-center justify-center min-h-[55vh] gap-4 text-center px-4'>
        <div className='w-16 h-16 rounded-2xl bg-[#1e2653] flex items-center justify-center shadow-sm'>
          <CalendarCheck size={32} className='text-yellow-400' />
        </div>
        <div className='space-y-2 max-w-md'>
          <h2 className='text-xl sm:text-2xl font-bold text-[#1e2653]'>
            Coming Soon
          </h2>
          <p className='text-sm sm:text-base text-slate-500 leading-relaxed'>
            Your personal attendance dashboard with attendance percentages and
            activity trends is coming soon. In the meantime, you can join live
            sessions and check individual class records in{' '}
            <Link
              to='/dashboard/student/attendance/classes'
              className='font-semibold text-[#333d7c] underline underline-offset-4 hover:text-[#1e2653]'
            >
              Classes
            </Link>
            .
          </p>
        </div>
      </div>
    </section>
  );
}
