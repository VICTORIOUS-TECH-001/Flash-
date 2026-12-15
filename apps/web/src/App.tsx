import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity, AlertTriangle, ArrowDown, ArrowRight, ArrowUp, Bell, BookOpenText, Check,
  CheckCircle2, ChevronDown, ChevronLeft, CircleHelp, Clock3,
  Download, FileCheck2, FileClock, FileText, FolderOpen, Gauge, HardDriveUpload,
  History, LayoutDashboard, ListFilter, LoaderCircle, LogOut, Menu, MoreHorizontal,
  Pencil, Plus, RefreshCw, Search, Settings, ShieldCheck, Sparkles, Upload, Users,
  X, XCircle, Zap,
} from 'lucide-react';
import { api, type EngineHealth, type IntegrationStatus } from './lib/api';
import { demoDocuments, demoUser } from './lib/demo';
import type { DocumentStatus, EngineDocument, EngineRole, EngineUser } from './types';
import { SettingsView } from './views/SettingsView';

const demoMode = import.meta.env.VITE_DEMO_MODE === 'true';
const inviteToken = new URLSearchParams(window.location.search).get('token');
const categories = ['Textbook', 'Past Questions', 'Judgment', 'Legislation', 'Lecture Notes', 'Handout', 'Marking Scheme', 'Course Outline', 'Other'];
const navigation = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'upload', label: 'Upload documents', icon: HardDriveUpload },
  { id: 'queue', label: 'Processing queue', icon: FileClock },
  { id: 'review', label: 'Review centre', icon: FileCheck2, badge: '3' },
  { id: 'search', label: 'Engine library', icon: Search },
  { id: 'analytics', label: 'Analytics', icon: Activity },
];

function timeLabel(status: DocumentStatus) {
  if (status === 'needs_review') return 'Review pending';
  if (status === 'engine_approved') return 'Engine approved';
  if (status === 'handoff_pending') return 'Handoff pending';
  if (status === 'sent_to_counsel') return 'With Fire Counsel';
  if (status === 'counsel_approved') return 'Published by Fire Counsel';
  if (status === 'failed') return 'Processing failed';
  if (status === 'rejected') return 'Rejected';
  if (status === 'processing') return 'OCR & verify';
  return 'Queued';
}

function statusClass(status: DocumentStatus) {
  if (['needs_review', 'failed'].includes(status)) return 'status-review';
  if (['engine_approved', 'counsel_approved'].includes(status)) return 'status-approved';
  if (['handoff_pending', 'sent_to_counsel'].includes(status)) return 'status-handoff';
  if (status === 'rejected') return 'status-rejected';
  return 'status-processing';
}

function timeAgo(value: string) {
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return value;
  const minutes = Math.floor((Date.now() - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function App() {
  const [documents, setDocuments] = useState<EngineDocument[]>(demoMode ? demoDocuments : []);
  const [user, setUser] = useState<EngineUser | null>(demoMode ? demoUser : null);
  const [selectedId, setSelectedId] = useState<string | null>(demoMode ? demoDocuments[0].id : null);
  const [section, setSection] = useState('queue');
  const [reviewStage, setReviewStage] = useState<'queue' | 'station' | 'reader'>('queue');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [toast, setToast] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadCategory, setUploadCategory] = useState('Textbook');
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [uploadDraft, setUploadDraft] = useState<{ id: string; fileKey: string } | null>(null);
  const [mobileNav, setMobileNav] = useState(false);
  const [connected, setConnected] = useState(demoMode);
  const [authLoading, setAuthLoading] = useState(!demoMode);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [setupStatusError, setSetupStatusError] = useState('');
  const [healthReport, setHealthReport] = useState<EngineHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState('');
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [driveSyncing, setDriveSyncing] = useState(false);

  const selected = documents.find((doc) => doc.id === selectedId) || null;
  const pendingCount = documents.filter((doc) => doc.status === 'needs_review').length;
  const visibleDocuments = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const bySection = section === 'queue'
      ? documents.filter((doc) => ['uploaded', 'queued', 'processing', 'failed'].includes(doc.status))
      : section === 'review'
        ? documents.filter((doc) => ['needs_review', 'engine_approved', 'handoff_pending', 'sent_to_counsel'].includes(doc.status))
        : documents;
    return bySection.filter((doc) => !needle || `${doc.title} ${doc.category} ${doc.subject}`.toLowerCase().includes(needle));
  }, [documents, query, section]);

  useEffect(() => {
    if (demoMode) return;
    let alive = true;
    api.health().then((report) => { if (alive) { setHealthReport(report); setConnected(true); } }).catch((error) => { if (alive) { setConnected(false); setHealthError(error instanceof Error ? error.message : 'Health check failed.'); } });
    api.setupStatus().then((status) => {
      if (!alive) return;
      setSetupStatusError(status.blocker === 'admin_password_missing'
        ? 'Sign-in is locked: set the ADMIN_PASSWORD and ADMIN_SESSION_SECRET Worker secrets, then reload.'
        : '');
    }).catch((error) => {
      if (alive) setSetupStatusError(error instanceof Error ? error.message : 'Engine setup status could not be checked.');
    });
    api.session().then(async (session) => {
      if (!alive) return;
      setUser(session.user);
      try {
        const docs = await api.documents();
        if (!alive) return;
        setDocuments(docs);
        setSelectedId(docs[0]?.id || null);
      } catch { if (alive) setDocuments([]); }
    }).catch(() => { if (alive) setUser(null); }).finally(() => { if (alive) setAuthLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!demoMode && user && documents.some((doc) => ['uploaded', 'queued', 'processing', 'handoff_pending'].includes(doc.status))) {
      const timer = window.setInterval(() => {
        void api.documents().then((docs) => setDocuments((current) => docs.map((doc) => {
          const prior = current.find((item) => item.id === doc.id);
          // The list endpoint returns summaries; keep the loaded detail fields
          // (events, revisions, metadata) for the document currently open in review.
          if (prior && doc.id === selectedId && prior.events?.length) return { ...doc, events: prior.events, revisions: prior.revisions, metadata: prior.metadata };
          return doc;
        }))).catch(() => undefined);
      }, 5000);
      return () => window.clearInterval(timer);
    }
  }, [documents, user, selectedId]);

  useEffect(() => {
    if (demoMode || !user || user.role !== 'engine_admin') { setIntegrationStatus(null); return; }
    let active = true;
    void api.integrationStatus().then((status) => { if (active) setIntegrationStatus(status); }).catch(() => undefined);
    return () => { active = false; };
  }, [user]);

  async function handleDriveSync() {
    setDriveSyncing(true);
    try {
      const summary = await api.syncGoogleDrive();
      const docs = await api.documents();
      setDocuments(docs);
      setToast(`Google Drive sync finished: ${summary.filesSeen} file(s) seen, ${summary.imported} imported, ${summary.skipped} skipped${summary.errors ? `, ${summary.errors} error(s)` : ''}.`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Google Drive sync failed.');
    } finally { setDriveSyncing(false); }
  }

  useEffect(() => {
    if (demoMode || !user || !selectedId) return;
    let active = true;
    void api.document(selectedId).then((detail) => {
      if (active) setDocuments((items) => items.map((item) => item.id === detail.id ? detail : item));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [selectedId, user]);

  useEffect(() => {
    if (!selected) return;
    setDraftText(selected.verifiedText || selected.rawText);
    setReviewConfirmed(false);
  }, [selectedId]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(''), 3600);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  // Panels navigate by dispatching custom events; without these listeners the
  // "Analytics", "View all" and library "Upload" controls silently did nothing.
  useEffect(() => {
    const events = ['engine-nav-analytics', 'engine-nav-queue', 'engine-open-upload'];
    const navigate = (event: Event) => {
      if (event.type === 'engine-nav-analytics') setSection('analytics');
      else if (event.type === 'engine-nav-queue') setSection('queue');
      else if (event.type === 'engine-open-upload') setUploadOpen(true);
    };
    for (const name of events) window.addEventListener(name, navigate);
    return () => { for (const name of events) window.removeEventListener(name, navigate); };
  }, []);

  const isAdmin = user?.role === 'engine_admin';
  const menuLabel = section === 'dashboard' ? 'Dashboard' : navigation.find((item) => item.id === section)?.label || section;

  async function handleAcceptInvitation(password: string) {
    if (!inviteToken) return;
    try {
      const newUser = await api.acceptInvitation(inviteToken, password);
      window.history.replaceState({}, '', '/');
      setUser(newUser);
      const docs = await api.documents();
      setDocuments(docs);
      setSelectedId(docs[0]?.id || null);
    } catch (error) { throw error; }
  }

  async function handleMetadataSave(subject: string, level: string) {
    if (!selected) return;
    if (!demoMode) {
      try { await api.updateMetadata(selected.id, subject, level); }
      catch (error) { setToast(error instanceof Error ? error.message : 'Metadata was not saved.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, subject: subject || 'Not yet classified', level: level || 'Not yet classified' } : doc));
    setToast('Metadata updated and audit-logged.');
  }

  async function runHealthCheck() {
    setHealthLoading(true);
    setHealthError('');
    try {
      const report = await api.health();
      setHealthReport(report);
      setConnected(true);
    } catch (error) {
      setConnected(false);
      setHealthError(error instanceof Error ? error.message : 'Health check failed.');
    } finally { setHealthLoading(false); }
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginBusy(true);
    setLoginError('');
    try {
      const session = await api.login(loginEmail, loginPassword);
      setUser(session.user);
      const docs = await api.documents();
      setDocuments(docs);
      setSelectedId(docs[0]?.id || null);
      setConnected(true);
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Sign-in failed.');
    } finally { setLoginBusy(false); }
  }

  async function handleLogout() {
    if (demoMode) { setToast('This is a non-authenticated demo account.'); return; }
    try { await api.logout(); } catch { /* clear the local session view regardless */ }
    setUser(null);
    setDocuments([]);
    setSelectedId(null);
  }

  async function chooseSection(id: string) {
    setSection(id === 'upload' ? 'queue' : id);
    setMobileNav(false);
    if (id === 'upload') setUploadOpen(true);
    if (id === 'review') {
      setReviewStage('queue');
      setSelectedId(null);
    }
  }

  function openDocument(id: string) {
    setSelectedId(id);
    setSection('review');
    setReviewStage('station');
  }

  async function handleUpload() {
    if (!uploadFile) return;
    setUploadBusy(true);
    setUploadProgress('Registering private source…');
    try {
      if (!demoMode) {
        const fileKey = `${uploadFile.name}:${uploadFile.size}:${uploadFile.lastModified}`;
        let created: EngineDocument;
        if (uploadDraft?.fileKey === fileKey) {
          created = documents.find((item) => item.id === uploadDraft.id) || await api.document(uploadDraft.id);
        } else {
          created = await api.upload(uploadFile, uploadCategory);
          setUploadDraft({ id: created.id, fileKey });
          setDocuments((items) => [created, ...items]);
        }
        setSelectedId(created.id);
        // The original PDF/DOCX/TXT/image is already stored privately by the API. The
        // Worker now extracts the stored source in resumable batches, skipping pages
        // that were already extracted, so the browser no longer sends page text.
        setUploadProgress('Queueing batched extraction from the stored source…');
        await api.startProcessing(created.id);
        const ready = await api.document(created.id);
        setDocuments((items) => items.map((item) => item.id === created.id ? ready : item));
        setToast('Source uploaded and batched extraction queued. It is private until the engine administrator approves it.');
      } else {
        const item: EngineDocument = {
          id: `demo-${Date.now()}`, title: uploadFile.name, category: uploadCategory,
          source: 'Website', status: 'processing', progress: 4, submittedAt: 'just now',
          pageCount: 1, subject: 'Not yet classified', level: 'Not yet classified', quality: 'Unknown',
          rawText: 'Local demo upload. No source bytes left this browser and no AI provider was called.',
          verifiedText: '', flags: ['Demo mode — connect Neon, Cloudflare storage and a document provider for server processing.'], pages: [],
        };
        setDocuments((items) => [item, ...items]);
        setSelectedId(item.id);
        setToast('Demo upload added. No file left this browser.');
      }
      setUploadFile(null);
      setUploadDraft(null);
      setUploadOpen(false);
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Upload could not be completed. The source may be retained in the private intake queue.');
    } finally { setUploadBusy(false); setUploadProgress(''); }
  }

  async function handleApprove() {
    if (!selected || !isAdmin) return;
    if (!reviewConfirmed) { setToast('Confirm that you reviewed the complete source before approving.'); return; }
    if (!demoMode) {
      try {
        await api.approve(selected.id);
        const updated = await api.document(selected.id);
        setDocuments((items) => items.map((doc) => doc.id === selected.id ? updated : doc));
        setSection('search');
        setReviewStage('queue');
        setToast(updated.status === 'sent_to_counsel'
          ? 'Sent to Fire Counsel for its separate review. The document is now in the Engine Library.'
          : 'Engine approval is recorded. Delivery is pending; the document remains in the Engine Library.');
        return;
      } catch (error) { setToast(error instanceof Error ? error.message : 'Approval failed.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, status: 'handoff_pending', progress: 100 } : doc));
    setSection('search');
    setReviewStage('queue');
    setToast('Engine approval recorded in this demo. The document remains in the Engine Library.');
  }

  async function handleSaveText() {
    if (!selected) return;
    if (!demoMode) {
      try { await api.updateTranscription(selected.id, draftText); }
      catch (error) { setToast(error instanceof Error ? error.message : 'Correction was not saved.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, verifiedText: draftText } : doc));
    setEditing(false);
    setToast('Transcription saved to the review record.');
  }

  async function handleReprocess() {
    if (!selected) return;
    if (!demoMode) {
      try { await api.reprocess(selected.id); }
      catch (error) { setToast(error instanceof Error ? error.message : 'Could not queue processing.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, status: 'processing', progress: 5 } : doc));
    setToast('Reprocessing queued. Existing source and review history are retained.');
  }

  async function handleRetryHandoff() {
    if (!selected || !isAdmin || demoMode) return;
    try {
      await api.retryHandoff(selected.id);
      setToast('Fire Counsel returned a durable pending-review receipt.');
      const updated = await api.document(selected.id);
      setDocuments((items) => items.map((doc) => doc.id === selected.id ? updated : doc));
    } catch (error) { setToast(error instanceof Error ? error.message : 'Handoff retry failed. The private source remains retained.'); }
  }

  async function handleReject() {
    if (!selected || !isAdmin) return;
    const reason = window.prompt('Reason for rejecting this document?');
    if (!reason?.trim()) return;
    if (!demoMode) {
      try { await api.reject(selected.id, reason.trim()); }
      catch (error) { setToast(error instanceof Error ? error.message : 'Rejection failed.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, status: 'rejected' } : doc));
    setToast('Document rejected with a recorded reason.');
  }

  if (!demoMode && authLoading) return <SignInScreen loading connected={connected} email={loginEmail} setEmail={setLoginEmail} password={loginPassword} setPassword={setLoginPassword} error={loginError} busy={loginBusy} onSubmit={handleLogin} health={healthReport} healthLoading={healthLoading} healthError={healthError} onHealthCheck={runHealthCheck} />;
  if (!demoMode && !user && inviteToken) return <InvitationAcceptScreen onSubmit={handleAcceptInvitation} />;
  if (!demoMode && !user) return <SignInScreen loading={false} connected={connected} email={loginEmail} setEmail={setLoginEmail} password={loginPassword} setPassword={setLoginPassword} error={loginError || setupStatusError} busy={loginBusy} onSubmit={handleLogin} health={healthReport} healthLoading={healthLoading} healthError={healthError} onHealthCheck={runHealthCheck} />;
  if (section === 'review' && reviewStage === 'reader' && selected) return <FullScreenReview document={selected} isAdmin={isAdmin} confirmed={reviewConfirmed} setConfirmed={setReviewConfirmed} onBack={() => setReviewStage('station')} onApprove={() => void handleApprove()} onReject={() => void handleReject()} />;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <img src="/brand/fire-counsel-flame.png" alt="Fire Counsel" />
          <div><strong>FIRE<br />COUNSEL</strong><span>LEARN · RESEARCH · EXCEL</span></div>
        </div>
        <div className="side-workspace"><span className="workspace-dot" /> ENGINE WORKSPACE <ChevronDown size={13} /></div>
        <nav className="side-nav" aria-label="Main navigation">
          <div className="nav-caption">WORKSPACE</div>
          {navigation.map(({ id, label, icon: Icon, badge }) => (
            <button className={`nav-item ${section === id || (id === 'dashboard' && section === 'dashboard') ? 'nav-active' : ''}`} key={id} onClick={() => void chooseSection(id)}>
              <Icon size={18} strokeWidth={1.8} /><span>{label}</span>{badge && pendingCount > 0 && <b className="nav-badge">{pendingCount}</b>}
            </button>
          ))}
          <div className="nav-caption nav-caption-spaced">SYSTEM</div>
          <button className="nav-item" onClick={() => { if (!isAdmin) { setToast('Engine administrator permission is required for provider settings.'); return; } setSection('settings'); setMobileNav(false); }}><Settings size={18} strokeWidth={1.8} /><span>Settings</span></button>
          <button className="nav-item" onClick={() => isAdmin ? setInviteOpen(true) : setToast('Only engine administrators can invite team members.')}><Users size={18} strokeWidth={1.8} /><span>Team & access</span></button>
          <button className="nav-item" onClick={() => setToast('Help and API setup instructions will be available in the operations guide.')}><CircleHelp size={18} strokeWidth={1.8} /><span>Help & support</span></button>
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-security"><ShieldCheck size={16} /><span>Private review workspace</span></div>
          <div className="user-mini">
            <div className="avatar">{user?.name ? user.name.split(' ').map((part) => part[0]).slice(0, 2).join('') : 'FC'}</div>
            <div className="user-mini-copy"><strong>{user?.name || 'Engine admin'}</strong><span>{roleName(user?.role)}</span></div>
            <button className="icon-button logout-button" aria-label="Sign out" onClick={() => void handleLogout()}><LogOut size={16} /></button>
          </div>
          <span className="build-label">DOCUMENT INTELLIGENCE · v0.1</span>
        </div>
      </aside>
      {mobileNav && <button className="mobile-scrim" aria-label="Close menu" onClick={() => setMobileNav(false)} />}

      <main className="main-area">
        <header className="topbar">
          <button className="icon-button mobile-menu" aria-label="Open menu" onClick={() => setMobileNav(true)}><Menu size={20} /></button>
          <div className="global-search"><Search size={19} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search documents, courses, citations…" aria-label="Search documents" /><kbd>⌘ K</kbd></div>
          <div className="topbar-actions">
            {demoMode && <span className="demo-chip"><span /> DEMO WORKSPACE</span>}
            <span className={`system-status ${connected ? 'is-online' : 'is-offline'}`}><span />{connected ? 'System online' : 'API not connected'}</span>
            <button className="icon-button notification-button" aria-label="Notifications" onClick={() => setToast(pendingCount ? `${pendingCount} document${pendingCount === 1 ? '' : 's'} need review.` : 'No new notifications.')}><Bell size={19} />{pendingCount > 0 && <i>{pendingCount}</i>}</button>
            <span className="country-mark" aria-label="Nigeria">🇳🇬</span>
          </div>
        </header>

        <div className="page-content">
          <div className="page-heading">
            <div className="heading-icon"><Sparkles size={27} /></div>
            <div className="heading-copy"><div className="eyebrow">FIRE COUNSEL · DOCUMENT OPERATIONS</div><h1>{section === 'dashboard' ? 'Document Intelligence Engine' : menuLabel}</h1><p>Faithful processing, human verification and controlled delivery of legal and academic documents.</p></div>
            <div className={`engine-health ${connected ? 'healthy' : 'unconfigured'}`}><span className="health-icon">{connected ? <Check size={18} /> : <Activity size={18} />}</span><div><strong>{connected ? 'Engine healthy' : 'Setup required'}</strong><small>{connected ? 'Last checked just now' : 'Connect the engine API'}</small></div></div>
          </div>

          {section === 'upload' ? <UploadView onOpen={() => setUploadOpen(true)} /> : null}
          {section === 'analytics' ? <AnalyticsView documents={documents} /> : null}
          {section === 'settings' ? <SettingsView onToast={setToast} integrationStatus={integrationStatus} driveSyncing={driveSyncing} onDriveSync={() => void handleDriveSync()} /> : null}
          {section === 'search' ? <LibraryView documents={visibleDocuments} onSelect={openDocument} /> : null}
          {section === 'queue' && <ProcessingQueuePage documents={documents.filter((doc) => ['uploaded', 'queued', 'processing', 'failed'].includes(doc.status))} onUpload={() => setUploadOpen(true)} onOpen={openDocument} />}
          {section === 'review' && reviewStage === 'queue' && <ReviewQueuePage documents={documents.filter((doc) => ['needs_review', 'failed'].includes(doc.status))} onOpen={(id) => { setSelectedId(id); setReviewStage('station'); setReviewConfirmed(false); }} />}
          {section === 'review' && reviewStage === 'station' && selected && <ReviewInformationStation document={selected} editing={editing} setEditing={setEditing} text={draftText} setText={setDraftText} onMetadataSave={handleMetadataSave} onTextSave={handleSaveText} onReprocess={handleReprocess} onRetryHandoff={handleRetryHandoff} onBack={() => { setReviewStage('queue'); setSelectedId(null); }} onStart={() => { setReviewConfirmed(false); setReviewStage('reader'); }} />} 

          {section === 'dashboard' && <>
            <section className="metric-grid" aria-label="Document statistics">
              <MetricCard icon={<FileText />} tint="blue" label="Total documents" value={String(documents.length)} delta="—" caption="In this workspace" direction="up" />
              <MetricCard icon={<Clock3 />} tint="purple" label="Processing queue" value={String(documents.filter((doc) => ['uploaded', 'queued', 'processing'].includes(doc.status)).length)} delta="—" caption="Awaiting review" direction="up" />
              <MetricCard icon={<CheckCircle2 />} tint="green" label="Engine approved" value={String(documents.filter((doc) => ['engine_approved', 'handoff_pending', 'sent_to_counsel', 'counsel_approved'].includes(doc.status)).length)} delta="—" caption="Engine-approved" direction="up" />
              <MetricCard icon={<AlertTriangle />} tint="orange" label="Needs review" value={String(pendingCount)} delta="—" caption="Requires attention" direction="down" />
            </section>

            <section className="work-grid">
              <QueueCard documents={visibleDocuments} selectedId={selectedId} onSelect={openDocument} onViewAll={() => setSection('queue')} onUpload={() => setUploadOpen(true)} />
              <DocumentTypes documents={documents} />
            </section>

            {documents.length === 0 && <EmptyState onUpload={() => setUploadOpen(true)} />}
            {documents.length > 0 && <RecentActivity documents={documents} onSelect={openDocument} />}
          </>}
        </div>
      </main>

      {uploadOpen && <UploadModal file={uploadFile} setFile={setUploadFile} category={uploadCategory} setCategory={setUploadCategory} busy={uploadBusy} progress={uploadProgress} categoryLocked={Boolean(uploadDraft && uploadFile && uploadDraft.fileKey === `${uploadFile.name}:${uploadFile.size}:${uploadFile.lastModified}`)} onClose={() => setUploadOpen(false)} onSubmit={handleUpload} />}
      {inviteOpen && <InviteModal invitationUrl={invitationUrl} setInvitationUrl={setInvitationUrl} onClose={() => { setInviteOpen(false); setInvitationUrl(''); }} />}
      {toast && <div className="toast" role="status"><CheckCircle2 size={18} /><span>{toast}</span><button onClick={() => setToast('')} aria-label="Dismiss"><X size={16} /></button></div>}
    </div>
  );
}

function InvitationAcceptScreen({ onSubmit }: { onSubmit: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('');
    if (password !== confirm) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try { await onSubmit(password); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Invitation could not be accepted.'); }
    finally { setBusy(false); }
  }
  return <main className="sign-in-screen"><section className="sign-in-card"><div className="sign-in-brand"><img src="/brand/fire-counsel-flame.png" alt="" /><div><strong>FIRE COUNSEL</strong><span>DOCUMENT INTELLIGENCE ENGINE</span></div></div><div className="sign-in-mark"><ShieldCheck size={23} /></div><span className="eyebrow">PERSONAL ENGINE ACCOUNT</span><h1>Accept your invitation</h1><p>Choose a password with at least 12 characters. Your account is separate from Fire Counsel student access.</p><form onSubmit={submit}><label htmlFor="invite-password">New password</label><input id="invite-password" type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(event) => setPassword(event.target.value)} /><label htmlFor="invite-confirm">Confirm password</label><input id="invite-confirm" type="password" autoComplete="new-password" minLength={12} required value={confirm} onChange={(event) => setConfirm(event.target.value)} />{error && <div className="sign-in-error" role="alert">{error}</div>}<button className="sign-in-submit" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />}{busy ? 'Activating account…' : 'Accept invitation'}</button></form><div className="sign-in-footer"><span className="is-online"><i />Private account setup</span><small>Invite links expire after 48 hours.</small></div></section></main>;
}

function SignInScreen({ loading, connected, email, setEmail, password, setPassword, error, busy, onSubmit, health, healthLoading, healthError, onHealthCheck }: {
  loading: boolean; connected: boolean; email: string; setEmail: (value: string) => void; password: string; setPassword: (value: string) => void;
  error: string; busy: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void; health: EngineHealth | null; healthLoading: boolean; healthError: string; onHealthCheck: () => void;
}) {
  const healthNames: Record<string, string> = {
    database: 'Neon database connection', schema: 'Required database tables', documentProcessing: 'Document database permissions',
    adminAuth: 'Administrator secrets', passwordCrypto: 'Password verification', sessionCrypto: 'Session signing',
    documentStorage: 'Document storage (R2)', processingQueue: 'Processing queue', fireCounselIntake: 'Fire Counsel integration',
    driveIngestion: 'Google Drive integration', gmailNotifications: 'Gmail integration',
  };
  const healthLabel = (status: string) => status === 'ok' ? 'Ready' : status === 'failed' ? 'Failed' : status === 'missing' ? 'Missing' : status === 'not_probed' ? 'Configured · not probed' : 'Optional · not configured';
  return <main className="sign-in-screen"><section className="sign-in-card"><div className="sign-in-brand"><img src="/brand/fire-counsel-flame.png" alt="" /><div><strong>FIRE COUNSEL</strong><span>DOCUMENT INTELLIGENCE ENGINE</span></div></div><div className="sign-in-mark"><ShieldCheck size={23} /></div><span className="eyebrow">PRIVATE REVIEW WORKSPACE</span><h1>{loading ? 'Checking your session…' : 'Sign in to the engine'}</h1><p>Sign in with the seeded administrator account or an invited engine account. Fire Counsel student accounts and AI credentials are not used here.</p>{loading ? <div className="sign-in-loading"><LoaderCircle size={17} className="spin" /> Checking secure session</div> : <form onSubmit={onSubmit}><label htmlFor="login-email">Email address</label><input id="login-email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /><label htmlFor="login-password">Password</label><input id="login-password" type="password" autoComplete="current-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />{error && <div className="sign-in-error" role="alert">{error}</div>}<button className="sign-in-submit" type="submit" disabled={busy || !connected}>{busy ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />}{busy ? 'Signing in…' : 'Sign in securely'}</button>{!connected && <div className="sign-in-error">Engine API is unreachable. Run the system check for details.</div>}</form>}<div className="sign-in-footer"><span className={connected ? 'is-online' : 'is-offline'}><i />{connected ? 'Engine API reachable' : 'Engine API unreachable'}</span><button type="button" className="health-check-button" onClick={onHealthCheck} disabled={healthLoading}>{healthLoading ? 'Checking…' : 'Run system check'}</button></div>{healthError && <div className="sign-in-error health-error" role="alert">{healthError}</div>}{health && <section className="health-report" aria-label="System health diagnostics"><div className="health-report-title"><strong>System check: {health.status === 'ok' ? 'Ready' : 'Needs attention'}</strong><small>External integrations are configuration-only checks; this does not send test requests.</small></div><div className="health-check-list">{Object.entries(health.checks).map(([key, check]) => <div className={`health-check-row health-${check.status}`} key={key}><span>{healthNames[key] || key}</span><strong>{healthLabel(check.status)}</strong>{check.missing?.length ? <small>Missing: {check.missing.join(', ')}</small> : (check.code || check.errorType) ? <small>{check.code || check.errorType}</small> : null}</div>)}</div></section>}</section></main>;
}

function roleName(role?: EngineRole) { return role === 'engine_admin' ? 'Engine administrator' : role === 'editor' ? 'Document editor' : 'Not signed in'; }
function statusTitle(status: DocumentStatus) {
  const titles: Record<DocumentStatus, string> = { uploaded: 'Received', queued: 'Queued', processing: 'Processing', needs_review: 'Pending approval', engine_approved: 'Engine approved', handoff_pending: 'Handoff pending', sent_to_counsel: 'With Fire Counsel', counsel_approved: 'Published by Fire Counsel', rejected: 'Rejected', failed: 'Failed' };
  return titles[status];
}

function MetricCard({ icon, tint, label, value, delta, caption, direction }: { icon: React.ReactNode; tint: string; label: string; value: string; delta: string; caption: string; direction: 'up' | 'down' }) {
  return <article className="metric-card"><div className={`metric-icon ${tint}`}>{icon}</div><div className="metric-content"><div className="metric-label">{label}</div><div className="metric-line"><strong>{value}</strong><span className={`metric-delta ${direction === 'down' ? 'delta-down' : ''}`}>{direction === 'up' ? <ArrowUp size={12} /> : <ArrowDown size={12} />}{delta}</span></div><small>{caption}</small></div></article>;
}

function QueueCard({ documents, selectedId, onSelect, onViewAll, onUpload }: { documents: EngineDocument[]; selectedId: string | null; onSelect: (id: string) => void; onViewAll: () => void; onUpload: () => void }) {
  return <section className="panel queue-panel">
    <div className="panel-header"><div className="panel-heading-left"><ListFilter size={18} /><h2>Processing queue</h2><span className="queue-count">{documents.length}</span></div><div className="panel-header-actions"><button className="text-action" onClick={onViewAll}>View all <ArrowRight size={15} /></button><button className="small-upload" onClick={onUpload}><Plus size={15} /> Add document</button></div></div>
    <div className="table-wrap"><table className="queue-table"><thead><tr><th>#</th><th>Document title</th><th>Type</th><th>Status</th><th>Progress</th><th>Submitted</th><th>Action</th></tr></thead><tbody>
      {documents.slice(0, 5).map((doc, index) => <tr key={doc.id} className={selectedId === doc.id ? 'row-selected' : ''} onClick={() => onSelect(doc.id)}>
        <td className="row-number">{index + 1}</td><td><div className="file-cell"><span className="file-icon"><FileText size={17} /></span><strong>{doc.title}</strong></div></td><td><span className={`type-pill type-${typeClass(doc.category)}`}>{doc.category}</span></td>
        <td><StatusPill status={doc.status} /></td><td><div className="progress-cell"><div className="progress-track"><span className={doc.status === 'needs_review' ? 'progress-green' : ''} style={{ width: `${doc.progress}%` }} /></div><small>{doc.progress}%</small></div></td>
        <td className="submitted-cell">{timeAgo(doc.submittedAt)}</td><td><button className={`row-action ${doc.status === 'needs_review' ? 'row-action-primary' : ''}`} onClick={(event) => { event.stopPropagation(); onSelect(doc.id); }}>{doc.status === 'needs_review' ? 'Review' : 'View'}</button></td>
      </tr>)}
      {documents.length === 0 && <tr><td colSpan={7} className="table-empty">No documents in this view. Upload a file to begin.</td></tr>}
    </tbody></table></div>
  </section>;
}

function ProcessingQueuePage({ documents, onUpload, onOpen }: { documents: EngineDocument[]; onUpload: () => void; onOpen: (id: string) => void }) {
  return <section className="workflow-page">
    <div className="workflow-intro"><div><span className="eyebrow">INCOMING · AI PROCESSING</span><h2>Processing queue</h2><p>Original files and page-by-page extracted text stay together in the private intake workflow.</p></div><button className="button-primary" onClick={onUpload}><Plus size={18} /> Upload document</button></div>
    <div className="workflow-list">{documents.map((doc) => <article className="workflow-card" key={doc.id}><div className="workflow-file-icon"><FileText size={23} /></div><div className="workflow-card-main"><strong>{doc.title}</strong><span>{doc.category} · {doc.pageCount || 'Pages preparing'} · {timeAgo(doc.submittedAt)}</span><div className="workflow-artifacts"><span><FileText size={15} /> Original file</span><span><BookOpenText size={15} /> {doc.pages?.length ? 'Extracted text ready' : 'Extracted text processing'}</span></div></div><StatusPill status={doc.status} /><div className="workflow-card-actions"><a className="button-outline" href={`/api/documents/${encodeURIComponent(doc.id)}/source`} download><Download size={15} /> Original</a><button className="button-outline" disabled={!doc.pages?.length} onClick={() => downloadExtractedText(doc)}><Download size={15} /> Text</button><button className="button-primary" onClick={() => onOpen(doc.id)}>Open intake <ArrowRight size={16} /></button></div></article>)}
      {documents.length === 0 && <div className="workflow-empty"><FolderOpen size={38} /><h3>Processing queue is clear</h3><p>Uploaded originals and their extracted page text will appear here.</p><button className="button-primary" onClick={onUpload}><Upload size={16} /> Upload a file</button></div>}
    </div>
  </section>;
}

function ReviewQueuePage({ documents, onOpen }: { documents: EngineDocument[]; onOpen: (id: string) => void }) {
  return <section className="workflow-page"><div className="workflow-intro"><div><span className="eyebrow">HUMAN VERIFICATION</span><h2>Review queue</h2><p>Open each information station, then enter the full source-and-text review when ready.</p></div><span className="workflow-count">{documents.length} awaiting review</span></div><div className="workflow-list">{documents.map((doc) => <article className="workflow-card" key={doc.id}><div className="workflow-file-icon"><FileCheck2 size={23} /></div><div className="workflow-card-main"><strong>{doc.title}</strong><span>{doc.category} · {doc.pageCount || 'Pages unknown'} · {doc.flags.length} review flags</span><div className="workflow-artifacts"><span><FileText size={15} /> Original preserved</span><span><BookOpenText size={15} /> {doc.pages?.length ? `${doc.pages.length} page texts ready` : 'Text loading'}</span></div></div><StatusPill status={doc.status} /><button className="button-primary" onClick={() => onOpen(doc.id)}>Review information <ArrowRight size={16} /></button></article>)}{documents.length === 0 && <div className="workflow-empty"><CheckCircle2 size={38} /><h3>No documents awaiting review</h3><p>Completed AI processing will appear here for human verification.</p></div>}</div></section>;
}

function ReviewInformationStation({ document, editing, setEditing, text, setText, onMetadataSave, onTextSave, onReprocess, onRetryHandoff, onBack, onStart }: { document: EngineDocument; editing: boolean; setEditing: (value: boolean) => void; text: string; setText: (value: string) => void; onMetadataSave: (subject: string, level: string) => void; onTextSave: () => void; onReprocess: () => void; onRetryHandoff: () => void; onBack: () => void; onStart: () => void }) {
  return <section className="workflow-page info-station"><div className="workflow-intro"><div><span className="eyebrow">PRE-REVIEW INFORMATION STATION</span><h2>{document.title}</h2><p>Check the AI processing summary and document details before opening the full page-by-page review.</p></div><StatusPill status={document.status} /></div><div className="station-grid"><article className="station-panel"><h3><FileCheck2 size={19} /> Document information</h3><dl><div><dt>Category</dt><dd>{document.category}</dd></div><div><dt>Subject</dt><dd>{document.subject}</dd></div><div><dt>Level</dt><dd>{document.level}</dd></div><div><dt>Pages</dt><dd>{document.pageCount || '—'}</dd></div><div><dt>Quality</dt><dd>{document.quality}</dd></div><div><dt>Source</dt><dd>{document.source}</dd></div></dl><a className="button-outline" href={`/api/documents/${encodeURIComponent(document.id)}/source`} download><Download size={16} /> Download original</a></article><article className="station-panel station-extract"><h3><BookOpenText size={19} /> Processed text preview</h3><pre>{(document.verifiedText || document.rawText || 'Text extraction is still processing.').slice(0, 5000)}</pre><small>{document.pages?.length || 0} page records · Page-level comparison opens in review</small></article><article className="station-panel station-flags"><h3><AlertTriangle size={19} /> AI review notes</h3>{document.flags.length ? <ul>{document.flags.map((flag) => <li key={flag}>{flag}</li>)}</ul> : <p>No flagged items were reported.</p>}</article></div><div className="station-actions"><button className="button-outline" onClick={onBack}><ChevronLeft size={17} /> Back to review queue</button><div>{document.status === 'handoff_pending' && <button className="button-outline" onClick={onRetryHandoff}><RefreshCw size={16} /> Retry Fire Counsel delivery</button>}{['failed', 'needs_review'].includes(document.status) && <button className="button-outline" onClick={onReprocess}><RefreshCw size={16} /> Reprocess</button>}<button className="button-primary" onClick={onStart}>Open full document review <ArrowRight size={17} /></button></div></div><div className="station-extra"><MetadataPanel document={document} onSave={onMetadataSave} /><ExtractedPanel document={document} text={text} setText={setText} editing={editing} setEditing={setEditing} onSave={onTextSave} /><QualityPanel document={document} /><HistoryPanel document={document} /></div></section>;
}

function FullScreenReview({ document, isAdmin, confirmed, setConfirmed, onBack, onApprove, onReject }: { document: EngineDocument; isAdmin: boolean; confirmed: boolean; setConfirmed: (value: boolean) => void; onBack: () => void; onApprove: () => void; onReject: () => void }) {
  const pages = document.pages?.length ? document.pages : [{ pageNumber: 1, rawText: document.rawText || '', verifiedText: document.verifiedText || '', confidence: null, flags: [], imageUrl: null }];
  return <main className="full-review-screen"><header className="full-review-header"><button className="button-outline" onClick={onBack}><ChevronLeft size={18} /> Information</button><div><span className="eyebrow">PAGE-BY-PAGE SOURCE REVIEW</span><strong>{document.title}</strong></div><span className="workflow-count">{pages.length} pages</span><a className="button-outline" href={`/api/documents/${encodeURIComponent(document.id)}/source`} download><Download size={16} /> Original</a></header><div className="full-review-scroll">{pages.map((page, index) => <article className="compare-page" key={page.pageNumber}><div className="compare-page-heading"><strong>PAGE {String(page.pageNumber).padStart(2, '0')}</strong><span>{page.confidence === null ? 'AI confidence unavailable' : `${page.confidence}% confidence`}</span>{page.flags.length > 0 && <b>{page.flags.length} flags</b>}</div><div className="compare-columns"><section className="compare-source"><h3><FileText size={17} /> Original source · page {page.pageNumber}</h3>{page.imageUrl ? <img loading={index > 1 ? 'lazy' : 'eager'} src={page.imageUrl} alt={`Original document page ${page.pageNumber}`} /> : <pre>{page.rawText || 'Source page preview is not available. Download the original file to inspect it.'}</pre>}</section><section className="compare-text"><h3><BookOpenText size={17} /> Extracted text · page {page.pageNumber}</h3><pre>{page.verifiedText || page.rawText || 'No extracted text is available for this page yet.'}</pre></section></div></article>)}</div><footer className="full-review-footer"><label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I compared the complete original with the extracted text, page by page.</label><div><button className="button-outline" onClick={onBack}>Back to information</button>{isAdmin && document.status === 'needs_review' && <button className="button-outline review-reject-button" onClick={onReject}><X size={17} /> Reject</button>}{isAdmin && <button className="button-primary" disabled={!confirmed || document.status !== 'needs_review'} onClick={onApprove}><CheckCircle2 size={17} /> Approve &amp; send to Fire Counsel</button>}</div></footer></main>;
}

function downloadExtractedText(document: EngineDocument) {
  const text = document.pages.map((page) => `[Page ${page.pageNumber}]\n${page.verifiedText || page.rawText}`).join('\n\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const anchor = window.document.createElement('a');
  anchor.href = url;
  anchor.download = `${document.title.replace(/[^a-z0-9._-]+/gi, '_')}-processed.txt`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function typeClass(category: string) {
  if (category.toLowerCase().includes('question')) return 'questions';
  if (category.toLowerCase().includes('judgment') || category.toLowerCase().includes('case')) return 'judgment';
  if (category.toLowerCase().includes('legislation') || category.toLowerCase().includes('statute')) return 'legislation';
  if (category.toLowerCase().includes('textbook')) return 'textbook';
  if (category.toLowerCase().includes('lecture')) return 'lecture';
  return 'other';
}

function StatusPill({ status }: { status: DocumentStatus }) {
  const loading = ['uploaded', 'queued', 'processing'].includes(status);
  return <span className={`status-pill ${statusClass(status)}`}>{loading ? <LoaderCircle size={13} className="spin" /> : status === 'needs_review' ? <Clock3 size={13} /> : status === 'rejected' || status === 'failed' ? <XCircle size={13} /> : <CheckCircle2 size={13} />}{timeLabel(status)}</span>;
}

function DocumentTypes({ documents }: { documents: EngineDocument[] }) {
  const counts = useMemo(() => {
    const groups = [
      { label: 'Textbooks', color: '#2169d5', match: (value: string) => value.toLowerCase().includes('textbook') },
      { label: 'Past questions', color: '#1eaa70', match: (value: string) => value.toLowerCase().includes('question') },
      { label: 'Judgments', color: '#9752d4', match: (value: string) => value.toLowerCase().includes('judgment') },
      { label: 'Legislation', color: '#ed8b35', match: (value: string) => value.toLowerCase().includes('legislation') },
      { label: 'Others', color: '#a5b1c2', match: (value: string) => !['textbook', 'question', 'judgment', 'legislation'].some((word) => value.toLowerCase().includes(word)) },
    ];
    return groups.map((item) => ({ ...item, count: documents.filter((document) => item.match(document.category)).length }));
  }, [documents]);
  const chartTotal = counts.reduce((total, item) => total + item.count, 0);
  let chartOffset = 0;
  const chartBackground = chartTotal ? `conic-gradient(${counts.map((item) => { const start = chartOffset; chartOffset += item.count / chartTotal * 100; return `${item.color} ${start}% ${chartOffset}%`; }).join(',')})` : '#e2e8ef';
  return <section className="panel types-panel"><div className="panel-title"><div><span className="eyebrow">COLLECTION MIX</span><h2>Document types</h2></div><button className="icon-button" aria-label="More chart actions"><MoreHorizontal size={18} /></button></div><div className="chart-layout"><div className="donut-chart" style={{ background: chartBackground }} aria-label="Document types chart"><div className="donut-hole"><strong>{documents.length}</strong><small>documents</small></div></div><div className="chart-legend">{counts.map((item) => <div className="legend-item" key={item.label}><span style={{ background: item.color }} /><span>{item.label}</span><strong>{item.count}</strong></div>)}</div></div><div className="chart-foot"><span><span className="tiny-dot" /> Updated today</span><button onClick={() => window.dispatchEvent(new CustomEvent('engine-nav-analytics'))}>Analytics <ArrowRight size={13} /></button></div></section>;
}

function MetadataPanel({ document, onSave }: { document: EngineDocument; onSave: (subject: string, level: string) => void }) {
  const [subject, setSubject] = useState(document.subject === 'Not yet classified' ? '' : document.subject);
  const [level, setLevel] = useState(document.level === 'Not yet classified' ? '' : document.level);
  useEffect(() => { setSubject(document.subject === 'Not yet classified' ? '' : document.subject); setLevel(document.level === 'Not yet classified' ? '' : document.level); }, [document.id, document.subject, document.level]);
  const editable = ['uploaded', 'needs_review', 'failed'].includes(document.status);
  return <div className="tab-content"><div className="tab-content-heading"><span className="eyebrow">ENGINE SUGGESTIONS · HUMAN CONFIRMATION REQUIRED</span><h3>Document metadata</h3><p>AI suggestions remain metadata only; they never replace the source transcription.</p></div><div className="metadata-grid"><div className="metadata-field"><label htmlFor="metadata-subject">Subject / course</label><input id="metadata-subject" disabled={!editable} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Not yet classified" /></div><div className="metadata-field"><label htmlFor="metadata-level">Level</label><input id="metadata-level" disabled={!editable} value={level} onChange={(event) => setLevel(event.target.value)} placeholder="Not yet classified" /></div>{[['Document type', document.category], ['Source', document.source], ['Pages', String(document.pageCount || 'Unknown')], ['Processing status', statusTitle(document.status)], ['Course code', 'Not detected'], ['Academic session', 'Not detected']].map(([label, value]) => <div className="metadata-field" key={label}><label>{label}</label><div>{value}<span className={value.startsWith('Not') ? 'metadata-unverified' : 'metadata-confirmed'}>{value.startsWith('Not') ? 'Needs confirmation' : 'Suggested'}</span></div></div>)}</div>{editable && <button className="button-save metadata-save" onClick={() => onSave(subject.trim(), level.trim())}>Save metadata</button>}</div>;
}
function ExtractedPanel({ document, text, setText, editing, setEditing, onSave }: { document: EngineDocument; text: string; setText: (value: string) => void; editing: boolean; setEditing: (value: boolean) => void; onSave: () => void }) { return <div className="tab-content extracted-tab"><div className="tab-content-heading"><span className="eyebrow">RAW EXTRACTION IS RETAINED · EDITS ARE VERSIONED</span><h3>Extracted transcription</h3><p>{document.pageCount} source pages · exact source order · {document.flags.length} review flags</p></div><textarea value={text || document.rawText} readOnly={!editing} onChange={(event) => setText(event.target.value)} aria-label="Full extracted document text" />{editing ? <button className="button-save" onClick={onSave}>Save verified transcription</button> : <button className="button-outline" onClick={() => setEditing(true)}><Pencil size={15} /> Edit transcription</button>}</div>; }
function QualityPanel({ document }: { document: EngineDocument }) {
  const report = document.qualityReport || {};
  const coverage = report.readyForEngineApproval === true ? 'Passed' : 'Review';
  const fidelity = report.exactSourceTextMatch === true ? 'Exact match' : report.exactSourceTextMatch === false ? 'Differs' : 'Not measured';
  const checks = [
    ['Page coverage', `${String(report.receivedPageCount ?? document.pages.length)} of ${String(report.expectedPageCount ?? document.pageCount)} expected pages registered`, coverage],
    ['Protected entities', 'Names, citations, numbering and codes', document.flags.length ? 'Review' : 'No flags'],
    ['Source-text fidelity', 'Raw extraction and verified transcription comparison', fidelity],
    ['Required metadata', 'Unknown metadata remains blank, not guessed', document.subject !== 'Not yet classified' && document.level !== 'Not yet classified' ? 'Present' : 'Review'],
  ];
  return <div className="tab-content quality-tab"><div className="tab-content-heading"><span className="eyebrow">NO AI CONFIDENCE CAN AUTHORIZE PUBLICATION</span><h3>Quality &amp; fidelity report</h3><p>Compare warnings with the original before engine approval.</p></div><div className="quality-summary"><div><strong>{document.flags.length ? 'Attention required' : 'No open flags'}</strong><span>{document.flags.length ? `${document.flags.length} flagged items · manual comparison remains required` : 'No recorded flags; human verification is still required.'}</span></div><div className="quality-report-mark">{document.flags.length ? <AlertTriangle /> : <CheckCircle2 />}</div></div><div className="quality-checks">{checks.map(([title, detail, state]) => <div className="quality-row" key={title}><span className={state === 'Passed' || state === 'Exact match' || state === 'Present' ? 'quality-check-icon good' : 'quality-check-icon warn'}>{state === 'Passed' || state === 'Exact match' || state === 'Present' ? <Check size={14} /> : <AlertTriangle size={14} />}</span><div><strong>{title}</strong><small>{detail}</small></div><b>{state}</b></div>)}</div>{document.flags.length > 0 && <div className="flag-list-wide">{document.flags.map((flag) => <span key={flag}><AlertTriangle size={14} />{flag}</span>)}</div>}</div>;
}
function HistoryPanel({ document }: { document: EngineDocument }) {
  const events = document.events || [];
  const revisions = document.revisions || [];
  return <div className="tab-content"><div className="tab-content-heading"><span className="eyebrow">AUDIT TRAIL · USER ACTIONS AND PROCESSING PROVENANCE</span><h3>Processing history</h3><p>System events, AI provenance and transcription corrections are retained.</p></div><div className="history-list">{events.map((event) => <HistoryEvent key={`${event.eventType}-${event.createdAt}`} icon={event.eventType.includes('approve') ? <ShieldCheck /> : event.eventType.includes('page_ai') ? <Zap /> : <History />} title={event.eventType.replaceAll('_', ' ')} detail={`${event.message}${typeof event.details?.provider === 'string' ? ` · ${event.details.provider} ${String(event.details.model || '')}` : ''}${event.actorId ? ` · actor ${event.actorId.slice(0, 8)}` : ''}`} time={new Date(event.createdAt).toLocaleString()} />)}{revisions.map((revision) => <RevisionHistoryEvent key={`revision-${revision.pageNumber}-${revision.createdAt}`} revision={revision} />)}{events.length === 0 && revisions.length === 0 && <div className="history-empty">Detailed event and correction history is not available yet.</div>}</div></div>;
}
function HistoryEvent({ icon, title, detail, time }: { icon: React.ReactNode; title: string; detail: string; time: string }) { return <div className="history-event"><span className="history-icon">{icon}</span><div><strong>{title}</strong><small>{detail}</small></div><time>{time}</time></div>; }
function RevisionHistoryEvent({ revision }: { revision: NonNullable<EngineDocument['revisions']>[number] }) { return <div className="history-event revision-event"><span className="history-icon"><Pencil /></span><div><strong>Transcription corrected · page {revision.pageNumber}</strong><small>{revision.reason || 'Manual correction'} · actor {revision.actorId.slice(0, 8)}</small><details><summary>View before and after</summary><b>Previous</b><pre>{revision.oldText}</pre><b>Updated</b><pre>{revision.newText}</pre></details></div><time>{new Date(revision.createdAt).toLocaleString()}</time></div>; }

function RecentActivity({ documents, onSelect }: { documents: EngineDocument[]; onSelect: (id: string) => void }) {
  const activityTitle: Record<DocumentStatus, string> = { uploaded: 'Source received', queued: 'Processing queued', processing: 'Processing in progress', needs_review: 'Human review required', engine_approved: 'Engine approved', handoff_pending: 'Fire Counsel delivery pending', sent_to_counsel: 'Received by Fire Counsel', counsel_approved: 'Fire Counsel approved', rejected: 'Document rejected', failed: 'Processing needs attention' };
  const colorFor = (status: DocumentStatus) => status === 'needs_review' || status === 'failed' ? 'orange' : status === 'counsel_approved' || status === 'engine_approved' ? 'check' : status === 'sent_to_counsel' || status === 'handoff_pending' ? 'purple' : 'blue';
  return <aside className="panel activity-panel"><div className="panel-header activity-header"><div className="panel-heading-left"><History size={17} /><h2>Recent activity</h2></div><button className="text-action" onClick={() => window.dispatchEvent(new CustomEvent('engine-nav-queue'))}>View all <ArrowRight size={14} /></button></div><div className="activity-list">{documents.slice(0, 5).map((item) => <button className="activity-item" key={item.id} onClick={() => onSelect(item.id)}><span className={`activity-marker ${colorFor(item.status)}`}>{['engine_approved', 'counsel_approved'].includes(item.status) ? <Check size={12} /> : null}</span><span className="activity-copy"><time>{item.submittedAt}</time><strong>{activityTitle[item.status]}</strong><small>{item.title}</small></span></button>)}{documents.length === 0 && <div className="history-empty">No document activity yet.</div>}</div><div className="activity-foot"><ShieldCheck size={14} /><span>Approvals and edits are auditable.</span></div></aside>;
}

function EmptyState({ onUpload }: { onUpload: () => void }) { return <div className="empty-state"><div className="empty-icon"><FolderOpen size={28} /></div><h2>Your review workspace is clear</h2><p>Upload a document or connect a Drive folder to start the intake workflow.</p><button className="button-primary" onClick={onUpload}><Upload size={16} /> Upload a document</button></div>; }
function UploadView({ onOpen }: { onOpen: () => void }) { return <section className="upload-view"><div className="upload-drop" onClick={onOpen}><div className="drop-icon"><Upload size={23} /></div><h2>Start with a source document</h2><p>Securely upload a PDF, Word document, image or text file. Processing never publishes automatically.</p><button className="button-primary" onClick={(event) => { event.stopPropagation(); onOpen(); }}>Choose a document <ArrowRight size={16} /></button><small>Or connect a Google Drive source in Settings</small></div><div className="upload-steps">{[['01', 'Validate & register', 'File signature, size, hash and source metadata'], ['02', 'Extract & compare', 'Page-aware text, OCR only where required, uncertainty flags'], ['03', 'Human review', 'Edit and compare the complete transcription with the source'], ['04', 'Approve & submit', 'Engine admin approval sends a receipt-backed handoff to Fire Counsel']].map(([number, title, detail]) => <div key={number}><span>{number}</span><strong>{title}</strong><small>{detail}</small></div>)}</div></section>; }
function AnalyticsView({ documents }: { documents: EngineDocument[] }) { return <div className="analytics-view"><div className="metric-grid"><MetricCard icon={<FileText />} tint="blue" label="Submitted this month" value={String(documents.length)} delta="—" caption="Current workspace" direction="up" /><MetricCard icon={<CheckCircle2 />} tint="green" label="Engine-approved" value={String(documents.filter((item) => item.status === 'engine_approved' || item.status === 'sent_to_counsel').length)} delta="—" caption="Awaiting delivery" direction="up" /><MetricCard icon={<AlertTriangle />} tint="orange" label="Review flags" value={String(documents.reduce((sum, item) => sum + item.flags.length, 0))} delta="—" caption="Need human attention" direction="down" /><MetricCard icon={<Gauge />} tint="purple" label="Provider spend" value="$0.00" delta="Mock" caption="No live provider called" direction="up" /></div><div className="panel analytics-note"><ShieldCheck size={20} /><div><strong>Metrics become live after Neon and provider configuration.</strong><p>Cost and reliability are tracked per provider/task. This app will not quietly fall back to a paid model.</p></div></div></div>; }
function LibraryView({ documents, onSelect }: { documents: EngineDocument[]; onSelect: (id: string) => void }) { return <div className="panel library-panel"><div className="panel-header"><div className="panel-heading-left"><BookOpenText size={18} /><h2>Engine library</h2></div><span className="review-state status-handoff">Private until Fire Counsel approval</span></div><div className="library-grid">{documents.map((document) => <button className="library-item" key={document.id} onClick={() => onSelect(document.id)}><span className="library-file"><FileText size={20} /></span><strong>{document.title}</strong><small>{document.category} · {document.pageCount || '—'} pages</small><StatusPill status={document.status} /></button>)}</div>{documents.length === 0 && <EmptyState onUpload={() => window.dispatchEvent(new CustomEvent('engine-open-upload'))} />}</div>; }

function InviteModal({ invitationUrl, setInvitationUrl, onClose }: { invitationUrl: string; setInvitationUrl: (value: string) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'engine_admin' | 'editor'>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    try { const result = await api.createInvitation({ email, displayName: name, role }); setInvitationUrl(result.inviteUrl); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Invitation could not be created.'); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="invite-title"><div className="modal-head"><div><span className="eyebrow">ENGINE TEAM ACCESS</span><h2 id="invite-title">Invite a reviewer</h2></div><button className="icon-button" onClick={onClose} aria-label="Close invitation"><X size={20} /></button></div><p className="modal-intro">Create an individual, 48-hour invitation. Editors can upload and review; only engine administrators can approve and submit.</p>{invitationUrl ? <div className="invite-success"><ShieldCheck size={18} /><strong>Invitation created</strong><p>Share this one-time link securely with the invited person. Gmail delivery is not configured in this phase.</p><div className="invite-link-row"><input readOnly value={invitationUrl} aria-label="Invitation link" /><button className="button-outline" onClick={() => { void navigator.clipboard?.writeText(invitationUrl); }}>Copy</button></div></div> : <form onSubmit={submit}><label className="form-label" htmlFor="invite-name">Full name</label><input className="form-input" id="invite-name" required minLength={2} value={name} onChange={(event) => setName(event.target.value)} /><label className="form-label" htmlFor="invite-email">Email address</label><input className="form-input" id="invite-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /><label className="form-label" htmlFor="invite-role">Role</label><select id="invite-role" value={role} onChange={(event) => setRole(event.target.value as 'engine_admin' | 'editor')}><option value="editor">Document editor</option><option value="engine_admin">Engine administrator</option></select>{error && <div className="sign-in-error">{error}</div>}<div className="modal-actions"><button type="button" className="button-outline" onClick={onClose}>Cancel</button><button className="button-primary" disabled={busy}>{busy ? 'Creating…' : 'Create invitation'}</button></div></form>}</section></div>;
}

function UploadModal({ file, setFile, category, setCategory, busy, progress, categoryLocked, onClose, onSubmit }:  { file: File | null; setFile: (value: File | null) => void; category: string; setCategory: (value: string) => void; busy: boolean; progress: string; categoryLocked: boolean; onClose: () => void; onSubmit: () => void }) {
  const [dragging, setDragging] = useState(false);
  const maxBytes = 24 * 1024 * 1024;
  function acceptFile(candidate?: File) {
    if (!candidate) return;
    const permitted = /\.(pdf|docx|txt|png|jpe?g|webp)$/i.test(candidate.name);
    if (!permitted) { window.alert('Choose a PDF, DOCX, TXT, PNG, JPG or WEBP document.'); return; }
    if (candidate.size > maxBytes) { window.alert('This engine currently accepts files up to 24 MB.'); return; }
    setFile(candidate);
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="upload-title"><div className="modal-head"><div><span className="eyebrow">SECURE ENGINE INTAKE</span><h2 id="upload-title">Upload document</h2></div><button className="icon-button" onClick={onClose} aria-label="Close upload"><X size={20} /></button></div><p className="modal-intro">Your document enters a private review queue. Uploading does not approve or publish it.</p>
    <label className="form-label" htmlFor="document-category">Document category</label><select id="document-category" value={category} disabled={categoryLocked} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select>
    <div className={`file-drop ${dragging ? 'file-drop-active' : ''} ${file ? 'file-selected' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); acceptFile(event.dataTransfer.files[0]); }} onClick={() => document.getElementById('upload-input')?.click()}><input id="upload-input" type="file" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp" hidden onChange={(event) => acceptFile(event.target.files?.[0])} />{file ? <><span className="file-drop-icon"><FileText size={22} /></span><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(2)} MB · Ready to submit</small></> : <><span className="file-drop-icon"><Upload size={22} /></span><strong>Drop a file here or browse</strong><small>PDF, DOCX, TXT, JPG, PNG or WEBP · up to 24 MB</small></>}</div>
    <div className="privacy-note"><ShieldCheck size={16} /><span>Source bytes stay private. A document is not sent to Fire Counsel until an engine administrator approves it.</span></div>{busy && <div className="upload-progress"><LoaderCircle size={15} className="spin" /><span>{progress || 'Preparing secure upload…'}</span></div>}<div className="modal-actions"><button className="button-outline" onClick={onClose}>Cancel</button><button className="button-primary" disabled={!file || busy} onClick={onSubmit}>{busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />} {busy ? 'Submitting…' : 'Upload for processing'}</button></div></section></div>;
}
