function wavFile(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const bytesPerFrame = channels.length * 2;
  const dataBytes = buffer.length * bytesPerFrame;
  const bytes = new DataView(new ArrayBuffer(44 + dataBytes));
  const writeTag = (offset, tag) => {
    for (let index = 0; index < tag.length; index++) bytes.setUint8(offset + index, tag.charCodeAt(index));
  };

  writeTag(0, 'RIFF');
  bytes.setUint32(4, 36 + dataBytes, true);
  writeTag(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, channels.length, true);
  bytes.setUint32(24, buffer.sampleRate, true);
  bytes.setUint32(28, buffer.sampleRate * bytesPerFrame, true);
  bytes.setUint16(32, bytesPerFrame, true);
  bytes.setUint16(34, 16, true);
  writeTag(36, 'data');
  bytes.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let index = 0; index < buffer.length; index++) {
    for (const channel of channels) {
      const sample = Math.max(-1, Math.min(1, channel[index]));
      bytes.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
      offset += 2;
    }
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

export function setupRecorder({ setBusy, decode, onTake }) {
  const button = document.querySelector('#record');
  const status = document.querySelector('#record-status');
  const download = document.querySelector('#download');
  let current;
  let takeUrl;

  function show(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function release(session) {
    clearTimeout(session.timer);
    session.stream?.getTracks().forEach(track => track.stop());
  }

  function finish(session, message) {
    release(session);
    if (current !== session) return;
    current = undefined;
    setBusy(false);
    button.disabled = false;
    button.textContent = 'Record clip';
    show(message);
  }

  async function save(session, chunks) {
    release(session);
    if (current !== session) return;
    button.disabled = true;
    show('Preparing recording…');
    try {
      const recording = new Blob(chunks, { type: session.recorder.mimeType });
      if (!recording.size) throw new Error('Empty recording');
      const buffer = await decode(await recording.arrayBuffer());
      if (current !== session) return;
      const url = URL.createObjectURL(wavFile(buffer));
      if (takeUrl) URL.revokeObjectURL(takeUrl);
      takeUrl = url;
      download.href = url;
      download.parentElement.hidden = false;
      onTake(buffer);
      finish(session, 'Recording ready in this tab.');
    } catch {
      finish(session, 'Could not save the recording. Try again.');
    }
  }

  async function start() {
    const session = {};
    current = session;
    button.disabled = true;
    setBusy(true);
    show('Waiting for microphone permission…');
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current !== session) {
        release(session);
        return;
      }
      const chunks = [];
      session.recorder = new MediaRecorder(session.stream);
      session.recorder.ondataavailable = event => chunks.push(event.data);
      session.recorder.onstop = () => void save(session, chunks);
      session.recorder.onerror = () => finish(session, 'Recording failed. Try again.');
      session.recorder.start();
      session.timer = setTimeout(() => session.recorder.stop(), 15_000);
      button.disabled = false;
      button.textContent = 'Stop recording';
      show('Recording…');
    } catch (error) {
      finish(session, error.name === 'NotAllowedError' ? 'Microphone permission denied.' : 'Microphone unavailable.');
    }
  }

  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    button.hidden = true;
    return;
  }

  button.addEventListener('click', () => {
    if (current?.recorder?.state === 'recording') {
      button.disabled = true;
      clearTimeout(current.timer);
      current.recorder.stop();
    } else if (!current) {
      void start();
    }
  });

  window.addEventListener('pagehide', () => {
    if (current) finish(current, 'Recording stopped.');
  });
}
