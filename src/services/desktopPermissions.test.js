import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareLegacyMacAccess } from './desktopPermissions.js';

test('legacy Mac shells request only the missing permission at the point of use', async () => {
  const requested = [];
  const bridge = { platform: 'darwin', bridgeVersion: 16, getPermissionStatus: async () => ({accessibility: true}),
    requestPermission: async permission => { requested.push(permission); return { screenCapture: 'denied' }; } };
  await assert.rejects(prepareLegacyMacAccess(bridge, ['accessibility', 'screen-capture']), /Screen Recording/);
  assert.deepEqual(requested, ['screen-capture']);
  await prepareLegacyMacAccess({...bridge, bridgeVersion: 17, getPermissionStatus: assert.fail}, ['accessibility']);
  await prepareLegacyMacAccess({...bridge, platform: 'win32', getPermissionStatus: assert.fail}, ['accessibility']);
});
