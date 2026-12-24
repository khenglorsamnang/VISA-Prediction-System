import { api } from "./pageUtils.js";
import {
  clearSettingsCacheScope,
  getSettingsCacheScope,
  setSettingsCacheScope as setSettingsCacheScopeState,
} from "./settingsCacheState.js";
let preferencesCache = null;
let preferencesRequest = null;
let globalCache = null;
let globalRequest = null;
let systemCache = null;
let systemRequest = null;
let backupsCache = null;
let backupsRequest = null;
const cacheGeneration = {
  preferences: 0,
  global: 0,
  system: 0,
  backups: 0,
};

export function setSettingsCacheScope(scope) {
  const nextScope = String(scope || "");
  if (getSettingsCacheScope() === nextScope) return;
  setSettingsCacheScopeState(nextScope);
  for (const key of Object.keys(cacheGeneration)) cacheGeneration[key] += 1;
  preferencesCache = null;
  preferencesRequest = null;
  globalCache = null;
  globalRequest = null;
  systemCache = null;
  systemRequest = null;
  backupsCache = null;
  backupsRequest = null;
}

export function clearSettingsCache() {
  clearSettingsCacheScope();
  for (const key of Object.keys(cacheGeneration)) cacheGeneration[key] += 1;
  preferencesCache = null;
  preferencesRequest = null;
  globalCache = null;
  globalRequest = null;
  systemCache = null;
  systemRequest = null;
  backupsCache = null;
  backupsRequest = null;
}

export function fetchSettingsPreferences() {
  if (preferencesCache) return Promise.resolve(preferencesCache);
  if (preferencesRequest) return preferencesRequest;
  const requestScope = getSettingsCacheScope();
  const requestGeneration = cacheGeneration.preferences;
  preferencesRequest = api
    .get("/settings/preferences")
    .then(({ data }) => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.preferences === requestGeneration
      )
        preferencesCache = data;
      return data;
    })
    .finally(() => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.preferences === requestGeneration
      )
        preferencesRequest = null;
    });
  return preferencesRequest;
}

export function fetchGlobalSettings() {
  if (globalCache) return Promise.resolve(globalCache);
  if (globalRequest) return globalRequest;
  const requestScope = getSettingsCacheScope();
  const requestGeneration = cacheGeneration.global;
  globalRequest = api
    .get("/settings/global")
    .then(({ data }) => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.global === requestGeneration
      )
        globalCache = data;
      return data;
    })
    .finally(() => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.global === requestGeneration
      )
        globalRequest = null;
    });
  return globalRequest;
}

export function fetchSystemSettings() {
  if (systemCache) return Promise.resolve(systemCache);
  if (systemRequest) return systemRequest;
  const requestScope = getSettingsCacheScope();
  const requestGeneration = cacheGeneration.system;
  systemRequest = api
    .get("/settings/system")
    .then(({ data }) => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.system === requestGeneration
      )
        systemCache = data;
      return data;
    })
    .finally(() => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.system === requestGeneration
      )
        systemRequest = null;
    });
  return systemRequest;
}

export function fetchBackupSettings() {
  if (backupsCache) return Promise.resolve(backupsCache);
  if (backupsRequest) return backupsRequest;
  const requestScope = getSettingsCacheScope();
  const requestGeneration = cacheGeneration.backups;
  backupsRequest = api
    .get("/settings/backups")
    .then(({ data }) => {
      const records = data.backups || [];
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.backups === requestGeneration
      )
        backupsCache = records;
      return records;
    })
    .finally(() => {
      if (
        getSettingsCacheScope() === requestScope &&
        cacheGeneration.backups === requestGeneration
      )
        backupsRequest = null;
    });
  return backupsRequest;
}

export function invalidateSettingsCache(section) {
  if (!section || section === "preferences") {
    preferencesCache = null;
    preferencesRequest = null;
    cacheGeneration.preferences += 1;
  }
  if (!section || section === "global") {
    globalCache = null;
    globalRequest = null;
    cacheGeneration.global += 1;
  }
  if (!section || section === "system") {
    systemCache = null;
    systemRequest = null;
    cacheGeneration.system += 1;
  }
  if (!section || section === "backups") {
    backupsCache = null;
    backupsRequest = null;
    cacheGeneration.backups += 1;
  }
}
