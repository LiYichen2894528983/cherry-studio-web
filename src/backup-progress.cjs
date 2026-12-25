'use strict';
const { randomUUID } = require('node:crypto');
const { HttpError } = require('./http.cjs');

function createBackupProgress() {
  let current;
  let restart;
  let pendingRestart = false;

  function update(phase, loaded, total, unit = 'bytes', detail) {
    if (!current || current.state !== 'running') return;
    const validTotal = Number.isFinite(total) && total > 0 ? total : null;
    const validLoaded = Number.isFinite(loaded) && loaded >= 0 ? loaded : 0;
    current = { ...current, phase, loaded: validLoaded, total: validTotal, unit, detail };
  }

  async function run(kind, id, operation) {
    if (current?.state === 'running' || pendingRestart) throw new HttpError(409, '已有备份或恢复任务正在运行');
    current = { id: id || randomUUID(), kind, state: 'running', phase: 'preparing', loaded: 0, total: null };
    restart = undefined;
    try {
      const result = await operation();
      if (restart) {
        pendingRestart = true;
        current = { ...current, state: 'restarting', phase: 'restarting', loaded: 100, total: 100, unit: 'percent' };
      } else {
        current = { ...current, state: 'completed', phase: 'completed', loaded: 100, total: 100, unit: 'percent' };
      }
      return { result, restart };
    } catch (error) {
      current = { ...current, state: 'failed', phase: 'failed' };
      // A staged restore must still be promoted if the official code requested relaunch.
      if (restart) {
        pendingRestart = true;
        setTimeout(restart, 1000);
      }
      throw error;
    }
  }

  return {
    run, update,
    status(id) { return current && current.id === id ? current : { id, state: 'idle' }; },
    activeStatus() { return current?.state === 'running' ? current : { state: 'idle' }; },
    native(channel, data) {
      if (!data || !['backup-progress', 'restore-progress'].includes(channel)) return;
      update(channel === 'backup-progress' ? 'creating' : 'restoring', data.progress, data.total ?? 100, 'percent', data.stage);
    },
    deferRestart(callback) {
      if (!current?.kind.includes('restore') || current.state !== 'running') return callback();
      restart = callback;
    }
  };
}

module.exports = { createBackupProgress };
