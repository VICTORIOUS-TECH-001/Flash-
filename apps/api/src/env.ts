export type EngineBindings = {
  DATABASE_URL?: string;
  CREDENTIAL_ENCRYPTION_KEY?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  FIRE_COUNSEL_API_BASE_URL?: string;
  FIRE_COUNSEL_API_SECRET?: string;
  FIRE_COUNSEL_INTAKE_PATH?: string;
  GMAIL_SENDER?: string;
  GMAIL_NOTIFY_TO?: string;
  ENGINE_PUBLIC_URL?: string;
  GMAIL_OAUTH_CLIENT_ID?: string;
  GMAIL_OAUTH_CLIENT_SECRET?: string;
  GMAIL_OAUTH_REFRESH_TOKEN?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_REFRESH_TOKEN?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_DRIVE_FOLDER_IDS?: string;
  GOOGLE_DRIVE_DEFAULT_CATEGORY?: string;
  GOOGLE_DRIVE_INCLUDE_SUBFOLDERS?: string;
  MAX_DOCUMENT_MB?: string;
  MAX_DOCUMENT_PAGES?: string;
  APP_ENV?: string;
  MOCK_PROVIDERS?: string;
  MOCK_FIRE_COUNSEL?: string;
  TEST_FETCH?: typeof fetch;
  ALLOWED_ORIGINS?: string;
  DEMO_MODE?: string;
  DOCUMENTS: R2Bucket;
  DOCUMENT_QUEUE: Queue<ProcessingMessage>;
  ASSETS?: Fetcher;
  DB?: unknown;
};

export type ProcessingMessage = {
  documentId: string;
  attempt: number;
  requestedAt: string;
};

export type WorkerContext = { Bindings: EngineBindings };
