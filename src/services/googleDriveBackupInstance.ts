/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db } from '../db/sqlite-simulation.ts';
import { dailyLocalSync } from './dailyLocalSyncService.ts';
import { setSyncPausedForRestore } from './syncService.ts';
import { createGoogleDriveBackupService } from './googleDriveBackupService.ts';

export const googleDriveBackup = createGoogleDriveBackupService({
  getState: () => db.getRawState(),
  getPrefs: () => db.getSharedPreferences(),
  savePrefs: (patch) => {
    db.saveSharedPreferences(patch);
  },
  getPendingOutboxEvents: async () => {
    const all = await db.getSyncOutboxEvents();
    return all.filter((e) => e.status === 'pending' || e.status === 'failed');
  },
  getAllOutboxEvents: () => db.getSyncOutboxEvents(),
  markOutboxSynced: async (eventIds) => {
    for (const id of eventIds) {
      await db.markOutboxEventStatus(id, 'sent', null);
    }
  },
  getCurrentDeviceSeq: () => db.getCurrentDeviceSeq(),
  saveLocalSafetySnapshot: (snapshot) => dailyLocalSync.savePreRestoreSafetySnapshot(snapshot),
  applyAtomicRestore: (nextState) => db.replaceStateAtomic(nextState),
  setWritesPaused: (paused) => db.setWritesPausedForRestore(paused),
  setSyncPaused: (paused) => setSyncPausedForRestore(paused),
  flushPendingWrites: () => db.flushPendingWrites(),
  hasCloudAccountLinked: () => Boolean(db.getSharedPreferences().cloud_store_id),
});
