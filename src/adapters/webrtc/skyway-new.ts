import type { WebRTCPort, Caps } from "../../ports/webrtc";
import type { FeatureHooks } from "../../ports/features";

// 工事中: New SkyWay SDK 実装予定。現状はダミー定義。
const caps: Caps = {
  data: true,
  simulcast: false,
  svc: true,
  supportsGCC: false,
  supportsOnnx: false,
  supportsSteerComp: false,
};

const feat: FeatureHooks = {};

export const NewSkyWay: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => {
    console.warn("[New SkyWay] 実装準備中 (工事中)...");
    return {
      createDataChannel: async (_label) => ({
        send: () => {},
        onMessage: () => {},
      }),
      createOffer: async () => "v=0 ...new-skyway-placeholder...",
      setRemoteDescription: async (_sdp) => {},
      close: () => {},
    };
  },
};

