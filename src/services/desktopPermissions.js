import { isDesktopPermissionGranted } from './desktopBridge.js';

// Older installed shells load the current web UI but expect the renderer to
// request Mac permissions. New shells handle the same requests natively.
export async function prepareLegacyMacAccess(bridge, permissions, checkActive = () => {}) {
  if (bridge?.platform !== 'darwin' || bridge.bridgeVersion >= 17) return;
  if (!bridge.getPermissionStatus || !bridge.requestPermission) {
    throw new Error('Update MIRA Desktop to use this feature.');
  }
  let status = await bridge.getPermissionStatus();
  for (const permission of permissions) {
    checkActive();
    if (isDesktopPermissionGranted(permission, status)) continue;
    status = await bridge.requestPermission(permission);
    checkActive();
    if (!isDesktopPermissionGranted(permission, status)) {
      const name = permission === 'accessibility' ? 'Accessibility' : 'Screen Recording';
      throw new Error('Allow ' + name + ' for MIRA in System Settings, then try again.');
    }
  }
}
