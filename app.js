import { setupRecorder } from './recorder.js';

const REPO = 'https://raw.githubusercontent.com/CatlordReal/BarelyKnowHer/main/';
const SYNC_INTERVAL = 10_000;
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const recognitionClass = window.SpeechRecognition ?? window.webkitSpeechRecognition;

const playButton = document.querySelector('#play');
const listenButton = document.querySelector('#listen');
const listenLabel = listenButton.querySelector('span');
const activity = document.querySelector('#activity');
const listeningStatus = document.querySelector('#listening');
const syncStatus = document.querySelector('#sync');
const privacy = document.querySelector('#privacy');
const recognition = recognitionClass ? new recognitionClass() : null;
const recordButton = document.querySelector('#record');
const importClip = document.querySelector('#import-clip');
const skipReadme = document.querySelector('#skip-readme');
const playbackSpeed = document.querySelector('#playback-speed');
const speedValue = document.querySelector('#playback-speed-value');
const replayButton = document.querySelector('#replay');
const saveButton = document.querySelector('#save-log');
const clearButton = document.querySelector('#clear-log');
const transcriptList = document.querySelector('#transcript-list');
const transcriptEmpty = document.querySelector('#transcript-empty');
const log = [];
const playbackQueue = [];
const audioContextClass = window.AudioContext ?? window.webkitAudioContext;
const phrase = 'I barely know her!';
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

let excludedWords;
let rhymeWords;
let syncing = false;
let wantListening = false;
let recognitionActive = false;
let restartTimer;
let audioContext;
let audioResume;
let clipPromise;
let defaultClipPromise;
let playing = false;
let recording = false;
let localTake;
let retryClipAfter = 0;
let lastMatch;

function words(text) {
  return text.normalize('NFKC').toLowerCase().replaceAll('’', "'")
    .match(/\p{L}+(?:'\p{L}+)*/gu) ?? [];
}

function exclusions(markdown) {
  const marker = /^The list is below:\s*$/im.exec(markdown);
  if (!marker) throw new Error('README list heading missing');
  const list = markdown.slice(marker.index + marker[0].length);
  const joined = list.replace(/\(\s*-\s*\)|(?<=\p{L})-(?=\p{L})/gu, '');
  return new Set(words(joined));
}

async function read(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function syncReadme() {
  if (syncing) return;
  syncing = true;
  try {
    const url = isLocal ? './README.md' : `${REPO}README.md?v=${Math.floor(Date.now() / SYNC_INTERVAL)}`;
    const response = await read(url, { cache: 'no-store' });
    excludedWords = exclusions(await response.text());
    syncStatus.textContent = 'README up to date';
  } catch {
    syncStatus.textContent = excludedWords ? 'Using last loaded README' : 'README unavailable';
  } finally {
    syncing = false;
    updateControls();
  }
}

function microphoneStatus(message) {
  listeningStatus.textContent = message;
  listeningStatus.hidden = !message;
}

function startRecognition() {
  if (!wantListening || playing || recording || recognitionActive) return;
  try {
    recognition.start();
    recognitionActive = true;
  } catch {
    stopListening('Could not start the microphone. Try again.');
  }
}

function scheduleRecognition(delay) {
  clearTimeout(restartTimer);
  if (wantListening) restartTimer = setTimeout(startRecognition, delay);
}

function setListening(active) {
  wantListening = active;
  listenButton.dataset.active = String(active);
  listenLabel.textContent = active ? 'Stop listening' : 'Start listening';
  updateControls();
}

function stopListening(message = '') {
  setListening(false);
  clearTimeout(restartTimer);
  if (recognitionActive) recognition.abort();
  microphoneStatus(message);
}

function updateControls() {
  listenButton.disabled = recording ||
    (!wantListening && (!recognition || !rhymeWords || (skipReadme.checked && !excludedWords)));
  playButton.disabled = recording;
  replayButton.disabled = recording || !lastMatch;
  saveButton.disabled = clearButton.disabled = !log.length;
}

function unlockAudio() {
  if (!audioContextClass) return;
  audioContext ??= new audioContextClass();
  if (audioContext.state !== 'running') {
    audioResume = audioContext.resume().then(() => true, () => false);
  }
}

async function decodeClip(url, options) {
  const response = await read(url, options);
  return audioContext.decodeAudioData(await response.arrayBuffer());
}

function defaultClip() {
  if (!audioContext) return null;
  defaultClipPromise ??= decodeClip('./default-clip.wav').catch(() => {
    defaultClipPromise = undefined;
    return null;
  });
  return defaultClipPromise;
}

async function downloadClip() {
  for (const extension of ['wav', 'mp3']) {
    try {
      return await decodeClip(`./barely-know-her.${extension}`, { cache: 'no-store' });
    } catch {
      // A missing or unsupported recording falls back to the next source.
    }
  }
  retryClipAfter = Date.now() + SYNC_INTERVAL;
  return null;
}

function prepareAudio() {
  if (localTake) return Promise.resolve(localTake);
  if (!audioContext || Date.now() < retryClipAfter) return Promise.resolve(null);
  clipPromise ??= downloadClip().then(buffer => {
    if (!buffer) clipPromise = undefined;
    return buffer;
  });
  return clipPromise;
}

function playBuffer(buffer, rate) {
  return new Promise(resolve => {
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(audioContext.destination);
    source.onended = resolve;
    source.start();
  });
}

function speak(text, rate) {
  return new Promise((resolve, reject) => {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      reject(new Error('Browser voice unavailable'));
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = rate;
    const timeout = setTimeout(() => {
      speechSynthesis.cancel();
      reject(new Error('Browser voice timed out'));
    }, 8000);
    utterance.onend = () => {
      clearTimeout(timeout);
      resolve();
    };
    utterance.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('Browser voice unavailable'));
    };
    speechSynthesis.speak(utterance);
  });
}

function spokenMatch(word) {
  return word.replace(/^kilo/u, 'killer ').trim();
}

async function playClips(matches, message, finishedMessage = message) {
  if (recording) return;
  playbackQueue.push({ matches, message, finishedMessage });
  if (playing) return;
  playing = true;
  recordButton.disabled = importClip.disabled = true;
  clearTimeout(restartTimer);
  if (recognitionActive) {
    microphoneStatus('Microphone paused for playback');
    recognition.abort();
  }
  try {
    while (playbackQueue.length) {
      const job = playbackQueue.shift();
      activity.textContent = job.message;
      const buffer = await prepareAudio() ?? await defaultClip();
      const rate = playbackSpeed.valueAsNumber;
      for (const word of job.matches) {
        if (word) await speak(spokenMatch(word), rate).catch(() => {});
        const canPlayBuffer = buffer && (audioContext.state === 'running' ||
          await Promise.race([audioResume, new Promise(resolve => setTimeout(() => resolve(false), 1200))]));
        if (canPlayBuffer) await playBuffer(buffer, rate);
        else await speak(phrase, rate);
      }
      activity.textContent = job.finishedMessage;
    }
  } catch {
    playbackQueue.length = 0;
    activity.textContent = 'Could not play audio. Check your browser voice or add a recording.';
  } finally {
    playing = false;
    recordButton.disabled = importClip.disabled = false;
    scheduleRecognition(300);
  }
}

function addTranscript(text, matches) {
  if (!text) return;
  const timestamp = new Date();
  log.push({ timestamp, text, matches });
  const item = document.createElement('li');
  const time = document.createElement('time');
  time.dateTime = timestamp.toISOString();
  time.textContent = clock.format(timestamp);
  item.append(time, document.createTextNode(text));

  if (matches.length) {
    lastMatch = matches.at(-1);
    const label = document.createElement('strong');
    label.textContent = ` · Match: ${matches.join(', ')}`;
    item.append(label);
  }
  transcriptList.prepend(item);
  transcriptEmpty.hidden = true;
  updateControls();
}

playButton.addEventListener('click', () => {
  unlockAudio();
  void playClips([null], 'Playing clip…', 'Clip played');
});

replayButton.addEventListener('click', () => {
  unlockAudio();
  void playClips([lastMatch], `Replaying “${lastMatch}”…`, `Replayed “${lastMatch}”`);
});

saveButton.addEventListener('click', () => {
  const lines = log.map(({ timestamp, text, matches }) =>
    `[${timestamp.toISOString()}] ${text}${matches.length ? ` (match: ${matches.join(', ')})` : ''}`);
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'barely-know-her-log.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

clearButton.addEventListener('click', () => {
  log.length = 0;
  lastMatch = undefined;
  transcriptList.replaceChildren();
  transcriptEmpty.hidden = false;
  updateControls();
});

setupRecorder({
  setBusy(busy) {
    recording = busy;
    if (busy) {
      stopListening();
      unlockAudio();
    }
    updateControls();
  },
  decode(bytes) {
    return audioContext.decodeAudioData(bytes);
  },
  onTake(buffer) {
    localTake = buffer;
    activity.textContent = 'Using your recording in this tab.';
  },
});

playbackSpeed.addEventListener('input', () => {
  const label = `${playbackSpeed.valueAsNumber}×`;
  speedValue.textContent = label;
  playbackSpeed.setAttribute('aria-valuetext', label);
});
skipReadme.addEventListener('change', updateControls);
updateControls();
if (!recognition) {
  microphoneStatus('Speech recognition unavailable in this browser.');
  privacy.hidden = true;
} else {
  recognition.lang = 'en-US';
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.onstart = () => {
    if (wantListening && !playing) microphoneStatus('Listening…');
  };
  recognition.onend = () => {
    recognitionActive = false;
    if (!playing) scheduleRecognition(300);
  };
  recognition.onerror = ({ error }) => {
    if (error === 'aborted' || error === 'no-speech') return;
    const message = error === 'not-allowed' || error === 'service-not-allowed'
      ? 'Microphone or speech recognition permission denied.'
      : error === 'audio-capture'
        ? 'No microphone available.'
        : 'Speech recognition unavailable. Try again.';
    stopListening(message);
  };
  recognition.onresult = ({ results, resultIndex }) => {
    if (!wantListening || playing) return;
    const matches = [];
    for (let index = resultIndex; index < results.length; index++) {
      if (!results[index].isFinal) continue;
      const transcript = results[index][0].transcript.trim();
      const soundWords = words(transcript.replace(/\bkilo[- ]+kelvin\b/giu, 'kilokelvin'));
      const found = soundWords.filter(word =>
        (rhymeWords.has(word) || word.startsWith('kilo')) &&
        (!skipReadme.checked || (excludedWords && !excludedWords.has(word)))
      );
      addTranscript(transcript, found);
      matches.push(...found);
    }
    if (matches.length) void playClips(matches, `Heard “${matches.join('”, “')}”`);
  };

  listenButton.addEventListener('click', () => {
    if (wantListening) {
      stopListening();
      return;
    }
    setListening(true);
    microphoneStatus('Starting microphone…');
    unlockAudio();
    void prepareAudio();
    startRecognition();
  });

  void read('./er-words.txt')
    .then(response => response.text())
    .then(text => {
      rhymeWords = new Set(text.trim().split(/\s+/u));
      updateControls();
    })
    .catch(() => microphoneStatus('Pronunciation dictionary unavailable.'));
}

void syncReadme();
setInterval(() => {
  if (!document.hidden || wantListening) void syncReadme();
}, SYNC_INTERVAL);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void syncReadme();
});
window.addEventListener('pagehide', () => stopListening());
