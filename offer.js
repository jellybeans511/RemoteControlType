//This repository is develoveped for virtual tractor project.

import {
  prioritizeSelectedVideoCodec,
  setVideoQuality,
  filterSdpByOptions,
  getSdpFilterOptionsFromUi,
  getUseIceServersFromUi,
} from "./webrtcFunction.js";
import {
  onGamepadConnected,
  onGamepadDisconnected,
  getOrderedGamepads,
} from "./gamepad.js";
import {
  gamepadToAutorunInfo,
  drawGamepadInfo,
  farminGamepadToAutorunInfo,
} from "./gamePadFunction.js";
import startCanvasRendering from "./drawCanvas.js";
import { makeSteeringCompensator } from "./makeSteeringCompensator.js";
import { ONNXInferenceEngine } from "./inference.js";
import { createInferencePipeline } from "./inference.js";
import { startOldSkywayConnection } from "./adapters/oldSkywayOfferAdapter.js";

// ???Es [s]
const COMP_TS = 0.1;

const compFunc = makeSteeringCompensator({
  Ts: COMP_TS, // ???????E(10Hz)
  mu: 0.5, // TC????E???? [s]
  sigma: 0.25, // TC??W?`E?? [s]
  shaper: "GAUSS5", // ?V?F?[?s???O?t?B???^
});

// ????E?E0Hz?g???K?p?????IEs?????Z?E?E?E
const COMP_TS_MS = Math.round(COMP_TS * 1000);
let lastCompMs = 0;
let lastCompedSteer = 0;
// ????L??/??????UI?`?F?`E???{?b?N?X?????擾?i?f?t?H???`E ?????E?E
const compCheckbox = document.getElementById("enable-compensation");
let isCompensationEnabled = !!(compCheckbox && compCheckbox.checked);
if (compCheckbox) {
  compCheckbox.addEventListener("change", () => {
    isCompensationEnabled = compCheckbox.checked;
    lastCompMs = 0; // ?E?????????????Z?`E??
  });
}

const gamepadToAutorunInfoCon = gamepadToAutorunInfo();
const farminGamepadToAutorunInfoCon = farminGamepadToAutorunInfo();
const signalingWebSocket = new WebSocket("ws://10.100.0.35:8080");
const virtualWebSocket = new WebSocket("ws://localhost:9090");
let lastVirtualWarnAt = 0; // to avoid spamming logs when WS is not open
let peerConnection;
let movieChannel;
let dataChannel;
const videoElement = document.getElementById("remote-video");
const canvasElement = document.getElementById("video-canvas");
const canvasSonoki = document.getElementById("video-canvas-sonoki");
const video = document.getElementById("remote-video");

// --- Network status helpers ---
function setStatus(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function inspectIceCandidate(candidateStr) {
  if (!candidateStr) return;
  if (candidateStr.includes(" typ relay")) {
    setStatus("turn-status", "Enabled");
  }
  if (candidateStr.includes(" typ srflx")) {
    setStatus("stun-status", "Connected");
  }
}

// ONNX Inference Engine
let onnxEngine = null;
let largeDetectionCanvas = null;
let largeDetectionContext = null;
let isInferenceEnabled = false;
let currentDetections = [];
let inferencePipeline = null;
// Old SkyWay Peer (offer-side) created via UI button; reused for call
let oldSkywayPeer = null;
let oldSkywayConn = null; // holds last connection object from adapter
let oldSkywaySendTimer = null; // interval id sending inputAutorunInfo

// Initialize ONNX model with WebGPU acceleration
async function initONNXModel() {
  try {
    onnxEngine = new ONNXInferenceEngine();
    const success = await onnxEngine.initializeModel();

    if (success) {
      // Get large detection canvas
      largeDetectionCanvas = document.getElementById("large-detection-canvas");
      largeDetectionContext = largeDetectionCanvas.getContext("2d");

      console.log("ONNX inference engine initialized on offer side");
      return true;
    } else {
      console.error("Failed to initialize ONNX inference engine on offer side");
      return false;
    }
  } catch (error) {
    console.error(
      "Error initializing ONNX inference engine on offer side:",
      error
    );
    return false;
  }
}

// Stream video to large canvas
function streamToCanvas(videoElement, canvas, context) {
  if (!canvas || !context || !videoElement || videoElement.videoWidth === 0)
    return;

  // Draw video frame to large canvas (1920x1080)
  context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
}

// Draw bounding boxes on large canvas (1920x1080)
function drawBoundingBoxesOnLargeCanvas(detections) {
  if (!largeDetectionCanvas || !largeDetectionContext) {
    console.error("Offer Large canvas not available");
    return;
  }

  if (detections.length === 0) {
    return;
  }

  // Scale factors from 640x640 model input to 1920x1080 canvas
  const scaleX = 1920 / 640;
  const scaleY = 1080 / 640;

  console.log(
    `Offer Drawing ${
      detections.length
    } detections on large canvas, Scale: ${scaleX.toFixed(2)}x${scaleY.toFixed(
      2
    )}`
  );

  // COCO class names
  const classNames = [
    "person",
    "bicycle",
    "car",
    "motorcycle",
    "airplane",
    "bus",
    "train",
    "truck",
  ];
  //

  detections.forEach((detection, idx) => {
    const bbox = detection.bbox;

    // Scale coordinates from 640x640 to 1920x1080
    const x = bbox.x * scaleX;
    const y = bbox.y * scaleY;
    const width = bbox.width * scaleX;
    const height = bbox.height * scaleY;

    console.log(
      `Offer Large Canvas Detection ${idx}: bbox(${x.toFixed(1)}, ${y.toFixed(
        1
      )}, ${width.toFixed(1)}, ${height.toFixed(1)})`
    );

    // Choose color for this detection
    const hue = (idx * 137.5) % 360;
    const boxColor = `hsl(${hue}, 100%, 50%)`;

    // Draw bounding box
    largeDetectionContext.strokeStyle = boxColor;
    largeDetectionContext.lineWidth = 6; // Thicker lines for large canvas
    largeDetectionContext.strokeRect(x, y, width, height);

    // Prepare label text
    const className =
      classNames[detection.classId] || `Class ${detection.classId}`;
    const confidence = (detection.confidence * 100).toFixed(1);
    const label = `${className} ${confidence}%`;

    // Set font and measure text (larger for large canvas)
    largeDetectionContext.font = "bold 32px Arial";
    const textMetrics = largeDetectionContext.measureText(label);
    const textWidth = textMetrics.width;
    const textHeight = 40;

    // Calculate label position
    const labelX = Math.max(0, x);
    const labelY = Math.max(textHeight, y);

    // Draw label background
    largeDetectionContext.fillStyle = boxColor;
    largeDetectionContext.fillRect(
      labelX,
      labelY - textHeight,
      textWidth + 16,
      textHeight + 8
    );

    // Draw label text
    largeDetectionContext.fillStyle = "white";
    largeDetectionContext.fillText(label, labelX + 8, labelY - 8);
  });
}

// Run ONNX inference using the inference engine
async function runInference(videoElement) {
  if (!onnxEngine || !videoElement || videoElement.videoWidth === 0)
    return null;

  return await onnxEngine.runInference(videoElement, "offer");
}

// Performance monitoring variables for offer side
let lastInferenceTime = 0;
let inferenceCount = 0;
let totalInferenceTime = 0;
let targetFPS = 30; // Target 30 FPS with WebGPU
let dynamicInterval = 33; // Start with 33ms (30 FPS)

// Start continuous inference on received video stream with adaptive FPS
function startVideoInference(videoElement) {
  async function inferenceLoop() {
    if (videoElement && videoElement.videoWidth > 0) {
      const startTime = performance.now();

      // Stream video to large canvas
      streamToCanvas(videoElement, largeDetectionCanvas, largeDetectionContext);

      // Only run inference if enabled
      if (isInferenceEnabled) {
        const results = await runInference(videoElement);
        if (results && results.detections) {
          // Update current detections for video-canvas rendering
          currentDetections = results.detections;

          // Draw bounding boxes on large canvas
          drawBoundingBoxesOnLargeCanvas(results.detections);

          // Send results through WebRTC data channel
          if (dataChannel && dataChannel.readyState === "open") {
            dataChannel.send(
              JSON.stringify({
                type: "offerInferenceResults",
                payload: {
                  timestamp: Date.now(),
                  detectionsCount: results.detections.length,
                  detections: results.detections,
                  fps: (1000 / dynamicInterval).toFixed(1),
                },
              })
            );
          }
        }
      } else {
        // Clear detection displays when inference is disabled
        currentDetections = []; // Clear current detections for video-canvas
      }

      const endTime = performance.now();
      const inferenceTime = endTime - startTime;

      // Update performance metrics
      inferenceCount++;
      totalInferenceTime += inferenceTime;

      if (inferenceCount % 30 === 0) {
        // Log every 30 inferences
        const avgInferenceTime = totalInferenceTime / 30;
        const actualFPS = 1000 / (avgInferenceTime + dynamicInterval);
        console.log(
          `Offer side - Average inference time: ${avgInferenceTime.toFixed(
            1
          )}ms, Actual FPS: ${actualFPS.toFixed(1)}`
        );

        // Adaptive interval adjustment for WebGPU
        if (avgInferenceTime < 20) {
          // Very fast inference (WebGPU working well)
          dynamicInterval = Math.max(16, dynamicInterval - 2); // Up to 60 FPS
        } else if (avgInferenceTime < 40) {
          // Good inference speed
          dynamicInterval = Math.max(33, dynamicInterval - 1); // Up to 30 FPS
        } else if (avgInferenceTime > 80) {
          // Slow inference (fallback to CPU)
          dynamicInterval = Math.min(200, dynamicInterval + 10); // Down to 5 FPS
        }

        totalInferenceTime = 0;
        inferenceCount = 0;
      }
    }

    // Schedule next inference
    setTimeout(inferenceLoop, dynamicInterval);
  }

  // Start the inference loop
  inferenceLoop();
}

const inputAutorunInfo = {
  type: "inputAutorunInfo",
  inputSteer: 0,
  inputEngineCycle: 0,
  inputGear: 1,
  inputShuttle: 0,
  inputSpeed: 3,
  inputPtoHeight: 100,
  inputPtoOn: 0,
  inputHorn: 0,
  isRemoteCont: 0,
  isAutoRunStart: 0,
  isUseSafetySensorInTeleDrive: 0,
};

const outputAutorunInfo = {
  type: "outputAutorunInfo",
  lat: 0,
  lon: 0,
  gnssQuality: 0,
  gnssSpeed: 0,
  heading: 0,
  headingError: 0,
  lateralError: 0,
  steerAngle: 0,
  realSteerAngle: 0,
  stopStatus: 0,
};

const statsInfo = {
  videoRTT: 0,
  videoBitrate: 0,
  videoFrameRate: 0,
  videoFrameWidth: 0,
  videoFrameHeight: 0,
  networkRTT: 0,
  encodeDelay: 0,
  decodeDelay: 0,
  jitterBufferDelay: 0,
};

const virtualInputInfo = {
  outputLat: 0,
  outputLon: 0,
  outputHeading: 0,
  outputVelocity: 0,
  outputCalcAutoSteer: 0,
  outputSteer: 0,
  inputVelocity: 0,
  inputSteering: 0,
  inputShuttle: 0,
  inputRemoteCont: 0,
  start: false,
};

const delayLogs = []; // ??E?????O?p?z?E
let controllerType = "hori"; // ?R???g???[???[?????i?f?t?H???`E Hori Farming Gamepad?E?E
let rafStarted = false;

function ensureAutorunLoop() {
  if (!rafStarted) {
    rafStarted = true;
    requestAnimationFrame(updateAutorunLoop);
  }
}

// Controller status line updater (1-line)
function refreshControllerInfo(gamepads) {
  const infoEl = document.getElementById("controller-info");
  if (!infoEl) return;
  const list = Array.from(gamepads || []).filter(Boolean);
  if (list.length === 0) {
    infoEl.textContent = "Controller: Disconnected";
    return;
  }
  // Prefer the controller actually used in current mode
  let usedId = "Unknown";
  try {
    if (controllerType === "g29") {
      usedId = list[0]?.id || "Unknown";
    } else {
      const ordered = getOrderedGamepads(gamepads);
      const first = ordered && ordered.find((g) => !!g);
      usedId = first?.id || list[0]?.id || "Unknown";
    }
  } catch (_) {
    usedId = list[0]?.id || "Unknown";
  }
  infoEl.textContent = `Controller: Connected ?E${usedId}`;
}

// --- UI: add RawSteer row under SetSteer (created from JS) ---
function ensureRawSteerRow() {
  if (document.getElementById("set-steer-raw")) return;
  const compSpan = document.getElementById("set-steer");
  if (!compSpan) return; // base row not ready yet
  const th = compSpan.closest("th");
  const tr = th ? th.parentElement : null;
  const table = tr ? tr.parentElement : null;
  if (!table) return;

  const newTr = document.createElement("tr");
  const newTh = document.createElement("th");
  newTh.innerHTML = 'RawSteer:<span id="set-steer-raw"></span>deg';
  newTr.appendChild(newTh);

  // insert after SetSteer row
  if (tr.nextSibling) {
    table.insertBefore(newTr, tr.nextSibling);
  } else {
    table.appendChild(newTr);
  }
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(text);
}

window.addEventListener("gamepadconnected", (event) => {
  onGamepadConnected(event);
  ensureAutorunLoop();
  refreshControllerInfo(navigator.getGamepads());
});
window.addEventListener("gamepaddisconnected", onGamepadDisconnected);
window.addEventListener("gamepaddisconnected", () => {
  refreshControllerInfo(navigator.getGamepads());
});

function updateAutorunLoop(ts) {
  const gamepads = navigator.getGamepads();
  refreshControllerInfo(gamepads);

  controllerType === "g29"
    ? (() => {
        const list = Array.from(gamepads || []).filter(Boolean);
        const usingGamepad = list[0];
        if (!usingGamepad) return; // no g29-like controller found
        try {
          ensureRawSteerRow();
          gamepadToAutorunInfoCon(inputAutorunInfo, usingGamepad);
          const rawSteer = inputAutorunInfo.inputSteer;
          // g29?n?????????`E???`E????]???K?p
          const now = typeof ts === "number" ? ts : performance.now();
          if (lastCompMs === 0) {
            lastCompedSteer = compFunc(rawSteer);
            lastCompMs = now;
          } else {
            const elapsed = now - lastCompMs;
            if (elapsed >= COMP_TS_MS) {
              const ticks = Math.floor(elapsed / COMP_TS_MS);
              for (let i = 0; i < ticks; i++) {
                lastCompedSteer = compFunc(rawSteer);
              }
              lastCompMs += ticks * COMP_TS_MS;
            }
          }
          const compSteerInt = Math.trunc(lastCompedSteer);
          inputAutorunInfo.inputSteer = compSteerInt; // ZOH, tractor expects integer
          if (!isCompensationEnabled) {
            inputAutorunInfo.inputSteer = Math.trunc(rawSteer);
          }
          inputAutorunInfo.inputSteerRaw = rawSteer;
          setText("set-steer-raw", Math.trunc(rawSteer));
          //console.log(`[Steer] raw=${rawSteer}, comp=${compSteerInt}`);
          drawGamepadInfo(inputAutorunInfo);
        } catch (e) {
          // protect loop from dying on unexpected mapping errors
          // console.warn('g29 mapping error:', e);
        }
      })()
    : (() => {
        // hori?n?E??n???h??+?p?l????2???O???E?E
        const usingGamepads = getOrderedGamepads(gamepads);
        if (!usingGamepads[0] || !usingGamepads[1]) return; // both required
        try {
          ensureRawSteerRow();
          farminGamepadToAutorunInfoCon(inputAutorunInfo, usingGamepads); // inputSteer?X?V
          const rawSteer = inputAutorunInfo.inputSteer;
          const now = typeof ts === "number" ? ts : performance.now();
          if (lastCompMs === 0) {
            lastCompedSteer = compFunc(rawSteer);
            lastCompMs = now;
          } else {
            const elapsed = now - lastCompMs;
            if (elapsed >= COMP_TS_MS) {
              const ticks = Math.floor(elapsed / COMP_TS_MS);
              for (let i = 0; i < ticks; i++) {
                // ???\?l?????????E inputSteer ???g?p?E????E????????E?????o?`E???@??????????E?E
                lastCompedSteer = compFunc(rawSteer);
              }
              // now????E?????A?e?B?`E??????????i???
              lastCompMs += ticks * COMP_TS_MS;
            }
          }
          // ZOH: ?????E?l?????
          const compSteerInt = Math.trunc(lastCompedSteer);
          inputAutorunInfo.inputSteer = compSteerInt;
          if (!isCompensationEnabled) {
            inputAutorunInfo.inputSteer = Math.trunc(rawSteer);
          }
          inputAutorunInfo.inputSteerRaw = rawSteer;
          setText("set-steer-raw", Math.trunc(rawSteer));
          console.log(`[Steer] raw=${rawSteer}, comp=${compSteerInt}`);
          drawGamepadInfo(inputAutorunInfo);
        } catch (e) {
          // console.warn('hori mapping error:', e);
        }
      })();

  requestAnimationFrame(updateAutorunLoop);
}

signalingWebSocket.onmessage = async (event) => {
  const { type, payload } = JSON.parse(event.data);

  if (type === "answer") {
    // Filter incoming Answer SDP as well (symmetry):
    const options = getSdpFilterOptionsFromUi();
    const filteredSdp = filterSdpByOptions(payload.sdp, options);
    await peerConnection.setRemoteDescription(
      new RTCSessionDescription({ type: "answer", sdp: filteredSdp })
    );
    // Verify post-setRemoteDescription
    try {
      const { scanBannedSdpTokens } = await import("./webrtcFunction.js");
      const hits = scanBannedSdpTokens(
        peerConnection.remoteDescription?.sdp || "",
        options
      );
      if (hits.length > 0) {
        console.warn(
          "Banned SDP lines present after setRemoteDescription (offer side)",
          hits
        );
      }
    } catch (_) {}
  } else if (type === "ice") {
    await peerConnection.addIceCandidate(
      new RTCIceCandidate(payload.candidate)
    );
  }
};

signalingWebSocket.onopen = () => {
  signalingWebSocket.send(
    JSON.stringify({ type: "register-offer", payload: { id: "offer" } })
  );
  setStatus("signaling-status", "Connected");
};
signalingWebSocket.onerror = () => setStatus("signaling-status", "Error");
signalingWebSocket.onclose = () =>
  setStatus("signaling-status", "Disconnected");

virtualWebSocket.onopen = () => {
  virtualWebSocket.send(
    JSON.stringify({
      type: "from-offer-init",
      payload: inputAutorunInfo,
    })
  );
};

async function startConnectionPure() {
  const useIce = getUseIceServersFromUi();
  peerConnection = new RTCPeerConnection(
    useIce ? { iceServers: [{ urls: "stun:10.100.0.35:3478" }] } : {}
  );
  console.log("PeerConnection is created!");

  // Reset STUN/TURN visual state on new connection
  if (useIce) {
    setStatus("stun-status", "Waiting...");
    setStatus("turn-status", "Waiting...");
  } else {
    setStatus("stun-status", "Disabled");
    setStatus("turn-status", "Disabled");
  }

  movieChannel = peerConnection.addTransceiver("video", {
    direction: "recvonly",
  });

  dataChannel = peerConnection.createDataChannel("chat");
  dataChannel.onopen = () => {
    console.log("DataChannel is open");
    setInterval(() => {
      dataChannel.send(JSON.stringify(inputAutorunInfo));
      console.log(`Send Gamepad Info: ${inputAutorunInfo}`);
    }, 33);
  };
  dataChannel.onmessage = (event) => {
    console.log("Message from Answer:", event.data);
    const fromAnswerWebRtcData = JSON.parse(event.data);
    console.log("Received data from Answer:", fromAnswerWebRtcData);
    if (fromAnswerWebRtcData.type === "outputAutorunInfo") {
      //console.log("Received outputAutorunInfo is Coming!!!!!!!!!!");
      outputAutorunInfo.lat = fromAnswerWebRtcData.payload.lat;
      outputAutorunInfo.lon = fromAnswerWebRtcData.payload.lon;
      outputAutorunInfo.gnssQuality = fromAnswerWebRtcData.payload.gnssQuality;
      outputAutorunInfo.gnssSpeed = fromAnswerWebRtcData.payload.gnssSpeed;
      outputAutorunInfo.heading = fromAnswerWebRtcData.payload.heading;
      outputAutorunInfo.headingError =
        fromAnswerWebRtcData.payload.headingError;
      outputAutorunInfo.lateralError =
        fromAnswerWebRtcData.payload.lateralError;
      outputAutorunInfo.steerAngle = fromAnswerWebRtcData.payload.steerAngle;
      outputAutorunInfo.realSteerAngle =
        fromAnswerWebRtcData.payload.realSteerAngle;
      outputAutorunInfo.stopStatus = fromAnswerWebRtcData.payload.stopStatus;
      console.log("Received Info is renewed");
    } else if (fromAnswerWebRtcData.type === "inferenceResults") {
      console.log(
        "Received inference results from answer side:",
        fromAnswerWebRtcData.payload
      );
    }
  };

  const remoteStream = new MediaStream();
  peerConnection.ontrack = (event) => {
    console.log("Track received:", event.track);
    remoteStream.addTrack(event.track);
    console.log("Remote video element:", videoElement);
    videoElement.srcObject = remoteStream;

    // Initialize unified inference pipeline when remote video is ready
    prepareVideoInference();
  };

  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      console.log("Generated ICE Candidate (Offer):", event.candidate);
      inspectIceCandidate(event.candidate.candidate || "");
      signalingWebSocket.send(
        JSON.stringify({
          type: "ice-offer",
          payload: { candidate: event.candidate },
        })
      );
    } else {
      console.log("All ICE candidates sent (Offer).");
    }
  };

  const offer = await peerConnection.createOffer();
  console.log("Generated SDP Offer:", offer.sdp);
  offer.sdp = prioritizeSelectedVideoCodec(offer.sdp);
  console.log("Prioritized SDP Offer:", offer.sdp);

  // Read SDP filtering options from checkboxes (default: do not remove)
  const options = getSdpFilterOptionsFromUi();

  const beforeLen = offer.sdp.length;
  offer.sdp = filterSdpByOptions(offer.sdp, options);
  console.log(
    `Filtered SDP Offer (len ${beforeLen} -> ${offer.sdp.length}) with options:`,
    options
  );

  await peerConnection.setLocalDescription(offer);
  // Verify post-setLocalDescription SDP actually excludes banned lines
  try {
    const { scanBannedSdpTokens } = await import("./webrtcFunction.js");
    const hits = scanBannedSdpTokens(
      peerConnection.localDescription?.sdp || "",
      options
    );
    if (hits.length > 0) {
      console.warn(
        "Banned SDP lines still present after setLocalDescription (offer side)",
        hits
      );
    }
  } catch (_) {}
  signalingWebSocket.send(
    JSON.stringify({ type: "offer", payload: { sdp: offer.sdp } })
  );
}

function getSelectedEngine() {
  const els = document.querySelectorAll('input[name="webrtc-engine"]');
  for (const el of els) {
    if (el.checked) return el.value;
  }
  return "pure";
}

function prepareVideoInference() {
  videoElement.addEventListener(
    "loadeddata",
    () => {
      // init moved to pipeline
      startVideoInferenceViaPipeline();
      console.log("Started ONNX inference (pipeline) on offer side");

      const inferenceOnRadio = document.getElementById("inference-on");
      const inferenceOffRadio = document.getElementById("inference-off");

      inferenceOnRadio?.addEventListener("change", () => {
        if (inferenceOnRadio.checked) {
          isInferenceEnabled = true;
          inferencePipeline?.setEnabled(true);
          console.log("Offer side inference enabled");
        }
      });
      inferenceOffRadio?.addEventListener("change", () => {
        if (inferenceOffRadio.checked) {
          isInferenceEnabled = false;
          inferencePipeline?.setEnabled(false);
          currentDetections = [];
          console.log("Offer side inference disabled");
        }
      });
    },
    { once: true }
  );
}

async function startConnectionOldSkyWay() {
  const apiKey = document.getElementById("skyway-old-api-key")?.value?.trim();
  const remoteId = document
    .getElementById("skyway-old-remote-id")
    ?.value?.trim();
  if (!apiKey || !remoteId) {
    alert("Please input SkyWay API Key and Remote ID.");
    return;
  }

  try {
    // If previous connection exists, close it first
    try {
      oldSkywayConn?.close?.();
    } catch (_) {}
    oldSkywayConn = null;
    if (oldSkywaySendTimer) {
      clearInterval(oldSkywaySendTimer);
      oldSkywaySendTimer = null;
    }

    const conn = await startOldSkywayConnection({
      apiKey,
      remotePeerId: remoteId,
      onStream: (stream) => {
        const remoteStream = new MediaStream();
        stream.getTracks().forEach((t) => remoteStream.addTrack(t));
        videoElement.srcObject = remoteStream;
        prepareVideoInference();
      },
      onOpen: () => {
        console.log("Old SkyWay data connection open");
        oldSkywaySendTimer = setInterval(() => {
          try {
            if (dataChannel?.readyState === "open") {
              dataChannel.send(JSON.stringify(inputAutorunInfo));
            }
          } catch (_) {}
        }, 33);
      },
      peer: oldSkywayPeer || undefined,
    });
    // Use adapter-provided dataChannel facade
    dataChannel = conn.dataChannel;
    oldSkywayConn = conn;
    // Optional: log when the data channel opens
    dataChannel.onopen = () => {
      try {
        console.log("[OldSkyWay Offer] DataChannel open");
      } catch (_) {}
    };
    dataChannel.onmessage = (event) => {
      try {
        console.log("[OldSkyWay Offer] Received raw:", event?.data);
        const fromAnswerWebRtcData =
          typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        console.log(
          "[OldSkyWay Offer] Message type:",
          fromAnswerWebRtcData?.type || typeof fromAnswerWebRtcData
        );
        if (fromAnswerWebRtcData.type === "outputAutorunInfo") {
          outputAutorunInfo.lat = fromAnswerWebRtcData.payload.lat;
          outputAutorunInfo.lon = fromAnswerWebRtcData.payload.lon;
          outputAutorunInfo.gnssQuality =
            fromAnswerWebRtcData.payload.gnssQuality;
          outputAutorunInfo.gnssSpeed = fromAnswerWebRtcData.payload.gnssSpeed;
          outputAutorunInfo.heading = fromAnswerWebRtcData.payload.heading;
          outputAutorunInfo.headingError =
            fromAnswerWebRtcData.payload.headingError;
          outputAutorunInfo.lateralError =
            fromAnswerWebRtcData.payload.lateralError;
          outputAutorunInfo.steerAngle =
            fromAnswerWebRtcData.payload.steerAngle;
          outputAutorunInfo.realSteerAngle =
            fromAnswerWebRtcData.payload.realSteerAngle;
          outputAutorunInfo.stopStatus =
            fromAnswerWebRtcData.payload.stopStatus;
          console.log(
            "[OldSkyWay Offer] outputAutorunInfo:",
            fromAnswerWebRtcData.payload
          );
        } else if (fromAnswerWebRtcData.type === "inferenceResults") {
          console.log(
            "[OldSkyWay Offer] inferenceResults:",
            fromAnswerWebRtcData.payload
          );
        } else {
          console.log(
            "[OldSkyWay Offer] Unhandled message:",
            fromAnswerWebRtcData
          );
        }
      } catch (e) {
        console.warn("Old SkyWay data parse error", e);
      }
    };
  } catch (e) {
    console.error("Old SkyWay connection failed", e);
    alert("Old SkyWay connection failed: " + (e?.message || e));
  }
}

// --- Old SkyWay: Create/Destroy Peer (Offer side) ---
function setupOldSkywayOfferButtons() {
  const createBtn = document.getElementById("skyway-offer-create-id");
  const destroyBtn = document.getElementById("skyway-offer-destroy-id");
  const callBtn = document.getElementById("skyway-offer-call");
  const hangupBtn = document.getElementById("skyway-offer-hangup");
  if (createBtn) {
    createBtn.addEventListener("click", () => {
      const mode = getSelectedEngine();
      if (mode !== "oldskyway") {
        alert("Select Old SkyWay mode first.");
        return;
      }
      if (oldSkywayPeer) {
        alert("Peer already created. ID: " + (oldSkywayPeer.id || "(opening)"));
        return;
      }
      const apiKey = document
        .getElementById("skyway-old-api-key")
        ?.value?.trim();
      if (!apiKey) {
        alert("Enter SkyWay API Key.");
        return;
      }
      try {
        oldSkywayPeer = new Peer({ key: apiKey, debug: 2 });
        const idSpan = document.getElementById("skyway-my-id-offer");
        oldSkywayPeer.once("open", (id) => {
          if (idSpan) idSpan.textContent = id;
        });
        oldSkywayPeer.on("error", (e) => {
          console.error("SkyWay peer error (offer):", e);
          alert("Peer error: " + (e?.message || e));
        });
      } catch (e) {
        console.error("Failed to create SkyWay peer (offer)", e);
        alert("Peer creation failed: " + (e?.message || e));
        oldSkywayPeer = null;
      }
    });
  }
  if (destroyBtn) {
    destroyBtn.addEventListener("click", () => {
      try {
        oldSkywayConn?.close?.();
      } catch (_) {}
      oldSkywayConn = null;
      if (oldSkywaySendTimer) {
        clearInterval(oldSkywaySendTimer);
        oldSkywaySendTimer = null;
      }
      try {
        oldSkywayPeer?.destroy?.();
      } catch (_) {}
      oldSkywayPeer = null;
      const idSpan = document.getElementById("skyway-my-id-offer");
      if (idSpan) idSpan.textContent = "(waiting)";
    });
  }
  if (callBtn) {
    callBtn.addEventListener("click", async () => {
      const mode = getSelectedEngine();
      if (mode !== "oldskyway") {
        alert("Select Old SkyWay mode first.");
        return;
      }
      await startConnectionOldSkyWay();
    });
  }
  if (hangupBtn) {
    hangupBtn.addEventListener("click", () => {
      try {
        oldSkywayConn?.close?.();
      } catch (_) {}
      oldSkywayConn = null;
      if (oldSkywaySendTimer) {
        clearInterval(oldSkywaySendTimer);
        oldSkywaySendTimer = null;
      }
    });
  }
}

function setupEngineModeCleanup() {
  const radios = document.querySelectorAll('input[name="webrtc-engine"]');
  radios.forEach((r) => {
    r.addEventListener("change", () => {
      if (getSelectedEngine() !== "oldskyway") {
        // Tear down Old SkyWay peer when leaving mode
        try {
          oldSkywayPeer?.destroy?.();
        } catch (_) {}
        oldSkywayPeer = null;
        const idSpan = document.getElementById("skyway-my-id-offer");
        if (idSpan) idSpan.textContent = "(waiting)";
      }
    });
  });
}

window.addEventListener("DOMContentLoaded", () => {
  setupOldSkywayOfferButtons();
  setupEngineModeCleanup();
});

document
  .getElementById("send-sdp-by-ws")
  .addEventListener("click", async () => {
    const mode = getSelectedEngine();
    if (mode === "pure") {
      await startConnectionPure();
    } else if (mode === "oldskyway") {
      await startConnectionOldSkyWay();
    } else {
      alert("New SkyWay mode is a stub (not implemented yet)");
    }
  });

// Collect both summarized delay logs and full raw stats
const fullStatsLogs = [];

setInterval(async function debugRTCStats() {
  if (!peerConnection) return;
  const stats = await peerConnection.getStats();

  let logRow = {
    timestamp: new Date().toISOString(),
    roundTripTime: null,
    jitter: null,
    packetsLost: null,
    jitterBufferDelay: null,
    jitterBufferEmittedCount: null,
    avgJitterBufferDelay_ms: null,
    encodeDelay: null,
    decodeDelay: null,
  };

  stats.forEach((report) => {
    if (report.type === "candidate-pair" && report.state === "succeeded") {
      logRow.roundTripTime =
        report.currentRoundTripTime ?? report.roundTripTime;
    }
    if (report.type === "inbound-rtp" && !report.isRemote) {
      logRow.jitter = report.jitter;
      logRow.packetsLost = report.packetsLost;
      logRow.jitterBufferDelay = report.jitterBufferDelay ?? null;
      logRow.jitterBufferEmittedCount = report.jitterBufferEmittedCount ?? null;

      if (
        logRow.jitterBufferDelay !== null &&
        logRow.jitterBufferEmittedCount > 0
      ) {
        logRow.avgJitterBufferDelay_ms = (
          (logRow.jitterBufferDelay / logRow.jitterBufferEmittedCount) *
          1000
        ).toFixed(3);
      }
    }
    if (
      report.type === "outbound-rtp" &&
      report.totalEncodeTime !== undefined &&
      report.framesEncoded > 0
    ) {
      logRow.encodeDelay = (
        report.totalEncodeTime / report.framesEncoded
      ).toFixed(6);
    }
    if (
      report.type === "track" &&
      report.totalDecodeTime !== undefined &&
      report.framesDecoded > 0
    ) {
      logRow.decodeDelay = (
        report.totalDecodeTime / report.framesDecoded
      ).toFixed(6);
    }
  });

  // summarized row
  delayLogs.push(logRow);

  // full snapshot (all reports, all fields)
  const snapshotTime = new Date().toISOString();
  const reports = [];
  stats.forEach((report) => {
    const flat = {
      snapshotTime,
      id: report.id,
      type: report.type,
      timestamp: report.timestamp,
    };
    Object.keys(report).forEach((k) => {
      if (k === "id" || k === "type" || k === "timestamp") return;
      try {
        const v = report[k];
        flat[k] =
          typeof v === "object" && v !== null
            ? JSON.parse(JSON.stringify(v))
            : v;
      } catch (_) {
        flat[k] = String(report[k]);
      }
    });
    reports.push(flat);
  });
  fullStatsLogs.push(...reports);
  //console.log("Logged Delay Info:", logRow);
}, 1000);

function saveDelayLogsAsCSV() {
  if (delayLogs.length === 0) return;

  const headers = [
    "timestamp",
    "roundTripTime",
    "jitter",
    "packetsLost",
    "jitterBufferDelay",
    "jitterBufferEmittedCount",
    "avgJitterBufferDelay_ms",
    "encodeDelay",
    "decodeDelay",
  ];

  const csvContent = [
    headers.join(","),
    ...delayLogs.map((log) => headers.map((h) => log[h] ?? "").join(",")),
  ].join("\n");

  const blob = new Blob([csvContent], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;

  const now = new Date();
  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  a.download = `webrtc_delay_log_${timestamp}.csv`;

  a.click();
  URL.revokeObjectURL(url);
}

document
  .getElementById("save-delay-log")
  .addEventListener("click", saveDelayLogsAsCSV);

function saveAllStatsAsCSV() {
  if (fullStatsLogs.length === 0) return;

  const preferred = ["snapshotTime", "id", "type", "timestamp"];
  const escape = (v) => {
    if (v === undefined || v === null) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (s.includes(",") || s.includes("\n") || s.includes('"')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };

  const groups = new Map();
  for (const r of fullStatsLogs) {
    const t = r.type || "unknown";
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(r);
  }

  const now = new Date();
  const timestamp = now.toISOString().replace(/[:.]/g, "-");

  groups.forEach((rowsArr, type) => {
    const keySet = new Set(preferred);
    rowsArr.forEach((row) => Object.keys(row).forEach((k) => keySet.add(k)));
    const headers = Array.from(keySet);
    headers.sort((a, b) => {
      const ia = preferred.indexOf(a);
      const ib = preferred.indexOf(b);
      if (ia !== -1 || ib !== -1)
        return (ia === -1 ? 1 : ia) - (ib === -1 ? 1 : ib);
      return a.localeCompare(b);
    });

    const lines = [headers.join(",")];
    rowsArr.forEach((row) => {
      lines.push(headers.map((h) => escape(row[h])).join(","));
    });

    const csv = lines.join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `webrtc_full_stats_${type}_${timestamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

const saveFullBtn = document.getElementById("save-full-stats");
if (saveFullBtn) {
  saveFullBtn.addEventListener("click", saveAllStatsAsCSV);
}

document
  .getElementById("set-video-quality")
  .addEventListener("click", async () => {
    setVideoQuality(dataChannel);
  });

setInterval(() => {
  virtualInputInfo.inputSteering = inputAutorunInfo.inputSteer;
  virtualInputInfo.inputVelocity = inputAutorunInfo.inputSpeed;
  virtualInputInfo.inputShuttle = inputAutorunInfo.inputShuttle;
  virtualInputInfo.inputRemoteCont = inputAutorunInfo.isRemoteCont;
  //console.log("Output Autorun Info", outputAutorunInfo);
  virtualInputInfo.outputLat = outputAutorunInfo.lat;
  virtualInputInfo.outputLon = outputAutorunInfo.lon;
  virtualInputInfo.outputHeading = outputAutorunInfo.heading;
  virtualInputInfo.outputCalcAutoSteer = outputAutorunInfo.steerAngle;
  virtualInputInfo.outputSteer = outputAutorunInfo.realSteerAngle;
  virtualInputInfo.outputVelocity = outputAutorunInfo.gnssSpeed;
  virtualInputInfo.start = true;
  // virtualInputInfo.inputVelocity > 0 &&
  // virtualInputInfo.inputShuttle == 1 &&
  // virtualInputInfo.inputRemoteCont == true
  //   ? true
  //   : false;
  if (virtualWebSocket && virtualWebSocket.readyState === WebSocket.OPEN) {
    try {
      virtualWebSocket.send(
        JSON.stringify({
          type: "to-virtual-inputdata",
          payload: { virtualInputInfo },
        })
      );
    } catch (e) {
      const now = Date.now();
      if (now - lastVirtualWarnAt > 2000) {
        console.warn("virtualWebSocket send failed:", e?.message || e);
        lastVirtualWarnAt = now;
      }
    }
  } else {
    const now = Date.now();
    if (now - lastVirtualWarnAt > 2000) {
      console.warn("virtualWebSocket not open; skip sending");
      lastVirtualWarnAt = now;
    }
  }
}, 33);

// Detection info object for video-canvas rendering
const detectionInfo = {
  get detections() {
    return currentDetections;
  },
  get isEnabled() {
    return isInferenceEnabled;
  },
};

startCanvasRendering(
  //canvasElement,
  canvasSonoki,
  videoElement,
  outputAutorunInfo,
  inputAutorunInfo,
  detectionInfo
);
// Controller selection listeners (set early, independent from video load)
(() => {
  const controllerHoriRadio = document.getElementById("controller-hori");
  const controllerG29Radio = document.getElementById("controller-g29");
  if (controllerHoriRadio && controllerG29Radio) {
    controllerHoriRadio.addEventListener("change", () => {
      if (controllerHoriRadio.checked) {
        controllerType = "hori";
        console.log("Controller changed to Hori Farming Gamepad");
      }
    });
    controllerG29Radio.addEventListener("change", () => {
      if (controllerG29Radio.checked) {
        controllerType = "g29";
        console.log("Controller changed to Logicool G29");
      }
    });
  }
  // Start loop regardless of connection; it will no-op without gamepads
  ensureAutorunLoop();
})();

// Unified inference starter using pipeline
function startVideoInferenceViaPipeline() {
  if (inferencePipeline) {
    inferencePipeline.setEnabled(isInferenceEnabled);
    return;
  }
  const largeCanvas = document.getElementById("large-detection-canvas");
  inferencePipeline = createInferencePipeline({
    side: "offer",
    videoElement,
    largeCanvas,
    overlayCanvas: null,
    onDetections: (arr) => (currentDetections = arr || []),
    onResults: (results) => {
      if (dataChannel && dataChannel.readyState === "open") {
        try {
          dataChannel.send(
            JSON.stringify({
              type: "offerInferenceResults",
              payload: {
                timestamp: Date.now(),
                detectionsCount: results?.detections?.length || 0,
                detections: results?.detections || [],
              },
            })
          );
        } catch (_) {}
      }
    },
  });
  inferencePipeline
    .initialize()
    .then(() => {
      inferencePipeline.start();
      inferencePipeline.setEnabled(isInferenceEnabled);
    })
    .catch((e) => console.error("Inference init failed (offer)", e));
}
