// ===================== renderer.js (FULL REPLACEMENT) =====================
// Adds: Stage + Tray UI (click tile -> stage), Full Screen button, "Stage: You" button.
// Keeps: device test, device selection, mic meter, speaker test beep, hide device panel on join.

let ws = null;
let localStream = null;      // used for the actual call
let testStream = null;       // used for device test preview
let clientId = null;

// UI state
let inCallUI = false;
let stageKey = "local";      // "local" or peerId
let localTileEl = null;      // local tile in tray

const peers = new Map();     // peerId -> { pc, videoEl, tileEl, name }
const el = (id) => document.getElementById(id);

const statusEl = el("status");

// New Stage/Tray elements (from updated index.html)
const stageVideo = el("stageVideo");
const stageLabel = el("stageLabel");
const trayEl = el("tray");
const stageFullScreenBtn = el("stageFullScreenBtn");
const stageBackToYouBtn = el("stageBackToYouBtn");

// Old/hidden (still used to hold local preview stream if needed)
const localHiddenVideo = el("localVideo");

// Device test UI
const cameraSelect = el("cameraSelect");
const micSelect = el("micSelect");
const speakerSelect = el("speakerSelect");
const testVideo = el("testVideo");
const micLevelMeter = el("micLevel");
const testStatusEl = el("testStatus");
const deviceTestCard = document.getElementById("deviceTestCard");

// WebRTC config
const rtcConfig = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

// --- Audio meter (mic level) ---
let audioCtx = null;
let analyser = null;
let meterRaf = null;
let meterSource = null;

// --- Speaker test audio ---
let speakerTestEl = null;

function setStatus(txt) {
  statusEl.textContent = txt;
}
function setTestStatus(txt) {
  testStatusEl.textContent = txt;
}

function hideDeviceTestPanel() {
  if (deviceTestCard) deviceTestCard.style.display = "none";
}
function showDeviceTestPanel() {
  if (deviceTestCard) deviceTestCard.style.display = "block";
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

// -------------------- Device enumeration + selection --------------------
function clearSelect(selectEl) {
  while (selectEl.firstChild) selectEl.removeChild(selectEl.firstChild);
}

function addOption(selectEl, value, text) {
  const opt = document.createElement("option");
  opt.value = value;
  opt.textContent = text;
  selectEl.appendChild(opt);
}

async function enumerateDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices();

  const cams = devices.filter(d => d.kind === "videoinput");
  const mics = devices.filter(d => d.kind === "audioinput");
  const spks = devices.filter(d => d.kind === "audiooutput");

  const prevCam = cameraSelect.value;
  const prevMic = micSelect.value;
  const prevSpk = speakerSelect.value;

  clearSelect(cameraSelect);
  clearSelect(micSelect);
  clearSelect(speakerSelect);

  if (cams.length === 0) addOption(cameraSelect, "", "No cameras found");
  else cams.forEach((d, i) => addOption(cameraSelect, d.deviceId, d.label || `Camera ${i + 1}`));

  if (mics.length === 0) addOption(micSelect, "", "No microphones found");
  else mics.forEach((d, i) => addOption(micSelect, d.deviceId, d.label || `Microphone ${i + 1}`));

  if (spks.length === 0) addOption(speakerSelect, "", "Default speaker");
  else {
    addOption(speakerSelect, "", "Default speaker");
    spks.forEach((d, i) => addOption(speakerSelect, d.deviceId, d.label || `Speaker ${i + 1}`));
  }

  if ([...cameraSelect.options].some(o => o.value === prevCam)) cameraSelect.value = prevCam;
  if ([...micSelect.options].some(o => o.value === prevMic)) micSelect.value = prevMic;
  if ([...speakerSelect.options].some(o => o.value === prevSpk)) speakerSelect.value = prevSpk;
}

/**
 * Device labels are often blank until permission is granted once.
 */
async function ensureDeviceLabelsUnlocked() {
  try {
    const tmp = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    tmp.getTracks().forEach(t => t.stop());
  } catch (e) {
    // If denied, labels may be blank — still okay.
  }
}

function getSelectedConstraints() {
  const camId = cameraSelect.value;
  const micId = micSelect.value;

  return {
    video: camId ? { deviceId: { exact: camId } } : true,
    audio: micId ? { deviceId: { exact: micId } } : true
  };
}

// -------------------- Speaker selection (output) --------------------
async function applySelectedSpeakerToElement(mediaEl) {
  const spkId = speakerSelect.value;
  if (typeof mediaEl?.setSinkId === "function") {
    try {
      await mediaEl.setSinkId(spkId || "");
    } catch (e) {
      console.warn("setSinkId failed:", e);
    }
  }
}

// -------------------- Speaker Test Beep --------------------
function ensureSpeakerTestElement() {
  if (speakerTestEl) return speakerTestEl;

  speakerTestEl = document.createElement("audio");
  speakerTestEl.autoplay = false;
  speakerTestEl.controls = false;
  speakerTestEl.style.display = "none";
  document.body.appendChild(speakerTestEl);

  return speakerTestEl;
}

function createBeepWavDataUrl({ freq = 880, durationMs = 500, sampleRate = 44100 } = {}) {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const bytesPerSample = 2;
  const blockAlign = 1 * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * bytesPerSample;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");

  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);

  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const amp = 0.25;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.sin(2 * Math.PI * freq * t) * amp;
    const int16 = Math.max(-1, Math.min(1, sample)) * 0x7fff;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  const u8 = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
  const b64 = btoa(binary);
  return `data:audio/wav;base64,${b64}`;
}

async function testSpeakerBeep() {
  const a = ensureSpeakerTestElement();
  await applySelectedSpeakerToElement(a);

  a.src = createBeepWavDataUrl({ freq: 880, durationMs: 450 });
  try {
    await a.play();
  } catch (e) {
    alert("Could not play test sound. Try clicking anywhere in the app first.\n\n" + e.message);
  }
}

// -------------------- Mic level meter --------------------
async function startMicMeter(stream) {
  stopMicMeter();

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;

  meterSource = audioCtx.createMediaStreamSource(stream);
  meterSource.connect(analyser);

  const data = new Uint8Array(analyser.fftSize);

  const tick = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    micLevelMeter.value = Math.min(1, rms * 2.5);
    meterRaf = requestAnimationFrame(tick);
  };

  tick();
}

function stopMicMeter() {
  if (meterRaf) cancelAnimationFrame(meterRaf);
  meterRaf = null;

  if (audioCtx) {
    try { audioCtx.close(); } catch {}
  }
  audioCtx = null;
  analyser = null;
  meterSource = null;
  micLevelMeter.value = 0;
}

// -------------------- Device Test Preview --------------------
async function startDeviceTest() {
  setTestStatus("starting...");
  stopDeviceTest();

  const constraints = getSelectedConstraints();
  try {
    testStream = await navigator.mediaDevices.getUserMedia(constraints);
    testVideo.srcObject = testStream;
    await startMicMeter(testStream);
    setTestStatus("running");
    el("startTestBtn").disabled = true;
    el("stopTestBtn").disabled = false;

    await applySelectedSpeakerToElement(testVideo);
  } catch (e) {
    setTestStatus("error");
    alert("Device test failed: " + e.message);
  }
}

function stopDeviceTest() {
  if (testStream) {
    testStream.getTracks().forEach(t => t.stop());
    testStream = null;
  }
  testVideo.srcObject = null;
  stopMicMeter();
  setTestStatus("idle");
  el("startTestBtn").disabled = false;
  el("stopTestBtn").disabled = true;
}

// Refresh devices if hardware changes
navigator.mediaDevices.addEventListener?.("devicechange", async () => {
  await enumerateDevices();
});

// -------------------- Stage + Tray UI helpers --------------------
function setStageFromStream(stream, labelText, keyToMarkActive) {
  stageVideo.muted = false; // stage should allow audio when it's a remote stream
  stageVideo.srcObject = stream;
  stageLabel.textContent = `On stage: ${labelText || "Unknown"}`;

  // Update active tile outline
  for (const [, p] of peers) {
    p.tileEl?.classList?.remove("tileActive");
  }
  localTileEl?.classList?.remove("tileActive");

  if (keyToMarkActive === "local") localTileEl?.classList?.add("tileActive");
  else peers.get(keyToMarkActive)?.tileEl?.classList?.add("tileActive");

  // Apply selected speaker to stage (important)
  applySelectedSpeakerToElement(stageVideo);
}

function createTile({ key, name, stream, muted }) {
  const tile = document.createElement("div");
  tile.className = "tile";
  tile.dataset.key = key;

  const header = document.createElement("div");
  header.className = "tileHeader";

  const nameEl = document.createElement("div");
  nameEl.className = "tileName";
  nameEl.textContent = name;

  header.appendChild(nameEl);

  const v = document.createElement("video");
  v.autoplay = true;
  v.playsInline = true;
  v.muted = !!muted;
  v.srcObject = stream;

  tile.appendChild(header);
  tile.appendChild(v);

  tile.addEventListener("click", async () => {
    // Promote this tile to stage
    stageKey = key;
    const labelText = name;
    setStageFromStream(stream, labelText, key);
  });

  return { tile, videoEl: v, nameEl };
}

function ensureLocalTile() {
  if (localTileEl) return;

  const stream = localStream || null;
  const name = "You";

  const { tile, videoEl } = createTile({
    key: "local",
    name,
    stream: stream || new MediaStream(),
    muted: true
  });

  localTileEl = tile;

  // If local stream appears later, we’ll update this tile’s video.
  tile._videoEl = videoEl;

  trayEl.prepend(tile);
}

function updateLocalTileStream() {
  ensureLocalTile();
  if (localTileEl?._videoEl && localStream) {
    localTileEl._videoEl.srcObject = localStream;
  }
}

function removePeerTile(peerId) {
  const p = peers.get(peerId);
  if (p?.tileEl) p.tileEl.remove();
}

// Full screen helpers
async function requestFullScreenFor(elm) {
  try {
    if (elm.requestFullscreen) await elm.requestFullscreen();
    else if (elm.webkitRequestFullscreen) elm.webkitRequestFullscreen();
  } catch (e) {
    console.warn("Fullscreen failed:", e);
  }
}

// -------------------- Call logic (WebRTC mesh) --------------------
function createPeerConnection(peerId) {
  const pc = new RTCPeerConnection(rtcConfig);

  for (const track of localStream.getTracks()) {
    pc.addTrack(track, localStream);
  }

  const remoteStream = new MediaStream();

  // Create tray tile for this peer now (so user can click even before tracks arrive)
  const { tile, videoEl, nameEl } = createTile({
    key: peerId,
    name: `Peer ${peerId}`,
    stream: remoteStream,
    muted: false
  });

  trayEl.appendChild(tile);

  // Store peer UI pieces
  peers.set(peerId, { pc, videoEl, tileEl: tile, nameEl, name: `Peer ${peerId}`, remoteStream });

  // Ensure speaker selection applies
  applySelectedSpeakerToElement(videoEl);

  pc.ontrack = (event) => {
    // Add tracks into the peer's remoteStream
    for (const t of event.streams[0].getTracks()) remoteStream.addTrack(t);

    // If nothing is on stage yet, or stage is this peer, update stage stream
    if (!stageVideo.srcObject || stageKey === peerId) {
      stageKey = peerId;
      setStageFromStream(remoteStream, peers.get(peerId)?.name || `Peer ${peerId}`, peerId);
    }
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) send({ type: "ice", to: peerId, candidate: event.candidate });
  };

  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === "failed" || st === "closed" || st === "disconnected") cleanupPeer(peerId);
  };

  return pc;
}

function cleanupPeer(peerId) {
  const p = peers.get(peerId);
  if (!p) return;

  try { p.pc.close(); } catch {}
  removePeerTile(peerId);

  peers.delete(peerId);

  // If the peer that left was on stage, fall back to local
  if (stageKey === peerId) {
    stageKey = "local";
    if (localStream) setStageFromStream(localStream, "You", "local");
  }
}

async function handlePeerJoin(peerId) {
  const pc = peers.get(peerId)?.pc || createPeerConnection(peerId);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ type: "offer", to: peerId, sdp: pc.localDescription });
}

async function handleOffer(fromPeerId, sdp) {
  const pc = peers.get(fromPeerId)?.pc || createPeerConnection(fromPeerId);
  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  send({ type: "answer", to: fromPeerId, sdp: pc.localDescription });
}

async function handleAnswer(fromPeerId, sdp) {
  const pc = peers.get(fromPeerId)?.pc;
  if (!pc) return;
  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
}

async function handleIce(fromPeerId, candidate) {
  const pc = peers.get(fromPeerId)?.pc;
  if (!pc) return;
  try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
  catch (e) { console.warn("ICE add failed:", e); }
}

async function startLocalMediaForCall() {
  const constraints = getSelectedConstraints();
  localStream = await navigator.mediaDevices.getUserMedia(constraints);

  // Keep hidden local video updated (helps with debugging if you ever show it)
  localHiddenVideo.srcObject = localStream;

  // Local tile in tray + stage default
  ensureLocalTile();
  updateLocalTileStream();

  // Default stage to local at join
  stageKey = "local";
  setStageFromStream(localStream, "You", "local");
}

function connectSignaling() {
  const serverUrl = el("serverUrl").value.trim();
  const room = el("room").value.trim();
  const name = el("name").value.trim();

  ws = new WebSocket(serverUrl);

  ws.onopen = () => {
    setStatus("connected");
    send({ type: "join", room, name });
    el("joinBtn").disabled = true;
    el("leaveBtn").disabled = false;

    // Hide device test area once joined
    hideDeviceTestPanel();
  };

  ws.onclose = () => {
    setStatus("disconnected");
    el("joinBtn").disabled = false;
    el("leaveBtn").disabled = true;

    // Clean up peers
    for (const peerId of [...peers.keys()]) cleanupPeer(peerId);
    ws = null;

    // Only show device test if user actually left call UI
    if (!inCallUI) showDeviceTestPanel();
  };

  ws.onerror = () => setStatus("error");

  ws.onmessage = async (event) => {
    const msg = JSON.parse(event.data);

    switch (msg.type) {
      case "welcome":
        clientId = msg.clientId;
        break;

      // Optional: if server includes names later, we can use them
      case "peers":
        for (const peerId of msg.peerIds) {
          if (peerId !== clientId && !peers.has(peerId)) await handlePeerJoin(peerId);
        }
        break;

      case "peer-joined":
        if (msg.peerId !== clientId && !peers.has(msg.peerId)) await handlePeerJoin(msg.peerId);
        break;

      case "peer-left":
        cleanupPeer(msg.peerId);
        break;

      case "offer":
        await handleOffer(msg.from, msg.sdp);
        break;

      case "answer":
        await handleAnswer(msg.from, msg.sdp);
        break;

      case "ice":
        await handleIce(msg.from, msg.candidate);
        break;

      default:
        console.log("Unknown message:", msg);
    }
  };
}

function leaveCall() {
  inCallUI = false;

  if (ws) {
    try { send({ type: "leave" }); } catch {}
    try { ws.close(); } catch {}
  }

  // Stop local stream
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }
  localHiddenVideo.srcObject = null;

  // Clear stage
  stageVideo.srcObject = null;
  stageVideo.muted = true;
  stageLabel.textContent = "On stage: You";

  // Remove remote tiles + PCs
  for (const peerId of [...peers.keys()]) cleanupPeer(peerId);

  // Remove local tile
  if (localTileEl) {
    localTileEl.remove();
    localTileEl = null;
  }

  // Show device panel
  showDeviceTestPanel();
}

// -------------------- UI wiring --------------------
el("refreshDevicesBtn").addEventListener("click", async () => {
  await ensureDeviceLabelsUnlocked();
  await enumerateDevices();
});

el("startTestBtn").addEventListener("click", async () => {
  await startDeviceTest();
});

el("stopTestBtn").addEventListener("click", () => {
  stopDeviceTest();
});

cameraSelect.addEventListener("change", async () => {
  if (testStream) await startDeviceTest();
});
micSelect.addEventListener("change", async () => {
  if (testStream) await startDeviceTest();
});
speakerSelect.addEventListener("change", async () => {
  // apply to test + stage; remote tiles get applied when created
  await applySelectedSpeakerToElement(testVideo);
  await applySelectedSpeakerToElement(stageVideo);
});

el("testSpeakerBtn")?.addEventListener("click", async () => {
  await testSpeakerBeep();
});

el("joinBtn").addEventListener("click", async () => {
  try {
    stopDeviceTest();

    inCallUI = true;

    await startLocalMediaForCall();

    // Hide immediately when user joins (even before signaling connects)
    hideDeviceTestPanel();

    connectSignaling();
  } catch (e) {
    inCallUI = false;
    showDeviceTestPanel();
    alert("Could not access camera/mic: " + e.message);
  }
});

el("leaveBtn").addEventListener("click", () => leaveCall());

// Stage buttons
stageFullScreenBtn?.addEventListener("click", async () => {
  await requestFullScreenFor(stageWrapOrVideo());
});
stageBackToYouBtn?.addEventListener("click", () => {
  if (!localStream) return;
  stageKey = "local";
  setStageFromStream(localStream, "You", "local");
});

// Helper to fullscreen the stage nicely
function stageWrapOrVideo() {
  // Prefer the wrapper if present, otherwise the video
  const wrap = document.getElementById("stageWrap");
  return wrap || stageVideo;
}

// Initial load
(async () => {
  setTestStatus("idle");
  showDeviceTestPanel();
  await ensureDeviceLabelsUnlocked();
  await enumerateDevices();

  // Stage defaults when idle
  stageVideo.muted = true;
  stageLabel.textContent = "On stage: You";
  await applySelectedSpeakerToElement(stageVideo);

  // Ensure full screen button works even before call
  stageVideo.addEventListener("dblclick", async () => {
    await requestFullScreenFor(stageWrapOrVideo());
  });
})();
