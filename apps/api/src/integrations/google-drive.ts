import type { EngineBindings } from '../env';

/** Scheduled Drive polling entry point. Until Drive OAuth/folder configuration is
 * present it is a safe no-op. The service deliberately does not move or delete Drive
 * originals. File ingestion is implemented behind this function in the next stage. */
export async function pollDriveSources(env: EngineBindings): Promise<void> {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON || !env.GOOGLE_DRIVE_FOLDER_IDS) return;
  // Keep the scheduled worker safe until the owner has configured and tested the
  // service account, folder scopes and Drive API permissions. No OAuth value is logged.
  console.info('Drive polling is configured but intake is not enabled until folder verification is complete.');
}
