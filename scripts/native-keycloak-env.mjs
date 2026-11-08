// The opt-in lab never inherits provider credentials or Node/Java overrides.
// Keycloak's Windows batch launcher requires OS=Windows_NT to locate itself.
const allowed=new Set(['SYSTEMROOT','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE']);
export function nativeLabEnvironment(source=process.env){
 return {...Object.fromEntries(Object.entries(source).filter(([key])=>allowed.has(key.toUpperCase()))),OS:'Windows_NT'};
}
