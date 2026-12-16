// Active conversation audio goes to ElevenLabs. Wake-word audio remains local.
import { strengthenMiraEchoCancellation } from './voiceEcho.js'
import { getVoiceSession } from './voiceAgent.js'
import { primeMiraAudio, confirmMiraAudio, prepareMiraAudioCapture, createMiraAudioCapture } from './microphoneCapture.js'
export async function startMiraConversationRecognition({ signal, onResult, onPartial, onError, getToken = async () => (await getVoiceSession(signal, {}, 'scribe')).recognitionToken }) {
  let stream, socket, source, highpass, processor, stopped = false, rejectStartup, timeout
  let level = 0
  const context = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 })
  void primeMiraAudio(context)
  let connected = false, queuedSamples = 0
  const leadIn = []
  const stop = () => {
    if (stopped) return
    stopped = true
    leadIn.length = 0
    signal?.removeEventListener('abort', stop)
    clearTimeout(timeout)
    rejectStartup?.(new DOMException('Voice cancelled', 'AbortError'))
    if (socket) { socket.onclose = null; socket.onerror = null; socket.onmessage = null; socket.close() }
    processor?.close()
    source?.disconnect()
    highpass?.disconnect()
    stream?.getTracks().forEach(track => track.stop())
    if (context.state !== 'closed') context.close().catch(() => {})
  }
  const check = () => { if (signal?.aborted || stopped) throw new DOMException('Voice cancelled', 'AbortError') }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    check()
    // Download/compile the capture worklet while permission and token acquisition
    // are pending, instead of adding another round trip after socket startup.
    const workletReady = prepareMiraAudioCapture(context)
    // Attach rejection handlers immediately while microphone permission is pending.
    const audioReady = workletReady.then(useWorklet => ({ useWorklet }), error => ({ error }))
    const tokenReady = getToken().then(token => ({ token }), error => ({ error }))
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false }, video: false })
    if (stopped) stream.getTracks().forEach(track => track.stop())
    check()
    await Promise.all([strengthenMiraEchoCancellation(stream), confirmMiraAudio(context, signal)])
    check()
    const { useWorklet, error: audioError } = await audioReady
    if (audioError) throw audioError
    check()
    const send = samples => {
      if (stopped || socket?.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount > 256000) { stop(); onError(new Error('Voice connection is too slow. Please reconnect.')); return }
      const buffer = new ArrayBuffer(samples.length * 2), view = new DataView(buffer)
      for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true)
      socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: btoa(String.fromCharCode(...new Uint8Array(buffer))), sample_rate: context.sampleRate }))
    }
    processor = createMiraAudioCapture(context, useWorklet, samples => {
      if (stopped) return
      level = Math.min(1, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / (samples.length || 1)) * 5)
      if (connected) return send(samples)
      // After voice activation only: retain a short in-memory lead-in so a
      // quick first question isn't clipped while the socket is handshaking.
      leadIn.push(samples); queuedSamples += samples.length
      while (queuedSamples > context.sampleRate * 2) queuedSamples -= leadIn.shift().length
    })
    source = context.createMediaStreamSource(stream)
    highpass = context.createBiquadFilter()
    highpass.type = 'highpass'; highpass.frequency.value = 80; highpass.Q.value = 0.707
    source.connect(highpass); highpass.connect(processor.node); processor.node.connect(context.destination)
    const { token, error: tokenError } = await tokenReady
    if (tokenError) throw tokenError
    if (!token) throw new Error('Multilingual recognition is unavailable. Please try again.')
    check()
    // No language_code: Scribe detects the spoken language automatically.
    const params = new URLSearchParams({ token, model_id: 'scribe_v2_realtime', audio_format: `pcm_${context.sampleRate}`, commit_strategy: 'vad', vad_silence_threshold_secs: '0.3', filter_background_audio: 'true' })
    socket = new WebSocket(`wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`)
    await new Promise((resolve, reject) => {
      rejectStartup = reject
      timeout = setTimeout(() => reject(new Error('Voice connection timed out. Please try again.')), 15000)
      const fail = () => {
        const error = new Error('Voice connection interrupted. Please restart voice.')
        if (rejectStartup) rejectStartup(error)
        else { stop(); onError(error) }
      }
      socket.onerror = fail
      socket.onclose = () => { if (!stopped) fail() }
      socket.onmessage = event => {
        if (stopped) return
        let data
        try { data = JSON.parse(event.data) } catch { return }
        if (data.message_type === 'session_started') {
          clearTimeout(timeout); rejectStartup = null; connected = true
          for (const samples of leadIn) send(samples)
          leadIn.length = 0; resolve()
        }
        else if (data.message_type === 'partial_transcript') onPartial?.(data.text || '')
        else if (data.message_type === 'committed_transcript' && data.text?.trim()) onResult({ text: data.text })
        else if (data.error || /error|exceeded|rate_limited/.test(data.message_type || '')) fail()
      }
    })
    check()
    stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => { if (!stopped) { stop(); onError(new Error('Microphone disconnected.')) } }))
    return { context, stream, stop, getLevel: () => stopped ? 0 : level }
  } catch (error) { stop(); throw error }
}
