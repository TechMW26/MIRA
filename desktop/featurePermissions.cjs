'use strict';

const mediaLabels = { audio: 'microphone', video: 'camera' };

function requestedAccess(permission, details) {
  if (permission === 'geolocation') return ['location'];
  if (permission === 'display-capture') return ['screen'];
  if (permission !== 'media') return [];
  const types = details.mediaTypes || [details.mediaType];
  if (!Array.isArray(types) || !types.every(type => Object.hasOwn(mediaLabels, type))) return [];
  return [...new Set(types.map(type => mediaLabels[type]))];
}

// Each MIRA window owns its grants until a full navigation or renderer exit.
// A status check never opens a prompt or grants a new capability.
function createFeaturePermissions({ trusted, ask }) {
  const documents = new WeakMap();
  function attach(contents) {
    const reset = () => documents.set(contents, { grants: new Set(), pending: new Map() });
    reset();
    contents.on('did-start-navigation', (_event, _url, inPage, mainFrame) => {
      if (mainFrame && !inPage) reset();
    });
    contents.on('render-process-gone', reset);
    contents.once('destroyed', () => documents.delete(contents));
  }

  function allowedFrame(contents, origin, details) {
    return documents.has(contents) && !contents.isDestroyed() && details.isMainFrame !== false &&
      trusted(contents.getURL()) && trusted(origin) && new URL(contents.getURL()).origin === new URL(origin).origin;
  }

  function check(contents, permission, origin, details = {}) {
    if (!allowedFrame(contents, origin || details.requestingUrl, details)) return false;
    const access = requestedAccess(permission, details);
    return access.length > 0 && access.every(key => documents.get(contents).grants.has(key));
  }

  async function request(contents, permission, details = {}) {
    if (!allowedFrame(contents, details.requestingUrl, details)) return false;
    const access = requestedAccess(permission, details);
    if (!access.length) return false;
    const doc = documents.get(contents);
    for (const key of access) {
      if (documents.get(contents) !== doc) return false;
      if (doc.grants.has(key)) continue;
      if (!doc.pending.has(key)) {
        doc.pending.set(key, Promise.resolve().then(() => documents.get(contents) === doc && ask(contents, key))
          .finally(() => doc.pending.delete(key)));
      }
      if (!await doc.pending.get(key) || documents.get(contents) !== doc) return false;
      doc.grants.add(key);
    }
    return true;
  }
  return { attach, check, request };
}

module.exports = { createFeaturePermissions };
