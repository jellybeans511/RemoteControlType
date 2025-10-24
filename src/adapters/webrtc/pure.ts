import type { WebRTCPort, Caps } from "../../ports/webrtc";
import type { FeatureHooks } from "../../ports/features";

const caps: Caps = {
  data: true,
  simulcast: true,
  svc: false,
  supportsGCC: true,
  supportsOnnx: false,
  supportsSteerComp: true,
};

const feat: FeatureHooks = {
  selectGcc: (p) => console.log("[Pure] GCC preset:", p),
  compensateSteer: (raw) => raw * 0.95,
};

export const PureWebRTC: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => {
    const pc = new RTCPeerConnection();
    return {
      createDataChannel: async (label) => {
        const ch = pc.createDataChannel(label);
        return {
          send: (d) => ch.send(d),
          onMessage: (f) => (ch.onmessage = (e) => f(e.data)),
        };
      },
      createOffer: async () => {
        const o = await pc.createOffer();
        await pc.setLocalDescription(o);
        return pc.localDescription?.sdp ?? "";
      },
      setRemoteDescription: (sdp) => pc.setRemoteDescription({ type: "answer", sdp }),
      close: () => pc.close(),
    };
  },
};

