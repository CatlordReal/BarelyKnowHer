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

let excludedWords;
let rhymeWords;
let syncing = false;
let wantListening = false;
let recognitionActive = false;
let restartTimer;
let audioContext;
let clipPromise;
let playing = false;
let pendingPlays = 0;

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
    listenButton.disabled = !recognition || !rhymeWords || !excludedWords;
  }
}

function microphoneStatus(message) {
  listeningStatus.textContent = message;
  listeningStatus.hidden = !message;
}

function startRecognition() {
  if (!wantListening || playing || recognitionActive) return;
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
}

function stopListening(message = '') {
  setListening(false);
  clearTimeout(restartTimer);
  if (recognitionActive) recognition.abort();
  microphoneStatus(message);
}

function prepareAudio() {
  if (!audioContext) audioContext = new AudioContext();
  if (!clipPromise) {
    clipPromise = read('./barely-know-her.mp3', { cache: 'no-store' })
      .then(response => response.arrayBuffer())
      .then(bytes => audioContext.decodeAudioData(bytes))
      .catch(error => {
        clipPromise = undefined;
        throw error;
      });
  }
  return clipPromise;
}

function playBuffer(buffer) {
  return new Promise(resolve => {
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    source.onended = resolve;
    source.start();
  });
}

async function playClips(count, message, finishedMessage = message) {
  pendingPlays += count;
  if (playing) return;
  playing = true;
  clearTimeout(restartTimer);
  if (recognitionActive) {
    microphoneStatus('Microphone paused for playback');
    recognition.abort();
  }
  try {
    activity.textContent = message;
    if (audioContext?.state !== 'running') {
      // The button handlers unlock audio with a user gesture.
      if (!audioContext) audioContext = new AudioContext();
      await audioContext.resume();
    }
    const buffer = await prepareAudio();
    while (pendingPlays > 0) {
      pendingPlays--;
      await playBuffer(buffer);
    }
    activity.textContent = finishedMessage;
  } catch (error) {
    pendingPlays = 0;
    activity.textContent = error.message === 'HTTP 404'
      ? 'Clip missing. Add barely-know-her.mp3 on GitHub.'
      : 'Could not play barely-know-her.mp3.';
  } finally {
    playing = false;
    scheduleRecognition(300);
  }
}

playButton.addEventListener('click', () => void playClips(1, 'Playing clip', 'Clip played'));

listenButton.disabled = true;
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
      for (const word of words(results[index][0].transcript)) {
        if (rhymeWords.has(word) && !excludedWords.has(word)) matches.push(word);
      }
    }
    if (matches.length) void playClips(matches.length, `Heard “${matches.join('”, “')}”`);
  };

  listenButton.addEventListener('click', () => {
    if (wantListening) {
      stopListening();
      return;
    }
    setListening(true);
    microphoneStatus('Starting microphone…');
    audioContext ??= new AudioContext();
    void audioContext.resume().catch(() => {});
    // Fetch early so a recognized word can play immediately.
    void prepareAudio().catch(() => {});
    startRecognition();
  });

  void read('./er-words.txt')
    .then(response => response.text())
    .then(text => {
      rhymeWords = new Set(text.trim().split(/\s+/u));
      listenButton.disabled = !excludedWords;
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
