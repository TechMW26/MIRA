export function getDesktopPermissionSequence(platform) {
  const microphone = { id: 'microphone', title: 'Microphone' };
  if (platform !== 'darwin') return [microphone];
  return [microphone, { id: 'screen-capture', title: 'Screen Recording' }, { id: 'accessibility', title: 'Accessibility' }];
}
