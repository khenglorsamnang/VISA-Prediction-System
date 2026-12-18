let settingsCacheScope = "";

export function getSettingsCacheScope() {
  return settingsCacheScope;
}

export function setSettingsCacheScope(scope) {
  settingsCacheScope = String(scope || "");
}

export function clearSettingsCacheScope() {
  settingsCacheScope = "";
}
