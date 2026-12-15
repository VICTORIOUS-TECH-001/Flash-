import type { EngineDocument, EngineUser } from '../types';

export type EngineSession = { user: EngineUser; demo: boolean };
export type EngineHealth = { status: 'ok' | 'degraded'; checks: Record<string, { status: string; code?: string; errorType?: string; missing?: string[] }> };
export type IntegrationStatus = { fireCounsel: boolean; drive: boolean; gmail: boolean; driveIncludeSubfolders: boolean };
export type DriveSyncSummary = { configured: boolean; foldersScanned: number; filesSeen: number; imported: number; skipped: number; errors: number; documentsQueued: string[] };
export type ProviderSetting = { id: string; provider: 'anthropic' | 'gemini' | 'openai_compatible'; displayName: string; model: string; baseUrl: string | null; enabled: boolean; allowPaid: boolean; keyConfigured: boolean };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: { ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...init?.headers },
  });
  const body = await response.json().catch(() => ({})) as { error?: { message?: string } | string; requestId?: string };
  if (!response.ok) {
    const message = typeof body.error === 'string' ? body.error : body.error?.message;
    const requestId = body.requestId || response.headers.get('X-Request-Id');
    throw new Error(`${message || `Request failed (${response.status})`}${requestId ? ` (Reference: ${requestId})` : ''}`);
  }
  return body as T;
}

export const api = {
  async health(): Promise<EngineHealth> {
    const response = await fetch('/health', { credentials: 'include' });
    const body = await response.json().catch(() => null) as EngineHealth | null;
    if (!body?.status || !body.checks) throw new Error(`Health check could not be read (${response.status}).`);
    return body;
  },
  async setupStatus(): Promise<{ bootstrapAvailable: boolean; blocker: 'admin_password_missing' | null }> {
    const result = await request<{ data: { bootstrapAvailable: boolean; blocker: 'admin_password_missing' | null } }>('/api/auth/setup-status');
    return result.data;
  },

  async login(email: string, password: string): Promise<EngineSession> {
    const result = await request<{ data: { user: EngineUser } }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    return { user: result.data.user, demo: false };
  },
  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST', body: '{}' });
  },
  async createInvitation(input: { email: string; displayName: string; role: 'engine_admin' | 'editor' }): Promise<{ inviteUrl: string; email: string; expiresAt: string }> {
    const result = await request<{ data: { inviteUrl: string; email: string; expiresAt: string } }>('/api/auth/invitations', { method: 'POST', body: JSON.stringify(input) });
    return result.data;
  },
  async acceptInvitation(token: string, password: string): Promise<EngineUser> {
    const result = await request<{ data: { user: EngineUser } }>('/api/auth/accept-invitation', { method: 'POST', body: JSON.stringify({ token, password }) });
    return result.data.user;
  },
  async session(): Promise<EngineSession> {
    return request<EngineSession>('/api/auth/me');
  },
  async documents(): Promise<EngineDocument[]> {
    const data = await request<{ data: EngineDocument[] }>('/api/documents');
    return data.data;
  },
  async document(id: string): Promise<EngineDocument> {
    const result = await request<{ data: EngineDocument }>(`/api/documents/${encodeURIComponent(id)}`);
    return result.data;
  },
  async upload(file: File, category: string): Promise<EngineDocument> {
    const form = new FormData();
    form.set('file', file);
    form.set('category', category);
    const result = await request<{ data: EngineDocument }>('/api/documents', { method: 'POST', body: form });
    return result.data;
  },
  async startProcessing(id: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/start`, { method: 'POST', body: '{}' });
  },
  async integrationStatus(): Promise<IntegrationStatus> {
    const result = await request<{ data: IntegrationStatus }>('/api/integrations/status');
    return result.data;
  },
  async syncGoogleDrive(): Promise<DriveSyncSummary> {
    const result = await request<{ data: DriveSyncSummary }>('/api/integrations/google-drive/sync', { method: 'POST', body: '{}' });
    return result.data;
  },
  async sourceUrl(id: string): Promise<string> {
    return `/api/documents/${encodeURIComponent(id)}/source`;
  },
  async updateMetadata(id: string, subject: string, level: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/metadata`, { method: 'PATCH', body: JSON.stringify({ subject, level }) });
  },
  async updateTranscription(id: string, text: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/transcription`, {
      method: 'PUT', body: JSON.stringify({ text }),
    });
  },
  async approve(id: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({ reviewConfirmed: true }) });
  },
  async retryHandoff(id: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/retry-handoff`, { method: 'POST', body: '{}' });
  },
  async providers(): Promise<ProviderSetting[]> {
    const result = await request<{ data: ProviderSetting[] }>('/api/providers');
    return result.data;
  },
  async addProvider(input: { provider: ProviderSetting['provider']; displayName: string; model: string; apiKey: string; baseUrl?: string; allowPaid: boolean }): Promise<void> {
    await request('/api/providers', { method: 'POST', body: JSON.stringify(input) });
  },
  async testProvider(): Promise<{ provider: string; model: string; latencyMs: number }> {
    const result = await request<{ data: { provider: string; model: string; latencyMs: number } }>('/api/providers/test', { method: 'POST', body: '{}' });
    return result.data;
  },
  async removeProvider(id: string): Promise<void> {
    await request(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  async reject(id: string, reason: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/reject`, {
      method: 'POST', body: JSON.stringify({ reason }),
    });
  },
  async reprocess(id: string): Promise<void> {
    await request(`/api/documents/${encodeURIComponent(id)}/reprocess`, { method: 'POST', body: '{}' });
  },
};
