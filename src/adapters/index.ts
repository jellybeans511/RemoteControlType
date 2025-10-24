import type { WebRTCPort } from "../ports/webrtc";
import { PureWebRTC } from "./webrtc/pure";
import { OldSkyWay } from "./webrtc/skyway-old";
import { NewSkyWay } from "./webrtc/skyway-new";
import { impl } from "../config/flags";

export const makeWebRTC = (): WebRTCPort => {
  switch (impl) {
    case "pure":
      return PureWebRTC;
    case "old-skyway":
      return OldSkyWay;
    case "new-skyway":
      return NewSkyWay;
    default:
      return PureWebRTC;
  }
};

