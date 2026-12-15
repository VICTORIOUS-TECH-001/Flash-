export type EngineRole = 'engine_admin' | 'editor';
export type DocumentStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'needs_review'
  | 'engine_approved'
  | 'handoff_pending'
  | 'sent_to_counsel'
  | 'counsel_approved'
  | 'rejected'
  | 'failed';

export type DocumentPage = {
  pageNumber: number;
  rawText: string;
  verifiedText: string;
  confidence: number | null;
  flags: string[];
  extractionStatus?: 'extracted' | 'pending';
  imageUrl?: string | null;
};

export type EngineDocument = {
  id: string;
  title: string;
  category: string;
  source: 'Website' | 'Google Drive';
  status: DocumentStatus;
  progress: number;
  submittedAt: string;
  pageCount: number;
  subject: string;
  level: string;
  quality: 'Good' | 'Review' | 'Unknown';
  rawText: string;
  verifiedText: string;
  flags: string[];
  pages: DocumentPage[];
  events?: Array<{ eventType: string; message: string; actorId: string | null; details?: Record<string, unknown>; createdAt: string }>;
  qualityReport?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  revisions?: Array<{ pageNumber: number; oldText: string; newText: string; actorId: string; reason: string | null; createdAt: string }>;
};

export type EngineUser = {
  id: string;
  name: string;
  email: string;
  role: EngineRole;
};
