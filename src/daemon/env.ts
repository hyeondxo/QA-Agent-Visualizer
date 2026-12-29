// 데몬이 물려받아도 되는 환경 변수. DEBUG나 NODE_OPTIONS 같은 것이 들어오면 화면용 열쇠값과 비밀값이 로그로 새거나 다른 코드가 끼어든다.
const ALLOWED = new Set([
  'HOME', 'PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'TZ',
  // 리눅스에서 창을 띄울 곳
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS',
  // 윈도우에서 프로그램을 띄우는 데 있어야 하는 것
  'SystemRoot', 'windir', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PATHEXT',
]);
const allowed = (name: string): boolean => ALLOWED.has(name) || /^(LC|QAV)_/.test(name);

export function daemonEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => allowed(name)));
}
