import type { WebRTCPort, Caps } from "../../ports/webrtc";
import type { FeatureHooks } from "../../ports/features";

const caps: Caps = {
  data: true,
  simulcast: false,
  svc: true,
  supportsGCC: false,
  supportsOnnx: true,
  supportsSteerComp: false,
};

const feat: FeatureHooks = {
  inferenceOnnx: async (x) => {
    console.log("[Old SkyWay] Inference via legacy model");
    return x;
  },
};

export const OldSkyWay: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => ({
    createDataChannel: async (_label) => ({
      send: (_d) => {},
      onMessage: (_f) => {},
    }),
    createOffer: async () => "v=0 ...old-skyway-offer...",
    setRemoteDescription: async (_sdp) => {},
    close: () => console.log("[Old SkyWay] Closed"),
  }),
};

