import { ONNXInferenceEngine } from "./inference.js";
import { createInferencePipeline } from "./inference.js";
import { createOldSkywayAnswerAdapter } from "./adapters/oldSkywayAnswerAdapter.js";
import {
  filterSdpByOptions,
  getSdpFilterOptionsFromUi,
  getUseIceServersFromUi,
} from "./webrtcFunction.js";

const signalingSocket = new WebSocket("ws://10.100.0.35:8080");
const autorunSocket = new WebSocket("ws://127.0.0.1:8081");
let lastAutorunWarnAt = 0; // throttle autorun websocket warnings
let peerConnection;
let remoteDataChannel = null;
let count = 0;
let iceCandidateQueue = []; // �����[�gSDP�ݒ�O��ICE����ۑ�����L���[
let stream = null;
const streamCaptureBtn = document.getElementById("stream-capture");
const cameraSelect = document.getElementById("camera-select");
function getSelectedEngine() {
  const els = document.querySelectorAll('input[name="webrtc-engine"]');
  for (const el of els) if (el.checked) return el.value;
  return "pure";
}
//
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
let detectionCanvas = null;
let detectionContext = null;
let largeDetectionCanvas = null;
let largeDetectionContext = null;
let isInferenceEnabled = false;
let inferencePipeline = null; // ���_�̗L��/������ԁi�f�t�H���g: �����j

// Update outbound video (resolution, framerate, bitrate) at sender side
async function updateOutboundVideo({ width, height, framerate, bitrate }) {
  if (!peerConnection) return false;
  const sender = peerConnection
    .getSenders()
    .find((s) => s.track && s.track.kind === "video");
  if (!sender) return false;

  try {
    // 1) Encoder params (bitrate, maxFramerate)
    const params = sender.getParameters() || {};
    if (!params.encodings || params.encodings.length === 0)
      params.encodings = [{}];
    if (Number.isFinite(bitrate)) {
      params.encodings[0].maxBitrate = Number(bitrate);
      params.encodings[0].minBitrate = Number(bitrate);
    }
    if (Number.isFinite(framerate))
      params.encodings[0].maxFramerate = Number(framerate);
    await sender.setParameters(params);
    if (Number.isFinite(bitrate)) console.log(`Applied maxBitrate=${bitrate}`);
    if (Number.isFinite(framerate))
      console.log(`Applied maxFramerate=${framerate}`);

    // 2) Try in-place constraints on current track
    const track = sender.track;
    if (
      track &&
      (Number.isFinite(width) ||
        Number.isFinite(height) ||
        Number.isFinite(framerate))
    ) {
      const cons = {};
      if (Number.isFinite(width)) cons.width = { ideal: Number(width) };
      if (Number.isFinite(height)) cons.height = { ideal: Number(height) };
      if (Number.isFinite(framerate))
        cons.frameRate = { ideal: Number(framerate) };
      try {
        await track.applyConstraints(cons);
        if (track.contentHint !== "motion") track.contentHint = "motion";
        console.log("Applied track.applyConstraints:", cons);
        return true;
      } catch (e) {
        console.warn(
          "applyConstraints failed, fallback to replaceTrack:",
          e?.message || e
        );
      }
    }

    // 3) Fallback: reacquire and replaceTrack
    if (
      Number.isFinite(width) ||
      Number.isFinite(height) ||
      Number.isFinite(framerate)
    ) {
      const gUM = await navigator.mediaDevices.getUserMedia({
        video: {
          width: Number.isFinite(width) ? Number(width) : undefined,
          height: Number.isFinite(height) ? Number(height) : undefined,
          frameRate: Number.isFinite(framerate) ? Number(framerate) : undefined,
          deviceId: String(
            typeof targetDevice !== "undefined" ? targetDevice : "default"
          ),
        },
      });
      const newTrack = gUM.getVideoTracks()[0];
      try {
        if (newTrack) newTrack.contentHint = "motion";
      } catch (_) {}
      const oldTrack = sender.track;
      await sender.replaceTrack(newTrack);
      try {
        oldTrack && oldTrack.stop();
      } catch (_) {}
      stream = gUM;
      const videoElement = document.getElementById("local-video");
      if (videoElement) videoElement.srcObject = stream;
      console.log("Replaced outbound track with new constraints", {
        width,
        height,
        framerate,
      });
    }
    return true;
  } catch (err) {
    console.error("Failed to update outbound video:", err);
    return false;
  }
}

// Initialize ONNX model with WebGPU acceleration
async function initONNXModel() {
  try {
    onnxEngine = new ONNXInferenceEngine();
    const success = await onnxEngine.initializeModel();

    if (success) {
      // Get detection canvas overlay (small one)
      detectionCanvas = document.getElementById("detection-canvas");
      if (detectionCanvas) {
        detectionContext = detectionCanvas.getContext("2d");
      }

      // Get large detection canvas
      largeDetectionCanvas = document.getElementById("large-detection-canvas");
      if (largeDetectionCanvas) {
        largeDetectionContext = largeDetectionCanvas.getContext("2d");
        console.log("ONNX inference engine initialized on answer side");
        return true;
      } else {
        console.error("Large detection canvas not found in DOM");
        return false;
      }
    } else {
      console.error("Failed to initialize ONNX inference engine");
      return false;
    }
  } catch (error) {
    console.error("Error initializing ONNX inference engine:", error);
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

// Update canvas size to match video element exactly
function updateCanvasSize(videoElement) {
  if (!detectionCanvas || !videoElement) return;

  // Get the actual rendered dimensions of the video
  const rect = videoElement.getBoundingClientRect();
  const videoWidth = videoElement.videoWidth;
  const videoHeight = videoElement.videoHeight;
  const displayWidth = rect.width;
  const displayHeight = rect.height;

  // Set canvas size to match the display size exactly
  detectionCanvas.width = displayWidth;
  detectionCanvas.height = displayHeight;
  detectionCanvas.style.width = displayWidth + "px";
  detectionCanvas.style.height = displayHeight + "px";

  console.log(
    `Canvas updated: ${displayWidth}x${displayHeight}, Video: ${videoWidth}x${videoHeight}`
  );
}

// Draw bounding boxes on the detection canvas
function drawBoundingBoxes(detections, videoElement) {
  if (!detectionCanvas || !detectionContext || !videoElement) {
    console.error("Canvas or video element not available");
    return;
  }

  // Update canvas size to match video
  updateCanvasSize(videoElement);

  // Clear previous drawings
  detectionContext.clearRect(
    0,
    0,
    detectionCanvas.width,
    detectionCanvas.height
  );

  if (detections.length === 0) {
    return;
  }

  // Calculate scale factors from 640x640 model input to actual video display size
  const rect = videoElement.getBoundingClientRect();
  const scaleX = rect.width / 640;
  const scaleY = rect.height / 640;

  console.log(
    `Drawing ${detections.length} detections, Scale: ${scaleX.toFixed(
      2
    )}x${scaleY.toFixed(2)}`
  );

  // COCO class names (common object detection classes)
  const classNames = ["person", "car"];

  detections.forEach((detection, idx) => {
    const bbox = detection.bbox;

    // Scale coordinates from 640x640 to actual video display size
    const x = bbox.x * scaleX;
    const y = bbox.y * scaleY;
    const width = bbox.width * scaleX;
    const height = bbox.height * scaleY;

    console.log(
      `Detection ${idx}: Original bbox(${bbox.x.toFixed(1)}, ${bbox.y.toFixed(
        1
      )}, ${bbox.width.toFixed(1)}, ${bbox.height.toFixed(
        1
      )}) -> Scaled(${x.toFixed(1)}, ${y.toFixed(1)}, ${width.toFixed(
        1
      )}, ${height.toFixed(1)})`
    );

    // Choose color for this detection
    const hue = (idx * 137.5) % 360;
    const boxColor = `hsl(${hue}, 100%, 50%)`;

    // Draw bounding box
    detectionContext.strokeStyle = boxColor;
    detectionContext.lineWidth = 3;
    detectionContext.strokeRect(x, y, width, height);

    // Prepare label text
    const className =
      classNames[detection.classId] || `Class ${detection.classId}`;
    const confidence = (detection.confidence * 100).toFixed(1);
    const label = `${className} ${confidence}%`;

    // Set font and measure text
    detectionContext.font = "bold 16px Arial";
    const textMetrics = detectionContext.measureText(label);
    const textWidth = textMetrics.width;
    const textHeight = 20;

    // Calculate label position
    const labelX = Math.max(0, x);
    const labelY = Math.max(textHeight, y);

    // Draw label background
    detectionContext.fillStyle = boxColor;
    detectionContext.fillRect(
      labelX,
      labelY - textHeight,
      textWidth + 8,
      textHeight + 4
    );

    // Draw label text
    detectionContext.fillStyle = "white";
    detectionContext.fillText(label, labelX + 4, labelY - 4);
  });
}

// Draw bounding boxes on large canvas (1920x1080)
function drawBoundingBoxesOnLargeCanvas(detections) {
  if (!largeDetectionCanvas || !largeDetectionContext) {
    console.error("Large canvas not available");
    return;
  }

  // Note: We don't clear the canvas here because we want to keep the video stream

  if (detections.length === 0) {
    return;
  }

  // Scale factors from 640x640 model input to 1920x1080 canvas
  const scaleX = 1920 / 640;
  const scaleY = 1080 / 640;

  console.log(
    `Drawing ${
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
    "boat",
    "traffic light",
    "fire hydrant",
    "stop sign",
    "parking meter",
    "bench",
    "bird",
    "cat",
    "dog",
    "horse",
    "sheep",
    "cow",
    "elephant",
    "bear",
    "zebra",
    "giraffe",
    "backpack",
    "umbrella",
    "handbag",
    "tie",
    "suitcase",
    "frisbee",
    "skis",
    "snowboard",
    "sports ball",
    "kite",
    "baseball bat",
    "baseball glove",
    "skateboard",
    "surfboard",
    "tennis racket",
    "bottle",
    "wine glass",
    "cup",
    "fork",
    "knife",
    "spoon",
    "bowl",
    "banana",
    "apple",
    "sandwich",
    "orange",
    "broccoli",
    "carrot",
    "hot dog",
    "pizza",
    "donut",
    "cake",
    "chair",
    "couch",
    "potted plant",
    "bed",
    "dining table",
    "toilet",
    "tv",
    "laptop",
    "mouse",
    "remote",
    "keyboard",
    "cell phone",
    "microwave",
    "oven",
    "toaster",
    "sink",
    "refrigerator",
    "book",
    "clock",
    "vase",
    "scissors",
    "teddy bear",
    "hair drier",
    "toothbrush",
  ];

  detections.forEach((detection, idx) => {
    const bbox = detection.bbox;

    // Scale coordinates from 640x640 to 1920x1080
    const x = bbox.x * scaleX;
    const y = bbox.y * scaleY;
    const width = bbox.width * scaleX;
    const height = bbox.height * scaleY;

    console.log(
      `Large Canvas Detection ${idx}: bbox(${x.toFixed(1)}, ${y.toFixed(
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

  return await onnxEngine.runInference(videoElement, "answer");
}

// Performance monitoring variables
let lastInferenceTime = 0;
let inferenceCount = 0;
let totalInferenceTime = 0;
let targetFPS = 30; // Target 30 FPS with WebGPU
let dynamicInterval = 33; // Start with 33ms (30 FPS)

// Start continuous inference on video stream with adaptive FPS
function startVideoInference(videoElement) {
  async function inferenceLoop() {
    if (
      videoElement &&
      videoElement.videoWidth > 0 &&
      largeDetectionCanvas &&
      largeDetectionContext
    ) {
      const startTime = performance.now();

      // Stream video to large canvas first
      streamToCanvas(videoElement, largeDetectionCanvas, largeDetectionContext);

      // Only run inference if enabled
      if (isInferenceEnabled) {
        const results = await runInference(videoElement);
        if (results && results.detections) {
          // Draw bounding boxes on large canvas over the video stream
          drawBoundingBoxesOnLargeCanvas(results.detections);

          // Send results through WebRTC data channel
          if (remoteDataChannel && remoteDataChannel.readyState === "open") {
            remoteDataChannel.send(
              JSON.stringify({
                type: "inferenceResults",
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
          `Average inference time: ${avgInferenceTime.toFixed(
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

let mr1000aReceiveInfo = {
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

signalingSocket.onmessage = async (event) => {
  if (getSelectedEngine() !== "pure") return; // Old/New SkyWay���͖���
  const { type, payload } = JSON.parse(event.data);

  if (type === "offer") {
    const useIce = getUseIceServersFromUi();
    peerConnection = new RTCPeerConnection(
      useIce ? { iceServers: [{ urls: "stun:10.100.0.35:3478" }] } : {}
    );
    // Reset STUN/TURN visual state on new connection
    if (useIce) {
      setStatus("stun-status", "Waiting...");
      setStatus("turn-status", "Waiting...");
    } else {
      setStatus("stun-status", "Disabled");
      setStatus("turn-status", "Disabled");
    }

    // SDP Offer��ݒ�
    const ansOptions = getSdpFilterOptionsFromUi();
    const filteredRemoteOffer = filterSdpByOptions(payload.sdp, ansOptions);
    await peerConnection.setRemoteDescription(
      new RTCSessionDescription({ type: "offer", sdp: filteredRemoteOffer })
    );
    try {
      const { scanBannedSdpTokens } = await import("./webrtcFunction.js");
      const hits = scanBannedSdpTokens(peerConnection.remoteDescription?.sdp || "", ansOptions);
      if (hits.length > 0) {
        console.warn("Banned SDP lines present after setRemoteDescription (answer side)", hits);
      }
    } catch (_) {}
    console.log("Remote SDP is set!");

    // �f���g���b�N���擾���ARTCPeerConnection�ɒǉ�
    //const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    stream.getTracks().forEach((track) => {
      try {
        if (track.kind === "video") track.contentHint = "motion";
      } catch (_) {}
      peerConnection.addTrack(track, stream);
      console.log("Track added:", track);
    });
    console.log("Current senders:", peerConnection.getSenders());

    // �f�[�^�`���l���̎�M�ݒ�
    peerConnection.ondatachannel = (event) => {
      remoteDataChannel = event.channel;

      remoteDataChannel.onopen = () => {
        console.log("DataChannel is open");
        setInterval(() => {
          count++;
          //remoteDataChannel.send(`Answer Count: ${count}`);
        }, 300); // ��3Hz
      };

      setInterval(() => {
        if (remoteDataChannel != null) {
          remoteDataChannel.send(
            JSON.stringify({
              type: "outputAutorunInfo",
              payload: mr1000aReceiveInfo,
            })
          );
          console.log(`Send AutorunInfo: ${mr1000aReceiveInfo}`);
        }
      }, 33); // ��10Hz

      remoteDataChannel.onmessage = async (event) => {
        console.log("Message from Offer:", event.data);
        const data = JSON.parse(event.data);
        switch (data.type) {
          case "inputAutorunInfo":
            if (autorunSocket && autorunSocket.readyState === WebSocket.OPEN) {
              const remoteDrivingData = data;
              try {
                autorunSocket.send(
                  JSON.stringify({
                    type: "inputAutorunInfo",
                    payload: { inputInfo: remoteDrivingData },
                  })
                );
              } catch (e) {
                const now = Date.now();
                if (now - lastAutorunWarnAt > 2000) {
                  console.warn("autorunSocket send failed:", e?.message || e);
                  lastAutorunWarnAt = now;
                }
              }
            } else {
              const now = Date.now();
              if (now - lastAutorunWarnAt > 2000) {
                console.warn("autorunSocket not open; skip sending");
                lastAutorunWarnAt = now;
              }
            }
            break;
          case "videoQualityChange":
            await updateOutboundVideo({
              bitrate: Number(data.bitrate),
              framerate: Number(data.framerate),
              width: Number(data.width),
              height: Number(data.height),
            });
            break;
          case "offerInferenceResults":
            console.log(
              "Received inference results from offer side:",
              data.payload
            );
            break;
        }
      };
    };

    // ICE��␶�����̏���
    peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        console.log("Generated ICE Candidate (Answer):", event.candidate);
        inspectIceCandidate(event.candidate.candidate || "");
        signalingSocket.send(
          JSON.stringify({
            type: "ice-answer",
            payload: { candidate: event.candidate },
          })
        );
      } else {
        console.log("All ICE candidates sent (Answer).");
      }
    };

    // �L���[�ɗ��܂��Ă���ICE��������
    while (iceCandidateQueue.length > 0) {
      const candidate = iceCandidateQueue.shift();
      await peerConnection.addIceCandidate(candidate);
    }

    // SDP Answer�𐶐�
    const answer = await peerConnection.createAnswer();
    console.log("Generated SDP Answer:", answer.sdp);
    const beforeLen = answer.sdp.length;
    const filteredLocalAnswer = filterSdpByOptions(answer.sdp, ansOptions);
    console.log(
      `Filtered SDP Answer (len ${beforeLen} -> ${filteredLocalAnswer.length}) with options:`,
      ansOptions
    );
    await peerConnection.setLocalDescription({ type: "answer", sdp: filteredLocalAnswer });
    try {
      const { scanBannedSdpTokens } = await import("./webrtcFunction.js");
      const hits = scanBannedSdpTokens(peerConnection.localDescription?.sdp || "", ansOptions);
      if (hits.length > 0) {
        console.warn("Banned SDP lines still present after setLocalDescription (answer side)", hits);
      }
    } catch (_) {}

    // SDP Answer�𑗐M
    signalingSocket.send(
      JSON.stringify({ type: "answer", payload: { sdp: filteredLocalAnswer } })
    );
  } else if (type === "ice-offer") {
    const candidate = new RTCIceCandidate(payload.candidate);

    if (peerConnection && peerConnection.remoteDescription) {
      // �����[�gSDP���ݒ�ς݂̏ꍇ�͂��̂܂ܒǉ�
      await peerConnection.addIceCandidate(candidate);
    } else {
      // �����[�gSDP�����ݒ�̏ꍇ�̓L���[�ɕۑ�
      iceCandidateQueue.push(candidate);
    }
  }
};

signalingSocket.onopen = () => {
  signalingSocket.send(
    JSON.stringify({ type: "register-answer", payload: { id: "answer" } })
  );
  setStatus("signaling-status", "Connected");
};
signalingSocket.onerror = () => setStatus("signaling-status", "Error");
signalingSocket.onclose = () => setStatus("signaling-status", "Disconnected");

autorunSocket.onopen = () => {
  autorunSocket.send(JSON.stringify({ type: "remote-control" }));
};

autorunSocket.onmessage = (event) => {
  //console.log("Received message from autorun:", event);
  const nodeData = JSON.parse(event.data);
  // console.log("Received message from autorun:", nodeData);
  // console.log("Received message from autorun:", nodeData.type);
  // console.log("Received message from autorun:", typeof nodeData.type);
  // console.log("Received message from autorun:", nodeData.payload);
  // ��M�����f�[�^������
  if (nodeData.type === "autorun-output-data") {
    const { outputAutorunInfo } = nodeData.payload;
    console.log("Received message from autorun:", outputAutorunInfo);
    mr1000aReceiveInfo = outputAutorunInfo;
    //console.log("Updated MR1000A Info:", mr1000aReceiveInfo);
  }
};

function populateCameras() {
  if (!("mediaDevices" in navigator)) return;
  navigator.mediaDevices.enumerateDevices().then((mediaDevices) => {
    while (cameraSelect.options.length > 0) {
      cameraSelect.remove(0);
    }
    const defaultOption = document.createElement("option");
    defaultOption.id = "default";
    defaultOption.textContent = "Default Camera";
    cameraSelect.appendChild(defaultOption);

    //console.log(mediaDevices);
    const videoInputDevices = mediaDevices.filter(
      (mediaDevice) => mediaDevice.kind === "videoinput"
    );
    if (videoInputDevices.length > 0) {
      cameraSelect.disabled = false;
    }
    //�v���_�E���ɃJ�����f����ǉ����邽�߂̃��[�v
    videoInputDevices.forEach((videoInputDevice, index) => {
      if (!videoInputDevice.deviceId) {
        return;
      }
      //console.log(videoInputDevice);
      const option = document.createElement("option");

      option.id = videoInputDevice.deviceId;
      //console.log(option.id);
      option.textContent = videoInputDevice.label || `Camera ${index + 1}`;
      option.selected = deviceId == option.id;
      cameraSelect.appendChild(option);
    });
  });
}

window.addEventListener("DOMContentLoaded", populateCameras);
if ("mediaDevices" in navigator) {
  navigator.mediaDevices.addEventListener("devicechange", populateCameras);
}

let deviceId = "default";
let targetDevice = "default";
cameraSelect.onchange = (_) => {
  deviceId = cameraSelect.selectedOptions[0].id;
  targetDevice = deviceId;
};

streamCaptureBtn.addEventListener("click", async () => {
  stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: Number(document.getElementById("video-width").value),
      height: Number(document.getElementById("video-height").value),
      frameRate: Number(document.getElementById("video-rate").value),
      deviceId: String(targetDevice),
    },
  });
  // �f�������[�J���v���r���[
  const videoElement = document.getElementById("local-video");
  videoElement.srcObject = stream;

  // Initialize ONNX model and start inference when video is ready
  videoElement.addEventListener("loadeddata", async () => {
    // Wait a bit for DOM to be fully ready
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Start pipeline
    startAnswerInferencePipeline(videoElement);
    console.log("Started ONNX inference (pipeline) on answer side");
  });

  // Setup radio button event listeners for inference control
  const inferenceOnRadio = document.getElementById("inference-on");
  const inferenceOffRadio = document.getElementById("inference-off");

  inferenceOnRadio.addEventListener("change", () => {
    if (inferenceOnRadio.checked) {
      isInferenceEnabled = true;
      inferencePipeline?.setEnabled(true);
      console.log("Answer side inference enabled");
    }
  });

  inferenceOffRadio.addEventListener("change", () => {
    if (inferenceOffRadio.checked) {
      isInferenceEnabled = false;
      inferencePipeline?.setEnabled(false);
      console.log("Answer side inference disabled");
    }
  });

  // If Old SkyWay mode, start adapter and bypass pure signaling
  if (getSelectedEngine() === "oldskyway") {
    const apiKey = document.getElementById("skyway-old-api-key")?.value?.trim();
    const localId = document
      .getElementById("skyway-old-local-id")
      ?.value?.trim();
    if (!apiKey) {
      alert("SkyWay API Key����͂��Ă��������B");
      return;
    }
    try {
      const adapter = createOldSkywayAnswerAdapter({
        apiKey,
        localPeerId: localId || undefined,
        onOpen: (myId) => {
          const span = document.getElementById("skyway-my-id");
          if (span) span.textContent = myId;
        },
      });
      try {
        stream.getVideoTracks().forEach((t) => (t.contentHint = "motion"));
      } catch (_) {}
      adapter.setLocalStream(stream);

      // Bridge data channel semantics
      remoteDataChannel = adapter.dataChannel;
      remoteDataChannel.onmessage = async (event) => {
        try {
          const data =
            typeof event.data === "string"
              ? JSON.parse(event.data)
              : event.data;
          switch (data.type) {
            case "inputAutorunInfo":
              if (
                autorunSocket &&
                autorunSocket.readyState === WebSocket.OPEN
              ) {
                const remoteDrivingData = data;
                autorunSocket.send(
                  JSON.stringify({
                    type: "inputAutorunInfo",
                    payload: { inputInfo: remoteDrivingData },
                  })
                );
              }
              break;
            case "videoQualityChange":
              await updateOutboundVideo({
                bitrate: Number(data.bitrate),
                framerate: Number(data.framerate),
                width: Number(data.width),
                height: Number(data.height),
              });
              break;
            case "offerInferenceResults":
              console.log(
                "Received inference results from offer side:",
                data.payload
              );
              break;
          }
        } catch (e) {
          console.warn("Old SkyWay answer data parse error", e);
        }
      };

      // Periodic send of outputAutorunInfo same as pure path
      setInterval(() => {
        if (remoteDataChannel && remoteDataChannel.readyState === "open") {
          remoteDataChannel.send(
            JSON.stringify({
              type: "outputAutorunInfo",
              payload: mr1000aReceiveInfo,
            })
          );
        }
      }, 33);
    } catch (e) {
      console.error("Old SkyWay answer init failed", e);
      alert("Old SkyWay(Answer) �������Ɏ��s: " + (e?.message || e));
    }
  }
});

// Unified answer-side inference pipeline
function startAnswerInferencePipeline(videoEl) {
  if (inferencePipeline) {
    inferencePipeline.setEnabled(isInferenceEnabled);
    return;
  }
  const largeCanvas = document.getElementById("large-detection-canvas");
  const overlayCanvas = document.getElementById("detection-canvas") || null;
  inferencePipeline = createInferencePipeline({
    side: "answer",
    videoElement: videoEl,
    largeCanvas,
    overlayCanvas,
    onDetections: null,
    onResults: null,
  });
  inferencePipeline
    .initialize()
    .then(() => {
      inferencePipeline.start();
      inferencePipeline.setEnabled(isInferenceEnabled);
    })
    .catch((e) => console.error("Inference init failed (answer)", e));
}
