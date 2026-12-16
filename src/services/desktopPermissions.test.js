import assert from 'node:assert/strict';
import test from 'node:test';
import { getDesktopPermissionSequence } from './desktopPermissions.js';

test('system control requests only permissions used by control and voice', () => {
  assert.deepEqual(
    getDesktopPermissionSequence('darwin').map((item) => item.id),
    ['microphone', 'screen-capture', 'accessibility'],
  );
  assert.deepEqual(
    getDesktopPermissionSequence('win32').map((item) => item.id),
    ['microphone'],
  );
});
