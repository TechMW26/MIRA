// Start resume in the click handler, but never await it before requesting the
// microphone. On autoplay-restricted devices capture permission can unlock it.
export function primeMiraAudio(context) {
  return context.resume().then(() => null, error => error)
}

export async function confirmMiraAudio(context, signal) {
  signal?.throwIfAborted()
  if (context.state === 'running') return
  let timer, abort
  try {
    const error = await Promise.race([
      // Retry now that capture is active. A rejected initial attempt is not
      // authoritative once the user has granted permission.
      primeMiraAudio(context),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Your browser paused audio. Click Enable or the microphone to start Mira.')), 2000)
        abort = () => reject(new DOMException('Listening cancelled', 'AbortError'))
        signal?.addEventListener('abort', abort, { once: true })
      }),
    ])
    if (error) throw error
    signal?.throwIfAborted()
  } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort) }
}

// Prefer off-thread capture; older/restricted desktop runtimes may omit AudioWorklet.
export async function prepareMiraAudioCapture(context) {
  if (context.audioWorklet?.addModule && typeof AudioWorkletNode !== 'undefined') {
    try {
      await context.audioWorklet.addModule('/audio/mira-capture-worklet.js')
      return true
    } catch (error) {
      if (typeof context.createScriptProcessor !== 'function') throw error
    }
  }
  if (typeof context.createScriptProcessor !== 'function') {
    throw new Error('Audio capture is unavailable. Please update MIRA or use a supported browser over HTTPS.')
  }
  return false
}

export function createMiraAudioCapture(context, useWorklet, onSamples) {
  const node = useWorklet ? new AudioWorkletNode(context, 'mira-capture') : context.createScriptProcessor(2048, 1, 1)
  if (useWorklet) node.port.onmessage = event => onSamples(event.data)
  else node.onaudioprocess = event => {
    // Never route microphone audio to the speakers.
    event.outputBuffer.getChannelData(0).fill(0)
    onSamples(new Float32Array(event.inputBuffer.getChannelData(0)))
  }
  return {
    node,
    close() {
      if (useWorklet) { node.port.onmessage = null; node.port.close() }
      else node.onaudioprocess = null
      node.disconnect()
    },
  }
}
