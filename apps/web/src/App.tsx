import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity, AlertTriangle, ArrowDown, ArrowRight, ArrowUp, Bell, BookOpenText, Check,
  CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Clock3, Cloud,
  Download, FileCheck2, FileClock, FileText, FolderOpen, Gauge, HardDriveUpload,
  History, LayoutDashboard, ListFilter, LoaderCircle, LogOut, Menu, MoreHorizontal,
  Pencil, Plus, RefreshCw, Search, Settings, ShieldCheck, Sparkles, Upload, Users,
  X, XCircle, Zap,
} from 'lucide-react';
import { api } from './lib/api';
import { preparePages, type PreparedPage } from './lib/prepareDocument';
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
  const [section, setSection] = useState('dashboard');
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState('Document View');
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
  const [bootstrapAvailable, setBootstrapAvailable] = useState(false);
  const [bootstrapBusy, setBootstrapBusy] = useState(false);
  const [bootstrapError, setBootstrapError] = useState('');
  const [setupStatusError, setSetupStatusError] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState('');
  const [page, setPage] = useState(1);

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
    api.health().then(() => { if (alive) setConnected(true); }).catch(() => { if (alive) setConnected(false); });
    api.setupStatus().then((status) => {
      if (!alive) return;
      setBootstrapAvailable(status.bootstrapAvailable);
      setSetupStatusError(status.blocker === 'bootstrap_token_missing'
        ? 'First-admin setup is locked: configure BOOTSTRAP_TOKEN as a Production Worker secret.'
        : status.blocker === 'database_write_permissions_missing'
          ? 'First-admin setup is locked: the Worker database role needs INSERT access to engine_users, engine_sessions, and engine_document_events.'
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
        void api.documents().then((docs) => setDocuments((current) => docs.map((doc) => { const prior = current.find((item) => item.id === doc.id); return { ...doc, events: prior?.events || doc.events }; }))).catch(() => undefined);
      }, 5000);
      return () => window.clearInterval(timer);
    }
  }, [documents, user]);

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
    setPage(1);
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
  const pageData = selected?.pages.find((item) => item.pageNumber === page) || selected?.pages[0];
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

  async function handleBootstrap(input: { email: string; displayName: string; password: string; token: string }) {
    setBootstrapBusy(true);
    setBootstrapError('');
    try {
      const newUser = await api.bootstrap(input);
      setUser(newUser);
      setBootstrapAvailable(false);
      setDocuments([]);
      setSelectedId(null);
    } catch (error) {
      setBootstrapError(error instanceof Error ? error.message : 'Initial setup failed.');
    } finally { setBootstrapBusy(false); }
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
    setSection(id === 'upload' ? 'dashboard' : id);
    setMobileNav(false);
    if (id === 'upload') setUploadOpen(true);
    if (id === 'review' && documents.some((doc) => doc.status === 'needs_review')) {
      const first = documents.find((doc) => doc.status === 'needs_review');
      if (first) setSelectedId(first.id);
    }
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
        let pageCount = 0;
        let batch: PreparedPage[] = [];
        // Browser-side PDF rendering keeps full source pages available for exact
        // review, without sending provider credentials or private text to the UI.
        for await (const prepared of preparePages(uploadFile)) {
          batch.push(prepared);
          pageCount = prepared.pageNumber;
          setUploadProgress(`Preparing source page ${pageCount}…`);
          if (batch.length >= 5) {
            setUploadProgress(`Sending source pages through ${pageCount}…`);
await api.uploadPages(created.id, batch);
            batch = [];
          }
        }
        if (batch.length) await api.uploadPages(created.id, batch);
        await api.completeUpload(created.id, pageCount);
        const ready = await api.document(created.id);
        setDocuments((items) => items.map((item) => item.id === created.id ? ready : item));
        setToast('Source uploaded and processing queued. It is private until the engine administrator approves it.');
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
      try { await api.approve(selected.id); }
      catch (error) { setToast(error instanceof Error ? error.message : 'Approval failed.'); return; }
    }
    setDocuments((items) => items.map((doc) => doc.id === selected.id ? { ...doc, status: 'handoff_pending', progress: 100 } : doc));
    setToast(demoMode ? 'Engine approval recorded in this demo. Fire Counsel handoff is not connected yet.' : 'Approved. Submitting to Fire Counsel…');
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

  if (!demoMode && authLoading) return <SignInScreen loading connected={connected} email={loginEmail} setEmail={setLoginEmail} password={loginPassword} setPassword={setLoginPassword} error={loginError} busy={loginBusy} onSubmit={handleLogin} />;
  if (!demoMode && !user && inviteToken) return <InvitationAcceptScreen onSubmit={handleAcceptInvitation} />;
  if (!demoMode && !user) return bootstrapAvailable
    ? <FirstAdminSetup connected={connected} busy={bootstrapBusy} error={bootstrapError} onSubmit={handleBootstrap} />
    : <SignInScreen loading={false} connected={connected} email={loginEmail} setEmail={setLoginEmail} password={loginPassword} setPassword={setLoginPassword} error={loginError || setupStatusError} busy={loginBusy} onSubmit={handleLogin} />;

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
          {section === 'settings' ? <SettingsView onToast={setToast} /> : null}
          {section === 'search' ? <LibraryView documents={visibleDocuments} onSelect={(id) => { setSelectedId(id); setSection('review'); }} /> : null}

          {['dashboard', 'queue', 'review'].includes(section) && <>
            <section className="metric-grid" aria-label="Document statistics">
              <MetricCard icon={<FileText />} tint="blue" label="Total documents" value={String(documents.length)} delta="—" caption="In this workspace" direction="up" />
              <MetricCard icon={<Clock3 />} tint="purple" label="Processing queue" value={String(documents.filter((doc) => ['uploaded', 'queued', 'processing'].includes(doc.status)).length)} delta="—" caption="Awaiting review" direction="up" />
              <MetricCard icon={<CheckCircle2 />} tint="green" label="Engine approved" value={String(documents.filter((doc) => ['engine_approved', 'handoff_pending', 'sent_to_counsel', 'counsel_approved'].includes(doc.status)).length)} delta="—" caption="Engine-approved" direction="up" />
              <MetricCard icon={<AlertTriangle />} tint="orange" label="Needs review" value={String(pendingCount)} delta="—" caption="Requires attention" direction="down" />
            </section>

            <section className="work-grid">
              <QueueCard documents={visibleDocuments} selectedId={selectedId} onSelect={setSelectedId} onViewAll={() => setSection('queue')} onUpload={() => setUploadOpen(true)} />
              <DocumentTypes documents={documents} />
            </section>

            {selected && <section className="review-layout" aria-label="Document review centre">
              <div className="review-card">
                <div className="review-heading">
                  <div className="review-title"><span className="review-eye"><FileCheck2 size={18} /></span><div><strong>Review document: {selected.title}</strong><small>Source preserved · Engine gate {selected.status === 'needs_review' ? 'awaiting approval' : timeLabel(selected.status).toLowerCase()}</small></div></div>
                  <span className={`review-state ${statusClass(selected.status)}`}>{statusTitle(selected.status)}</span>
                </div>
                <div className="review-tabs" role="tablist" aria-label="Document details">
                  {['Document View', 'Metadata', 'Extracted Content', 'Quality Report', 'Processing History'].map((tab) => <button key={tab} className={activeTab === tab ? 'tab-active' : ''} role="tab" aria-selected={activeTab === tab} onClick={() => setActiveTab(tab)}>{tab}</button>)}
                </div>
                {activeTab === 'Document View' && <ReviewPanel document={selected} page={page} pageData={pageData} setPage={setPage} text={draftText} setText={setDraftText} editing={editing} setEditing={setEditing} onSave={handleSaveText} reviewConfirmed={reviewConfirmed} setReviewConfirmed={setReviewConfirmed} isAdmin={isAdmin} onApprove={handleApprove} onReject={handleReject} onReprocess={handleReprocess} onRetryHandoff={handleRetryHandoff} />}
                {activeTab === 'Metadata' && <MetadataPanel document={selected} onSave={handleMetadataSave} />}
                {activeTab === 'Extracted Content' && <ExtractedPanel document={selected} text={draftText} setText={setDraftText} editing={editing} setEditing={setEditing} onSave={handleSaveText} />}
                {activeTab === 'Quality Report' && <QualityPanel document={selected} />}
                {activeTab === 'Processing History' && <HistoryPanel document={selected} />}
              </div>
              <RecentActivity documents={documents} onSelect={setSelectedId} />
            </section>}
            {!selected && <EmptyState onUpload={() => setUploadOpen(true)} />}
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

function FirstAdminSetup({ connected, busy, error, onSubmit }:  { connected: boolean; busy: boolean; error: string; onSubmit: (input: { email: string; displayName: string; password: string; token: string }) => void }) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  return <main className="sign-in-screen"><section className="sign-in-card"><div className="sign-in-brand"><img src="/brand/fire-counsel-flame.png" alt="" /><div><strong>FIRE COUNSEL</strong><span>DOCUMENT INTELLIGENCE ENGINE</span></div></div><div className="sign-in-mark"><ShieldCheck size={23} /></div><span className="eyebrow">ONE-TIME ENGINE SETUP</span><h1>Create the first administrator</h1><p>This setup closes after the first account. Use the one-time bootstrap secret configured by the engine operator.</p><form onSubmit={(event) => { event.preventDefault(); onSubmit({ email, displayName, password, token }); }}><label htmlFor="bootstrap-name">Full name</label><input id="bootstrap-name" autoComplete="name" minLength={2} required value={displayName} onChange={(event) => setDisplayName(event.target.value)} /><label htmlFor="bootstrap-email">Email address</label><input id="bootstrap-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /><label htmlFor="bootstrap-password">Password</label><input id="bootstrap-password" type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(event) => setPassword(event.target.value)} /><label htmlFor="bootstrap-token">One-time bootstrap secret</label><input id="bootstrap-token" type="password" autoComplete="off" minLength={20} required value={token} onChange={(event) => setToken(event.target.value)} />{error && <div className="sign-in-error" role="alert">{error}</div>}<button className="sign-in-submit" disabled={busy || !connected}>{busy ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />}{busy ? 'Creating secure account…' : 'Create administrator'}</button>{!connected && <div className="sign-in-error">Engine API is not reachable.</div>}</form><div className="sign-in-footer"><span className={connected ? 'is-online' : 'is-offline'}><i />{connected ? 'Engine API online' : 'Engine API offline'}</span><small>Secret is sent only to this engine API.</small></div></section></main>;
}

function SignInScreen({ loading, connected, email, setEmail, password, setPassword, error, busy, onSubmit }:  { loading: boolean; connected: boolean; email: string; setEmail: (value: string) => void; password: string; setPassword: (value: string) => void; error: string; busy: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return <main className="sign-in-screen"><section className="sign-in-card"><div className="sign-in-brand"><img src="/brand/fire-counsel-flame.png" alt="" /><div><strong>FIRE COUNSEL</strong><span>DOCUMENT INTELLIGENCE ENGINE</span></div></div><div className="sign-in-mark"><ShieldCheck size={23} /></div><span className="eyebrow">PRIVATE REVIEW WORKSPACE</span><h1>{loading ? 'Checking your session…' : 'Sign in to the engine'}</h1><p>Use your invited engine account. Fire Counsel student accounts and AI credentials are not used here.</p>{loading ? <div className="sign-in-loading"><LoaderCircle size={17} className="spin" /> Checking secure session</div> : <form onSubmit={onSubmit}><label htmlFor="login-email">Email address</label><input id="login-email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /><label htmlFor="login-password">Password</label><input id="login-password" type="password" autoComplete="current-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />{error && <div className="sign-in-error" role="alert">{error}</div>}<button className="sign-in-submit" type="submit" disabled={busy || !connected}>{busy ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />}{busy ? 'Signing in…' : 'Sign in securely'}</button>{!connected && <div className="sign-in-error">Engine API is not reachable. Check the Worker and database configuration.</div>}</form>}<div className="sign-in-footer"><span className={connected ? 'is-online' : 'is-offline'}><i />{connected ? 'Engine API online' : 'Engine API offline'}</span><small>Invitations are managed by an engine administrator.</small></div></section></main>;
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

function ReviewPanel({ document, page, pageData, setPage, text, setText, editing, setEditing, onSave, reviewConfirmed, setReviewConfirmed, isAdmin, onApprove, onReject, onReprocess, onRetryHandoff }: { document: EngineDocument; page: number; pageData?: EngineDocument['pages'][number]; setPage: (value: number) => void; text: string; setText: (value: string) => void; editing: boolean; setEditing: (value: boolean) => void; onSave: () => void; reviewConfirmed: boolean; setReviewConfirmed: (value: boolean) => void; isAdmin: boolean; onApprove: () => void; onReject: () => void; onReprocess: () => void; onRetryHandoff: () => void }) {
  const [zoom, setZoom] = useState(100);
  return <div className="review-body">
    <section className="document-viewer" aria-label="Source document preview">
      <div className="viewer-toolbar"><div className="page-stepper"><button aria-label="Previous page" onClick={() => setPage(Math.max(1, page - 1))}><ChevronLeft size={17} /></button><span>{String(page).padStart(2, '0')} <i>/</i> {String(document.pageCount || 1).padStart(2, '0')}</span><button aria-label="Next page" onClick={() => setPage(Math.min(document.pageCount || 1, page + 1))}><ChevronRight size={17} /></button></div><span className="toolbar-divider" /><button aria-label="Zoom out" onClick={() => setZoom(Math.max(70, zoom - 10))}><span className="zoom-minus">−</span></button><span className="zoom-value">{zoom}%</span><button aria-label="Zoom in" onClick={() => setZoom(Math.min(150, zoom + 10))}><Plus size={16} /></button><span className="toolbar-spacer" /><span className="viewer-lock"><ShieldCheck size={14} /> Private</span>{['sent_to_counsel', 'counsel_approved'].includes(document.status) ? <span className="viewer-lock" title="The engine copy was removed after durable Fire Counsel receipt."><ShieldCheck size={14} /> With Fire Counsel</span> : <a className="icon-button" aria-label="Download original source" href={`/api/documents/${encodeURIComponent(document.id)}/source`} download><Download size={16} /></a>}<button aria-label="Fullscreen preview" onClick={() => setZoom(110)}><MoreHorizontal size={17} /></button></div>
      <div className="page-canvas"><div className="paper-page" style={{ transform: `scale(${zoom / 100})` }}>
        {pageData?.imageUrl ? <img className="source-page-image" src={pageData.imageUrl} alt={`Original source page ${pageData.pageNumber}`} /> : pageData ? <><div className="paper-kicker">SOURCE TEXT · PAGE {pageData.pageNumber}</div><div className="paper-rule" />{pageData.rawText.split('\n').filter(Boolean).map((line, index) => <p key={`${line}-${index}`} className={line.length < 70 && index < 4 ? 'paper-centered' : ''}>{line}</p>)}<div className="paper-page-no">{pageData.pageNumber}</div></> : <div className="preview-placeholder"><div className="placeholder-icon"><FileText size={30} /></div><strong>Source page is being prepared</strong><p>The original file is private and available from the download control above. Page images will appear here when available.</p></div>}
      </div></div>
      <div className="viewer-footer"><span><FileText size={14} /> {document.title}</span><span>Page {page} of {document.pageCount || 1}</span></div>
    </section>

    <aside className="document-side-panel">
      <section className="info-block"><div className="side-block-heading"><div><FileCheck2 size={16} /><h3>Document information</h3></div><button aria-label="Edit document information"><Pencil size={14} /></button></div><dl><div><dt>Type</dt><dd>{document.category}</dd></div><div><dt>Subject</dt><dd>{document.subject}</dd></div><div><dt>Level</dt><dd>{document.level}</dd></div><div><dt>Pages</dt><dd>{document.pageCount || '—'}</dd></div><div><dt>Quality</dt><dd><span className={`quality-tag ${document.quality.toLowerCase()}`}>{document.quality}</span></dd></div><div><dt>Source</dt><dd><span className="source-tag"><Cloud size={13} /> {document.source}</span></dd></div></dl></section>
      <section className="info-block feature-block"><div className="side-block-heading"><div><Sparkles size={16} /><h3>Quality checks</h3></div><span className="quality-state">{document.flags.length ? 'Review' : 'Ready'}</span></div><ul className="check-list"><li className="check-ok"><CheckCircle2 size={15} /> Page order detected</li><li className="check-ok"><CheckCircle2 size={15} /> Source text preserved</li><li className={document.flags.length ? 'check-warn' : 'check-ok'}>{document.flags.length ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />} Protected text checks</li></ul></section>
      <section className={`flagged-box ${document.flags.length ? '' : 'flagged-empty'}`}><div className="flagged-head"><AlertTriangle size={15} /><strong>Flagged items</strong><span>{document.flags.length}</span></div>{document.flags.length ? <ul>{document.flags.map((flag) => <li key={flag}>{flag}</li>)}</ul> : <p>No unresolved flags found in this demo record.</p>}</section>
      <div className="action-stack">
        {isAdmin ? <button className="primary-approve" disabled={document.status !== 'needs_review' || !reviewConfirmed} onClick={onApprove}><CheckCircle2 size={17} /> Approve &amp; send to Fire Counsel</button> : <div className="role-note"><ShieldCheck size={15} /> Engine admin approval required</div>}
        {isAdmin && document.status === 'handoff_pending' && <button className="action-button" onClick={onRetryHandoff}><RefreshCw size={16} /> Retry Fire Counsel delivery</button>}
        <button className="action-button edit-action" disabled={!['needs_review', 'failed'].includes(document.status)} onClick={() => setEditing(!editing)}><Pencil size={16} /> {editing ? 'Stop editing' : 'Edit transcription'}</button>
        <button className="action-button reprocess-action" disabled={!['needs_review', 'failed'].includes(document.status)} onClick={onReprocess}><RefreshCw size={16} /> Request reprocessing</button>
        {isAdmin && <button className="action-button reject-action" onClick={onReject}><X size={16} /> Reject document</button>}
        {isAdmin && document.status === 'needs_review' && <label className="confirm-review"><input type="checkbox" checked={reviewConfirmed} onChange={(event) => setReviewConfirmed(event.target.checked)} /><span>I reviewed the complete original document and compared every source page.</span></label>}
      </div>
    </aside>

    <section className="transcription-panel"><div className="transcription-heading"><div><span className="eyebrow">PAGE {pageData?.pageNumber || page} · SOURCE TRANSCRIPTION</span><h3>{editing ? 'Edit verified transcription' : 'Extracted content'}</h3></div><span className={`confidence ${pageData?.confidence && pageData.confidence < 85 ? 'confidence-low' : ''}`}><span />{pageData?.confidence ?? '—'}% confidence</span></div>{editing ? <><textarea value={text} onChange={(event) => setText(event.target.value)} aria-label="Edit verified transcription" /><div className="transcription-actions"><span>Corrections are saved with your user identity, time and previous text.</span><button className="button-save" onClick={onSave}>Save correction</button></div></> : <div className="transcription-text"><p>{(pageData?.verifiedText || pageData?.rawText || text || 'No transcription is available for this page yet.').split('\n').map((line, index) => <span key={`${line}-${index}`}>{line || '\u00a0'}<br /></span>)}</p></div>}</section>
  </div>;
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
  const maxBytes = 20 * 1024 * 1024;
  function acceptFile(candidate?: File) {
    if (!candidate) return;
    const permitted = /\.(pdf|docx|txt|png|jpe?g|webp)$/i.test(candidate.name);
    if (!permitted) { window.alert('Choose a PDF, DOCX, TXT, PNG, JPG or WEBP document.'); return; }
    if (candidate.size > maxBytes) { window.alert('This engine currently accepts files up to 20 MB.'); return; }
    setFile(candidate);
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="upload-title"><div className="modal-head"><div><span className="eyebrow">SECURE ENGINE INTAKE</span><h2 id="upload-title">Upload document</h2></div><button className="icon-button" onClick={onClose} aria-label="Close upload"><X size={20} /></button></div><p className="modal-intro">Your document enters a private review queue. Uploading does not approve or publish it.</p>
    <label className="form-label" htmlFor="document-category">Document category</label><select id="document-category" value={category} disabled={categoryLocked} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select>
    <div className={`file-drop ${dragging ? 'file-drop-active' : ''} ${file ? 'file-selected' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); acceptFile(event.dataTransfer.files[0]); }} onClick={() => document.getElementById('upload-input')?.click()}><input id="upload-input" type="file" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp" hidden onChange={(event) => acceptFile(event.target.files?.[0])} />{file ? <><span className="file-drop-icon"><FileText size={22} /></span><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(2)} MB · Ready to submit</small></> : <><span className="file-drop-icon"><Upload size={22} /></span><strong>Drop a file here or browse</strong><small>PDF, DOCX, TXT, JPG, PNG or WEBP · up to 20 MB</small></>}</div>
    <div className="privacy-note"><ShieldCheck size={16} /><span>Source bytes stay private. A document is not sent to Fire Counsel until an engine administrator approves it.</span></div>{busy && <div className="upload-progress"><LoaderCircle size={15} className="spin" /><span>{progress || 'Preparing secure upload…'}</span></div>}<div className="modal-actions"><button className="button-outline" onClick={onClose}>Cancel</button><button className="button-primary" disabled={!file || busy} onClick={onSubmit}>{busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />} {busy ? 'Submitting…' : 'Upload for processing'}</button></div></section></div>;
}
