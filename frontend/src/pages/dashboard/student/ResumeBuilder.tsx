import React, { useState, useRef, useCallback, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import apiClient from '@/services/api';
import { useAppSelector } from '@/app/hooks';
import { selectUser } from '@/features/auth/authSelectors';

import type { ResumeDocument as ResumeDocType, ResumeRecord, ResumeListItem, Section } from './resume/types';
import { getCategoryConfig } from './resume/types';
import { DEFAULT_SECTIONS, createEmptyResume } from './resume/resumeUtils';
import ResumeRecycleBinModal from './resume/ResumeRecycleBinModal';
import type { RecycledResumeItem } from './resume/ResumeRecycleBinModal';
import { ResumeDashboardView } from './resume/ResumeDashboardView';
import { ResumeStepperEditor } from './resume/ResumeStepperEditor';
import { ResumePreviewView } from './resume/ResumePreviewView';
import { downloadServerResumePdf, extractPdfErrorMessage } from './resume/exportResumePdf';

export default function ResumeBuilder() {
  const user = useAppSelector(selectUser);

  const [resumesList, setResumesList] = useState<ResumeListItem[]>([]);
  const [resumeRecord, setResumeRecord] = useState<ResumeRecord | null>(null);
  const [resumeDoc, setResumeDoc] = useState<ResumeDocType>(() => createEmptyResume(user));
  const [initialLoading, setInitialLoading] = useState(true);
  const [sections, setSections] = useState<Section[]>(DEFAULT_SECTIONS);
  const [, setSaveStatus] = useState<'saved' | 'saving' | 'conflict' | 'error'>('saved');

  // Multi-Resume Management & View State
  const [viewMode, setViewMode] = useState<'dashboard' | 'editor' | 'preview'>('dashboard');
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [activeFilter, setActiveFilter] = useState<'drafted' | 'completed'>('drafted');
  const [showRecycleBinModal, setShowRecycleBinModal] = useState(false);
  const [recycleBinCount, setRecycleBinCount] = useState<number>(0);
  const [exporting, setExporting] = useState(false);
  const [polishingWithAI, setPolishingWithAI] = useState(false);

  const autosaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeRecordRef = useRef<ResumeRecord | null>(null);
  const resumeDocRef = useRef<ResumeDocType>(resumeDoc);
  const dirtyDocRef = useRef<boolean>(false);
  const inFlightSaveRef = useRef<Promise<ResumeRecord | null> | null>(null);
  const resumesListLengthRef = useRef<number>(0);

  // Keep refs in sync with latest state
  resumeDocRef.current = resumeDoc;
  resumesListLengthRef.current = resumesList.length;

  const fetchRecycleBinCount = useCallback(async () => {
    try {
      const res = await apiClient.get('/assistant/resumes/bin');
      if (res.data?.success && Array.isArray(res.data.data)) {
        setRecycleBinCount(res.data.data.length);
      }
    } catch {
      // silent
    }
  }, []);

  // 1. Initial Load: Fetch all resumes for the authenticated student
  useEffect(() => {
    let isMounted = true;
    if (!user?.id) return;

    // Purge legacy un-scoped draft
    try {
      localStorage.removeItem('codeguru_resume_draft');
    } catch {}

    async function loadSavedResume() {
      try {
        const res = await apiClient.get('/assistant/resumes');
        if (res.data?.success && isMounted) {
          const list = (res.data.data || []) as ResumeListItem[];
          setResumesList(list);

          if (list.length === 0) {
            setResumeRecord(null);
            resumeRecordRef.current = null;
            const freshDoc = createEmptyResume(user);
            setResumeDoc(freshDoc);
            resumeDocRef.current = freshDoc;
            setInitialLoading(false);
            return;
          }

          // Pick primary resume or most recent
          const target = list.find((r) => r.is_primary) || list[0];
          const fullRes = await apiClient.get(`/assistant/resume/${target.id}`);
          if (fullRes.data?.success && isMounted) {
            const record = fullRes.data.data as ResumeRecord;
            let finalDoc = record.document;

            // Sanitize cross-student email differences
            if (
              user?.email &&
              finalDoc?.personalInfo?.email &&
              finalDoc.personalInfo.email.toLowerCase() !== user.email.toLowerCase()
            ) {
              finalDoc = {
                ...finalDoc,
                personalInfo: {
                  ...finalDoc.personalInfo,
                  fullName: user.full_name || finalDoc.personalInfo.fullName,
                  email: user.email,
                  avatarUrl: '',
                },
              };
            }

            setResumeRecord(record);
            resumeRecordRef.current = record;
            setResumeDoc(finalDoc);
            resumeDocRef.current = finalDoc;

            if (finalDoc.sectionOrder && Array.isArray(finalDoc.sectionOrder)) {
              const order = [...finalDoc.sectionOrder];
              if (!order.includes('events')) {
                const expIdx = order.indexOf('experience');
                if (expIdx !== -1) order.splice(expIdx + 1, 0, 'events');
                else order.push('events');
              }
              setSections((prev) => {
                return [...prev].sort((a, b) => {
                  const idxA = order.indexOf(a.id);
                  const idxB = order.indexOf(b.id);
                  if (idxA === -1 && idxB === -1) return 0;
                  if (idxA === -1) return 1;
                  if (idxB === -1) return -1;
                  return idxA - idxB;
                });
              });
            }
            setSaveStatus('saved');
            dirtyDocRef.current = false;
          }
        }
      } catch (err) {
        console.error('Failed to load student resumes:', err);
        setResumeRecord(null);
        resumeRecordRef.current = null;
        toast.error('Failed to connect to cloud storage.');
      } finally {
        if (isMounted) setInitialLoading(false);
      }
    }
    loadSavedResume();
    fetchRecycleBinCount();
    return () => {
      isMounted = false;
      if (autosaveTimeoutRef.current) {
        clearTimeout(autosaveTimeoutRef.current);
        autosaveTimeoutRef.current = null;
      }
    };
  }, [user?.id, user?.email, user?.full_name, fetchRecycleBinCount]);

  const clearPendingAutosave = useCallback(() => {
    if (autosaveTimeoutRef.current) {
      clearTimeout(autosaveTimeoutRef.current);
      autosaveTimeoutRef.current = null;
    }
  }, []);

  // 2. Shared persistence & debounced autosave with version sync
  const persistResumeDocument = useCallback(async (docToSave: ResumeDocType): Promise<ResumeRecord | null> => {
    const run = async (): Promise<ResumeRecord | null> => {
      setSaveStatus('saving');
      const currentRecord = resumeRecordRef.current;

      if (!currentRecord?.id) {
        const listLen = resumesListLengthRef.current;
        const titleToUse = listLen === 0 ? 'Primary Resume' : `Resume ${listLen + 1}`;
        const res = await apiClient.post('/assistant/resume/new', {
          title: titleToUse,
          document: docToSave,
          is_primary: listLen === 0,
        });
        if (res.data?.success && res.data.data) {
          const rec = res.data.data as ResumeRecord;
          const newListItem: ResumeListItem = {
            id: rec.id,
            title: rec.title,
            category: rec.document?.category || docToSave.category,
            target_role: rec.document?.targetRole || docToSave.targetRole,
            version: rec.version,
            is_primary: rec.is_primary || false,
            template_id: rec.document?.templateId || docToSave.templateId,
            document: rec.document || docToSave,
            created_at: rec.created_at || new Date().toISOString(),
            updated_at: rec.updated_at,
          };
          setResumesList((prev) => [newListItem, ...prev]);
          setResumeRecord(rec);
          resumeRecordRef.current = rec;
          dirtyDocRef.current = resumeDocRef.current !== docToSave;
          setSaveStatus(dirtyDocRef.current ? 'saving' : 'saved');
          return rec;
        }
        return null;
      }

      const payload = {
        title: currentRecord.title,
        document: docToSave,
        expectedVersion: currentRecord.version ?? null,
      };

      const res = await apiClient.put(`/assistant/resume/${currentRecord.id}`, payload);
      if (res.data?.success) {
        const savedRecord = res.data.data as ResumeRecord;
        setResumeRecord(savedRecord);
        resumeRecordRef.current = savedRecord;
        setResumesList((prev) =>
          prev.map((item) =>
            item.id === savedRecord.id
              ? { ...item, version: savedRecord.version, updated_at: savedRecord.updated_at, document: savedRecord.document || docToSave }
              : item
          )
        );
        dirtyDocRef.current = resumeDocRef.current !== docToSave;
        setSaveStatus(dirtyDocRef.current ? 'saving' : 'saved');
        return savedRecord;
      }
      return currentRecord;
    };

    const pending = run().finally(() => {
      if (inFlightSaveRef.current === pending) {
        inFlightSaveRef.current = null;
      }
    });
    inFlightSaveRef.current = pending;
    return pending;
  }, []);

  const triggerAutosave = useCallback(
    (newDoc: ResumeDocType) => {
      if (!resumeRecordRef.current?.id && !inFlightSaveRef.current) return;

      setSaveStatus('saving');
      resumeDocRef.current = newDoc;

      clearPendingAutosave();

      autosaveTimeoutRef.current = setTimeout(async () => {
        autosaveTimeoutRef.current = null;
        try {
          if (inFlightSaveRef.current) {
            await inFlightSaveRef.current.catch(() => {});
          }
          await persistResumeDocument(resumeDocRef.current);
        } catch (err: unknown) {
          if ((err as { response?: { status?: number } })?.response?.status === 409) {
            setSaveStatus('conflict');
            toast.error('Draft conflict: Updated in another window.');
          } else {
            setSaveStatus('error');
          }
        }
      }, 700);
    },
    [persistResumeDocument, clearPendingAutosave]
  );

  const flushSaveBeforeExport = useCallback(async (): Promise<string> => {
    clearPendingAutosave();

    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }

    if (!resumeRecordRef.current?.id || dirtyDocRef.current) {
      const saved = await persistResumeDocument(resumeDocRef.current);
      if (!saved?.id) {
        throw new Error('Could not save your resume before exporting PDF.');
      }
      return saved.id;
    }

    return resumeRecordRef.current.id;
  }, [persistResumeDocument, clearPendingAutosave]);

  const handleUpdateDocument = useCallback(
    (updated: ResumeDocType) => {
      dirtyDocRef.current = true;
      setResumeDoc(updated);
      resumeDocRef.current = updated;
      triggerAutosave(updated);
    },
    [triggerAutosave]
  );

  // 3. Switch active resume
  const handleSelectResume = async (targetId: string) => {
    if (targetId === resumeRecord?.id) return;
    clearPendingAutosave();
    try {
      const res = await apiClient.get(`/assistant/resume/${targetId}`);
      if (res.data?.success && res.data.data) {
        const rec = res.data.data as ResumeRecord;
        setResumeRecord(rec);
        resumeRecordRef.current = rec;
        setResumeDoc(rec.document);
        resumeDocRef.current = rec.document;

        if (rec.document.sectionOrder && Array.isArray(rec.document.sectionOrder)) {
          const order = [...rec.document.sectionOrder];
          if (!order.includes('events')) {
            const expIdx = order.indexOf('experience');
            if (expIdx !== -1) order.splice(expIdx + 1, 0, 'events');
            else order.push('events');
          }
          setSections((prev) => {
            return [...prev].sort((a, b) => {
              const idxA = order.indexOf(a.id);
              const idxB = order.indexOf(b.id);
              if (idxA === -1 && idxB === -1) return 0;
              if (idxA === -1) return 1;
              if (idxB === -1) return -1;
              return idxA - idxB;
            });
          });
        }
        setSaveStatus('saved');
        dirtyDocRef.current = false;
      }
    } catch {
      toast.error('Failed to load resume.');
    }
  };

  // 4. Duplicate resume
  const handleDuplicateResume = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    clearPendingAutosave();
    try {
      const res = await apiClient.post(`/assistant/resume/${id}/duplicate`);
      if (res.data?.success && res.data.data) {
        const cloned = res.data.data as ResumeRecord;
        const newListItem: ResumeListItem = {
          id: cloned.id,
          title: cloned.title,
          version: cloned.version,
          is_primary: cloned.is_primary || false,
          template_id: cloned.document?.templateId,
          created_at: cloned.created_at || new Date().toISOString(),
          updated_at: cloned.updated_at,
        };
        setResumesList((prev) => [newListItem, ...prev]);
        setResumeRecord(cloned);
        resumeRecordRef.current = cloned;
        setResumeDoc(cloned.document);
        resumeDocRef.current = cloned.document;
        dirtyDocRef.current = false;
        setSaveStatus('saved');
        toast.success(`Duplicated "${cloned.title}"!`);
      }
    } catch {
      toast.error('Failed to duplicate resume.');
    }
  };

  // 5. Set primary resume
  const handleSetPrimary = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      const res = await apiClient.patch(`/assistant/resume/${id}/primary`);
      if (res.data?.success) {
        setResumesList((prev) =>
          prev.map((item) => ({ ...item, is_primary: item.id === id }))
        );
        if (resumeRecord?.id === id) {
          setResumeRecord((prev) => (prev ? { ...prev, is_primary: true } : null));
        }
        toast.success('Set as primary placement resume!');
      }
    } catch {
      toast.error('Failed to set primary resume.');
    }
  };

  // 5b. Rename resume
  const handleRenameResume = async (id: string, newTitle: string): Promise<boolean> => {
    const trimmed = newTitle.trim();
    if (!trimmed) {
      toast.error('Resume name cannot be empty.');
      return false;
    }
    try {
      const res = await apiClient.patch(`/assistant/resume/${id}/rename`, { title: trimmed });
      if (res.data?.success) {
        setResumesList((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  title: trimmed,
                  updated_at: res.data.data?.updated_at || new Date().toISOString(),
                }
              : item
          )
        );
        if (resumeRecord?.id === id) {
          setResumeRecord((prev) => (prev ? { ...prev, title: trimmed } : null));
        }
        toast.success(`Renamed to "${trimmed}"!`);
        return true;
      }
      return false;
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to rename resume.');
      return false;
    }
  };

  // 6. Delete resume (Soft delete to Recycle Bin)
  const handleDeleteResume = async (idToDelete?: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const targetId = idToDelete || resumeRecord?.id;
    if (!targetId) return;

    const targetItem = resumesList.find((r) => r.id === targetId);
    const targetTitle = targetItem?.title || resumeRecord?.title || 'this resume';

    if (!window.confirm(`Move "${targetTitle}" to Recycle Bin? You can restore it anytime.`)) {
      return;
    }

    try {
      await apiClient.delete(`/assistant/resume/${targetId}`);
      const updatedList = resumesList.filter((r) => r.id !== targetId);
      setResumesList(updatedList);

      if (updatedList.length === 0) {
        clearPendingAutosave();
        setResumeRecord(null);
        resumeRecordRef.current = null;
        setResumeDoc(createEmptyResume(user));
        dirtyDocRef.current = false;
      } else if (targetId === resumeRecord?.id) {
        const next = updatedList.find((r) => r.is_primary) || updatedList[0];
        await handleSelectResume(next.id);
      }

      fetchRecycleBinCount();
      toast.success(`Moved "${targetTitle}" to Recycle Bin.`);
    } catch {
      toast.error('Failed to move resume to Recycle Bin.');
    }
  };

  const handleRestoredFromModal = async (restored: RecycledResumeItem) => {
    try {
      const listRes = await apiClient.get('/assistant/resumes');
      if (listRes.data?.success) {
        const freshList = listRes.data.data as ResumeListItem[];
        setResumesList(freshList);
        if (!resumeRecordRef.current || freshList.length === 1) {
          await handleSelectResume(restored.id);
        }
      }
      fetchRecycleBinCount();
    } catch (err) {
      console.error('Failed to sync after modal restore:', err);
    }
  };

  const handleBinListUpdated = () => {
    fetchRecycleBinCount();
  };

  // 7. Create from template
  const handleCreateFromTemplate = async (templateId: string = 'ivy-standard') => {
    const chosenCat = 'general';
    const catCfg = getCategoryConfig(chosenCat);
    const fresh = createEmptyResume(user, chosenCat, catCfg.defaultRole);
    if (templateId !== 'blank') {
      fresh.templateId = templateId;
    }
    (fresh as any).status = 'draft';

    clearPendingAutosave();
    setResumeRecord(null);
    resumeRecordRef.current = null;
    dirtyDocRef.current = true;
    setResumeDoc(fresh);
    resumeDocRef.current = fresh;
    setCurrentStep(1);
    setViewMode('editor');

    try {
      await persistResumeDocument(fresh);
    } catch (err) {
      console.error('Error creating new draft resume:', err);
    }
  };

  const handleSelectResumeFromDashboard = async (
    id: string,
    mode: 'preview' | 'editor' = 'preview'
  ) => {
    await handleSelectResume(id);
    setViewMode(mode);
    if (mode === 'editor') {
      setCurrentStep(1);
    }
  };

  const handleSaveCompleted = async () => {
    if (!resumeRecord?.id) return;
    const updatedDoc: ResumeDocType = {
      ...resumeDoc,
      status: 'completed' as const,
    };
    setResumeDoc(updatedDoc);
    resumeDocRef.current = updatedDoc;

    setResumesList((prev) =>
      prev.map((r) =>
        r.id === resumeRecord.id
          ? ({ ...r, status: 'completed', is_completed: true } as any)
          : r
      )
    );

    try {
      clearPendingAutosave();
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current.catch(() => {});
      }
      await persistResumeDocument(updatedDoc);
      toast.success('Resume marked as Completed!');
      setViewMode('dashboard');
    } catch {
      toast.error('Failed to update resume status.');
    }
  };

  const handlePolishCurrentResumeWithAI = async () => {
    if (polishingWithAI) return;
    setPolishingWithAI(true);
    try {
      const payload = {
        category: resumeDoc.category || 'general',
        targetRole: resumeDoc.targetRole || resumeDoc.personalInfo?.headline,
        personalInfo: resumeDoc.personalInfo,
        careerObjective: resumeDoc.summary,
        extraSkills: [
          ...(resumeDoc.skills?.languages || []),
          ...(resumeDoc.skills?.frameworks || []),
          ...(resumeDoc.skills?.databases || []),
          ...(resumeDoc.skills?.tools || []),
        ],
        workExperience: resumeDoc.experience || [],
        events: resumeDoc.events || [],
        manualProjects: resumeDoc.projects || [],
        education: resumeDoc.education || [],
      };

      const res = await apiClient.post('/assistant/resume/generate', payload);
      if (res.data?.success && res.data?.data) {
        const generated = res.data.data as ResumeDocType;
        const polishedDoc: ResumeDocType = {
          ...generated,
          templateId: resumeDoc.templateId || generated.templateId,
          sectionOrder: resumeDoc.sectionOrder || generated.sectionOrder,
          personalInfo: {
            ...generated.personalInfo,
            ...resumeDoc.personalInfo,
            headline: generated.personalInfo?.headline || resumeDoc.personalInfo?.headline,
            links: resumeDoc.personalInfo?.links?.length ? resumeDoc.personalInfo.links : generated.personalInfo?.links,
            avatarUrl: resumeDoc.personalInfo?.avatarUrl || generated.personalInfo?.avatarUrl,
          },
        };

        handleUpdateDocument(polishedDoc);
        toast.success('Your resume has been polished with AI!');
      } else {
        toast.error('AI polish returned an incomplete response.');
      }
    } catch (err: any) {
      console.error('Polish error:', err);
      toast.error('AI polish encountered an issue. Please try again.');
    } finally {
      setPolishingWithAI(false);
    }
  };

  const getCandidateFilename = useCallback(() => {
    const fullName = (resumeDoc.personalInfo?.fullName || user?.full_name || 'Student').trim();
    const title = (resumeRecord?.title || resumeDoc.targetRole || 'Resume').trim();
    const safeName = `${fullName}_${title}`.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_');
    return `${safeName}.pdf`;
  }, [resumeDoc.personalInfo?.fullName, resumeDoc.targetRole, resumeRecord?.title, user?.full_name]);

  const handleDownloadPDF = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    const toastId = toast.loading('Generating ATS-friendly PDF...');

    try {
      const resumeId = await flushSaveBeforeExport();
      const filename = await downloadServerResumePdf(apiClient, {
        endpoint: `/assistant/resume/${resumeId}/export/pdf`,
        fallbackFilename: getCandidateFilename(),
      });
      toast.success(`Downloaded ${filename}!`, { id: toastId });
    } catch (err: unknown) {
      console.error('PDF download error:', err);
      const errMsg = await extractPdfErrorMessage(err);
      toast.error(`Download failed: ${errMsg}`, { id: toastId });
    } finally {
      setExporting(false);
    }
  }, [exporting, flushSaveBeforeExport, getCandidateFilename]);

  if (initialLoading) {
    return (
      <div className='min-h-[70vh] flex flex-col items-center justify-center gap-3'>
        <Loader2 size={32} className='animate-spin text-[#1e2653]' />
        <p className='text-sm text-slate-500 font-medium'>Loading your verified resume workspace...</p>
      </div>
    );
  }

  return (
    <div className='w-full min-h-screen bg-[#F8FAFC] text-slate-900'>
      {viewMode === 'dashboard' && (
        <ResumeDashboardView
          resumesList={resumesList}
          activeResumeRecordId={resumeRecord?.id}
          onSelectResume={handleSelectResumeFromDashboard}
          onCreateNew={handleCreateFromTemplate}
          onDeleteResume={(id, e) => handleDeleteResume(id, e)}
          onDuplicateResume={(id, e) => handleDuplicateResume(id, e)}
          onSetPrimary={(id, e) => handleSetPrimary(id, e)}
          onRenameResume={handleRenameResume}
          openRecycleBin={() => setShowRecycleBinModal(true)}
          recycleBinCount={recycleBinCount}
          activeFilter={activeFilter}
          setActiveFilter={setActiveFilter}
          activeResumeDoc={resumeDoc}
        />
      )}

      {viewMode === 'editor' && (
        <ResumeStepperEditor
          resumeDoc={resumeDoc}
          onUpdate={handleUpdateDocument}
          currentStep={currentStep}
          setCurrentStep={setCurrentStep}
          onBackToDashboard={() => setViewMode('dashboard')}
          onGoToPreview={() => setViewMode('preview')}
          sections={sections}
          user={user}
        />
      )}

      {viewMode === 'preview' && (
        <ResumePreviewView
          resumeDoc={resumeDoc}
          onUpdate={handleUpdateDocument}
          onBackToEditor={() => setViewMode('editor')}
          onSaveCompleted={handleSaveCompleted}
          onDownloadPdf={handleDownloadPDF}
          onPolishWithAI={handlePolishCurrentResumeWithAI}
          polishingWithAI={polishingWithAI}
          downloadingPdf={exporting}
          sections={sections}
          resumeId={resumeRecord?.id}
        />
      )}

      {/* Resume Recycle Bin Modal */}
      <ResumeRecycleBinModal
        open={showRecycleBinModal}
        onClose={() => setShowRecycleBinModal(false)}
        onRestored={handleRestoredFromModal}
        onListUpdated={handleBinListUpdated}
      />
    </div>
  );
}
