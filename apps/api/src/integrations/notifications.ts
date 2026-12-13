import type { EngineBindings } from '../env';
import { sendGmailNotice } from './gmail';

export type AdminNotificationEvent = 'upload_received' | 'review_ready' | 'processing_failed' | 'fire_counsel_received' | 'fire_counsel_failed' | 'fire_counsel_decision';

const subjects: Record<AdminNotificationEvent, string> = {
  upload_received: 'A document entered the review workspace',
  review_ready: 'A document is ready for admin review',
  processing_failed: 'Document processing needs attention',
  fire_counsel_received: 'Fire Counsel received a pending-review submission',
  fire_counsel_failed: 'Fire Counsel submission needs a retry',
  fire_counsel_decision: 'Fire Counsel updated a document decision',
};

/** Send status-only mail. Never include source text, provider output, tokens or signed URLs. */
export async function notifyEngineAdmins(env: EngineBindings, event: AdminNotificationEvent, input: { title: string; documentId: string; status: string; source?: string; detail?: string }): Promise<boolean> {
  const recipients = (env.GMAIL_NOTIFY_TO || '').split(',').map((email) => email.trim()).filter(Boolean);
  if (!recipients.length) return false;
  const origin = env.ENGINE_PUBLIC_URL?.replace(/\/$/, '');
  const details = [
    `Document: ${input.title.slice(0, 200)}`,
    `Document ID: ${input.documentId}`,
    `Status: ${input.status}`,
    ...(input.source ? [`Source: ${input.source}`] : []),
    ...(input.detail ? [`Details: ${input.detail.slice(0, 300)}`] : []),
    ...(origin ? [`Open workspace: ${origin}`] : []),
    '', 'This notice contains workflow status only; sign in to the private engine to inspect the source and review history.',
  ].join('\n');
  try {
    const outcomes = await Promise.all(recipients.map((to) => sendGmailNotice(env, { to, subject: `Fire Counsel Engine: ${subjects[event]}`, text: details })));
    return outcomes.every(Boolean);
  } catch {
    // Mail is ancillary and must never roll back intake, processing or decisions.
    return false;
  }
}
