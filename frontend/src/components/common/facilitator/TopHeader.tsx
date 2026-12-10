import { useEffect, useState, type ReactNode } from 'react';
import apiClient from '@/services/api';

type Props = {
  onFilterChange: (filters: {
    college: string;
    domain: string;
    batch: string;
  }) => void;
  initialFilters?: {
    college?: string;
    domain?: string;
    batch?: string;
  };
  lockedDomain?: string;
  extraFilterSlot?: ReactNode;
};

type College = { id: string; name: string };
type Domain = { id: string; name: string };
type Batch = { id: string; name: string };

const TopHeader = ({ onFilterChange, initialFilters, lockedDomain, extraFilterSlot }: Props) => {
  const [colleges, setColleges] = useState<College[]>([]);
  const [domains, setDomains] = useState<Domain[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);

  const [selectedCollege, setSelectedCollege] = useState(initialFilters?.college || '');
  const [selectedDomain, setSelectedDomain] = useState(lockedDomain || initialFilters?.domain || '');
  const [selectedBatch, setSelectedBatch] = useState(initialFilters?.batch || '');

  useEffect(() => {
    if (lockedDomain) {
      setSelectedDomain(lockedDomain);
    }
  }, [lockedDomain]);

  const effectiveDomain = lockedDomain || selectedDomain;
  const matchedDomainOption = domains.find(
    (d) => d.name.toLowerCase() === effectiveDomain.toLowerCase()
  );
  const domainSelectValue = matchedDomainOption ? matchedDomainOption.name : effectiveDomain;

  useEffect(() => {
    const fetchFilters = async () => {
      try {
        const [collegeRes, domainRes, batchRes] = await Promise.all([
          apiClient.get('/facilitator/colleges'),
          apiClient.get('/subjects/dropdown'),
          apiClient.get('/facilitator/batches'),
        ]);
        setColleges(collegeRes.data.data || []);
        setDomains(domainRes.data.data || []);
        setBatches(batchRes.data.data || []);
      } catch {
        // Non-critical filter data — silently skip
      }
    };
    fetchFilters();
  }, []);

  useEffect(() => {
    // onFilterChange({ college: selectedCollege, domain: selectedDomain, batch: selectedBatch });
    const newFilters = {
      college: selectedCollege,
      domain: selectedDomain,
      batch: selectedBatch,
    };

    onFilterChange(newFilters);
  }, [selectedCollege, selectedDomain, selectedBatch, onFilterChange]);

  return (
    <div className='flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 my-3 sm:my-4 w-full sm:w-auto'>
      <select
        value={selectedCollege}
        onChange={(e) => setSelectedCollege(e.target.value)}
        className='w-full sm:w-auto flex-1 border border-slate-200 bg-white px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-400 min-h-[38px]'
      >
        <option value=''>All Colleges</option>
        {colleges.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>

      <select
        value={domainSelectValue}
        onChange={(e) => {
          if (!lockedDomain) setSelectedDomain(e.target.value);
        }}
        disabled={Boolean(lockedDomain)}
        title={lockedDomain ? `Domain locked to ${domainSelectValue}` : 'Filter by domain'}
        className={`w-full sm:w-auto flex-1 border border-slate-200 px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-sm focus:outline-none min-h-[38px] ${
          lockedDomain
            ? 'bg-slate-100 text-slate-600 cursor-not-allowed'
            : 'bg-white text-slate-700 focus:ring-2 focus:ring-blue-100 focus:border-blue-400'
        }`}
      >
        <option value=''>All Domains</option>
        {lockedDomain && !matchedDomainOption && (
          <option value={lockedDomain}>{lockedDomain}</option>
        )}
        {domains.map((d) => (
          <option key={d.id} value={d.name}>
            {d.name}
          </option>
        ))}
      </select>

      {extraFilterSlot}

      <select
        value={selectedBatch}
        onChange={(e) => setSelectedBatch(e.target.value)}
        className='w-full sm:w-auto flex-1 border border-slate-200 bg-white px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-400 min-h-[38px]'
      >
        <option value=''>All Grad Years</option>
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </div>
  );
};

export default TopHeader;
